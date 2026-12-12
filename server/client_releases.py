"""Drafts, generated ZIPs and atomic publication of portable client releases."""

from datetime import UTC, datetime
from hashlib import sha256
import json
import logging
import os
from pathlib import Path, PurePath
import re
import shutil
import sqlite3
import stat
import tempfile
from threading import Event, Lock, Thread
from uuid import uuid4

from .bundle_components import build_bundles, inspect_component
from .bundles import (
    DISK_BUNDLE_LIMIT, InvalidBundle, VERSION, _valid_component, benchmark_inputs, benchmark_package_versions,
    benchmark_period_version, inspect_archive, managed_archive, personalize_archive,
)
from .store import SprintReleaseError, StoreError, _connection
from .targets import IDENTIFIER, read_targets

LOG = logging.getLogger(__name__)
SLUG = re.compile(r"(?=.{1,64}\Z)[a-z0-9]+(?:-[a-z0-9]+)*")
SHA256 = re.compile(r"[0-9a-f]{64}")
JOB_ID = re.compile(r"[0-9a-f]{32}")
ZIP_FILENAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._+-]*\.zip")
EMPTY_DRAFT = {"revision": 0, "components": [], "recipes": []}
PUBLIC_KEYS = ("id", "name", "version", "bytes", "sha256", "url", "targets", "scenarios")


class ReleaseConflict(StoreError):
    """The draft, job, or active release changed during the operation."""


class ReleaseSpace(StoreError):
    """The release store is out of disk space."""


def _match(pattern, value):
    return isinstance(value, str) and bool(pattern.fullmatch(value))


def _selection(values, pattern, maximum):
    return (isinstance(values, list) and len(values) <= maximum
            and all(_match(pattern, value) for value in values) and len(set(values)) == len(values))


def _draft(values):
    if (not isinstance(values, dict) or set(values) != {"revision", "components", "recipes"}
            or type(values["revision"]) is not int or not 0 <= values["revision"] < 2**53
            or not _selection(values["components"], SHA256, 128)
            or not isinstance(values["recipes"], list) or len(values["recipes"]) > 24):
        raise StoreError("Provide a valid client release draft.")
    ids = set()
    for item in values["recipes"]:
        if (not isinstance(item, dict) or set(item) not in (
                {"id", "name", "targetIds"}, {"id", "name", "targetIds", "scenarioIds"})
                or not _match(SLUG, item["id"]) or not _valid_component(item["id"])
                or item["id"] == "full" or item["id"] in ids
                or not isinstance(item["name"], str) or not item["name"].strip() or len(item["name"]) > 120
                or any(unictrl in item["name"] for unictrl in ("\r", "\n", "\x00"))
                or not _selection(item["targetIds"], IDENTIFIER, 100) or not item["targetIds"]
                or ("scenarioIds" in item and (not _selection(item["scenarioIds"], IDENTIFIER, 100)
                                              or not item["scenarioIds"]))):
            raise StoreError("Each package needs a unique identifier, name, and valid application and scenario selection.")
        ids.add(item["id"])
    return values


def _state(db):
    row = db.execute("SELECT draft,job,active FROM client_releases WHERE id=1").fetchone()
    if row is None:
        return EMPTY_DRAFT, None, None
    return tuple(json.loads(value) if value is not None else None for value in row)


def _public(entry):
    return {key: entry[key] for key in PUBLIC_KEYS}


def _check_snapshot(snapshot):
    full = snapshot["fullSource"]
    period_version = snapshot.get("benchmarkPeriodVersion", 0)
    artifact_version = snapshot.get("benchmarkArtifactsVersion", 0)
    if (type(period_version) is not int or period_version not in (0, 1)
            or type(artifact_version) is not int or artifact_version not in (0, 1)
            or not _match(JOB_ID, snapshot["id"]) or type(snapshot["revision"]) is not int
            or not isinstance(snapshot["panelUrl"], str) or not _match(SHA256, full["sha256"])
            or not _match(VERSION, full["version"]) or not _match(ZIP_FILENAME, full["name"])
            or type(full["bytes"]) is not int or not 0 < full["bytes"] <= DISK_BUNDLE_LIMIT
            or not isinstance(snapshot["bundles"], list) or not snapshot["bundles"] or len(snapshot["bundles"]) > 25
            or snapshot["bundles"][0]["id"] != "full"):
        raise ValueError("invalid release")
    seen = set()
    for entry in snapshot["bundles"]:
        if (not _match(SLUG, entry["id"]) or entry["id"] in seen or not _match(SHA256, entry["sha256"])
                or not _match(SHA256, entry["sourceSha256"]) or not _match(VERSION, entry["version"])
                or type(entry["bytes"]) is not int or not 0 < entry["bytes"] <= DISK_BUNDLE_LIMIT
                or not isinstance(entry["name"], str) or not _match(ZIP_FILENAME, entry["filename"])
                or not isinstance(entry["targets"], list) or not isinstance(entry["scenarios"], list)
                or not isinstance(entry["url"], str)):
            raise ValueError("invalid bundle")
        seen.add(entry["id"])
    if full["sha256"] != snapshot["bundles"][0]["sourceSha256"]:
        raise ValueError("invalid full bundle")


def check_period_snapshot(snapshot):
    _check_snapshot(snapshot)
    supports_artifacts = snapshot.get("benchmarkArtifactsVersion", 0) == 1
    for bundle in snapshot["bundles"]:
        targets = {target["id"] for target in bundle["targets"]}
        scenarios = {scenario["id"] for scenario in bundle["scenarios"]}
        identities = bundle["runInputs"]
        if identities.keys() != scenarios:
            raise ValueError("invalid scenario identities")
        for inputs in identities.values():
            if not inputs.keys() <= targets:
                raise ValueError("invalid application identities")
            for identity in inputs.values():
                hashes = identity["sha256"]
                if (identity.keys() != {"version", "sha256"} or not isinstance(identity["version"], str)
                        or not hashes
                        or not hashes.keys() <= {"targetEntry", "targetArtifacts", "scenarioFile", "positions.tsv", "workload.cfg"}
                        or ("targetArtifacts" in hashes) != supports_artifacts
                        or not all(_match(SHA256, digest) for digest in hashes.values())):
                    raise ValueError("invalid benchmark input identity")


def validate_backup(db):
    try:
        draft, job, active = _state(db)
        _draft(draft)
        components = set()
        for digest, raw in db.execute("SELECT sha256,metadata FROM client_components"):
            metadata = json.loads(raw)
            if not _match(SHA256, digest) or metadata["sha256"] != digest:
                raise ValueError("invalid component")
            components.add(digest)
        if not set(draft["components"]) <= components:
            raise ValueError("missing component")
        if active:
            _check_snapshot(active)
            canonical = db.execute("SELECT sha256 FROM client_bundles WHERE id=1").fetchone()
            if canonical is None or canonical[0] != active["fullSource"]["sha256"]:
                raise ValueError("invalid canonical bundle")
        if job:
            if (not _match(JOB_ID, job["id"]) or type(job["revision"]) is not int
                    or job["state"] not in ("building", "failed", "ready")):
                raise ValueError("invalid job")
            if job["state"] == "ready":
                _check_snapshot(job)
    except (StoreError, ValueError, TypeError, AttributeError, KeyError, IndexError) as error:
        raise StoreError("The backup contains invalid client release metadata.") from error


class ClientReleases:
    def __init__(self, server, bundle_type):
        self.server = server
        self.bundle_type = bundle_type
        self.store = server.store
        self.directory = server.bundle_directory / "releases"
        self.inbox = server.bundle_directory / "inbox"
        self.stopping = Event()
        self.build_lock = Lock()
        self.worker = None
        self.unrecorded_job = None
        self.cache = {}
        self.period_download_lock = Lock()
        self.period_download_cache = {}
        with _connection(self.store.path) as db, db:
            db.execute("BEGIN IMMEDIATE")
            _, job, _ = _state(db)
            if job and job["state"] == "building":
                job.update(state="failed", error="The server restarted during preparation. Prepare the release again.")
                db.execute("UPDATE client_releases SET job=? WHERE id=1", (json.dumps(job),))

    @property
    def panel_url(self):
        return self.server.origin + self.server.cookie_path

    def close(self):
        self.stopping.set()
        if self.worker is not None and self.worker.is_alive():
            self.worker.join()

    def _check_running(self):
        if self.stopping.is_set():
            raise StoreError("The server stopped during preparation. Prepare the release again.")

    def _blob(self, digest):
        if not _match(SHA256, digest):
            raise StoreError("Invalid client component identifier.")
        return self.directory / "components" / (digest + ".zip")

    def _output(self, generation, slug):
        if not _match(JOB_ID, generation) or not _match(SLUG, slug):
            raise StoreError("Invalid client release identifier.")
        return self.directory / "generated" / generation / ("bundle-" + slug + ".zip")

    def state(self):
        with _connection(self.store.path, readonly=True) as db:
            db.execute("BEGIN")
            draft, job, active = _state(db)
            components = [json.loads(row[0]) for row in db.execute(
                "SELECT metadata FROM client_components ORDER BY json_extract(metadata,'$.kind'),"
                "json_extract(metadata,'$.id'),json_extract(metadata,'$.version')")]
        if job:
            if job["state"] == "ready":
                if self._ready_files(job):
                    job = self._job_summary(job)
                else:
                    job = self._missing_job(job)
            elif job["state"] == "building" and job["id"] == self.unrecorded_job:
                job = {**job, "state": "failed", "error": "The server could not record the build result. Prepare the release again."}
        return {"components": components, "draft": draft, "job": job,
                "publishedRevision": active["revision"] if active else None,
                "publishedJobId": active["id"] if active else None}

    def active(self):
        with _connection(self.store.path, readonly=True) as db:
            row = db.execute("SELECT active FROM client_releases WHERE id=1").fetchone()
            return json.loads(row[0]) if row and row[0] else None

    def upload_component(self, length, receive, username, token):
        self.directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        if shutil.disk_usage(self.directory).free < length:
            raise ReleaseSpace("The server does not have enough space to receive this ZIP.")
        with tempfile.TemporaryDirectory(dir=self.directory, prefix=".component-") as temporary:
            pending = Path(temporary) / "component.zip"
            digest = receive(pending)
            return self._install_component(pending, digest, length, username, token)

    def import_component(self, name, username, token):
        if (not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.zip", name, re.I)
                or PurePath(name).name != name or not _valid_component(name)):
            raise StoreError("Provide a ZIP filename from the server release inbox.")
        source = self.inbox / name
        try:
            before = source.lstat()
            if not stat.S_ISREG(before.st_mode) or source.resolve().parent != self.inbox.resolve():
                raise StoreError("Choose a regular ZIP file in the server release inbox.")
        except FileNotFoundError as error:
            raise StoreError("The ZIP was not found in the server release inbox.") from error
        if not 0 < before.st_size <= DISK_BUNDLE_LIMIT:
            raise StoreError("The component exceeds the server import size limit.")

        def copy(pending):
            digest = sha256()
            remaining = before.st_size
            with source.open("rb") as incoming, pending.open("xb") as output:
                while remaining:
                    chunk = incoming.read(min(remaining, 1024**2))
                    if not chunk:
                        raise StoreError("The inbox ZIP changed during import.")
                    digest.update(chunk)
                    output.write(chunk)
                    remaining -= len(chunk)
                output.flush()
                os.fsync(output.fileno())
            after = source.lstat()
            if (before.st_ino, before.st_size, before.st_mtime_ns) != (after.st_ino, after.st_size, after.st_mtime_ns):
                raise StoreError("The inbox ZIP changed during import.")
            return digest.hexdigest()

        return self.upload_component(before.st_size, copy, username, token)

    def _install_component(self, pending, digest, length, username, token):
        metadata = {**inspect_component(pending), "sha256": digest, "bytes": length}
        target = self._blob(digest)
        correct = False
        if target.is_file() and target.stat().st_size == length:
            with target.open("rb") as stream:
                correct = self._digest(stream) == digest
        with _connection(self.store.path) as db, db:
            db.execute("BEGIN IMMEDIATE")
            self.store._require_admin(db, token, username)
            target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            existing = db.execute("SELECT metadata FROM client_components WHERE sha256=?", (digest,)).fetchone()
            if correct:
                if existing:
                    return json.loads(existing[0])
            else:
                os.replace(pending, target)
                self._sync_directory(target.parent)
            db.execute("INSERT OR REPLACE INTO client_components VALUES(?,?)", (digest, json.dumps(metadata)))
        return metadata

    def save(self, payload, username, token):
        draft = _draft(payload)
        with _connection(self.store.path) as db, db:
            db.execute("BEGIN IMMEDIATE")
            self.store._require_admin(db, token, username)
            current, _, _ = _state(db)
            if draft["revision"] != current["revision"]:
                raise ReleaseConflict("The draft changed. Reload Client releases and try again.")
            digests = {row[0] for row in db.execute("SELECT sha256 FROM client_components")}
            if not set(draft["components"]) <= digests:
                raise StoreError("One or more selected components have not been uploaded.")
            if draft != current:
                draft = {**draft, "revision": draft["revision"] + 1}
                db.execute("""INSERT INTO client_releases(id,draft) VALUES(1,?)
                              ON CONFLICT(id) DO UPDATE SET draft=excluded.draft""", (json.dumps(draft),))
        return self.state()

    def start(self, revision, username, token):
        with self.build_lock:
            return self._start(revision, username, token)

    def _start(self, revision, username, token):
        with _connection(self.store.path) as db, db:
            db.execute("BEGIN IMMEDIATE")
            self.store._require_admin(db, token, username)
            draft, previous, active = _state(db)
            if type(revision) is not int or revision != draft["revision"]:
                raise ReleaseConflict("The draft changed. Reload Client releases and try again.")
            if not draft["components"]:
                raise StoreError("Select at least one client base and one target application.")
            if previous and previous["state"] == "building" and self.worker is not None and self.worker.is_alive():
                raise ReleaseConflict("A release is already being prepared.")
            if (previous and previous["state"] == "ready" and previous["revision"] == revision
                    and self._ready_files(previous)):
                return {"job": self._job_summary(previous)}
            job = {"id": uuid4().hex, "state": "building", "revision": revision}
            db.execute("UPDATE client_releases SET job=? WHERE id=1", (json.dumps(job),))
        discarded = previous if previous and (not active or previous["id"] != active["id"]) else None
        self.worker = Thread(target=self._build, args=(job, draft, discarded), name="client-release-build", daemon=True)
        self.unrecorded_job = None
        self.worker.start()
        return {"job": job}

    @staticmethod
    def _job_summary(job):
        return {"id": job["id"], "state": job["state"], "revision": job["revision"],
                "bundles": [_public(entry) for entry in job["bundles"]]}

    def _ready_files(self, job):
        def matches(path, size):
            try:
                return path.is_file() and path.stat().st_size == size
            except OSError:
                return False

        full = job["fullSource"]
        return matches(managed_archive(self.server.bundle_directory, full["sha256"]), full["bytes"]) and all(
            matches(self._output(job["id"], entry["id"]), entry["bytes"]) for entry in job["bundles"]
        )

    def _build(self, job, draft, discarded):
        generation = self._output(job["id"], "full").parent
        try:
            if discarded:
                self._clean_generation(discarded["id"])
            generation.mkdir(parents=True, exist_ok=False, mode=0o700)
            paths = []
            for digest in draft["components"]:
                path = self._blob(digest)
                try:
                    with path.open("rb") as stream:
                        actual = self._digest(stream)
                except FileNotFoundError as error:
                    raise StoreError(f"Component {digest[:12]} is missing. Upload its original ZIP again.") from error
                if actual != digest:
                    raise StoreError(f"Component {digest[:12]} failed its SHA-256 check. Upload its original ZIP again.")
                paths.append(path)
            with tempfile.TemporaryDirectory(dir=generation, prefix=".building-") as temporary:
                entries = self._prepare_entries(paths, draft["recipes"], generation, Path(temporary))
                self._validate_catalog(entries["catalog"][2])
                full = entries["fullSource"]
                final_source = managed_archive(self.server.bundle_directory, full["sha256"])
                with entries["sourcePath"].open("r+b") as stream:
                    os.fsync(stream.fileno())
                if final_source.exists():
                    try:
                        self.bundle_type(final_source, full["version"], published=full, check=self._check_running)
                    except (OSError, StoreError):
                        os.replace(entries["sourcePath"], final_source)
                else:
                    os.replace(entries["sourcePath"], final_source)
            self._sync_directory(self.server.bundle_directory)
            self._sync_directory(generation)
            self._sync_directory(generation.parent)
            result = {**job, "state": "ready", "fullSource": full, "panelUrl": self.panel_url,
                      "bundles": entries["bundles"], "benchmarkPeriodVersion": entries["benchmarkPeriodVersion"],
                      "benchmarkArtifactsVersion": entries["benchmarkArtifactsVersion"],
                      "benchmarkInputsVersion": 1,
                      "preparedUtc": datetime.now(UTC).isoformat()}
        except (InvalidBundle, StoreError, OSError, sqlite3.Error) as error:
            self._clean_generation(job["id"])
            if isinstance(error, OSError) and (error.errno == 28 or getattr(error, "winerror", None) == 112):
                message = "The server does not have enough disk space to prepare these packages."
            elif isinstance(error, (InvalidBundle, StoreError)):
                message = str(error)
            else:
                LOG.exception("Could not prepare the client release.")
                message = "The server could not prepare these packages. Check the release store and try again."
            result = {**job, "state": "failed", "error": message}
        except Exception:
            LOG.exception("Unexpected client release preparation error.")
            self._clean_generation(job["id"])
            result = {**job, "state": "failed", "error": "The server could not prepare these packages."}
        for attempt in range(3):
            try:
                with _connection(self.store.path) as db, db:
                    db.execute("UPDATE client_releases SET job=? WHERE id=1 AND json_extract(job,'$.id')=?",
                               (json.dumps(result), job["id"]))
                return
            except sqlite3.Error:
                if attempt == 2:
                    self.unrecorded_job = job["id"]
                    LOG.exception("Could not record client release preparation result.")

    def _clean_generation(self, generation):
        with _connection(self.store.path, readonly=True) as db:
            if db.execute("SELECT 1 FROM sprint_releases WHERE json_extract(snapshot,'$.id')=?",
                          (generation,)).fetchone():
                return
        directory = self._output(generation, "full").parent
        if directory.exists() and directory.resolve().parent == directory.parent.resolve() and not directory.is_symlink():
            try:
                shutil.rmtree(directory)
            except OSError:
                LOG.warning("Could not remove an unused release preparation directory.", exc_info=True)

    def _digest(self, stream):
        digest = sha256()
        while chunk := stream.read(1024**2):
            self._check_running()
            digest.update(chunk)
        return digest.hexdigest()

    @staticmethod
    def _sync_directory(directory):
        if os.name != "nt":
            descriptor = os.open(directory, os.O_RDONLY)
            try:
                os.fsync(descriptor)
            finally:
                os.close(descriptor)

    def _prepare_entries(self, paths, recipes, generation, temporary):
        outputs = build_bundles(paths, recipes, temporary, panel_url=self.panel_url, check=self._check_running)
        all_entries = []
        period_version, artifact_version = benchmark_package_versions(outputs["full"]["path"])
        for slug, info in outputs.items():
            source = Path(info["path"])
            download = self._output(generation.name, slug)
            name, version = info["archiveName"], info["version"]
            filename = name if slug == "full" else name.removesuffix(".zip") + "-" + slug + ".zip"
            personalize_archive(source, download, self.panel_url, self.server.client_helper,
                                validated=True, check=self._check_running, source_digest=info["sha256"],
                                bundle_id=None if slug == "full" else slug)
            with download.open("r+b") as stream:
                os.fsync(stream.fileno())
            bundle = self.bundle_type(download, version, name=filename, check=self._check_running)
            url = ("download" if slug == "full" else f"download/{slug}") + "?sha256=" + bundle.sha256
            all_entries.append({**bundle.info, "id": slug, "filename": filename, "url": url,
                                "name": "Full package" if slug == "full" else info["name"],
                                "targets": info["targets"], "scenarios": [
                                    {key: scenario[key] for key in ("id", "version", "name", "applicationId", "viewport")
                                     if key in scenario} for scenario in info["scenarios"]
                                ],
                                "sourceSha256": info["sha256"]})
            if period_version:
                all_entries[-1]["runInputs"] = benchmark_inputs(download, self._check_running)
            if slug != "full":
                source.unlink(missing_ok=True)
        full = outputs["full"]
        name, version, _ = full["catalog"]
        return {"bundles": all_entries, "fullSource": {"sha256": full["sha256"], "bytes": full["bytes"],
                                                       "version": version, "name": name},
                "sourcePath": Path(full["path"]), "catalog": full["catalog"],
                "benchmarkPeriodVersion": period_version, "benchmarkArtifactsVersion": artifact_version}

    def _validate_catalog(self, scenarios):
        from .scenarios import store_bundle_scenarios

        with _connection(self.store.path) as db:
            db.execute("SAVEPOINT release_catalog_check")
            try:
                store_bundle_scenarios(db, scenarios, fallback_scenarios=self.server.current_configured_catalog())
            finally:
                db.execute("ROLLBACK TO release_catalog_check")
                db.execute("RELEASE release_catalog_check")

    @staticmethod
    def _missing_job(job):
        return {"id": job["id"], "revision": job["revision"], "state": "failed",
                "error": "A prepared ZIP is unavailable. Prepare the release again."}

    def _fail_prepared_job(self, job):
        failed = self._missing_job(job)
        with _connection(self.store.path) as db, db:
            db.execute("UPDATE client_releases SET job=? WHERE id=1 AND json_extract(job,'$.id')=?",
                       (json.dumps(failed), job["id"]))
        raise StoreError(failed["error"])

    def publish(self, revision, job_id, username, token):
        with _connection(self.store.path, readonly=True) as db:
            draft, job, active = _state(db)
        if (not job or job["state"] != "ready" or not _match(JOB_ID, job_id) or job["id"] != job_id
                or type(revision) is not int or revision != job["revision"] or revision != draft["revision"]):
            raise ReleaseConflict("Prepare the current draft before publishing.")
        if not self._ready_files(job):
            self._fail_prepared_job(job)
        source_info = job["fullSource"]
        try:
            source = self.bundle_type(managed_archive(self.server.bundle_directory, source_info["sha256"]),
                                      source_info["version"], published=source_info)
        except (OSError, StoreError):
            self._fail_prepared_job(job)
        with self.server.bundle_lock:
            if not all(self.find_download(job, entry) for entry in job["bundles"]):
                self._fail_prepared_job(job)
        if active and active["id"] == job_id:
            return self.state()
        _, _, scenarios = inspect_archive(source.path, disk=True)
        targets = read_targets(source.path)
        with self.server.bundle_lock:
            download = self.find_download(job, job["bundles"][0])
            if download is None:
                self._fail_prepared_job(job)
            self.server.publish_bundle(source, download, None, scenarios, targets, username, token, release=job)
        return self.state()

    def find_download(self, snapshot, entry):
        key = snapshot["id"], entry["id"], self.panel_url
        cached = self.cache.get(key)
        if cached and cached.available() and (cached.original is None or cached.original.available()):
            return cached
        path = self._output(snapshot["id"], entry["id"])
        try:
            info = {**entry, "name": entry["filename"]}
            source = self.bundle_type(path, entry["version"], published=info)
            download = source
            if snapshot["panelUrl"] != self.panel_url:
                with tempfile.TemporaryDirectory(dir=path.parent, prefix=".readdress-") as temporary:
                    revised = Path(temporary) / "archive.zip"
                    if personalize_archive(path, revised, self.panel_url, self.server.client_helper, validated=True,
                                           source_digest=entry["sourceSha256"],
                                           bundle_id=None if entry["id"] == "full" else entry["id"]):
                        destination = path.with_name(path.stem + "-addressed.zip")
                        os.replace(revised, destination)
                        download = self.bundle_type(destination, entry["version"], name=entry["filename"])
            download.original = source if download is not source else None
            download.source_sha256 = entry["sourceSha256"]
            if entry["id"] != "full":
                download.info["url"] = f"download/{entry['id']}?sha256={download.sha256}"
            self.cache[key] = download
            while len(self.cache) > 50:
                del self.cache[next(iter(self.cache))]
            return download
        except (InvalidBundle, OSError, StoreError):
            LOG.warning("Published client package %s is unavailable.", entry["id"], exc_info=True)
            return None

    def public(self, *, with_id=False):
        with self.server.bundle_lock:
            snapshot = self.active()
            if not snapshot:
                return {"revision": None, "bundles": []}
            rows = []
            for entry in snapshot["bundles"]:
                bundle = self.find_download(snapshot, entry)
                if bundle:
                    rows.append({**_public(entry), **bundle.info, "name": entry["name"]})
            result = {"revision": snapshot["revision"], "bundles": rows}
            if with_id:
                result.update(id=snapshot["id"], benchmarkPeriodVersion=self._period_version(snapshot),
                              packagesAvailable=len(rows) == len(snapshot["bundles"]))
            return result

    def _period_version(self, snapshot):
        if "benchmarkPeriodVersion" in snapshot:
            return snapshot["benchmarkPeriodVersion"]
        try:
            return benchmark_period_version(self._output(snapshot["id"], "full"))
        except (InvalidBundle, OSError, ValueError):
            return 0

    def prepare_sprint_release(self, release_id):
        snapshot = self.active()
        if not snapshot or snapshot["id"] != release_id:
            return None
        if self._period_version(snapshot) != 1:
            raise SprintReleaseError(
                "sprint_release_incompatible", "Publish a client release that supports benchmark periods.",
            )
        entries = []
        for entry in snapshot["bundles"]:
            path = self._output(release_id, entry["id"])
            try:
                self.bundle_type(path, entry["version"], published=entry, check=self._check_running)
                inputs = entry.get("runInputs")
                if inputs is None or snapshot.get("benchmarkInputsVersion") != 1:
                    inputs = benchmark_inputs(path, self._check_running)
            except (InvalidBundle, OSError, StoreError) as error:
                raise SprintReleaseError(
                    "sprint_release_unavailable", "The release ZIP or its benchmark inputs are unavailable."
                ) from error
            entries.append({**entry, "runInputs": inputs})
        pinned = {**snapshot, "bundles": entries, "benchmarkPeriodVersion": 1, "benchmarkInputsVersion": 1}
        check_period_snapshot(pinned)
        return pinned

    def periods(self):
        return [
            {**period, "releaseId": snapshot["id"], "bundles": [
                {"id": entry["id"], "name": entry["name"], "version": entry["version"],
                 "targets": entry["targets"], "scenarios": entry["scenarios"],
                 "url": f"download/period/{period['id']}/{entry['id']}"}
                for entry in snapshot["bundles"]
            ]}
            for period, snapshot in self.store.sprint_packages()
        ]

    def period_bundle(self, sprint_id, slug):
        selected = self.store.sprint_packages(sprint_id)
        if not selected:
            return None
        _, snapshot = selected[0]
        entry = next((entry for entry in snapshot["bundles"] if entry["id"] == slug), None)
        if entry is None:
            return None
        identity = (sprint_id, snapshot["id"], slug, self.panel_url)
        with self.period_download_lock:
            cached = self.period_download_cache.get(identity)
            if cached and cached.available():
                return cached
            original = self._output(snapshot["id"], slug)
            try:
                # Validate the frozen source before adding the per-period metadata.
                source = self.bundle_type(original, entry["version"], published=entry, check=self._check_running)
                generation = self.directory / "periods" / sprint_id
                generation.mkdir(parents=True, exist_ok=True)
                address = sha256(self.panel_url.encode()).hexdigest()[:16]
                destination = generation / f"{snapshot['id']}-{slug}-{address}.zip"
                context = {"sprintId": sprint_id, "releaseId": snapshot["id"],
                           "bundleId": slug, "sourceSha256": entry["sourceSha256"]}
                if not destination.exists():
                    if shutil.disk_usage(generation).free < entry["bytes"] + 65536:
                        raise ReleaseSpace("The server does not have enough space to prepare this benchmark period ZIP.")
                    with tempfile.TemporaryDirectory(dir=generation, prefix=".period-") as temporary:
                        output = Path(temporary) / "archive.zip"
                        personalize_archive(source.path, output, self.panel_url, self.server.client_helper, validated=True,
                                            check=self._check_running, benchmark_period=context)
                        with output.open("r+b") as stream:
                            os.fsync(stream.fileno())
                        os.replace(output, destination)
                    self._sync_directory(generation)
                bundle = self.bundle_type(destination, entry["version"], name=entry["filename"], check=self._check_running)
            except ReleaseSpace:
                raise
            except (InvalidBundle, OSError, StoreError):
                LOG.warning("Benchmark period package %s/%s is unavailable.", sprint_id, slug, exc_info=True)
                return None
            self.period_download_cache[identity] = bundle
            while len(self.period_download_cache) > 50:
                del self.period_download_cache[next(iter(self.period_download_cache))]
            return bundle

    def bundle(self, slug):
        with self.server.bundle_lock:
            snapshot = self.active()
            if snapshot:
                for entry in snapshot["bundles"]:
                    if entry["id"] == slug:
                        return self.find_download(snapshot, entry)
            return None
