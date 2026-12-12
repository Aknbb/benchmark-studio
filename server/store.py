"""SQLite persistence and access policy for the Benchmark Studio API."""

from contextlib import closing, contextmanager
from datetime import UTC, date, datetime, timedelta
from hashlib import pbkdf2_hmac, sha256
import hmac
import json
from math import ceil
import os
from pathlib import Path
import re
import secrets
import sqlite3
from tempfile import mkstemp
from uuid import UUID, uuid4

from .public import computer_snapshot, effective_fps, repetition_context, repetition_groups, repetition_statistics, summarize
from .result import APPLICATION_ID, SuiteArchiveRequired, ValidatedSuite, ZIP_LIMIT, read_package, read_upload, strict_json

SCHEMA_VERSION = 20
METRICS_APPLICATION_ID = 0x42534D45
METRICS_VERSION = 7
LEGACY_METRICS_TABLE = """
CREATE TABLE benchmark_runs (
    id TEXT NOT NULL PRIMARY KEY,
    content_hash TEXT NOT NULL,
    visible INTEGER NOT NULL CHECK(visible IN (0, 1)),
    image_published INTEGER NOT NULL CHECK(image_published IN (0, 1) AND image_published <= visible),
    package BLOB NOT NULL
) WITHOUT ROWID
""".strip()
METRICS_SPRINTS = """
CREATE TABLE benchmark_sprints (
    id TEXT NOT NULL PRIMARY KEY,
    name TEXT NOT NULL,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL
) WITHOUT ROWID
""".strip()
METRICS_SPRINT_RELEASES = """
CREATE TABLE benchmark_sprint_releases (
    sprint_id TEXT PRIMARY KEY REFERENCES benchmark_sprints(id),
    snapshot TEXT NOT NULL,
    grace_days INTEGER NOT NULL CHECK(grace_days BETWEEN 0 AND 90)
) WITHOUT ROWID
""".strip()
METRICS_POLICY = """
CREATE TABLE benchmark_upload_policy (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    enabled INTEGER NOT NULL CHECK(enabled IN (0, 1))
)
""".strip()
METRICS_SECURITY = """
CREATE TABLE benchmark_security_policy (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    public_hardware INTEGER NOT NULL CHECK(public_hardware IN (0, 1))
)
""".strip()
METRICS_MACHINE_PUBLICATION = """
CREATE TABLE benchmark_machine_publication_policy (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    enabled INTEGER NOT NULL CHECK(enabled IN (0, 1))
)
""".strip()
METRICS_SCENARIOS = """
CREATE TABLE benchmark_scenario_references (
    scenario_id TEXT NOT NULL,
    version TEXT NOT NULL,
    metadata TEXT,
    image BLOB,
    PRIMARY KEY(scenario_id,version)
) WITHOUT ROWID
""".strip()
METRICS_BUNDLE_SCENARIOS = """
CREATE TABLE benchmark_bundle_scenarios (
    scenario_id TEXT NOT NULL,
    version TEXT NOT NULL,
    metadata TEXT NOT NULL,
    image BLOB,
    definition_hash TEXT NOT NULL,
    PRIMARY KEY(scenario_id,version)
) WITHOUT ROWID
""".strip()
METRICS_TARGETS = """
CREATE TABLE benchmark_targets (
    target_id TEXT NOT NULL,
    version TEXT NOT NULL,
    metadata TEXT NOT NULL,
    PRIMARY KEY(target_id,version)
) WITHOUT ROWID
""".strip()
METRICS_TABLE = LEGACY_METRICS_TABLE.replace(
    "    package BLOB NOT NULL",
    "    package BLOB NOT NULL,\n    sprint_id TEXT REFERENCES benchmark_sprints(id)",
)
SESSION_SECONDS = 8 * 60 * 60
PAIRING_SECONDS = 10 * 60
MACHINE_ENROLLMENT_LIMIT = 8
MACHINE_ENROLLMENT_SECONDS = 60 * 60
MACHINE_TOKEN_PATTERN = re.compile(r"mbm_[A-Za-z0-9_-]{43}")
MACHINE_INSTALLATION_PATTERN = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
MACHINE_INSTALLATION_INDEX = "CREATE UNIQUE INDEX IF NOT EXISTS machines_installation_id ON machines(installation_id)"
MACHINE_ENROLLMENT_AUDIT_INDEX = """
CREATE INDEX IF NOT EXISTS audit_machine_enrollment ON audit(actor,at) WHERE action='enroll_machine'
""".strip()
MACHINE_PAIRINGS_SCHEMA = """
CREATE TABLE IF NOT EXISTS machine_pairings (
    secret BLOB PRIMARY KEY,
    name TEXT NOT NULL COLLATE NOCASE UNIQUE,
    machine_id TEXT REFERENCES machines(id),
    issuer TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
    expires INTEGER NOT NULL
)
""".strip()
PASSWORD_ROUNDS = 600_000
PASSWORD_LIMIT = 512
USERNAME_PATTERN = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}")
SECURITY_EVENT_LIMIT = 10_000
SECURITY_EVENT_PAGE = 50
SECURITY_ACTIONS = ("login", "manual_upload", "machine_upload", "client_bundle")
UPLOAD_COOLDOWN_DEFAULT = 4 * 60 * 60
UPLOAD_COOLDOWN_MAX = 365 * 24 * 60 * 60
SPRINTS_SCHEMA = """
CREATE TABLE IF NOT EXISTS sprints (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    CHECK(start_date <= end_date)
)
""".strip()
SPRINT_RELEASES_SCHEMA = """
CREATE TABLE IF NOT EXISTS sprint_releases (
    sprint_id TEXT PRIMARY KEY REFERENCES sprints(id),
    snapshot TEXT NOT NULL,
    grace_days INTEGER NOT NULL CHECK(grace_days BETWEEN 0 AND 90)
)
""".strip()
UPLOAD_POLICY_SCHEMA = """
CREATE TABLE IF NOT EXISTS upload_policy (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    enabled INTEGER NOT NULL CHECK(enabled IN (0, 1))
)
""".strip()
UPLOAD_COOLDOWN_SCHEMA = f"""
CREATE TABLE IF NOT EXISTS upload_cooldown (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    default_seconds INTEGER NOT NULL CHECK(default_seconds BETWEEN 0 AND {UPLOAD_COOLDOWN_MAX})
)
""".strip()
UPLOAD_SENDERS_SCHEMA = f"""
CREATE TABLE IF NOT EXISTS upload_senders (
    actor TEXT PRIMARY KEY,
    cooldown_seconds INTEGER CHECK(cooldown_seconds BETWEEN 0 AND {UPLOAD_COOLDOWN_MAX}),
    last_accepted TEXT,
    timer_started TEXT
) WITHOUT ROWID
""".strip()
UPLOAD_COOLDOWN_SCOPES_SCHEMA = """
CREATE TABLE IF NOT EXISTS upload_cooldown_scopes (
    actor TEXT NOT NULL REFERENCES upload_senders(actor),
    sprint_key TEXT NOT NULL,
    application_key TEXT NOT NULL,
    timer_started TEXT NOT NULL,
    PRIMARY KEY(actor,sprint_key,application_key)
) WITHOUT ROWID
""".strip()
AUDIT_UPLOADS_INDEX = """
CREATE INDEX IF NOT EXISTS audit_uploads_by_sender ON audit(actor,at,id) WHERE action='upload'
""".strip()
UPLOAD_SUITES_SCHEMA = """
CREATE TABLE IF NOT EXISTS upload_suites (
    actor TEXT NOT NULL REFERENCES upload_senders(actor),
    suite_id TEXT NOT NULL,
    slot INTEGER NOT NULL,
    slots INTEGER NOT NULL CHECK(slots BETWEEN 1 AND 4096 AND slot BETWEEN 1 AND slots),
    PRIMARY KEY(actor,suite_id,slot)
) WITHOUT ROWID
""".strip()
SUITE_RECEIPTS_SCHEMA = """
CREATE TABLE IF NOT EXISTS suite_receipts (
    id TEXT PRIMARY KEY,
    content_hash TEXT NOT NULL,
    sprint_id TEXT REFERENCES sprints(id)
) WITHOUT ROWID
""".strip()
UPLOAD_COOLDOWN_INITIAL = f"INSERT OR IGNORE INTO upload_cooldown(id,default_seconds) VALUES(1,{UPLOAD_COOLDOWN_DEFAULT})"
SECURITY_POLICY_SCHEMA = METRICS_SECURITY.replace(
    "CREATE TABLE benchmark_security_policy", "CREATE TABLE IF NOT EXISTS security_policy",
)
MACHINE_PUBLICATION_POLICY_SCHEMA = METRICS_MACHINE_PUBLICATION.replace(
    "CREATE TABLE benchmark_machine_publication_policy", "CREATE TABLE IF NOT EXISTS machine_publication_policy",
)
SECURITY_EVENTS_SCHEMA = """
CREATE TABLE IF NOT EXISTS security_events (
    id INTEGER PRIMARY KEY,
    at TEXT NOT NULL,
    action TEXT NOT NULL CHECK(action IN ('login','manual_upload','machine_upload','client_bundle')),
    actor TEXT,
    ip TEXT,
    code TEXT NOT NULL,
    status INTEGER NOT NULL
)
""".strip()
SCENARIOS_SCHEMA = """
CREATE TABLE IF NOT EXISTS scenario_references (
    scenario_id TEXT NOT NULL,
    version TEXT NOT NULL,
    metadata TEXT,
    image BLOB,
    PRIMARY KEY(scenario_id,version)
)
""".strip()
BUNDLE_SCENARIOS_SCHEMA = """
CREATE TABLE IF NOT EXISTS bundle_scenarios (
    scenario_id TEXT NOT NULL,
    version TEXT NOT NULL,
    metadata TEXT NOT NULL,
    image BLOB,
    definition_hash TEXT NOT NULL,
    current_bundle INTEGER NOT NULL DEFAULT 0 CHECK(current_bundle IN (0,1)),
    PRIMARY KEY(scenario_id,version)
) WITHOUT ROWID
""".strip()
CLIENT_BUNDLES_SCHEMA = """
CREATE TABLE IF NOT EXISTS client_bundles (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    sha256 TEXT NOT NULL,
    version TEXT NOT NULL,
    name TEXT NOT NULL,
    bytes INTEGER NOT NULL CHECK(bytes > 0)
)
""".strip()
CLIENT_COMPONENTS_SCHEMA = """CREATE TABLE IF NOT EXISTS client_components (
    sha256 TEXT PRIMARY KEY, metadata TEXT NOT NULL
) WITHOUT ROWID"""
CLIENT_RELEASES_SCHEMA = """CREATE TABLE IF NOT EXISTS client_releases (
    id INTEGER PRIMARY KEY CHECK(id = 1), draft TEXT NOT NULL, job TEXT, active TEXT
)"""
RUN_COMPUTER_COLUMNS = (
    "computer_name TEXT",
    "computer_key TEXT",
    "hardware_priority INTEGER NOT NULL DEFAULT 0",
    "hardware_snapshot TEXT",
)
BUNDLE_TARGETS_SCHEMA = METRICS_TARGETS.replace("CREATE TABLE benchmark_targets", "CREATE TABLE IF NOT EXISTS bundle_targets").replace(
    "metadata TEXT NOT NULL,", "metadata TEXT NOT NULL,\n    current_bundle INTEGER NOT NULL DEFAULT 0 CHECK(current_bundle IN (0,1)),"
)
BUNDLE_DROPS_SCHEMA = """CREATE TABLE IF NOT EXISTS bundle_drops (
    path_key TEXT PRIMARY KEY, stamp TEXT NOT NULL, sha256 TEXT NOT NULL
) WITHOUT ROWID"""
CATALOG_ARCHIVES_SCHEMA = """CREATE TABLE IF NOT EXISTS catalog_archives (
    kind TEXT NOT NULL CHECK(kind IN ('target','scenario')),
    entry_id TEXT NOT NULL,
    version TEXT NOT NULL,
    name TEXT NOT NULL,
    PRIMARY KEY(kind,entry_id,version)
) WITHOUT ROWID"""
RUN_TARGETS_SCHEMA = """CREATE TABLE IF NOT EXISTS run_targets (
    run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
    target_id TEXT NOT NULL, version TEXT NOT NULL, kind TEXT NOT NULL,
    scenario TEXT NOT NULL, scenario_version TEXT NOT NULL
) WITHOUT ROWID"""
TARGET_USAGE_INDEX = """CREATE INDEX IF NOT EXISTS runs_target_usage ON run_targets(
    target_id,version,scenario,scenario_version
)"""
RUN_COMPUTER_INDEXES = (
    """CREATE INDEX IF NOT EXISTS runs_public_computer_date ON runs(computer_key,recorded_utc DESC,id)
       WHERE visible=1 AND computer_key IS NOT NULL""",
    """CREATE INDEX IF NOT EXISTS runs_public_computer_hardware ON runs(computer_key,hardware_priority DESC,recorded_utc DESC,id)
       WHERE visible=1 AND computer_key IS NOT NULL""",
)
RUN_APPLICATION_INDEXES = (
    "CREATE INDEX IF NOT EXISTS runs_application_date ON runs(application_id,recorded_utc DESC,id)",
    "CREATE INDEX IF NOT EXISTS runs_public_application_date ON runs(application_id,recorded_utc DESC,id) WHERE visible=1",
)
PUBLIC_SUITE_INDEX = """CREATE INDEX IF NOT EXISTS runs_public_suite
    ON runs(json_extract(result,'$.benchmarkSuite.id')) WHERE visible=1"""
SCHEMA = f"""
{SPRINTS_SCHEMA};
{SPRINT_RELEASES_SCHEMA};
{UPLOAD_POLICY_SCHEMA};
{UPLOAD_COOLDOWN_SCHEMA};
{UPLOAD_SENDERS_SCHEMA};
{UPLOAD_COOLDOWN_SCOPES_SCHEMA};
{UPLOAD_SUITES_SCHEMA};
{SUITE_RECEIPTS_SCHEMA};
{UPLOAD_COOLDOWN_INITIAL};
{SECURITY_POLICY_SCHEMA};
{MACHINE_PUBLICATION_POLICY_SCHEMA};
{SECURITY_EVENTS_SCHEMA};
{SCENARIOS_SCHEMA};
{BUNDLE_SCENARIOS_SCHEMA};
{CLIENT_BUNDLES_SCHEMA};
{CLIENT_COMPONENTS_SCHEMA};
{CLIENT_RELEASES_SCHEMA};
{BUNDLE_TARGETS_SCHEMA};
{BUNDLE_DROPS_SCHEMA};
{CATALOG_ARCHIVES_SCHEMA};
INSERT OR IGNORE INTO upload_policy(id,enabled) VALUES(1,1);
CREATE TABLE IF NOT EXISTS users (
    username TEXT PRIMARY KEY,
    role TEXT NOT NULL CHECK(role IN ('uploader','admin')),
    salt BLOB NOT NULL,
    secret BLOB NOT NULL,
    password_change_required INTEGER NOT NULL DEFAULT 0 CHECK(password_change_required IN (0, 1))
);
CREATE TABLE IF NOT EXISTS sessions (
    secret BLOB PRIMARY KEY,
    username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
    csrf TEXT NOT NULL,
    expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_expires ON sessions(expires);
CREATE TABLE IF NOT EXISTS machines (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    secret BLOB NOT NULL UNIQUE,
    revoked INTEGER NOT NULL DEFAULT 0 CHECK(revoked IN (0,1)),
    installation_id TEXT
);
{MACHINE_INSTALLATION_INDEX};
{MACHINE_PAIRINGS_SCHEMA};
CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY,
    content_hash TEXT NOT NULL,
    recorded_utc TEXT NOT NULL,
    visible INTEGER NOT NULL DEFAULT 0 CHECK(visible IN (0,1)),
    image_published INTEGER NOT NULL DEFAULT 0 CHECK(image_published IN (0,1)),
    summary TEXT NOT NULL,
    result TEXT NOT NULL,
    package BLOB NOT NULL,
    image BLOB,
    sprint_id TEXT REFERENCES sprints(id),
    application_id TEXT,
    {', '.join(RUN_COMPUTER_COLUMNS)}
);
CREATE INDEX IF NOT EXISTS runs_date ON runs(recorded_utc DESC,id);
CREATE INDEX IF NOT EXISTS runs_public_date ON runs(visible,recorded_utc DESC,id);
{RUN_TARGETS_SCHEMA};
{TARGET_USAGE_INDEX};
{';'.join(RUN_COMPUTER_INDEXES)};
{';'.join(RUN_APPLICATION_INDEXES)};
{PUBLIC_SUITE_INDEX};
CREATE TABLE IF NOT EXISTS audit (
    id INTEGER PRIMARY KEY,
    at TEXT NOT NULL,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    run_id TEXT,
    detail TEXT
);
{MACHINE_ENROLLMENT_AUDIT_INDEX};
{AUDIT_UPLOADS_INDEX};
"""
INSERT_RUN = """
    INSERT INTO runs(id,content_hash,recorded_utc,visible,image_published,summary,result,package,image,sprint_id,
                     application_id,computer_name,computer_key,hardware_priority,hardware_snapshot)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
"""


def application_filter(context):
    if context is None:
        return "", ()
    if context == "shared":
        return "AND application_id IS NULL", ()
    return "AND application_id=?", (context.removeprefix("app:"),)


def valid_catalog_key(kind, entry_id, version):
    return kind in ("target", "scenario") and all(
        isinstance(part, str) and APPLICATION_ID.fullmatch(part) for part in (entry_id, version)
    )


def archived_catalog_keys(db, kind):
    return {(row[0], row[1]) for row in db.execute(
        "SELECT entry_id,version FROM catalog_archives WHERE kind=?", (kind,),
    )}


def active_period_catalog(db):
    """Public manifest metadata from the full package pinned for today's UTC date."""
    today = datetime.now(UTC).date().isoformat()
    row = db.execute(
        """SELECT json_extract(snapshot,'$.bundles[0].targets'),json_extract(snapshot,'$.bundles[0].scenarios')
           FROM sprints JOIN sprint_releases ON sprint_releases.sprint_id=sprints.id
           WHERE start_date<=? AND end_date>=?""",
        (today, today),
    ).fetchone()
    return (json.loads(row[0]), json.loads(row[1])) if row else ([], [])


def _admin_catalog(db, configured_targets, configured_scenarios):
    from .scenarios import _catalog_entries
    from .targets import _entries

    scenarios, current_scenarios = _catalog_entries(db, configured_scenarios)
    shipped = {
        **{("target", *key): item["name"] for key, item in _entries(db, configured_targets).items() if item["current"]},
        **{("scenario", *key): scenarios[key][0]["name"] for key in current_scenarios},
    }
    archives = {(row[0], row[1], row[2]): row[3] for row in db.execute(
        "SELECT kind,entry_id,version,name FROM catalog_archives",
    )}
    return {
        (kind, entry_id, version): {
            "kind": kind, "id": entry_id, "version": version, "name": name,
            "archived": (kind, entry_id, version) in archives, "shipped": (kind, entry_id, version) in shipped,
        }
        for (kind, entry_id, version), name in (archives | shipped).items()
    }


def _catalog_response(entries):
    return {"entries": sorted(entries.values(), key=lambda item: (item["kind"], item["id"], item["version"]))}


class StoreError(ValueError):
    pass


class Conflict(StoreError):
    pass


class SuiteConflict(Conflict):
    pass


class AccessChanged(StoreError):
    pass


class MachineEnrollmentConflict(StoreError):
    pass


class MachineEnrollmentLimited(StoreError):
    def __init__(self, retry_after):
        super().__init__("Too many new workstations enrolled from this address. Try again later.")
        self.retry_after = retry_after


class UploadUnavailable(StoreError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


class SprintReleaseError(StoreError):
    def __init__(self, code, message, status=409):
        super().__init__(message)
        self.code = code
        self.status = status


class UploadCooldown(StoreError):
    def __init__(self, next_allowed, now):
        super().__init__("The upload cooldown is active. Your result stays on this device.")
        self.next_allowed_utc = next_allowed.isoformat()
        self.retry_after_seconds = ceil((next_allowed - now).total_seconds())


class InvalidCurrentPassword(StoreError):
    pass


class InvalidNewPassword(StoreError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def now_utc():
    return datetime.now(UTC).isoformat()


def _hash(value):
    return sha256(value.encode("ascii")).digest()


def _check_machine_name(name):
    if not isinstance(name, str) or not 1 <= len(name) <= 128 or name != name.strip() or not name.isprintable():
        raise StoreError("Use 1–128 printable characters for the machine name.")


def _password(password, salt):
    return pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PASSWORD_ROUNDS)


@contextmanager
def _connection(path, *, readonly=False):
    if readonly:
        db = sqlite3.connect(Path(path).resolve().as_uri() + "?mode=ro", uri=True, timeout=5)
    else:
        db = sqlite3.connect(path, timeout=5)
    with closing(db):
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("PRAGMA trusted_schema=OFF")
        yield db


def _audit(db, actor, action, run_id=None, detail=None):
    db.execute(
        "INSERT INTO audit(at,actor,action,run_id,detail) VALUES(?,?,?,?,?)",
        (now_utc(), actor, action, run_id, detail),
    )


def _migrate_security_events(db):
    db.execute(SECURITY_EVENTS_SCHEMA)
    # Historical audit rows identify the successful operation and actor, with no network metadata.
    db.execute(
        """INSERT INTO security_events(at,action,actor,ip,code,status)
           SELECT at,
               CASE WHEN action='login' THEN 'login'
                    WHEN actor GLOB 'machine:*' THEN 'machine_upload' ELSE 'manual_upload' END,
               substr(actor,instr(actor,':')+1), NULL,
               CASE action WHEN 'login' THEN 'signed_in'
                           WHEN 'upload' THEN 'upload_accepted' ELSE 'duplicate_upload' END,
               CASE action WHEN 'upload' THEN 201 ELSE 200 END
           FROM (
               SELECT id,at,action,actor FROM audit
               WHERE (action='login' AND actor GLOB 'session:*')
                  OR (action IN ('upload','duplicate_upload')
                      AND (actor GLOB 'session:*' OR actor GLOB 'machine:*'))
               ORDER BY id DESC LIMIT ?
           )
           ORDER BY id""",
        (SECURITY_EVENT_LIMIT,),
    )


def _allow_bundle_security_events(db):
    db.execute("ALTER TABLE security_events RENAME TO legacy_security_events")
    db.execute(SECURITY_EVENTS_SCHEMA)
    db.execute("""INSERT INTO security_events(id,at,action,actor,ip,code,status)
                  SELECT id,at,action,actor,ip,code,status FROM legacy_security_events""")
    db.execute("DROP TABLE legacy_security_events")


def _migrate_upload_cooldown(db):
    for statement in (UPLOAD_COOLDOWN_SCHEMA, UPLOAD_SENDERS_SCHEMA, UPLOAD_SUITES_SCHEMA, UPLOAD_COOLDOWN_INITIAL):
        db.execute(statement)
    db.execute(
        """INSERT INTO upload_senders(actor,last_accepted,timer_started)
           SELECT actor,MAX(at),MAX(at) FROM audit WHERE action='upload'
           AND actor IN (SELECT 'session:' || username FROM users UNION ALL SELECT 'machine:' || id FROM machines)
           GROUP BY actor""",
    )


def _migrate_cooldown_scopes(db):
    db.execute(UPLOAD_COOLDOWN_SCOPES_SCHEMA)
    db.execute(AUDIT_UPLOADS_INDEX)
    # The old timer was written just before the audit event of the initiating run.
    db.execute(
        """INSERT INTO upload_cooldown_scopes(actor,sprint_key,application_key,timer_started)
           SELECT sender.actor,coalesce(run.sprint_id,''),coalesce(run.application_id,''),sender.timer_started
           FROM upload_senders AS sender
           LEFT JOIN runs AS run ON run.id=(
               SELECT run_id FROM audit WHERE actor=sender.actor AND action='upload'
                   AND at>=sender.timer_started ORDER BY at,id LIMIT 1
           )
           WHERE sender.timer_started IS NOT NULL""",
    )
    db.execute("UPDATE upload_senders SET timer_started=NULL WHERE timer_started IS NOT NULL")


def _cooldown_default(db):
    return db.execute("SELECT default_seconds FROM upload_cooldown WHERE id=1").fetchone()[0]


def _cooldown_deadline(timer_started, seconds, now):
    if not timer_started or not seconds:
        return None
    deadline = datetime.fromisoformat(timer_started) + timedelta(seconds=seconds)
    return deadline if deadline > now else None


def _record_upload_acceptance(db, actor, sprint_id, application_id, *, new_submission=True):
    now = datetime.now(UTC)
    scope = actor, sprint_id or "", application_id or ""
    if new_submission:
        state = db.execute(
            """SELECT coalesce(sender.cooldown_seconds,policy.default_seconds),timer.timer_started
               FROM upload_cooldown_scopes AS timer JOIN upload_senders AS sender USING(actor)
               CROSS JOIN upload_cooldown AS policy
               WHERE timer.actor=? AND timer.sprint_key=? AND timer.application_key=?""", scope,
        ).fetchone()
        if state:
            deadline = _cooldown_deadline(state[1], state[0], now)
            if deadline:
                raise UploadCooldown(deadline, now)
    accepted = now.isoformat()
    db.execute(
        """INSERT INTO upload_senders(actor,last_accepted) VALUES(?,?)
           ON CONFLICT(actor) DO UPDATE SET last_accepted=excluded.last_accepted""", (actor, accepted),
    )
    if new_submission:
        db.execute(
            """INSERT INTO upload_cooldown_scopes(actor,sprint_key,application_key,timer_started) VALUES(?,?,?,?)
               ON CONFLICT(actor,sprint_key,application_key) DO UPDATE SET timer_started=excluded.timer_started""",
            (*scope, accepted),
        )


def _prior_suite_slots(db, actor, suite, existing):
    slots = db.execute("SELECT slot,slots FROM upload_suites WHERE actor=? AND suite_id=?", (actor, suite.id)).fetchall()
    if not slots:
        return False
    if any(row["slots"] != len(suite.members) or existing[row["slot"] - 1] is None for row in slots):
        raise Conflict("The completed benchmark suite conflicts with previously accepted members.")
    remaining = {suite.members[row["slot"] - 1].run_id for row in slots}
    for row in db.execute("SELECT run_id FROM audit WHERE actor=? AND action='upload'", (actor,)):
        remaining.discard(row["run_id"])
        if not remaining:
            return True
    raise Conflict("The completed benchmark suite conflicts with previously accepted members.")


def _validate_cooldown_seconds(value):
    if type(value) is not int or not 0 <= value <= UPLOAD_COOLDOWN_MAX:
        raise StoreError("Set the upload cooldown to a whole number of seconds from 0 through 31536000.")


def _upload_controls(db):
    now = datetime.now(UTC)
    default_seconds = _cooldown_default(db)
    scopes = {}
    for row in db.execute(
        """SELECT timer.actor,timer.sprint_key,timer.application_key,timer.timer_started,
                  sender.cooldown_seconds,sprints.name AS sprint_name
           FROM upload_cooldown_scopes AS timer JOIN upload_senders AS sender USING(actor)
           LEFT JOIN sprints ON sprints.id=timer.sprint_key
           WHERE timer.timer_started>? ORDER BY timer.timer_started DESC,timer.sprint_key,timer.application_key""",
        ((now - timedelta(seconds=UPLOAD_COOLDOWN_MAX)).isoformat(),),
    ):
        seconds = row["cooldown_seconds"] if row["cooldown_seconds"] is not None else default_seconds
        deadline = _cooldown_deadline(row["timer_started"], seconds, now)
        if deadline:
            scopes.setdefault(row["actor"], []).append({
                "sprintId": row["sprint_key"] or None, "sprintName": row["sprint_name"],
                "applicationId": row["application_key"] or None, "nextAllowedUtc": deadline.isoformat(),
            })
    rows = db.execute(
        """WITH senders(actor,kind,id,name) AS (
               SELECT 'session:' || username,'user',username,username FROM users
               UNION ALL SELECT 'machine:' || id,'machine',id,name FROM machines
           )
           SELECT actor,kind,id,name,cooldown_seconds,last_accepted
           FROM senders LEFT JOIN upload_senders USING(actor) ORDER BY kind,name COLLATE NOCASE,id""",
    )
    senders = []
    for row in rows:
        active_scopes = scopes.get(row["actor"], [])
        senders.append({
            "kind": row["kind"], "id": row["id"], "name": row["name"],
            "cooldownSeconds": row["cooldown_seconds"], "lastAcceptedUtc": row["last_accepted"],
            "nextAllowedUtc": max((item["nextAllowedUtc"] for item in active_scopes), default=None),
            "activeScopes": active_scopes,
        })
    return {"defaultSeconds": default_seconds, "senders": senders}


def _computer_columns(result):
    name, key, priority, snapshot = computer_snapshot(result)
    return name, key, priority, json.dumps(snapshot) if snapshot is not None else None


def _insert_run(db, package, parsed, visible, image_published, sprint_id=None):
    result, recorded_utc, digest, image = parsed
    db.execute(
        INSERT_RUN,
        (result["runId"], digest, recorded_utc, visible, image_published,
         json.dumps(summarize(result)), json.dumps(result), package, image, sprint_id,
         result.get("applicationId"), *_computer_columns(result)),
    )
    app, scenario = result["target"], result["scenario"]
    db.execute("INSERT INTO run_targets VALUES(?,?,?,?,?,?)",
               (result["runId"], app["id"], app["version"], app["kind"], scenario["id"], scenario["version"]))


def _existing_run(db, run_id, digest):
    row = db.execute(
        """SELECT content_hash,visible,sprint_id,sprints.name AS sprint_name
           FROM runs LEFT JOIN sprints ON runs.sprint_id=sprints.id WHERE runs.id=?""",
        (run_id,),
    ).fetchone()
    if row and not hmac.compare_digest(row["content_hash"], digest):
        raise Conflict("This run ID is already registered with different content.")
    return row


@contextmanager
def _new_database(path):
    """Build beside the destination, then publish the completed database without replacing files."""
    path = Path(path)
    if os.path.lexists(path):
        raise StoreError("The destination database already exists. Choose an unused file path.")
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    descriptor, scratch = mkstemp(prefix=".benchmark-studio-", suffix=".sqlite3", dir=path.parent)
    os.close(descriptor)
    try:
        yield Path(scratch)
        try:
            if os.name == "nt":
                # Rename on Windows fails if the destination exists.
                os.rename(scratch, path)
            else:
                os.link(scratch, path)
        except FileExistsError as error:
            raise StoreError("The destination database already exists. Choose an unused file path.") from error
    finally:
        Path(scratch).unlink(missing_ok=True)


def _validate_user(username, role, password):
    if not USERNAME_PATTERN.fullmatch(username):
        raise StoreError("Use 1–64 ASCII letters, digits, periods, underscores, or hyphens for the username.")
    if role not in {"admin", "uploader"}:
        raise StoreError("Invalid user role.")
    _validate_password(password)


def _validate_password(password):
    if not isinstance(password, str) or len(password) < 12:
        raise InvalidNewPassword("password_too_short", "Use at least 12 characters.")
    if len(password) > 128:
        raise InvalidNewPassword("password_too_long", "Use at most 128 characters.")
    if any(0xd800 <= ord(ch) <= 0xdfff for ch in password):
        raise StoreError("Choose a password with valid text characters.")


def _sprint(row):
    period = {"id": row["id"], "name": row["name"], "startDate": row["start_date"], "endDate": row["end_date"]}
    if "release_id" in row.keys() and row["release_id"]:
        period.update(releaseId=row["release_id"], graceDays=row["grace_days"])
    return period


SPRINT_WITH_RELEASE = """
SELECT sprints.*,json_extract(sprint_releases.snapshot,'$.id') AS release_id, sprint_releases.grace_days
FROM sprints LEFT JOIN sprint_releases ON sprints.id=sprint_releases.sprint_id
"""


def _grace_days(value):
    if type(value) is not int or not 0 <= value <= 90:
        raise SprintReleaseError("invalid_sprint_grace", "Choose an upload grace period from 0 to 90 days.", 422)
    return value


def _sprint_fields(name, start_date, end_date):
    name = name.strip() if isinstance(name, str) else ""
    if not 1 <= len(name) <= 120 or not name.isprintable():
        raise StoreError("Use 1–120 printable characters for the benchmark period name.")
    for value in (start_date, end_date):
        try:
            if not isinstance(value, str) or date.fromisoformat(value).isoformat() != value:
                raise ValueError()
        except ValueError:
            raise StoreError("Use YYYY-MM-DD for both benchmark period dates.") from None
    if start_date > end_date:
        raise StoreError("The benchmark period end date must be on or after its start date.")
    return name, start_date, end_date


def _ensure_window_available(db, start_date, end_date, sprint_id):
    overlaps = db.execute(
        "SELECT 1 FROM sprints WHERE start_date<=? AND end_date>=? AND id!=? LIMIT 1",
        (end_date, start_date, sprint_id),
    ).fetchone()
    if overlaps:
        raise StoreError("Benchmark period dates cannot overlap.")


def _require_uploads_enabled(db):
    if not db.execute("SELECT enabled FROM upload_policy WHERE id=1").fetchone()["enabled"]:
        raise UploadUnavailable(
            "uploads_closed", "Uploads are closed. Contact your administrator. Your result stays on this device.",
        )


def _submission_sprint(db, reports, *, received_on=None):
    if received_on is not None:
        _require_uploads_enabled(db)
    context = reports[0].get("benchmarkPeriod")
    if context is None:
        if received_on is None:
            return None
        day = received_on.isoformat()
        sprint = db.execute(SPRINT_WITH_RELEASE + " WHERE start_date<=? AND end_date>=?", (day, day)).fetchone()
        if sprint and sprint["release_id"]:
            raise UploadUnavailable(
                "sprint_context_required", "Download the client package for this benchmark period and run the benchmark again.",
            )
        if sprint is None and db.execute("SELECT 1 FROM sprints LIMIT 1").fetchone():
            raise UploadUnavailable(
                "outside_upload_window",
                "No benchmark period is accepting uploads today. Contact your administrator. Your result stays on this device.",
            )
        return sprint

    sprint = db.execute(
        """SELECT sprints.*, sprint_releases.snapshot, sprint_releases.grace_days FROM sprints
           JOIN sprint_releases ON sprints.id=sprint_releases.sprint_id WHERE sprints.id=?""",
        (context["sprintId"],),
    ).fetchone()
    if sprint is None:
        raise UploadUnavailable("sprint_unknown", "The assigned benchmark period is unavailable on this panel.")
    snapshot = json.loads(sprint["snapshot"])
    bundle = next((entry for entry in snapshot["bundles"] if entry["id"] == context["bundleId"]), None)
    if (snapshot["id"] != context["releaseId"] or bundle is None
            or bundle["sourceSha256"] != context["sourceSha256"]):
        raise UploadUnavailable("sprint_package_mismatch", "This client package does not match the benchmark period.")
    if received_on is not None:
        if received_on < date.fromisoformat(sprint["start_date"]):
            raise UploadUnavailable("sprint_not_started", "The assigned benchmark period has not started.")
        if received_on.toordinal() > date.fromisoformat(sprint["end_date"]).toordinal() + sprint["grace_days"]:
            raise UploadUnavailable("sprint_upload_expired", "The upload deadline for the assigned benchmark period has passed.")
    targets = {(item["id"], item["version"]): item for item in bundle["targets"]}
    scenarios = {(item["id"], item["version"]): item for item in bundle["scenarios"]}
    for report in reports:
        target = report["target"]
        scenario = report["scenario"]
        selected = scenarios.get((scenario["id"], scenario["version"]))
        expected_target = targets.get((target["id"], target["version"]))
        if (not expected_target or expected_target.get("kind", target["kind"]) != target["kind"] or selected is None
                or selected.get("applicationId") != report.get("applicationId")
                or "targetIds" in selected and target["id"] not in selected["targetIds"]):
            raise UploadUnavailable("sprint_catalog_mismatch", "A measured application or scenario is outside this sprint package.")
        expected = bundle["runInputs"].get(scenario["id"], {}).get(target["id"])
        if expected is None:
            raise UploadUnavailable("sprint_catalog_mismatch", "The scenario is incompatible with that application in this sprint.")
        actual = report["data"]
        legacy_hashes = {"targetEntry", "targetArtifacts"} - expected["sha256"].keys()
        if legacy_hashes:
            # Previously pinned packages may omit a newer artifact identity.
            actual = {**actual, "sha256": {key: digest for key, digest in actual["sha256"].items()
                                           if key not in legacy_hashes}}
        if expected != actual:
            raise UploadUnavailable("sprint_inputs_mismatch", "The test data or executable has changed from the sprint package.")
    return sprint


def _public_hardware(db, fallback):
    row = db.execute("SELECT public_hardware FROM security_policy WHERE id=1").fetchone()
    return bool(row["public_hardware"]) if row is not None else fallback


def _auto_publish_machine_runs(db):
    row = db.execute("SELECT enabled FROM machine_publication_policy WHERE id=1").fetchone()
    return bool(row["enabled"]) if row is not None else True


def _security_settings(db, hardware_fallback):
    return {"publicHardware": _public_hardware(db, hardware_fallback),
            "autoPublishMachineRuns": _auto_publish_machine_runs(db)}


class Store:
    def __init__(self, path):
        self.path = Path(path).resolve()
        self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        with _connection(self.path) as db:
            if db.execute("PRAGMA application_id").fetchone()[0] == METRICS_APPLICATION_ID:
                raise StoreError("Import a metrics export into a new database with seed-metrics.")
            version = db.execute("PRAGMA user_version").fetchone()[0]
            if not 0 <= version <= SCHEMA_VERSION:
                raise StoreError(f"Unsupported database version ({version}).")
            db.execute("PRAGMA journal_mode=WAL")
            if version == 0:
                db.executescript("BEGIN IMMEDIATE;\n" + SCHEMA + f"\nPRAGMA user_version={SCHEMA_VERSION};\nCOMMIT;")
            elif version < SCHEMA_VERSION:
                with db:
                    db.execute("BEGIN IMMEDIATE")
                    version = db.execute("PRAGMA user_version").fetchone()[0]
                    if version < 4:
                        for statement in (SPRINTS_SCHEMA, UPLOAD_POLICY_SCHEMA, SCENARIOS_SCHEMA):
                            db.execute(statement)
                        db.execute("INSERT INTO upload_policy(id,enabled) VALUES(1,1)")
                        db.execute(
                            """ALTER TABLE users ADD COLUMN password_change_required
                               INTEGER NOT NULL DEFAULT 0 CHECK(password_change_required IN (0,1))""",
                        )
                        db.execute("ALTER TABLE runs ADD COLUMN sprint_id TEXT REFERENCES sprints(id)")
                    if version < 5:
                        db.execute(SECURITY_POLICY_SCHEMA)
                        for column in RUN_COMPUTER_COLUMNS:
                            db.execute(f"ALTER TABLE runs ADD COLUMN {column}")
                        for row in db.execute("SELECT id,result FROM runs"):
                            result = json.loads(row["result"])
                            db.execute(
                                """UPDATE runs SET computer_name=?,computer_key=?,hardware_priority=?,hardware_snapshot=?
                                   WHERE id=?""",
                                (*_computer_columns(result), row["id"]),
                            )
                            if version < 3:
                                db.execute("UPDATE runs SET summary=? WHERE id=?", (json.dumps(summarize(result)), row["id"]))
                        for index in RUN_COMPUTER_INDEXES:
                            db.execute(index)
                    if version < 6:
                        _migrate_security_events(db)
                    elif version == 6:
                        _allow_bundle_security_events(db)
                    if version < 7:
                        for statement in (BUNDLE_SCENARIOS_SCHEMA, CLIENT_BUNDLES_SCHEMA):
                            db.execute(statement)
                    if version < 8:
                        db.execute(BUNDLE_TARGETS_SCHEMA)
                        db.execute(BUNDLE_DROPS_SCHEMA)
                        db.execute(RUN_TARGETS_SCHEMA)
                        db.execute("""INSERT OR IGNORE INTO run_targets
                                      SELECT id,json_extract(summary,'$.target'),json_extract(summary,'$.targetVersion'),
                                             json_extract(result,'$.target.kind'),json_extract(summary,'$.scenario'),
                                             json_extract(summary,'$.scenarioVersion') FROM runs""")
                        db.execute(TARGET_USAGE_INDEX)
                    if version < 9:
                        _migrate_upload_cooldown(db)
                    if version < 10:
                        db.execute(SUITE_RECEIPTS_SCHEMA)
                    if version < 11:
                        db.execute(MACHINE_PAIRINGS_SCHEMA)
                    if version < 12:
                        db.execute(MACHINE_ENROLLMENT_AUDIT_INDEX)
                    if version < 13:
                        if "installation_id" not in {row["name"] for row in db.execute("PRAGMA table_info(machines)")}:
                            db.execute("ALTER TABLE machines ADD COLUMN installation_id TEXT")
                        db.execute(MACHINE_INSTALLATION_INDEX)
                    if version < 14:
                        db.execute(MACHINE_PUBLICATION_POLICY_SCHEMA)
                    if version < 15:
                        if "application_id" not in {row["name"] for row in db.execute("PRAGMA table_info(runs)")}:
                            db.execute("ALTER TABLE runs ADD COLUMN application_id TEXT")
                        for index in RUN_APPLICATION_INDEXES:
                            db.execute(index)
                    if version < 16:
                        db.execute(CATALOG_ARCHIVES_SCHEMA)
                    if version < 17:
                        db.execute(CLIENT_COMPONENTS_SCHEMA)
                        db.execute(CLIENT_RELEASES_SCHEMA)
                    if version < 18:
                        db.execute(SPRINT_RELEASES_SCHEMA)
                    if version < 19:
                        db.execute(PUBLIC_SUITE_INDEX)
                    if version < 20:
                        _migrate_cooldown_scopes(db)
                    db.execute(f"PRAGMA user_version={SCHEMA_VERSION}")

    def has_admin(self):
        with _connection(self.path) as db:
            return db.execute("SELECT 1 FROM users WHERE role='admin' LIMIT 1").fetchone() is not None

    @staticmethod
    def _initial_admin_status(db):
        initial = db.execute("SELECT role,password_change_required FROM users WHERE username='admin'").fetchone()
        if initial and initial["role"] == "admin" and initial["password_change_required"]:
            return "replace"
        if db.execute("SELECT 1 FROM users WHERE role='admin' AND password_change_required=0 LIMIT 1").fetchone():
            return "ready"
        return "username_in_use" if initial else "create"

    def initial_admin_status(self):
        with _connection(self.path) as db:
            return self._initial_admin_status(db)

    def set_initial_admin_password(self, password):
        _validate_password(password)
        salt = secrets.token_bytes(16)
        secret = _password(password, salt)
        with _connection(self.path) as db, db:
            db.execute("BEGIN IMMEDIATE")
            status = self._initial_admin_status(db)
            if status == "ready":
                return False
            if status == "username_in_use":
                raise StoreError("Choose another username for the administrator with ./panel create-user USERNAME.")
            if status == "replace":
                db.execute("UPDATE users SET salt=?,secret=?,password_change_required=0 WHERE username='admin'", (salt, secret))
                db.execute("DELETE FROM sessions WHERE username='admin'")
            else:
                db.execute("INSERT INTO users(username,role,salt,secret) VALUES('admin','admin',?,?)", (salt, secret))
            _audit(db, "local-cli", "replace_user" if status == "replace" else "create_user", detail="admin")
            return True

    def set_user(self, username, role, password, replace=False):
        _validate_user(username, role, password)
        salt = secrets.token_bytes(16)
        secret = _password(password, salt)
        try:
            with _connection(self.path) as db, db:
                if replace:
                    cursor = db.execute(
                        "UPDATE users SET role=?,salt=?,secret=?,password_change_required=0 WHERE username=?",
                        (role, salt, secret, username),
                    )
                    if not cursor.rowcount:
                        raise StoreError("The user to update could not be found.")
                    db.execute("DELETE FROM sessions WHERE username=?", (username,))
                else:
                    db.execute("INSERT INTO users(username,role,salt,secret) VALUES(?,?,?,?)", (username, role, salt, secret))
                _audit(db, "local-cli", "replace_user" if replace else "create_user", detail=username)
        except sqlite3.IntegrityError as error:
            raise StoreError("That username is already in use.") from error

    def create_session(self, username, password):
        with _connection(self.path) as db:
            match = db.execute("SELECT * FROM users WHERE username=?", (username,)).fetchone()
        candidate = _password(password, match["salt"] if match else bytes(16))
        if (not hmac.compare_digest(candidate, match["secret"] if match else bytes(32)) or not match
                or match["password_change_required"]):
            return None
        token = secrets.token_urlsafe(32)
        csrf = secrets.token_urlsafe(32)
        expires = int(datetime.now(UTC).timestamp()) + SESSION_SECONDS
        with _connection(self.path) as db, db:
            db.execute("DELETE FROM sessions WHERE expires <= ?", (expires - SESSION_SECONDS,))
            current = db.execute("SELECT * FROM users WHERE username=?", (username,)).fetchone()
            if current is None or current["secret"] != match["secret"]:
                return None
            db.execute("INSERT INTO sessions VALUES(?,?,?,?)", (_hash(token), username, csrf, expires))
            _audit(db, f"session:{username}", "login")
        return token, {
            "user": username, "role": current["role"], "csrf": csrf,
            "passwordChangeRequired": bool(current["password_change_required"]),
        }

    def session(self, token):
        if not token or not re.fullmatch(r"[A-Za-z0-9_-]{43}", token):
            return None
        with _connection(self.path) as db:
            return self._session(db, token)

    @staticmethod
    def _session(db, token):
        session = db.execute(
            """SELECT username AS user,role,csrf,password_change_required AS passwordChangeRequired
               FROM sessions JOIN users USING(username)
               WHERE sessions.secret=? AND expires>? AND password_change_required=0""",
            (_hash(token), int(datetime.now(UTC).timestamp())),
        ).fetchone()
        return {**session, "passwordChangeRequired": bool(session["passwordChangeRequired"])} if session else None

    def close_session(self, token):
        with _connection(self.path) as db, db:
            db.execute("DELETE FROM sessions WHERE secret=?", (_hash(token),))

    def change_password(self, token, username, current_password, new_password):
        _validate_password(new_password)
        if not isinstance(current_password, str) or not 1 <= len(current_password.encode("utf-8")) <= PASSWORD_LIMIT:
            raise InvalidCurrentPassword("The current password is incorrect.")
        with _connection(self.path) as db:
            account = db.execute("SELECT * FROM users WHERE username=?", (username,)).fetchone()
            if not account or account["password_change_required"] or not hmac.compare_digest(
                account["secret"], _password(current_password, account["salt"]),
            ):
                raise InvalidCurrentPassword("The current password is incorrect.")
            if new_password == current_password:
                raise InvalidNewPassword("password_unchanged", "Choose a different password from your current one.")
            salt = secrets.token_bytes(16)
            secret = _password(new_password, salt)
            with db:
                db.execute("BEGIN IMMEDIATE")
                session = self._session(db, token)
                if not session or session["user"] != username:
                    raise AccessChanged("The session has expired.")
                cursor = db.execute(
                    """UPDATE users SET salt=?,secret=?,password_change_required=0
                       WHERE username=? AND secret=?""",
                    (salt, secret, username, account["secret"]),
                )
                if cursor.rowcount != 1:
                    raise AccessChanged("The account credential has changed. Sign in again.")
                db.execute("DELETE FROM sessions WHERE username=?", (username,))
                _audit(db, f"session:{username}", "change_password")

    def create_machine(self, name, token):
        if not 1 <= len(name) <= 128 or not name.isprintable():
            raise StoreError("Use 1–128 printable characters for the machine name.")
        key_id = str(uuid4())
        with _connection(self.path) as db, db:
            db.execute("INSERT INTO machines(id,name,secret) VALUES(?,?,?)", (key_id, name, _hash(token)))
            _audit(db, "local-cli", "create_machine", detail=key_id)
        return key_id

    def revoke_machine(self, key_id):
        with _connection(self.path) as db, db:
            result = db.execute("UPDATE machines SET revoked=1 WHERE id=? AND revoked=0", (key_id,))
            if result.rowcount != 1:
                raise StoreError("No active machine credential was found.")
            _audit(db, "local-cli", "revoke_machine", detail=key_id)

    def enroll_machine(self, name, token, address, installation_id=None):
        _check_machine_name(name)
        if not isinstance(token, str) or not MACHINE_TOKEN_PATTERN.fullmatch(token):
            raise StoreError("Provide a valid workstation credential.")
        if installation_id is not None and (
            not isinstance(installation_id, str) or not MACHINE_INSTALLATION_PATTERN.fullmatch(installation_id)
        ):
            raise StoreError("Provide a valid workstation installation ID.")
        secret = _hash(token)
        actor = f"network:{address}"
        conflict = "This workstation already has a different authorization. Contact the administrator."
        with _connection(self.path) as db, db:
            db.execute("BEGIN IMMEDIATE")
            now = datetime.now(UTC)
            if installation_id is not None:
                installation = db.execute("SELECT id,secret,revoked FROM machines WHERE installation_id=?",
                                          (installation_id,)).fetchone()
                if installation:
                    if installation["revoked"] or not hmac.compare_digest(installation["secret"], secret):
                        raise MachineEnrollmentConflict(conflict)
                    return installation["id"], False
            else:
                pending = db.execute("SELECT 1 FROM machine_pairings WHERE name=? AND expires>?",
                                     (name, int(now.timestamp()))).fetchone()
                if pending:
                    raise MachineEnrollmentConflict("A workstation pairing code has already been issued for this name.")
            machine = db.execute(
                "SELECT id,revoked,installation_id,name=? COLLATE NOCASE AS matches_name FROM machines WHERE secret=?",
                (name, secret),
            ).fetchone()
            if machine:
                if machine["revoked"] or not machine["matches_name"]:
                    raise MachineEnrollmentConflict(conflict)
                if installation_id is not None:
                    if machine["installation_id"] is not None:
                        raise MachineEnrollmentConflict(conflict)
                    db.execute("UPDATE machines SET installation_id=? WHERE id=?", (installation_id, machine["id"]))
                return machine["id"], False
            if installation_id is None and db.execute(
                "SELECT 1 FROM machines WHERE name=? COLLATE NOCASE LIMIT 1", (name,)
            ).fetchone():
                raise MachineEnrollmentConflict(conflict)
            window = timedelta(seconds=MACHINE_ENROLLMENT_SECONDS)
            boundary = db.execute(
                """SELECT at FROM audit WHERE action='enroll_machine' AND actor=? AND at>?
                   ORDER BY at DESC LIMIT 1 OFFSET ?""",
                (actor, (now - window).isoformat(), MACHINE_ENROLLMENT_LIMIT - 1),
            ).fetchone()
            if boundary:
                remaining = datetime.fromisoformat(boundary["at"]) + window - now
                raise MachineEnrollmentLimited(max(1, ceil(remaining.total_seconds())))
            machine_id = str(uuid4())
            db.execute("INSERT INTO machines(id,name,secret,installation_id) VALUES(?,?,?,?)",
                       (machine_id, name, secret, installation_id))
            _audit(db, actor, "enroll_machine", detail=machine_id)
        return machine_id, True

    def create_machine_pairing(self, name, session_token):
        _check_machine_name(name)
        code = "mbp_" + secrets.token_urlsafe(32)
        with _connection(self.path) as db, db:
            db.execute("BEGIN IMMEDIATE")
            now = int(datetime.now(UTC).timestamp())
            expires = now + PAIRING_SECONDS
            issuer = self._session(db, session_token)
            if not issuer or issuer["role"] != "admin" or issuer["passwordChangeRequired"]:
                raise AccessChanged("An active administrator session is required.")
            machines = db.execute("SELECT id,name,revoked FROM machines WHERE name=? COLLATE NOCASE LIMIT 2", (name,)).fetchall()
            if len(machines) > 1:
                raise StoreError("More than one machine uses this name. Identify the device with the administrator CLI.")
            if machines and machines[0]["revoked"]:
                raise StoreError("This machine credential was revoked. Contact the administrator for a new authorization.")
            machine = machines[0] if machines else None
            db.execute("DELETE FROM machine_pairings WHERE expires<=? OR name=?", (now, name))
            db.execute("INSERT INTO machine_pairings VALUES(?,?,?,?,?)", (
                _hash(code), machine["name"] if machine else name, machine["id"] if machine else None,
                issuer["user"], expires,
            ))
            _audit(db, f"session:{issuer['user']}", "create_machine_pairing", detail=name)
        return {"code": code, "expiresUtc": datetime.fromtimestamp(expires, UTC).isoformat()}

    def redeem_machine_pairing(self, code):
        if not isinstance(code, str) or not re.fullmatch(r"mbp_[A-Za-z0-9_-]{43}", code):
            return None
        secret = _hash(code)
        with _connection(self.path) as db, db:
            db.execute("BEGIN IMMEDIATE")
            now = int(datetime.now(UTC).timestamp())
            record = db.execute("""SELECT p.name,p.machine_id,p.issuer FROM machine_pairings AS p
                                   JOIN users ON users.username=p.issuer
                                   WHERE p.secret=? AND p.expires>? AND users.role='admin'
                                   AND users.password_change_required=0""", (secret, now)).fetchone()
            if not record:
                return None
            machine_id = record["machine_id"]
            token = "mbm_" + secrets.token_urlsafe(32)
            if machine_id:
                renewed = db.execute("UPDATE machines SET secret=? WHERE id=? AND revoked=0", (_hash(token), machine_id))
                if renewed.rowcount != 1:
                    return None
            else:
                if db.execute("SELECT 1 FROM machines WHERE name=? COLLATE NOCASE", (record["name"],)).fetchone():
                    return None
                machine_id = str(uuid4())
                db.execute("INSERT INTO machines(id,name,secret) VALUES(?,?,?)", (machine_id, record["name"], _hash(token)))
            db.execute("DELETE FROM machine_pairings WHERE secret=?", (secret,))
            _audit(db, f"session:{record['issuer']}", "redeem_machine_pairing", detail=machine_id)
        return {"id": machine_id, "token": token}

    def machine(self, token):
        if not token or not MACHINE_TOKEN_PATTERN.fullmatch(token):
            return None
        with _connection(self.path) as db:
            return self._machine(db, token)

    @staticmethod
    def _machine(db, token):
        row = db.execute("SELECT id FROM machines WHERE secret=? AND revoked=0", (_hash(token),)).fetchone()
        return row["id"] if row else None

    def _require_upload_credential(self, db, actor, credential):
        if actor.startswith("machine:") and self._machine(db, credential) != actor.removeprefix("machine:"):
            raise AccessChanged("The machine credential was revoked.")
        if actor.startswith("session:"):
            session = self._session(db, credential)
            if not session or session["user"] != actor.removeprefix("session:") or session["passwordChangeRequired"]:
                raise AccessChanged("The session has expired.")

    def ingest(self, stream, actor, credential=None, *, publish=False, publish_image=None, received_date=None):
        with read_upload(stream) as payload:
            options = {"publish": publish, "publish_image": publish_image, "received_date": received_date}
            if isinstance(payload, ValidatedSuite):
                receipt = self._insert_suite(payload, actor, credential, **options)
                application = payload.members[0].scope.get("applicationId")
            else:
                receipt = self.insert(*payload, actor, credential, **options)
                application = payload[1][0].get("applicationId")
            if actor.startswith("session:") and application:
                receipt["applicationId"] = application
            return receipt

    def insert(self, package, parsed, actor, credential=None, *, publish=False, publish_image=None, received_date=None):
        result, _, digest, image = parsed
        if credential and result.get("benchmarkSuite") is not None:
            raise SuiteArchiveRequired("Upload the completed benchmark suite ZIP to submit its results together.")
        run_id = result["runId"]
        receipt = {"id": run_id}
        machine = bool(credential and actor.startswith("machine:"))
        with _connection(self.path) as db, db:
            db.execute("BEGIN IMMEDIATE")
            self._require_upload_credential(db, actor, credential)
            if machine and publish:
                publish = _auto_publish_machine_runs(db)
            if publish_image is None:
                publish_image = publish and image is not None
            if publish_image and (not publish or image is None):
                raise StoreError("Publishing a screenshot requires a visible run with a screenshot.")
            stamped = result.get("benchmarkPeriod") is not None
            if credential and not stamped:
                _require_uploads_enabled(db)
            existing = _existing_run(db, run_id, digest)
            if existing:
                _audit(db, actor, "duplicate_upload", run_id)
                receipt.update(duplicate=True, sprintId=existing["sprint_id"], sprintName=existing["sprint_name"])
                if machine or actor.startswith("session:"):
                    receipt["publishedCount"] = existing["visible"]
                return receipt
            received_on = (received_date or datetime.now(UTC).date()) if credential else None
            sprint = _submission_sprint(db, [result], received_on=received_on)
            sprint_id = sprint["id"] if sprint else None
            if credential:
                _record_upload_acceptance(db, actor, sprint_id, result.get("applicationId"))
            _insert_run(db, package, parsed, publish, publish_image, sprint_id)
            _audit(db, actor, "upload", run_id, json.dumps({"sprintId": sprint_id}))
            if publish:
                _audit(db, actor, "visibility", run_id, json.dumps({"visible": True, "imagePublished": publish_image}))
            receipt.update(duplicate=False, sprintId=sprint_id, sprintName=sprint["name"] if sprint else None)
            if machine or actor.startswith("session:"):
                receipt["publishedCount"] = int(publish)
            return receipt

    def _insert_suite(self, suite, actor, credential, *, publish, publish_image, received_date):
        with _connection(self.path) as db, db:
            db.execute("BEGIN IMMEDIATE")
            self._require_upload_credential(db, actor, credential)
            if publish and credential and actor.startswith("machine:"):
                publish = _auto_publish_machine_runs(db)
            if publish_image and (not publish or any(not member.image_size for member in suite.members)):
                raise StoreError("Publishing screenshots requires a visible suite with a screenshot for every result.")
            receipt = db.execute("SELECT content_hash,sprint_id FROM suite_receipts WHERE id=?", (suite.id,)).fetchone()
            if receipt:
                if not hmac.compare_digest(receipt["content_hash"], suite.digest):
                    raise SuiteConflict("This benchmark suite ID is already registered with different results.")
                return self._suite_receipt(db, suite, receipt["sprint_id"], True)

            existing = [_existing_run(db, member.run_id, member.digest) for member in suite.members]
            pending = [member for member, row in zip(suite.members, existing) if row is None]
            continued = credential and _prior_suite_slots(db, actor, suite, existing)
            sprint = None
            if pending:
                received_on = (received_date or datetime.now(UTC).date()) if credential else None
                sprint = _submission_sprint(db, [member.scope for member in suite.members], received_on=received_on)
                if sprint and suite.members[0].scope.get("benchmarkPeriod") and any(
                    row and row["sprint_id"] != sprint["id"] for row in existing
                ):
                    raise Conflict("An existing measurement was assigned to a different benchmark period.")
                if credential:
                    _record_upload_acceptance(db, actor, sprint["id"] if sprint else None,
                                              suite.members[0].scope.get("applicationId"), new_submission=not continued)

            sprint_id = sprint["id"] if sprint else None
            for member in pending:
                body, parsed = suite.load(member)
                image_published = bool(publish and member.image_size and publish_image is not False)
                _insert_run(db, body, parsed, publish, image_published, sprint_id)
                _audit(db, actor, "upload", member.run_id, json.dumps({"sprintId": sprint_id}))
                if publish:
                    _audit(db, actor, "visibility", member.run_id, json.dumps({"visible": True, "imagePublished": image_published}))

            periods = {row["sprint_id"] if row else sprint_id for row in existing}
            shared_period = periods.pop() if len(periods) == 1 else None
            db.execute("INSERT INTO suite_receipts VALUES(?,?,?)", (suite.id, suite.digest, shared_period))
            return self._suite_receipt(db, suite, shared_period, not pending)

    @staticmethod
    def _suite_receipt(db, suite, sprint_id, duplicate):
        sprint = db.execute("SELECT name FROM sprints WHERE id=?", (sprint_id,)).fetchone() if sprint_id else None
        run_ids = [member.run_id for member in suite.members]
        # Restrict the receipt to this archive. Never return a hidden run's id.
        visibility = dict(db.execute(
            "SELECT id,visible FROM runs WHERE id IN (SELECT value FROM json_each(?))",
            (json.dumps(run_ids),),
        ))
        receipt = {"id": suite.id, "count": len(run_ids), "duplicate": duplicate,
                   "sprintId": sprint_id, "sprintName": sprint["name"] if sprint else None}
        if len(visibility) == len(run_ids):
            published = [run_id for run_id in run_ids if visibility[run_id]]
            receipt["publishedCount"] = len(published)
            if published:
                receipt["firstPublishedRunId"] = published[0]
        return receipt

    def upload_cooldown(self, username, token):
        with self.report_snapshot(username, token) as db:
            return _upload_controls(db)

    def set_upload_cooldown(self, settings, username, token):
        with _connection(self.path) as db, db:
            db.execute("BEGIN IMMEDIATE")
            self._require_admin(db, token, username)
            fields = set(settings)
            if fields == {"defaultSeconds"}:
                seconds = settings["defaultSeconds"]
                _validate_cooldown_seconds(seconds)
                db.execute("UPDATE upload_cooldown SET default_seconds=? WHERE id=1", (seconds,))
            elif fields in ({"kind", "id", "cooldownSeconds"}, {"kind", "id", "reset"}):
                kind, sender_id = settings["kind"], settings["id"]
                if kind == "user" and isinstance(sender_id, str):
                    known = db.execute("SELECT 1 FROM users WHERE username=?", (sender_id,)).fetchone()
                    actor = f"session:{sender_id}"
                elif kind == "machine" and isinstance(sender_id, str):
                    known = db.execute("SELECT 1 FROM machines WHERE id=?", (sender_id,)).fetchone()
                    actor = f"machine:{sender_id}"
                else:
                    raise StoreError("Choose a registered uploader account or machine.")
                if not known:
                    raise StoreError("Choose a registered uploader account or machine.")
                if "reset" in settings:
                    if settings["reset"] is not True:
                        raise StoreError("Confirm the upload timer reset.")
                    db.execute("DELETE FROM upload_cooldown_scopes WHERE actor=?", (actor,))
                else:
                    seconds = settings["cooldownSeconds"]
                    if seconds is not None:
                        _validate_cooldown_seconds(seconds)
                    db.execute(
                        """INSERT INTO upload_senders(actor,cooldown_seconds) VALUES(?,?)
                           ON CONFLICT(actor) DO UPDATE SET cooldown_seconds=excluded.cooldown_seconds""",
                        (actor, seconds),
                    )
            else:
                raise StoreError("Supply a default interval, a sender interval, or a sender timer reset.")
            _audit(db, f"session:{username}", "upload_cooldown", detail=json.dumps(settings))
            return _upload_controls(db)

    def active_period(self):
        today = datetime.now(UTC).date().isoformat()
        with _connection(self.path, readonly=True) as db:
            row = db.execute(SPRINT_WITH_RELEASE + " WHERE start_date<=? AND end_date>=?", (today, today)).fetchone()
            return _sprint(row) if row else None

    def upload_settings(self, username, token):
        with _connection(self.path) as db:
            db.execute("BEGIN")
            self._require_admin(db, token, username)
            enabled = db.execute("SELECT enabled FROM upload_policy WHERE id=1").fetchone()["enabled"]
            sprints = db.execute(SPRINT_WITH_RELEASE + " ORDER BY start_date,id").fetchall()
            periods = [_sprint(row) for row in sprints]
            today = datetime.now(UTC).date().isoformat()
            return {
                "uploadsEnabled": bool(enabled), "sprints": periods, "todayUtc": today,
                "activePeriod": next((p for p in periods if p["startDate"] <= today <= p["endDate"]), None),
                "nextPeriod": next((p for p in periods if p["startDate"] > today), None),
            }

    def set_upload_policy(self, enabled, username, token):
        if type(enabled) is not bool:
            raise StoreError("Supply a Boolean upload setting.")
        with _connection(self.path) as db, db:
            db.execute("BEGIN IMMEDIATE")
            self._require_admin(db, token, username)
            db.execute("UPDATE upload_policy SET enabled=? WHERE id=1", (enabled,))
            _audit(db, f"session:{username}", "upload_policy", detail=json.dumps({"uploadsEnabled": enabled}))
        return {"uploadsEnabled": enabled}

    def public_hardware(self, fallback):
        with _connection(self.path) as db:
            return _public_hardware(db, fallback)

    def security_settings(self, hardware_fallback, username, token):
        with self.report_snapshot(username, token) as db:
            return _security_settings(db, hardware_fallback)

    def set_security_settings(self, settings, hardware_fallback, username, token):
        with _connection(self.path) as db, db:
            db.execute("BEGIN IMMEDIATE")
            self._require_admin(db, token, username)
            if "publicHardware" in settings:
                db.execute(
                    """INSERT INTO security_policy(id,public_hardware) VALUES(1,?)
                       ON CONFLICT(id) DO UPDATE SET public_hardware=excluded.public_hardware""",
                    (settings["publicHardware"],),
                )
            if "autoPublishMachineRuns" in settings:
                db.execute(
                    """INSERT INTO machine_publication_policy(id,enabled) VALUES(1,?)
                       ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled""",
                    (settings["autoPublishMachineRuns"],),
                )
            _audit(db, f"session:{username}", "security_policy", detail=json.dumps(settings))
            return _security_settings(db, hardware_fallback)

    def sprint_packages(self, sprint_id=None):
        with _connection(self.path, readonly=True) as db:
            rows = db.execute(
                """SELECT sprints.*, sprint_releases.snapshot, sprint_releases.grace_days
                   FROM sprints JOIN sprint_releases ON sprints.id=sprint_releases.sprint_id
                   WHERE (? IS NULL OR sprints.id=?) ORDER BY start_date DESC, id""", (sprint_id, sprint_id),
            )
            return [({**_sprint(row), "graceDays": row["grace_days"]}, json.loads(row["snapshot"])) for row in rows]

    def save_sprint(self, sprint_id, fields, username, token, *, prepared_release=None):
        name, start_date, end_date = _sprint_fields(fields["name"], fields["startDate"], fields["endDate"])
        with _connection(self.path) as db, db:
            db.execute("BEGIN IMMEDIATE")
            self._require_admin(db, token, username)
            create = sprint_id is None
            sprint_id = sprint_id or str(uuid4())
            if not create and not db.execute("SELECT 1 FROM sprints WHERE id=?", (sprint_id,)).fetchone():
                return None
            _ensure_window_available(db, start_date, end_date, sprint_id)
            pinned = db.execute("SELECT snapshot,grace_days FROM sprint_releases WHERE sprint_id=?",
                                (sprint_id,)).fetchone()
            requested = fields.get("releaseId")
            snapshot = json.loads(pinned["snapshot"]) if pinned else None
            if snapshot:
                if "releaseId" in fields and requested != snapshot["id"]:
                    raise SprintReleaseError("sprint_release_locked", "The release for this benchmark period is fixed.")
            elif create or requested is not None:
                row = db.execute("SELECT active FROM client_releases WHERE id=1").fetchone()
                active = json.loads(row[0]) if row and row[0] else None
                if requested is not None:
                    if not active or requested != active["id"] or not prepared_release or prepared_release["id"] != requested:
                        raise SprintReleaseError("sprint_release_unavailable", "Choose the currently published client release.")
                    snapshot = prepared_release
                else:
                    raise SprintReleaseError("sprint_release_required", "Publish and select a period-compatible client release before creating the period.")
            grace = _grace_days(fields.get("graceDays", pinned["grace_days"] if pinned else 0))
            if grace and snapshot is None:
                raise SprintReleaseError("invalid_sprint_grace", "An upload grace period requires a fixed client release.", 422)
            db.execute(
                """INSERT INTO sprints(id,name,start_date,end_date) VALUES(?,?,?,?)
                   ON CONFLICT(id) DO UPDATE SET name=excluded.name,start_date=excluded.start_date,end_date=excluded.end_date""",
                (sprint_id, name, start_date, end_date),
            )
            sprint = {"id": sprint_id, "name": name, "startDate": start_date, "endDate": end_date}
            if snapshot:
                db.execute(
                    """INSERT INTO sprint_releases(sprint_id,snapshot,grace_days) VALUES(?,?,?)
                       ON CONFLICT(sprint_id) DO UPDATE SET grace_days=excluded.grace_days""",
                    (sprint_id, json.dumps(snapshot), grace),
                )
                sprint.update(releaseId=snapshot["id"], graceDays=grace)
            _audit(db, f"session:{username}", "create_sprint" if create else "edit_sprint", detail=json.dumps(sprint))
            return sprint

    def published_suite_count(self, suite_id):
        with _connection(self.path, readonly=True) as db:
            return db.execute(
                "SELECT count(*) FROM runs WHERE visible=1 AND json_extract(result,'$.benchmarkSuite.id')=?",
                (suite_id,),
            ).fetchone()[0]

    def suite_publication(self, suite_id):
        with _connection(self.path, readonly=True) as db:
            row = db.execute(
                "SELECT id, count(*) OVER() FROM runs "
                "WHERE visible=1 AND json_extract(result,'$.benchmarkSuite.id')=? "
                "ORDER BY json_extract(result,'$.benchmarkSuite.index'),id LIMIT 1",
                (suite_id,),
            ).fetchone()
            return {"publishedCount": row[1], "firstPublishedRunId": row[0]} if row else {"publishedCount": 0}

    def summary_index(self, context, limit):
        """For large areas, enumerate visible versions without projecting individual runs."""
        scope, params = application_filter(context)
        with _connection(self.path) as db:
            db.execute("BEGIN")
            if not db.execute(f"SELECT 1 FROM runs WHERE visible=1 {scope} LIMIT 1 OFFSET ?",
                              (*params, limit)).fetchone():
                return None
            rows = db.execute(
                f"""SELECT json_extract(summary,'$.scenario') AS scenario,
                           json_extract(summary,'$.scenarioVersion') AS version,
                           count(*) FILTER (WHERE json_extract(summary,'$.status') IN ('complete','partial')
                               AND json_extract(summary,'$.comparisonBlocker') IS NULL
                               AND json_extract(summary,'$.displayChanged')=0
                               AND coalesce(json_extract(summary,'$.viewport.width'),json_extract(summary,'$.client.width'))>0
                           ) AS eligible
                    FROM runs WHERE visible=1 {scope}
                    GROUP BY scenario,version ORDER BY max(recorded_utc) DESC,scenario,version""", params)
            return [{"scenario": r["scenario"], "scenarioVersion": r["version"], "eligible": r["eligible"]}
                    for r in rows]

    def management_choices(self):
        """Distinct filter values for the authorized global management list."""
        with _connection(self.path) as db:
            return {
                "computer": [row[0] for row in db.execute(
                    "SELECT min(computer_name) FROM runs GROUP BY computer_key")],
                "application": [row[0] for row in db.execute(
                    "SELECT DISTINCT json_extract(summary,'$.target') FROM runs")],
                "area": [row[0] for row in db.execute("SELECT DISTINCT application_id FROM runs")],
                "period": [list(row) for row in db.execute(
                    "SELECT DISTINCT sprint_id,sprints.name FROM runs LEFT JOIN sprints ON runs.sprint_id=sprints.id")],
            }

    def list_runs(self, manage, limit, after=None, *, context=None, filters=None, scenario=None):
        # Stored JSON is private. HTTP code builds an explicit public projection.
        columns = """runs.id,recorded_utc,visible,image_published,summary,image IS NOT NULL AS capture_available,
                     application_id,sprint_id,sprints.name AS sprint_name,
                     CASE WHEN json_type(summary,'$.hudFps') IS NULL THEN json_extract(result,'$.metrics.hudFps')
                     END AS historical_hud_fps,
                     CASE WHEN json_type(summary,'$.renderGpuStatus') IS NULL
                          AND json_type(result,'$.metrics.gpu.renderer') IS NOT NULL THEN result
                     END AS historical_renderer_result,
                     json_extract(result,'$.settings') AS run_settings,
                     json_object('fpsMethod',json_extract(result,'$.metrics.fpsMethod'),
                                 'hudFps',json_extract(result,'$.metrics.hudFps'),
                                 'frames',json_extract(result,'$.metrics.frames'),
                                 'applicationFrames',json_extract(result,'$.metrics.applicationFrames'),
                                 'status',json_extract(result,'$.metrics.status'),
                                 'timing',json_object('elapsedMs',json_extract(result,'$.metrics.timing.elapsedMs')),
                                 'frameTimeline',json(CASE WHEN json_extract(result,'$.metrics.reason')='custom_frame_report_missing'
                                      THEN json_extract(result,'$.metrics.frameTimeline') END),
                                 'reason',json_extract(result,'$.metrics.reason')) AS run_fps,
                     CASE WHEN json_type(result,'$.settings.comparison')='object'
                          AND (json_type(summary,'$.repetition') IS NULL
                               OR json_extract(result,'$.metrics.reason')='custom_frame_report_missing') THEN result
                     END AS comparison_result,
                     CASE WHEN json_type(summary,'$.comparisonBlocker') IS NULL
                               OR ((json_type(summary,'$.deviceComparisonKey') IS NULL
                                    OR json_type(summary,'$.applicationComparisonKey') IS NULL
                                    OR json_type(summary,'$.deviceComparisonEvidence') IS NULL)
                                   AND json_type(result,'$.benchmarkSuite')='object')
                          THEN json_remove(result,'$.metrics.samples','$.metrics.frameTimeline','$.metrics.targetLiveness')
                     END AS device_comparison_result"""
        filter_sql = "1=1" if manage else "visible=1"
        scope, scope_params = application_filter(context)
        if scenario:
            scope += " AND json_extract(summary,'$.scenario')=? AND json_extract(summary,'$.scenarioVersion')=?"
            scope_params += scenario
        if manage and filters:
            columns_by_name = {"computer": "computer_key", "application": "json_extract(summary,'$.target')",
                               "period": "runs.sprint_id"}
            for field, value in filters.items():
                if ((field == "computer" and value == "~unreported")
                        or (field == "period" and value == "~standalone")):
                    value = None
                scope += f" AND {columns_by_name[field]} IS ?"
                scope_params += (value,)
        with _connection(self.path) as db:
            cursor_sql = ""
            params = list(scope_params)
            if after:
                db.execute("BEGIN")
                cursor = db.execute(
                    f"SELECT recorded_utc,id FROM runs WHERE {filter_sql} {scope} AND id=?", (*scope_params, after),
                ).fetchone()
                if not cursor:
                    return None
                cursor_sql = "AND (recorded_utc < ? OR (recorded_utc = ? AND runs.id > ?))"
                params.extend((cursor["recorded_utc"], cursor["recorded_utc"], cursor["id"]))
            return db.execute(
                f"""SELECT {columns} FROM runs LEFT JOIN sprints ON runs.sprint_id=sprints.id
                    WHERE {filter_sql} {scope} {cursor_sql} ORDER BY recorded_utc DESC,runs.id LIMIT ?""",
                (*params, limit),
            ).fetchall()

    def list_computers(self, include_hardware, *, context=None):
        scope, scope_params = application_filter(context)
        snapshot_columns = ""
        snapshot_join = ""
        if include_hardware:
            snapshot_columns = ", snapshot.id AS hardware_run_id, snapshot.recorded_utc AS hardware_recorded_utc, snapshot.hardware_snapshot"
            snapshot_join = f"""
                JOIN runs AS snapshot ON snapshot.id = (
                    SELECT id FROM runs WHERE visible=1 AND computer_key=named.computer_key {scope}
                    ORDER BY hardware_priority DESC,recorded_utc DESC,id LIMIT 1
                )
            """
        # Fetch only the latest run and one hardware snapshot per computer within the requested scope.
        with _connection(self.path) as db:
            return db.execute(
                f"""WITH named AS (
                        SELECT computer_key,count(*) AS run_count FROM runs
                        WHERE visible=1 AND computer_key IS NOT NULL {scope} GROUP BY computer_key
                    )
                    SELECT latest.computer_name,latest.id,latest.recorded_utc,named.run_count {snapshot_columns}
                    FROM named
                    JOIN runs AS latest ON latest.id = (
                        SELECT id FROM runs WHERE visible=1 AND computer_key=named.computer_key {scope}
                        ORDER BY recorded_utc DESC,id LIMIT 1
                    )
                    {snapshot_join}
                    ORDER BY named.computer_key""",
                scope_params * (3 if include_hardware else 2),
            ).fetchall()

    def detail(self, run_id, manage):
        with _connection(self.path) as db:
            db.execute("BEGIN")
            row = db.execute(
                """SELECT runs.id,recorded_utc,visible,image_published,summary,result,image IS NOT NULL AS capture_available,
                          application_id,sprint_id,sprints.name AS sprint_name
                   FROM runs LEFT JOIN sprints ON runs.sprint_id=sprints.id
                   WHERE runs.id=? AND (visible=1 OR ?)""",
                (run_id, manage),
            ).fetchone()
            if row is None:
                return None
            result = json.loads(row["result"])
            if not result["settings"].get("comparison"):
                return row
            context = repetition_context(result, effective_fps(result["metrics"], result["settings"].get("durationMs")))
            related = db.execute(
                """SELECT result FROM runs WHERE (visible=1 OR ?)
                   AND json_extract(result,'$.benchmarkSuite.id')=? AND application_id IS ?""",
                (manage, result["benchmarkSuite"]["id"], row["application_id"]),
            )
            peers = []
            groups = repetition_groups((json.loads(body) for (body,) in related),
                                       peers=peers if manage else None, group=context["group"])
            return dict(row, repetition_statistics=groups.get(context["group"], repetition_statistics([])),
                        repetition_peers=peers)

    def image(self, run_id):
        with _connection(self.path) as db:
            row = db.execute("SELECT image FROM runs WHERE id=? AND visible=1 AND image_published=1", (run_id,)).fetchone()
            return row["image"] if row else None

    @classmethod
    def _require_admin(cls, db, token, username):
        session = cls._session(db, token)
        if not session or session["user"] != username or session["role"] != "admin" or session["passwordChangeRequired"]:
            raise AccessChanged("The administrator session has expired.")

    @contextmanager
    def report_snapshot(self, username, token):
        """Authorize and read data from the same SQLite snapshot."""
        with _connection(self.path, readonly=True) as db:
            db.execute("BEGIN")
            self._require_admin(db, token, username)
            yield db

    def record_security_event(self, action, actor, ip, code, status):
        with _connection(self.path) as db, db:
            # Only this writer adds rows, so a primary key cutoff retains a fixed event count.
            inserted = db.execute(
                "INSERT INTO security_events(at,action,actor,ip,code,status) VALUES(?,?,?,?,?,?)",
                (now_utc(), action, actor, ip, code, status),
            )
            db.execute("DELETE FROM security_events WHERE id<=?", (inserted.lastrowid - SECURITY_EVENT_LIMIT,))

    def security_events(self, username, token, before=None, action=None, outcome=None):
        conditions = []
        parameters = []
        if before is not None:
            conditions.append("id < ?")
            parameters.append(before)
        if action is not None:
            if action not in SECURITY_ACTIONS:
                raise StoreError("Invalid security activity action.")
            conditions.append("action = ?")
            parameters.append(action)
        if outcome is not None:
            if outcome not in ("success", "failure"):
                raise StoreError("Invalid security activity outcome.")
            conditions.append("status BETWEEN 200 AND 299" if outcome == "success" else "status NOT BETWEEN 200 AND 299")
        where = "WHERE " + " AND ".join(conditions) if conditions else ""
        with self.report_snapshot(username, token) as db:
            rows = db.execute(
                f"SELECT id,at,action,actor,ip,code,status FROM security_events {where} ORDER BY id DESC LIMIT ?",
                (*parameters, SECURITY_EVENT_PAGE + 1),
            ).fetchall()
        events = [
            {**row, "outcome": "success" if 200 <= row["status"] < 300 else "failure"}
            for row in rows[:SECURITY_EVENT_PAGE]
        ]
        return {
            "events": events,
            "nextBefore": events[-1]["id"] if len(rows) > SECURITY_EVENT_PAGE else None,
        }

    def active_bundle(self):
        with _connection(self.path, readonly=True) as db:
            row = db.execute("SELECT sha256,version,name,bytes FROM client_bundles WHERE id=1").fetchone()
            return dict(row) if row else None

    def target_catalog(self, include_hidden=False, configured_targets=(), *, context=None, configured_scenarios=()):
        from .targets import catalog

        with _connection(self.path, readonly=True) as db:
            db.execute("BEGIN")
            return catalog(db, include_hidden, configured_targets, context=context, configured_scenarios=configured_scenarios)

    def contexts(self, configured_targets=()):
        from .targets import contexts

        with _connection(self.path, readonly=True) as db:
            db.execute("BEGIN")
            return contexts(db, configured_targets)

    def admin_catalog(self, username, token, *, configured_targets=(), configured_scenarios=()):
        with self.report_snapshot(username, token) as db:
            return _catalog_response(_admin_catalog(db, configured_targets, configured_scenarios))

    def set_catalog_archive(self, key, archived, username, token, *, configured_targets=(), configured_scenarios=()):
        with _connection(self.path) as db, db:
            db.execute("BEGIN IMMEDIATE")
            self._require_admin(db, token, username)
            entries = _admin_catalog(db, configured_targets, configured_scenarios)
            entry = entries.get(key)
            if entry is None:
                return None
            if entry["archived"] != archived:
                if archived:
                    db.execute("INSERT INTO catalog_archives(kind,entry_id,version,name) VALUES(?,?,?,?)",
                               (*key, entry["name"]))
                else:
                    db.execute("DELETE FROM catalog_archives WHERE kind=? AND entry_id=? AND version=?", key)
                    if not entry["shipped"]:
                        del entries[key]
                entry["archived"] = archived
                detail = json.dumps({"kind": key[0], "id": key[1], "version": key[2]})
                _audit(db, f"session:{username}", "archive_catalog_entry" if archived else "restore_catalog_entry",
                       detail=detail)
            return _catalog_response(entries)

    def backfill_bundle_targets(self, digest, targets):
        from .targets import save_targets

        with _connection(self.path) as db, db:
            db.execute("BEGIN IMMEDIATE")
            if (db.execute("SELECT 1 FROM client_bundles WHERE id=1 AND sha256=?", (digest,)).fetchone()
                    and not db.execute("SELECT 1 FROM bundle_targets WHERE current_bundle=1 LIMIT 1").fetchone()):
                save_targets(db, targets)

    def bundle_drop_state(self, path_key):
        with _connection(self.path, readonly=True) as db:
            row = db.execute("SELECT stamp,sha256 FROM bundle_drops WHERE path_key=?", (path_key,)).fetchone()
            return dict(row) if row else None

    def bundle_published_at(self):
        with _connection(self.path, readonly=True) as db:
            row = db.execute("SELECT at FROM audit WHERE action='publish_client_bundle' ORDER BY id DESC LIMIT 1").fetchone()
            return datetime.fromisoformat(row["at"]).timestamp() if row else None

    def activate_bundle(self, username, token, info, scenarios, install_archive=None, *, fallback_scenarios=(),
                        targets=(), drop=None, release=None):
        from .client_releases import ReleaseConflict
        from .scenarios import store_bundle_scenarios
        from .targets import save_targets

        digest = info["sha256"]
        with _connection(self.path) as db, db:
            db.execute("BEGIN IMMEDIATE")
            active = db.execute("SELECT sha256 FROM client_bundles WHERE id=1").fetchone()
            if drop is None:
                self._require_admin(db, token, username)
                actor = f"session:{username}"
            else:
                path_key, stamp, expected_digest = drop
                previous = db.execute("SELECT sha256 FROM bundle_drops WHERE path_key=?", (path_key,)).fetchone()
                db.execute("""INSERT INTO bundle_drops VALUES(?,?,?) ON CONFLICT(path_key) DO UPDATE SET
                              stamp=excluded.stamp,sha256=excluded.sha256""", (path_key, stamp, digest))
                active_digest = active["sha256"] if active else None
                if active_digest != expected_digest or (previous and previous["sha256"] == digest and active_digest != digest):
                    return False
                actor = "local-file"
            managed = db.execute("SELECT draft,job,active FROM client_releases WHERE id=1").fetchone()
            if release is None and managed and managed["active"]:
                if drop is not None:
                    return False
                raise ReleaseConflict("Use Client releases to publish a new client release.")
            if release is not None:
                job = json.loads(managed["job"]) if managed and managed["job"] else None
                if (not job or job["state"] != "ready" or job["id"] != release["id"]
                        or job["revision"] != release["revision"]
                        or json.loads(managed["draft"])["revision"] != release["revision"]):
                    raise ReleaseConflict("The draft changed. Prepare the current draft before publishing.")
                if managed["active"] and json.loads(managed["active"])["id"] == release["id"]:
                    return False
                db.execute("UPDATE client_releases SET active=? WHERE id=1", (json.dumps(release),))
            if active and active["sha256"] == digest:
                if scenarios:
                    store_bundle_scenarios(db, scenarios)
                if targets:
                    save_targets(db, targets)
                if install_archive is not None:
                    install_archive()
                if release is not None:
                    _audit(db, actor, "publish_client_bundle", detail=digest)
                return release is not None
            store_bundle_scenarios(db, scenarios, fallback_scenarios=fallback_scenarios if active is None else ())
            db.execute("UPDATE bundle_targets SET current_bundle=0 WHERE current_bundle=1")
            save_targets(db, targets)
            db.execute(
                """INSERT INTO client_bundles(id,sha256,version,name,bytes) VALUES(1,?,?,?,?)
                   ON CONFLICT(id) DO UPDATE SET sha256=excluded.sha256,version=excluded.version,
                                                 name=excluded.name,bytes=excluded.bytes""",
                (digest, info["version"], info["name"], info["bytes"]),
            )
            _audit(db, actor, "publish_client_bundle", detail=digest)
            # Make the immutable archive available before committing its database pointer.
            if install_archive is not None:
                install_archive()
            return True

    def publish(self, run_id, settings, username, token):
        with _connection(self.path) as db, db:
            db.execute("BEGIN IMMEDIATE")
            self._require_admin(db, token, username)
            return self._publish(db, run_id, settings, f"session:{username}")

    def publish_runs(self, run_ids, username, token):
        published = 0
        actor = f"session:{username}"
        with _connection(self.path) as db, db:
            db.execute("BEGIN IMMEDIATE")
            self._require_admin(db, token, username)
            for run_id in run_ids:
                if db.execute("UPDATE runs SET visible=1 WHERE id=? AND visible=0", (run_id,)).rowcount:
                    published += 1
                    _audit(db, actor, "visibility", run_id, json.dumps({"visible": True, "imagePublished": False}))
        return published

    def publish_local(self, run_id):
        with _connection(self.path) as db, db:
            db.execute("BEGIN IMMEDIATE")
            return self._publish(db, run_id, {"visible": True}, "local-cli")

    def publish_visible_captures(self):
        with _connection(self.path) as db, db:
            db.execute("BEGIN IMMEDIATE")
            rows = db.execute(
                "SELECT id FROM runs WHERE visible=1 AND image_published=0 AND image IS NOT NULL"
            ).fetchall()
            for row in rows:
                self._publish(db, row["id"], {"imagePublished": True}, "local-cli")
            return len(rows)

    @staticmethod
    def _publish(db, run_id, settings, actor):
        row = db.execute(
            "SELECT visible,image_published,image IS NOT NULL AS capture_available FROM runs WHERE id=?", (run_id,)
        ).fetchone()
        if not row:
            return False
        visible = settings.get("visible", bool(row["visible"]))
        image_published = settings.get("imagePublished", bool(row["image_published"]))
        if settings.get("imagePublished") and (not visible or not row["capture_available"]):
            raise StoreError("Publish the run and ensure it contains a PNG before publishing its screenshot.")
        image_published = visible and image_published
        db.execute("UPDATE runs SET visible=?,image_published=? WHERE id=?", (visible, image_published, run_id))
        changes = {"visible": visible, "imagePublished": image_published}
        _audit(db, actor, "visibility", run_id, json.dumps(changes))
        return changes

    def delete(self, run_id, username, token):
        return bool(self.delete_runs((run_id,), username, token))

    def delete_runs(self, run_ids, username, token):
        deleted = []
        actor = f"session:{username}"
        with _connection(self.path) as db, db:
            db.execute("BEGIN IMMEDIATE")
            self._require_admin(db, token, username)
            for run_id in run_ids:
                if db.execute("DELETE FROM runs WHERE id=?", (run_id,)).rowcount:
                    deleted.append(run_id)
                    _audit(db, actor, "delete", run_id)
        return deleted

    def backup(self, path, username, token):
        with _connection(self.path) as db:
            with db:
                db.execute("BEGIN IMMEDIATE")
                self._require_admin(db, token, username)
                _audit(db, f"session:{username}", "backup")
            with _connection(path) as target:
                db.backup(target)
                with target:
                    target.execute("DELETE FROM sessions")
                target.execute("VACUUM")

    def export_metrics(self, path, username=None, token=None):
        with _new_database(path) as pending, _connection(pending) as export, _connection(self.path) as source:
            with source:
                source.execute("BEGIN IMMEDIATE")
                actor = f"session:{username}" if username is not None else "local-cli"
                if username is not None:
                    self._require_admin(source, token, username)
                _audit(source, actor, "export_metrics")
            # One read transaction fixes the publication flags and package data for the entire export.
            source.execute("BEGIN")
            with export:
                export.execute("BEGIN IMMEDIATE")
                export.execute(f"PRAGMA application_id={METRICS_APPLICATION_ID}")
                export.execute(f"PRAGMA user_version={METRICS_VERSION}")
                export.execute(METRICS_SPRINTS)
                export.execute(METRICS_SPRINT_RELEASES)
                export.execute(METRICS_POLICY)
                export.execute(METRICS_SECURITY)
                export.execute(METRICS_MACHINE_PUBLICATION)
                export.execute(METRICS_SCENARIOS)
                export.execute(METRICS_BUNDLE_SCENARIOS)
                export.execute(METRICS_TARGETS)
                export.execute(METRICS_TABLE)
                export.executemany(
                    "INSERT INTO benchmark_sprints VALUES(?,?,?,?)",
                    source.execute("SELECT id,name,start_date,end_date FROM sprints"),
                )
                export.executemany(
                    "INSERT INTO benchmark_sprint_releases VALUES(?,?,?)",
                    source.execute("SELECT sprint_id,snapshot,grace_days FROM sprint_releases"),
                )
                export.executemany(
                    "INSERT INTO benchmark_upload_policy VALUES(?,?)",
                    source.execute("SELECT id,enabled FROM upload_policy"),
                )
                export.executemany(
                    "INSERT INTO benchmark_security_policy VALUES(?,?)",
                    source.execute("SELECT id,public_hardware FROM security_policy"),
                )
                export.executemany(
                    "INSERT INTO benchmark_machine_publication_policy VALUES(?,?)",
                    source.execute("SELECT id,enabled FROM machine_publication_policy"),
                )
                export.executemany(
                    "INSERT INTO benchmark_scenario_references VALUES(?,?,?,?)",
                    source.execute("SELECT scenario_id,version,metadata,image FROM scenario_references"),
                )
                export.executemany(
                    "INSERT INTO benchmark_bundle_scenarios VALUES(?,?,?,?,?)",
                    source.execute("SELECT scenario_id,version,metadata,image,definition_hash FROM bundle_scenarios"),
                )
                export.executemany(
                    "INSERT INTO benchmark_targets VALUES(?,?,?)",
                    source.execute("SELECT target_id,version,metadata FROM bundle_targets"),
                )
                export.executemany(
                    "INSERT INTO benchmark_runs VALUES(?,?,?,?,?,?)",
                    source.execute("SELECT id,content_hash,visible,image_published,package,sprint_id FROM runs"),
                )

    @staticmethod
    def _restore_catalog(source, target, version):
        policy = [tuple(row) for row in source.execute("SELECT id,enabled FROM benchmark_upload_policy")]
        if policy not in ([(1, 0)], [(1, 1)]):
            raise StoreError("The metrics export contains an invalid upload policy.")
        target.execute("UPDATE upload_policy SET enabled=? WHERE id=1", (policy[0][1],))
        for row in source.execute("SELECT id,name,start_date,end_date FROM benchmark_sprints"):
            sprint_id = row["id"]
            if str(UUID(sprint_id)) != sprint_id:
                raise StoreError("The metrics export contains an invalid benchmark period ID.")
            name, start, end = _sprint_fields(row["name"], row["start_date"], row["end_date"])
            _ensure_window_available(target, start, end, sprint_id)
            target.execute("INSERT INTO sprints(id,name,start_date,end_date) VALUES(?,?,?,?)", (sprint_id, name, start, end))
        Store._restore_references(source, target, bundled=False)
        if version >= 4:
            Store._restore_references(source, target, bundled=True)
        if version >= 7:
            from .client_releases import check_period_snapshot

            for row in source.execute("SELECT sprint_id,snapshot,grace_days FROM benchmark_sprint_releases"):
                try:
                    check_period_snapshot(json.loads(row["snapshot"]))
                    _grace_days(row["grace_days"])
                    target.execute("INSERT INTO sprint_releases VALUES(?,?,?)", tuple(row))
                except (StoreError, sqlite3.IntegrityError, AttributeError, ValueError, KeyError, IndexError, TypeError) as error:
                    raise StoreError("The metrics export contains invalid benchmark period releases.") from error

    @staticmethod
    def _restore_references(source, target, *, bundled):
        from .scenarios import IMAGE_LIMIT, TEXT_LIMIT, validate_catalog_reference, validate_stored

        table = "bundle_scenarios" if bundled else "scenario_references"
        fingerprint = "definition_hash" if bundled else "NULL AS definition_hash"
        for row in source.execute(
            f"""SELECT scenario_id,version,{fingerprint},
                      length(CAST(metadata AS BLOB)) AS metadata_size,length(image) AS image_size,
                      CASE WHEN typeof(metadata)='text' AND length(CAST(metadata AS BLOB))<=? THEN metadata END AS metadata,
                      CASE WHEN typeof(image)='blob' AND length(image)<=? THEN image END AS image
               FROM benchmark_{table}""",
            (TEXT_LIMIT, IMAGE_LIMIT),
        ):
            if ((row["metadata_size"] is not None and row["metadata"] is None)
                    or (row["image_size"] is not None and row["image"] is None)):
                raise StoreError("The metrics export contains an invalid scenario reference.")
            key = (row["scenario_id"], row["version"])
            if bundled:
                reference, image = validate_catalog_reference(strict_json(row["metadata"].encode()), row["image"])
                digest = row["definition_hash"]
                if (reference["id"], reference["version"]) != key or (
                    not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest)
                ):
                    raise StoreError("The metrics export contains an invalid bundle scenario.")
                target.execute(
                    "INSERT INTO bundle_scenarios(scenario_id,version,metadata,image,definition_hash) VALUES(?,?,?,?,?)",
                    (*key, row["metadata"], image, digest),
                )
            else:
                validate_stored(*key, row["metadata"], row["image"])
                target.execute(
                    "INSERT INTO scenario_references(scenario_id,version,metadata,image) VALUES(?,?,?,?)",
                    (*key, row["metadata"], row["image"]),
                )

    @staticmethod
    def restore_metrics(seed, destination):
        # Read a standalone export and rebuild derived columns from validated original result ZIPs.
        with _new_database(destination) as pending, _connection(seed, readonly=True) as source:
            source.execute("BEGIN")
            application_id = source.execute("PRAGMA application_id").fetchone()[0]
            version = source.execute("PRAGMA user_version").fetchone()[0]
            objects = {tuple(row) for row in source.execute("SELECT type,name,sql FROM sqlite_schema")}
            catalog = {
                ("table", "benchmark_runs", METRICS_TABLE),
                ("table", "benchmark_sprints", METRICS_SPRINTS),
                ("table", "benchmark_upload_policy", METRICS_POLICY),
                ("table", "benchmark_scenario_references", METRICS_SCENARIOS),
            }
            current = catalog | {("table", "benchmark_security_policy", METRICS_SECURITY)}
            supported = {
                1: {("table", "benchmark_runs", LEGACY_METRICS_TABLE)},
                2: catalog,
                3: current,
                4: current | {("table", "benchmark_bundle_scenarios", METRICS_BUNDLE_SCENARIOS)},
            }
            supported[5] = supported[4] | {("table", "benchmark_targets", METRICS_TARGETS)}
            supported[6] = supported[5] | {("table", "benchmark_machine_publication_policy", METRICS_MACHINE_PUBLICATION)}
            supported[7] = supported[6] | {("table", "benchmark_sprint_releases", METRICS_SPRINT_RELEASES)}
            if application_id != METRICS_APPLICATION_ID or version not in supported or objects != supported[version]:
                raise StoreError("Choose a supported Benchmark Studio metrics export.")
            if source.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                raise StoreError("The metrics export failed the SQLite integrity check.")
            sprint_column = "sprint_id" if version >= 2 else "NULL AS sprint_id"
            rows = source.execute(
                f"""SELECT id,content_hash,visible,image_published,{sprint_column},
                           CASE WHEN typeof(package) = 'blob' AND length(package) <= ? THEN package END AS package
                    FROM benchmark_runs""",
                (ZIP_LIMIT,),
            )
            with _connection(pending) as target:
                target.executescript(SCHEMA)
                with target:
                    target.execute("BEGIN IMMEDIATE")
                    target.execute(f"PRAGMA user_version={SCHEMA_VERSION}")
                    if version >= 2:
                        Store._restore_catalog(source, target, version)
                    if version >= 5:
                        from .targets import save_targets

                        for row in source.execute("""SELECT target_id,version,
                                CASE WHEN length(CAST(metadata AS BLOB))<=262144 THEN metadata END AS metadata
                                FROM benchmark_targets"""):
                            if not isinstance(row["metadata"], str):
                                raise StoreError("Invalid target application metadata in the metrics export.")
                            data = strict_json(row["metadata"].encode())
                            if not isinstance(data, dict) or (data.get("id"), data.get("version")) != (row["target_id"], row["version"]):
                                raise StoreError("The target metadata does not match its key.")
                            save_targets(target, [data], current=False)
                    if version >= 3:
                        policy = [tuple(row) for row in source.execute("SELECT id,public_hardware FROM benchmark_security_policy")]
                        if policy not in ([], [(1, 0)], [(1, 1)]):
                            raise StoreError("The metrics export contains an invalid hardware visibility setting.")
                        target.executemany("INSERT INTO security_policy(id,public_hardware) VALUES(?,?)", policy)
                    if version >= 6:
                        policy = [tuple(row) for row in source.execute("SELECT id,enabled FROM benchmark_machine_publication_policy")]
                        if policy not in ([], [(1, 0)], [(1, 1)]):
                            raise StoreError("The metrics export contains an invalid machine publication setting.")
                        target.executemany("INSERT INTO machine_publication_policy(id,enabled) VALUES(?,?)", policy)
                    for row in rows:
                        package = row["package"]
                        if package is None:
                            raise StoreError("The metrics export contains an invalid result archive.")
                        parsed = read_package(package)
                        result, _, content_hash, image = parsed
                        if (result["runId"] != row["id"] or content_hash != row["content_hash"]
                                or row["visible"] not in (0, 1) or row["image_published"] not in (0, 1)
                                or row["image_published"] and (not row["visible"] or image is None)):
                            raise StoreError("A metrics export entry does not match its original result archive.")
                        sprint_id = row["sprint_id"]
                        if sprint_id is not None and not target.execute("SELECT 1 FROM sprints WHERE id=?", (sprint_id,)).fetchone():
                            raise StoreError("A run in the metrics export refers to an unknown benchmark period.")
                        _insert_run(target, package, parsed, row["visible"], row["image_published"], sprint_id)
                    _audit(target, "local-cli", "restore_metrics")

    @classmethod
    def restore(cls, backup, destination):
        backup = Path(backup)
        destination = Path(destination)
        if destination.exists():
            raise StoreError("Restore the backup to an unused database path.")
        with _connection(backup, readonly=True) as source:
            version = source.execute("PRAGMA user_version").fetchone()[0]
            tables = {row[0] for row in source.execute("SELECT name FROM sqlite_schema WHERE type='table'")}
            expected = {"users", "sessions", "machines", "runs", "audit"}
            if version >= 4:
                expected.update({"sprints", "upload_policy", "scenario_references"})
            if version >= 5:
                expected.add("security_policy")
            if version >= 6:
                expected.add("security_events")
            if version >= 7:
                expected.update({"client_bundles", "bundle_scenarios"})
            if version >= 8:
                expected.update({"bundle_targets", "bundle_drops", "run_targets"})
            if version >= 9:
                expected.update({"upload_cooldown", "upload_senders", "upload_suites"})
            if version >= 10:
                expected.add("suite_receipts")
            if version >= 11:
                expected.add("machine_pairings")
            if version >= 14:
                expected.add("machine_publication_policy")
            if version >= 16:
                expected.add("catalog_archives")
            if version >= 17:
                expected.update({"client_components", "client_releases"})
            if version >= 18:
                expected.add("sprint_releases")
            if version >= 20:
                expected.add("upload_cooldown_scopes")
            if not 1 <= version <= SCHEMA_VERSION or tables != expected:
                raise StoreError("Choose a supported Benchmark Studio server backup.")
            if source.execute("PRAGMA quick_check").fetchone()[0] != "ok":
                raise StoreError("The backup failed the SQLite integrity check.")
            if version >= 16:
                definition = source.execute("SELECT sql FROM sqlite_schema WHERE name='catalog_archives'").fetchone()[0]
                if definition != CATALOG_ARCHIVES_SCHEMA.replace("IF NOT EXISTS ", "") or any(
                    not valid_catalog_key(row[0], row[1], row[2]) or not isinstance(row[3], str) or not row[3].strip()
                    for row in source.execute("SELECT kind,entry_id,version,name FROM catalog_archives")
                ):
                    raise StoreError("The backup contains an invalid catalog archive.")
            if version >= 17:
                from .client_releases import validate_backup

                validate_backup(source)
            if version >= 18:
                from .client_releases import check_period_snapshot

                try:
                    for row in source.execute("SELECT snapshot,grace_days FROM sprint_releases"):
                        check_period_snapshot(json.loads(row["snapshot"]))
                        _grace_days(row["grace_days"])
                except (StoreError, AttributeError, ValueError, KeyError, IndexError, TypeError) as error:
                    raise StoreError("The backup contains invalid benchmark period releases.") from error
            with _new_database(destination) as pending, _connection(pending) as target:
                source.backup(target)
                with target:
                    target.execute("DELETE FROM sessions")
                    if version >= 11:
                        target.execute("DELETE FROM machine_pairings")
                    _audit(target, "local-cli", "restore")
