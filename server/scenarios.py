"""Published scenario references. Execution files remain on the benchmark client."""
import json
from pathlib import Path
import re
import struct
import zlib

from .bundles import valid_scenario_viewport
from .http import Problem
from .result import APPLICATION_ID, ROOT, _clean_png, json_bytes, strict_json
from .store import StoreError, _audit, _connection, active_period_catalog, application_filter, archived_catalog_keys

IDENT = r"[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}"
ROUTE = re.compile(rf"/api/scenarios/({IDENT})/({IDENT})(/expected\.png)?")
IMAGE_LIMIT = 8 * 1024 * 1024
TEXT_LIMIT = 128 * 1024
REFERENCE_FIELDS = ("id", "version", "name", "description", "details", "translations", "applicationId", "viewport")


class ScenarioVersionConflict(StoreError):
    pass


def _text(value, maximum, empty=True):
    if (not isinstance(value, str) or len(value) > maximum or (not empty and not value.strip())
            or any(ord(char) < 32 and char not in "\t\n\r" for char in value)):
        raise StoreError("Invalid scenario reference text.")


def _fields(value, translated=False):
    allowed = {"description", "details", "name"} if translated else {"description", "details", "translations"}
    if not isinstance(value, dict) or value.keys() - allowed:
        raise StoreError("Unknown scenario reference field.")
    if "name" in value:
        _text(value["name"], 160, False)
    _text(value.get("description", ""), 3000)
    details = value.get("details", {})
    if not isinstance(details, dict) or len(details) > 64:
        raise StoreError("Supply up to 64 scenario settings.")
    for key, text in details.items():
        _text(key, 120, False)
        _text(text, 2000, False)
    if "translations" in value:
        translations = value["translations"]
        if not isinstance(translations, dict) or translations.keys() - {"tr"}:
            raise StoreError("Unsupported scenario reference language.")
        if "tr" in translations:
            _fields(translations["tr"], translated=True)


def _image(data):
    if not isinstance(data, bytes) or not 24 <= len(data) <= IMAGE_LIMIT:
        raise StoreError("Choose a PNG image up to 8 MiB.")
    width, height = struct.unpack_from(">II", data, 16)
    try:
        return _clean_png(data, {"width": width, "height": height})
    except zlib.error as error:
        raise StoreError("The PNG pixel data is invalid.") from error


def validate_stored(scenario_id, version, metadata, image):
    if not all(isinstance(part, str) and re.fullmatch(IDENT, part) for part in (scenario_id, version)):
        raise StoreError("Invalid scenario ID or version.")
    if metadata is not None:
        if not isinstance(metadata, str) or len(metadata.encode("utf-8")) > TEXT_LIMIT:
            raise StoreError("Scenario reference metadata is too large.")
        _fields(strict_json(metadata.encode("utf-8")))
    if image is not None:
        _image(image)


def validate_catalog_reference(reference, image):
    if not isinstance(reference, dict) or reference.keys() - set(REFERENCE_FIELDS) - {"referenceTargetId"}:
        raise StoreError("Unknown bundled scenario reference field.")
    validate_stored(reference.get("id"), reference.get("version"), None, None)
    if "applicationId" in reference:
        application_id = reference["applicationId"]
        if not isinstance(application_id, str) or not APPLICATION_ID.fullmatch(application_id):
            raise StoreError("Invalid scenario application ID.")
    if "referenceTargetId" in reference:
        target = reference["referenceTargetId"]
        if not isinstance(target, str) or not re.fullmatch(IDENT, target):
            raise StoreError("Invalid scenario reference target ID.")
    if "viewport" in reference and not valid_scenario_viewport(reference["viewport"]):
        raise StoreError("Invalid scenario viewport dimensions.")
    _text(reference.get("name"), 160, False)
    _fields({field: value for field, value in reference.items() if field in ("description", "details", "translations")})
    if len(json_bytes(reference)) > TEXT_LIMIT:
        raise StoreError("Scenario reference metadata is too large.")
    return reference, _image(image) if image is not None else None


def reference_image_path(item):
    return item.get("expectedImage", f"examples/reference/scenarios/{item['id']}/{item['version']}.png")


def reference_image_choice(item, has_file):
    images = item.get("expectedImagesByTarget", {})
    target = item.get("referenceTargetId")
    if target is not None:
        if target not in images:
            raise StoreError("The scenario reference target has no declared screenshot.")
        return images[target], target
    fallback = reference_image_path(item)
    if "expectedImage" in item or has_file(fallback) or not images:
        return fallback, None
    target = min(images)
    return images[target], target


def _catalog():
    entries = {}
    catalog = ROOT / "schemas" / "catalog"
    for folder in ("scenario-history", "scenarios"):
        for path in sorted((catalog / folder).glob("*.json")):
            item = json.loads(path.read_text(encoding="utf-8-sig"))
            key = (item["id"], item["version"])
            if not all(re.fullmatch(IDENT, part) for part in key):
                raise StoreError("Invalid scenario catalog identifier.")
            reference = {field: item[field] for field in REFERENCE_FIELDS if field in item}
            image_path = None
            selected, target = reference_image_choice(item, lambda name: (ROOT / name).is_file())
            candidate = ROOT / selected
            if "expectedImage" in item or target or candidate.is_file():
                image_path = candidate.resolve()
                if not image_path.is_relative_to((ROOT / "examples").resolve()) or image_path.suffix.lower() != ".png":
                    raise StoreError("Expected scenario images must be PNG files under examples.")
            if target:
                reference["referenceTargetId"] = target
            entries[key] = (reference, image_path)
    return entries


def _defaults(key):
    return {"id": key[0], "version": key[1], "applicationId": None, "name": key[0],
            "description": "", "details": {}, "translations": {}}


def store_bundle_scenarios(db, scenarios, *, fallback_scenarios=()):
    def insert_reference(reference, image, fingerprint, current):
        key = (reference["id"], reference["version"])
        existing = db.execute(
            "SELECT metadata,image,definition_hash FROM bundle_scenarios WHERE scenario_id=? AND version=?", key,
        ).fetchone()
        if existing is not None:
            if (existing["definition_hash"] != fingerprint or json.loads(existing["metadata"]) != reference
                    or (existing["image"] is not None and existing["image"] != image)):
                raise ScenarioVersionConflict(f"Scenario {key[0]} version {key[1]} already has a different definition. Increase the scenario version and rebuild the client ZIP.")
            if existing["image"] is None and image is not None:
                db.execute("UPDATE bundle_scenarios SET image=? WHERE scenario_id=? AND version=?", (image, *key))
            if current:
                db.execute(
                    "UPDATE bundle_scenarios SET current_bundle=1 WHERE scenario_id=? AND version=?", key,
                )
        else:
            db.execute(
                """INSERT INTO bundle_scenarios(scenario_id,version,metadata,image,definition_hash,current_bundle)
                   VALUES(?,?,?,?,?,?)""",
                (*key, json_bytes(reference).decode(), image, fingerprint, current),
            )

    for reference, image, fingerprint in fallback_scenarios:
        key = (reference["id"], reference["version"])
        if not db.execute("SELECT 1 FROM bundle_scenarios WHERE scenario_id=? AND version=?", key).fetchone():
            # Previously configured catalog is history unless included in the newly activated release.
            insert_reference(reference, image, fingerprint, False)
    db.execute("UPDATE bundle_scenarios SET current_bundle=0 WHERE current_bundle=1")
    for reference, image, fingerprint in scenarios:
        insert_reference(reference, image, fingerprint, True)


def _catalog_entries(db, fallback_scenarios, *, only=None):
    entries = _catalog()
    if only is not None:
        entries = {only: entries[only]} if only in entries else {}
    active = db.execute("SELECT 1 FROM client_bundles WHERE id=1").fetchone()
    current = set()
    fingerprints = {}
    scope = "" if only is None else "WHERE scenario_id=? AND version=?"
    for row in db.execute(
        f"SELECT scenario_id,version,metadata,image IS NOT NULL,current_bundle,definition_hash FROM bundle_scenarios {scope}",
        () if only is None else only,
    ):
        key = (row[0], row[1])
        entries[key] = (json.loads(row[2]), "bundle" if row[3] else None)
        fingerprints[key] = row[5]
        if row[4]:
            current.add(key)
    if active is None:
        for reference, image, fingerprint in fallback_scenarios:
            key = (reference["id"], reference["version"])
            if (only is not None and only != key) or fingerprints.get(key, fingerprint) != fingerprint:
                continue
            if key not in fingerprints or (entries[key][1] is None and image is not None):
                entries[key] = (reference, image)
            current.add(key)
    return entries, current


def _available(db, *, manage=False, fallback_scenarios=(), configured_targets=(), context=None):
    from .targets import archived_applications

    entries, current = _catalog_entries(db, fallback_scenarios)
    period_targets, period_scenarios = active_period_catalog(db)
    for item in period_scenarios:
        entries.setdefault((item["id"], item["version"]), (dict(item), None))
    pinned = {(item["id"], item["version"]) for item in period_scenarios}
    archived_apps = archived_applications(db, configured_targets, period_targets)
    archived = archived_catalog_keys(db, "scenario") | {
        key for key in (current | pinned) if key in entries and entries[key][0].get("applicationId") in archived_apps
    }
    current.difference_update(archived)
    if context is not None:
        application_id = None if context == "shared" else context.removeprefix("app:")
        entries = {key: value for key, value in entries.items() if value[0].get("applicationId") == application_id}
        current.intersection_update(entries)
    scope, scope_params = application_filter(context)
    usage = {}
    observed_applications = {}
    visibility = "1=1" if manage else "runs.visible=1"
    for row in db.execute(
        f"""SELECT json_extract(runs.summary,'$.scenario') AS scenario_id,
                   json_extract(runs.summary,'$.scenarioVersion') AS version,
                   sprints.id,sprints.name,sprints.start_date,sprints.end_date,COUNT(*) AS run_count,
                   SUM(runs.visible) AS published_run_count,
                   json_group_array(DISTINCT application_id) AS application_ids
            FROM runs LEFT JOIN sprints ON sprints.id=runs.sprint_id WHERE {visibility} {scope}
            GROUP BY scenario_id,version,runs.sprint_id
            ORDER BY sprints.start_date DESC,sprints.end_date DESC,sprints.id""",
        scope_params,
    ):
        key = (row["scenario_id"], row["version"])
        if not all(isinstance(part, str) and re.fullmatch(IDENT, part) for part in key):
            continue
        observed_applications.setdefault(key, set()).update(json.loads(row["application_ids"]))
        period = {
            "id": row["id"], "name": row["name"], "startDate": row["start_date"], "endDate": row["end_date"],
            "runCount": row["run_count"],
        }
        if manage:
            period["publishedRunCount"] = row["published_run_count"]
        usage.setdefault(key, []).append(period)
    if not manage:
        entries = {key: value for key, value in entries.items()
                   if (key not in archived or key in observed_applications)
                   and (not value[0].get("applicationId") or key in current or key in pinned
                        or value[0]["applicationId"] in observed_applications.get(key, ()))}
    for key, applications in observed_applications.items():
        application_id = next(iter(applications)) if len(applications) == 1 else None
        entries.setdefault(key, ({**_defaults(key), "applicationId": application_id}, None))
    for row in db.execute("SELECT scenario_id,version,metadata,image IS NOT NULL FROM scenario_references"):
        key = (row[0], row[1])
        if key not in entries and (not manage or context is not None):
            continue
        item, reference_file = entries.get(key, (_defaults(key), None))
        if row[2] is not None:
            item.update(json.loads(row[2]))
        entries[key] = (item, "override" if row[3] else reference_file)
    return entries, current, usage


def _expected_image(db, key, fallback_scenarios, *, manage):
    entries, current = _catalog_entries(db, fallback_scenarios, only=key)
    reference, source = entries.get(key, (None, None))
    if not manage and reference and reference.get("applicationId") and key not in current:
        from .targets import archived_applications

        targets, scenarios = active_period_catalog(db)
        owner = reference["applicationId"]
        pinned = (any((s["id"], s["version"]) == key for s in scenarios)
                  and key not in archived_catalog_keys(db, "scenario")
                  and owner not in archived_applications(db, (), targets))
        if not pinned and not db.execute(
            """SELECT 1 FROM runs WHERE visible=1 AND application_id=? AND json_extract(summary,'$.scenario')=?
               AND json_extract(summary,'$.scenarioVersion')=? LIMIT 1""", (owner, *key),
        ).fetchone():
            raise Problem(404, "not_found", "Reference image not found.")
    override = db.execute(
        "SELECT image FROM scenario_references WHERE scenario_id=? AND version=? AND image IS NOT NULL", key,
    ).fetchone()
    if override is not None and (manage or key in entries or db.execute(
        """SELECT 1 FROM runs WHERE visible=1 AND json_extract(summary,'$.scenario')=?
           AND json_extract(summary,'$.scenarioVersion')=? LIMIT 1""", key,
    ).fetchone()):
        return override[0]
    if source == "bundle":
        return db.execute("SELECT image FROM bundle_scenarios WHERE scenario_id=? AND version=?", key).fetchone()[0]
    if isinstance(source, bytes):
        return source
    if isinstance(source, Path) and source.is_file() and source.stat().st_size <= IMAGE_LIMIT:
        return _image(source.read_bytes())
    raise Problem(404, "not_found", "Reference image not found.")


def serve_scenario(handler, path, query=None, *, context=None):
    store = handler.server.store
    manage = query is not None and "manage" in query
    if manage:
        if query["manage"] != ["1"]:
            raise Problem(400, "invalid_request", "Invalid scenario management query.")
        token, session = handler._session("admin")
        snapshot = store.report_snapshot(session["user"], token)
    else:
        snapshot = _connection(store.path, readonly=True)
    with snapshot as db:
        if not db.in_transaction:
            db.execute("BEGIN")
        fallback_scenarios = handler.server.current_configured_catalog()
        if path == "/api/scenarios":
            from .targets import _entries as target_entries

            configured_targets = handler.server.current_configured_targets()
            entries, current, usage = _available(
                db, manage=manage, fallback_scenarios=fallback_scenarios,
                configured_targets=configured_targets, context=context,
            )
            targets = target_entries(db, configured_targets).values()
            names = {target["id"]: target["name"] for target in sorted(targets, key=lambda target: target["current"])}
            result = []
            for key, (item, image) in sorted(entries.items()):
                item = item.copy()
                if image == "override" or (image is None):
                    item.pop("referenceTargetId", None)
                elif (target := item.get("referenceTargetId")) is not None:
                    item["referenceTargetName"] = names.get(target, target)
                result.append({
                    **_defaults(key), **item, "currentBundle": key in current, "periods": usage.get(key, []),
                    "expectedImageUrl": (f"api/scenarios/{key[0]}/{key[1]}/expected.png" + ("?manage=1" if manage else ""))
                    if image else None,
                })
            handler._json(200, {"scenarios": result})
            return
        match = ROUTE.fullmatch(path)
        if not match or not match[3]:
            raise Problem(404, "not_found", "Scenario reference not found.")
        key = (match[1], match[2])
        blob = _expected_image(db, key, fallback_scenarios, manage=manage)
    handler._send(200, blob, "image/png")


def edit_scenario(handler, path):
    token, session = handler._session("admin", csrf=True)
    match = ROUTE.fullmatch(path)
    if not match:
        raise Problem(404, "not_found", "Scenario reference not found.")
    key = (match[1], match[2])
    column = "image" if match[3] else "metadata"
    if column == "image":
        value = _image(handler._read(IMAGE_LIMIT, ("image/png",)))
    else:
        raw = handler._read(TEXT_LIMIT, ("application/json",))
        data = strict_json(raw)
        _fields(data)
        value = json_bytes(data).decode()
        validate_stored(*key, value, None)
    store = handler.server.store
    with _connection(store.path) as db, db:
        db.execute("BEGIN IMMEDIATE")
        store._require_admin(db, token, session["user"])
        entries, _, _ = _available(db, manage=True, fallback_scenarios=handler.server.current_configured_catalog())
        if key not in entries:
            raise Problem(404, "not_found", "Scenario reference not found.")
        db.execute(f"""INSERT INTO scenario_references(scenario_id,version,{column}) VALUES(?,?,?)
                    ON CONFLICT(scenario_id,version) DO UPDATE SET {column}=excluded.{column}""", (*key, value))
        _audit(db, "session:" + session["user"], "edit_scenario_reference", detail="/".join(key))
    handler._json(200, {"ok": True})
