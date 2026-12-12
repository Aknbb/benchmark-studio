"""Public application metadata derived from validated bundles and visible runs."""

from codecs import BOM_UTF8
import json
from pathlib import Path
import re
from zipfile import ZipFile

from .bundles import DISK_UNPACKED_LIMIT, _files, _check_directory, _manifest_entries
from .result import strict_json
from .store import StoreError, active_period_catalog, application_filter, archived_catalog_keys


IDENTIFIER = re.compile(r"[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}")
KINDS = {"web", "java", "native"}
WORKLOADS = {"icons", "panzoom", "timed"}


def read_area_labels(path):
    if path is None:
        return {}

    def labels(fields):
        if not isinstance(fields, dict) or not fields or fields.keys() - {"name", "shortName"}:
            raise ValueError("Expected name or shortName.")
        for value in fields.values():
            if not isinstance(value, str) or not value.strip():
                raise ValueError("Labels must be non-empty strings.")
            value.encode("utf-8")
        return {key: value.strip() for key, value in fields.items()}

    try:
        config = strict_json(path.read_bytes().removeprefix(BOM_UTF8))
        if not isinstance(config, dict):
            raise ValueError("Expected an object keyed by benchmark area ID.")
        result = {}
        for area, entry in config.items():
            if area != "shared" and not (area.startswith("app:") and IDENTIFIER.fullmatch(area[4:])):
                raise ValueError(f"Invalid benchmark area ID: {area}.")
            if not isinstance(entry, dict) or not entry:
                raise ValueError(f"Expected labels for {area}.")
            fields = {key: value for key, value in entry.items() if key != "translations"}
            result[area] = labels(fields) if fields else {}
            if "translations" in entry:
                translations = entry["translations"]
                if not isinstance(translations, dict) or translations.keys() != {"tr"}:
                    raise ValueError(f"Expected a Turkish (tr) translation for {area}.")
                result[area]["translations"] = {"tr": labels(translations["tr"])}
        return result
    except (OSError, ValueError) as error:
        raise StoreError(f"Could not read benchmark area labels from {path}: {error}") from error


DEFAULT_AREA_LABELS = read_area_labels(Path(__file__).with_name("benchmark-areas.json"))


def read_targets(path):
    """Read the public subset of each manifest after bundle validation."""
    path = Path(path)
    count = _check_directory(path)
    with ZipFile(path) as archive:
        files = _files(archive, count, DISK_UNPACKED_LIMIT)
        scenarios = list(_manifest_entries(archive, files, "scenario"))
        result = []
        for target in _manifest_entries(archive, files, "target"):
            item = {key: target[key] for key in ("id", "version", "name", "kind", "capabilities")}
            item["scenarios"] = [
                {"id": scenario["id"], "version": scenario["version"]} for scenario in scenarios
                if scenario["workload"] in target["capabilities"]
                and (not scenario.get("targetFiles") or target["id"] in scenario["targetFiles"])
            ]
            result.append(item)
    return result


def validate_metadata(item):
    def valid_id(value):
        return isinstance(value, str) and IDENTIFIER.fullmatch(value)

    if not isinstance(item, dict) or set(item) != {"id", "version", "name", "kind", "capabilities", "scenarios"}:
        raise StoreError("Invalid target application metadata.")
    if (not valid_id(item["id"]) or not valid_id(item["version"])
            or not isinstance(item["name"], str) or not item["name"].strip()
            or not isinstance(item["kind"], str) or item["kind"] not in KINDS
            or not isinstance(item["capabilities"], list) or not item["capabilities"]
            or any(not isinstance(c, str) or c not in WORKLOADS for c in item["capabilities"])
            or not isinstance(item["scenarios"], list) or len(item["scenarios"]) > 100
            or any(not isinstance(s, dict) or set(s) != {"id", "version"}
                   or not all(valid_id(v) for v in s.values()) for s in item["scenarios"])):
        raise StoreError("Invalid target application metadata.")
    return item


def save_targets(db, targets, *, current=True):
    for item in targets:
        validate_metadata(item)
        db.execute(
            """INSERT INTO bundle_targets(target_id,version,metadata,current_bundle) VALUES(?,?,?,?)
               ON CONFLICT(target_id,version) DO UPDATE SET metadata=excluded.metadata,
                   current_bundle=excluded.current_bundle""",
            (item["id"], item["version"], json.dumps(item, ensure_ascii=False), int(current)),
        )


def _entries(db, configured_targets):
    entries = {}
    for row in db.execute("SELECT target_id,version,metadata,current_bundle FROM bundle_targets"):
        entries[row["target_id"], row["version"]] = dict(json.loads(row["metadata"]),
                                                         current=bool(row["current_bundle"]), runCount=0)
    if not db.execute("SELECT 1 FROM client_bundles WHERE id=1").fetchone():
        for item in configured_targets:
            entries[item["id"], item["version"]] = dict(item, current=True, runCount=0)
    return entries


def _include_period_targets(entries, targets):
    for target in targets:
        key = target["id"], target["version"]
        if key not in entries:
            entries[key] = dict(target, current=False, runCount=0)
        else:
            scenarios = entries[key]["scenarios"]
            entries[key]["scenarios"] = scenarios + [s for s in target["scenarios"] if s not in scenarios]
    return {(t["id"], t["version"]) for t in targets}


def archived_applications(db, configured_targets, period_targets=()):
    archived = archived_catalog_keys(db, "target")
    if not archived:
        return set()
    shipped = {key for key, entry in _entries(db, configured_targets).items() if entry["current"]}
    shipped.update((target["id"], target["version"]) for target in period_targets)
    return {key[0] for key in shipped & archived} - {key[0] for key in shipped - archived}


def contexts(db, configured_targets):
    entries = _entries(db, configured_targets)
    pinned = _include_period_targets(entries, active_period_catalog(db)[0])
    archived = archived_catalog_keys(db, "target")
    names = {}
    for row in db.execute(
        """WITH published AS (
               SELECT application_id,version,ROW_NUMBER() OVER (
                   PARTITION BY application_id ORDER BY recorded_utc DESC,runs.id
               ) AS newest
               FROM runs JOIN run_targets ON runs.id=run_targets.run_id
               WHERE visible=1 AND application_id IS NOT NULL
           )
           SELECT application_id,version FROM published WHERE newest=1"""
    ):
        app = row["application_id"]
        names[app] = entries.get((app, row["version"]), {}).get("name", app)
    for key in sorted(pinned - archived):
        names[key[0]] = entries[key]["name"]
    for key, entry in entries.items():
        if entry["current"] and key not in archived:
            names[entry["id"]] = entry["name"]
    return [{"id": "shared", **DEFAULT_AREA_LABELS["shared"]}] + [
        {"id": f"app:{app}", "name": name}
        for app, name in sorted(names.items(), key=lambda item: (item[1].casefold(), item[0]))
    ]


def catalog(db, include_hidden, configured_targets, *, context=None, configured_scenarios=()):
    # Read history and current flags in the same snapshot as run visibility.
    entries = _entries(db, configured_targets)
    period_targets, period_scenarios = active_period_catalog(db)
    pinned = _include_period_targets(entries, period_targets)
    archived_targets = archived_catalog_keys(db, "target")
    pinned.difference_update(archived_targets)
    archived_scenarios = archived_catalog_keys(db, "scenario")
    for key, entry in entries.items():
        if key in archived_targets:
            entry["current"] = False
            entry["scenarios"] = []
        elif archived_scenarios:
            entry["scenarios"] = [scenario for scenario in entry["scenarios"]
                                  if (scenario["id"], scenario["version"]) not in archived_scenarios]
    if context is not None:
        from .scenarios import _catalog_entries

        scenarios, _ = _catalog_entries(db, configured_scenarios)
        for item in period_scenarios:
            scenarios.setdefault((item["id"], item["version"]), (item, None))
        app = None if context == "shared" else context.removeprefix("app:")
        if app is not None:
            entries = {key: item for key, item in entries.items() if key[0] == app}
        for entry in entries.values():
            entry["scenarios"] = [
                scenario for scenario in entry["scenarios"]
                if scenarios.get((scenario["id"], scenario["version"]), ({}, None))[0].get("applicationId") == app
            ]
    visibility = "1=1" if include_hidden else "visible=1"
    scope, scope_params = application_filter(context)
    for row in db.execute(
        f"""SELECT target_id AS app,version,scenario,scenario_version AS sv,COUNT(*) AS n,MAX(kind) AS kind
            FROM run_targets JOIN runs ON runs.id=run_targets.run_id WHERE {visibility} {scope}
            GROUP BY target_id,version,scenario,scenario_version""",
        scope_params,
    ):
        key = (row["app"], row["version"])
        entry = entries.setdefault(key, {"id": key[0], "version": key[1], "name": key[0], "kind": row["kind"],
                                         "capabilities": [], "scenarios": [], "current": False, "runCount": 0})
        entry["runCount"] += row["n"]
        scenario = {"id": row["scenario"], "version": row["sv"]}
        historical = not entry["current"] or (row["scenario"], row["sv"]) in archived_scenarios
        if (context is not None or historical) and scenario not in entry["scenarios"]:
            entry["scenarios"].append(scenario)
    available = (
        item for key, item in entries.items()
        if item["runCount"] or ((include_hidden or item["current"] or key in pinned)
                                and (context is None or item["scenarios"]))
    )
    return sorted(available,
                  key=lambda item: (not item["current"], item["name"].casefold(), item["id"], item["version"]))
