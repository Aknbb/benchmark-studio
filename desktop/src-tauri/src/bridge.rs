use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    env, fs,
    io::{BufRead, BufReader, Read, Write},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{SystemTime, UNIX_EPOCH},
};

pub fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}
type Reply<T> = Result<T, String>;
const HIDDEN: u32 = 0x08000000;

pub fn root() -> Reply<PathBuf> {
    env::current_exe()
        .map_err(error)?
        .parent()
        .map(Path::to_owned)
        .ok_or_else(|| "missing_engine".into())
}

pub fn engine(dir: &Path, verb: &str) -> Reply<Command> {
    let exe = dir.join("benchmark-studio.exe");
    if !exe.is_file() {
        return Err("missing_engine".into());
    }
    let mut cmd = Command::new(exe);
    cmd.current_dir(dir)
        .creation_flags(HIDDEN)
        .stdin(Stdio::null())
        .arg(verb)
        .arg("--root")
        .arg(dir);
    Ok(cmd)
}

fn windows() -> Reply<PathBuf> {
    env::var_os("SystemRoot")
        .map(PathBuf::from)
        .ok_or_else(|| "missing_windows".into())
}

pub fn local_report(dir: &Path, lang: &str) -> Reply<Command> {
    // Skip launching a browser on a fresh installation. The runner still owns
    // archive discovery and validation once there is anything to inspect.
    match fs::read_dir(dir.join("results")) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err("empty".into()),
        Err(e) => return Err(error(e)),
        Ok(mut entries) => {
            entries.next().ok_or("empty")?.map_err(error)?;
        }
    }
    let mut cmd = engine(dir, "local-results")?;
    cmd.args(["--language", if lang == "tr" { "tr" } else { "en" }]);
    Ok(cmd)
}

fn suite_archive(dir: &Path, id: &str, for_upload: bool) -> Reply<PathBuf> {
    let history = sessions(dir)?;
    let session = history["sessions"]
        .as_array()
        .and_then(|arr| arr.iter().find(|s| s["suiteId"] == id))
        .ok_or("invalid_session")?;
    if for_upload && (session["sent"] == true || session["hasDeletedMeasurement"] == true) {
        return Err("locked".into());
    }
    let path = Path::new(session["path"].as_str().ok_or("invalid_session")?);
    let archive = path.join(format!("{id}.benchmark-suite.zip"));
    if session["archived"] != true || !archive.is_file() {
        return Err("empty".into());
    }
    // local-sessions uses verbatim Windows paths. PowerShell 5.1 validates ordinary
    // paths against the package root, so reconstruct only the verified suffix.
    let results = dir.join("results");
    let canonical = archive.canonicalize().map_err(error)?;
    let relative = canonical
        .strip_prefix(results.canonicalize().map_err(error)?)
        .map_err(|_| "invalid_session")?;
    if canonical != archive {
        return Err("invalid_session".into());
    }
    Ok(results.join(relative))
}

pub fn results_folder(dir: &Path, suite: Option<&str>) -> Reply<Command> {
    let results = dir.join("results");
    if !results.is_dir() {
        return Err("empty".into());
    }
    let mut cmd = Command::new(windows()?.join("explorer.exe"));
    if let Some(id) = suite {
        cmd.arg("/select,").arg(suite_archive(dir, id, false)?);
    } else {
        cmd.arg(results);
    }
    Ok(cmd)
}

fn output(cmd: &mut Command) -> Reply<Vec<u8>> {
    let value = cmd.output().map_err(error)?;
    if !value.status.success() {
        return Err(String::from_utf8_lossy(&value.stderr)
            .trim()
            .chars()
            .take(700)
            .collect());
    }
    Ok(value.stdout)
}

fn read_json(mut cmd: Command) -> Reply<Value> {
    serde_json::from_slice(&output(&mut cmd)?).map_err(error)
}

fn settings(dir: &Path, name: &str) -> Reply<Value> {
    let path = dir.join(name);
    if !path.is_file() {
        return Ok(Value::Null);
    }
    if path.metadata().map_err(error)?.len() > 1048576 {
        return Err("invalid_config".into());
    }
    let raw = fs::read(path).map_err(error)?;
    serde_json::from_slice(raw.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&raw)).map_err(error)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FpsPolicy {
    PresentMon,
    Application,
}

impl FpsPolicy {
    // This is a package setting, not a webview parameter. Capture it once per launch.
    pub fn load(dir: &Path) -> Reply<Self> {
        let path = dir.join("fps.json");
        if !path.try_exists().map_err(error)? {
            return Ok(Self::PresentMon);
        }
        let config = settings(dir, "fps.json").map_err(|_| "invalid_fps_config")?;
        match config["useCustomFps"].as_bool() {
            Some(true) => Ok(Self::Application),
            Some(false) => Ok(Self::PresentMon),
            None => Err("invalid_fps_config".into()),
        }
    }
    fn method(self) -> &'static str {
        match self {
            Self::PresentMon => "presentmon",
            Self::Application => "custom",
        }
    }
}

pub fn catalog(dir: &Path, fps: FpsPolicy) -> Reply<Value> {
    let mut data = read_json(engine(dir, "list")?).map_err(|message| {
        if message.contains("scenario-policy.json") {
            "invalid_scenario_policy".to_owned()
        } else {
            message
        }
    })?;
    // An older runner cannot enforce a mandatory catalog. Never silently enable selection.
    if dir
        .join("scenario-policy.json")
        .try_exists()
        .map_err(error)?
        && data["requireAllScenarios"] != true
        && settings(dir, "scenario-policy.json").map_err(|_| "invalid_scenario_policy")?
            ["requireAllScenarios"]
            != false
    {
        return Err("invalid_scenario_policy".into());
    }
    data["sets"] = settings(dir, "profiles/scenario-sets.json")?;
    data["embedded"] = settings(dir, "profiles/embedded-benchmark.json")?;
    data["custom"] = json!(fps == FpsPolicy::Application);
    Ok(data)
}

fn package_script(dir: &Path, file: &str) -> Reply<Command> {
    let mut cmd = Command::new(windows()?.join("System32/WindowsPowerShell/v1.0/powershell.exe"));
    cmd.current_dir(dir)
        .creation_flags(HIDDEN)
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
        ])
        .arg(dir.join("scripts").join(file));
    Ok(cmd)
}

pub fn open_dashboard(dir: &Path, lang: &str) -> Reply<()> {
    launch_dashboard(dir, lang, false, None)
}

pub fn open_panel(dir: &Path, lang: &str, run: Option<&str>) -> Reply<()> {
    launch_dashboard(dir, lang, true, run)
}

fn launch_dashboard(dir: &Path, lang: &str, measurements: bool, run: Option<&str>) -> Reply<()> {
    let mut cmd = package_script(dir, "open-dashboard.ps1")?;
    if measurements {
        cmd.arg("-Measurements");
    }
    if let Some(id) = run {
        if id.len() != 36
            || !id.bytes().enumerate().all(|(i, c)| {
                if matches!(i, 8 | 13 | 18 | 23) {
                    c == b'-'
                } else {
                    c.is_ascii_hexdigit()
                }
            })
        {
            return Err("invalid_selection".into());
        }
        cmd.args(["-RunId", id]);
    }
    let status = cmd
        .args(["-Language", if lang == "tr" { "tr" } else { "en" }])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|_| "panel_failed")?;
    match status.code() {
        Some(0) => Ok(()),
        Some(10) => Err("panel_address".into()),
        Some(11) => Err("panel_preference".into()),
        _ => Err("panel_failed".into()),
    }
}

// One request and one event. Credentials stay inside the Windows worker.
fn transfer_event(dir: &Path, request: Value) -> Reply<Value> {
    let mut worker = package_script(dir, "ui-upload.ps1")?
        .arg("-Root")
        .arg(dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "submission_failed")?;
    let mut input = worker.stdin.take().ok_or("submission_failed")?;
    let sent = writeln!(input, "{request}");
    drop(input);
    let response = worker.wait_with_output().map_err(|_| "submission_failed")?;
    sent.map_err(|_| "submission_failed")?;
    let event: Value = serde_json::from_slice(&response.stdout).map_err(|_| "submission_failed")?;
    if !response.status.success() || matches!(event["type"].as_str(), Some("error" | "rejected")) {
        let code = event["code"].as_str().unwrap_or("submission_failed");
        if code == "upload_cooldown" {
            if let Some(seconds) = event["retryAfterSeconds"].as_u64() {
                return Err(format!("upload_cooldown:{seconds}"));
            }
        }
        return Err(code.to_owned());
    }
    Ok(event)
}

pub fn verify_panel(dir: &Path, address: &str, save: bool) -> Reply<String> {
    if address.is_empty() || address.len() > 2048 || address.chars().any(char::is_control) {
        return Err("panel_address".into());
    }
    let mode = if save { "savePanel" } else { "testPanel" };
    destination_event(dir, json!({"mode":mode,"address":address}))
}

pub fn upload_destination(dir: &Path) -> Reply<String> {
    destination_event(dir, json!({"mode":"destination"}))
}

pub fn panel_settings(dir: &Path, reset: bool) -> Reply<Value> {
    let mode = if reset { "resetPanel" } else { "panelState" };
    let event = transfer_event(dir, json!({"mode":mode}))?;
    if event["type"] != "panel" {
        return Err("panel_preference".into());
    }
    Ok(json!({"destination":event["destination"],"overridden":event["overridden"]==true}))
}

pub fn publication_status(dir: &Path, suite: &str, destination: &str) -> Reply<Value> {
    let event = transfer_event(
        dir,
        json!({"mode":"publication","suite":suite,"destination":destination}),
    )?;
    if event["type"] != "publication" {
        return Err("publication_unavailable".into());
    }
    Ok(
        json!({"publishedCount":event["publishedCount"],"firstPublishedRunId":event["firstPublishedRunId"]}),
    )
}

fn destination_event(dir: &Path, request: Value) -> Reply<String> {
    let event = transfer_event(dir, request)?;
    event["destination"]
        .as_str()
        .filter(|s| !s.is_empty() && event["type"] == "destination")
        .map(str::to_owned)
        .ok_or_else(|| "upload_configuration_invalid".into())
}

pub fn submit_suite(dir: &Path, id: &str, destination: &str) -> Reply<Value> {
    if destination.is_empty() {
        return Err("upload_configuration_invalid".into());
    }
    // Resolve from the runner's inventory, including read-only archives from older clients.
    let archive = suite_archive(dir, id, true).map_err(|_| "invalid_result_path")?;
    let event = transfer_event(
        dir,
        json!({
            "paths":[archive], "destination":destination, "saveReceipt":true
        }),
    )?;
    if event["type"] != "sent" || event["destination"] != destination {
        return Err("unexpected_response".into());
    }
    Ok(json!({
        "count":event["count"], "publishedCount":event["publishedCount"],
        "firstPublishedRunId":event["firstPublishedRunId"],
        "duplicate":event["duplicate"], "receiptSaved":event["receiptSaved"] == true
    }))
}

pub fn check_installation(dir: &Path, java: bool, web: bool) -> Reply<()> {
    if !dir.join("benchmark-studio.exe").is_file() {
        return Err("missing_engine".into());
    }
    if web && !dir.join("runtime/chrome/chrome.exe").is_file() {
        return Err("missing_chrome".into());
    }
    if java {
        let mut paths = vec![dir.join("runtime/bin/javaw.exe")];
        if let Some(home) = env::var_os("JAVA_HOME") {
            paths.push(PathBuf::from(home).join("bin/javaw.exe"));
        }
        if let Some(path) = env::var_os("PATH") {
            paths.extend(env::split_paths(&path).map(|p| p.join("javaw.exe")));
        }
        if !paths.iter().any(|p| p.is_absolute() && p.is_file()) {
            return Err("missing_java".into());
        }
    }
    let folder = dir.join("results");
    fs::create_dir_all(&folder).map_err(|_| "results_read_only")?;
    let probe = folder.join(format!(".studio-write-{}", std::process::id()));
    let file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe)
        .map_err(|_| "results_read_only")?;
    drop(file);
    fs::remove_file(probe).map_err(|_| "results_read_only")?;
    Ok(())
}

pub fn adapters(dir: &Path) -> Reply<Value> {
    let mut items = read_json(package_script(dir, "list-gpus.ps1")?)?;
    for adapter in items.as_array_mut().ok_or("invalid_gpu")? {
        if let Some(map) = adapter.as_object_mut() {
            map.remove("pnpId");
        }
    }
    Ok(items)
}

fn delivery_receipt(path: &Path) -> Option<Value> {
    let meta = path.metadata().ok()?;
    if !meta.is_file() || meta.len() > 4096 {
        return None;
    }
    let saved: Value = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
    let count = saved["count"].as_u64().filter(|n| (1..=4096).contains(n))?;
    Some(json!({
        "count":count, "publishedCount":saved["publishedCount"].as_u64().filter(|n| *n <= count),
        "firstPublishedRunId":saved["firstPublishedRunId"],
        "destination":saved["destination"].as_str().unwrap_or_default(),
        "duplicate":saved["duplicate"] == true, "receiptSaved":true
    }))
}

pub fn sessions(dir: &Path) -> Reply<Value> {
    let mut data = read_json(engine(dir, "local-sessions")?)?;
    for session in data["sessions"].as_array_mut().ok_or("invalid_sessions")? {
        let id = session["suiteId"].as_str().ok_or("invalid_session")?;
        let receipt = dir
            .join("private/ui-submissions")
            .join(format!("{id}.benchmark-suite.zip.sent"));
        session["sent"] = json!(receipt.is_file());
        // Older CLI receipts can be empty. They still lock the submitted archive.
        if let Some(delivery) = delivery_receipt(&receipt) {
            session["delivery"] = delivery;
        }
    }
    Ok(data)
}

// Private work directory owned by a single operation. Never accept a path from the webview.
pub struct Scratch(pub PathBuf);
impl Scratch {
    pub fn new() -> Reply<Self> {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(error)?
            .as_nanos();
        let path = env::temp_dir().join(format!("studio-view-{}-{now}", std::process::id()));
        fs::create_dir(&path).map_err(error)?;
        Ok(Self(path))
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

// Only the local runner reads and verifies archives. Keep paths and device IDs out of the forecast.
fn timing_rows(mut rows: Value, computer: Option<&str>) -> Reply<Value> {
    let rows = rows["runs"].as_array_mut().ok_or("unsupported_report")?;
    rows.retain_mut(|run| {
        if run["status"] != "complete"
            || run["computerName"]
                .as_str()
                .zip(computer)
                .is_some_and(|(a, b)| !a.eq_ignore_ascii_case(b))
        {
            return false;
        }
        if let Some(fields) = run.as_object_mut() {
            fields.retain(|key, _| {
                matches!(
                    key.as_str(),
                    "runId"
                        | "suiteId"
                        | "slot"
                        | "recordedUtc"
                        | "target"
                        | "targetVersion"
                        | "scenario"
                        | "gpu"
                        | "fpsMethod"
                        | "readyMs"
                        | "warmupMs"
                        | "durationMs"
                )
            });
        }
        true
    });
    Ok(Value::Array(std::mem::take(rows)))
}

pub fn timings(dir: &Path) -> Reply<Value> {
    timing_rows(
        read_json(engine(dir, "local-list")?)?,
        env::var("COMPUTERNAME").ok().as_deref(),
    )
}

// A resumed benchmark keeps the interrupted ZIP for local history. In a single
// suite's result view the completed attempt supersedes it for that slot only.
fn hide_superseded_attempts(runs: &mut Vec<Value>) {
    let completed: HashSet<_> = runs
        .iter()
        .filter(|run| run["status"] == "complete")
        .filter_map(|run| run["slot"].as_u64())
        .collect();
    runs.retain(|run| {
        run["status"] == "complete"
            || !run["slot"]
                .as_u64()
                .is_some_and(|slot| completed.contains(&slot))
    });
}

pub fn analysis(dir: &Path, suite: Option<&str>) -> Reply<Value> {
    // Let the same runner verify archives and determine comparable groups and GPU provenance.
    // Read only its JSON payload, never execute markup from a report.
    let work = Scratch::new()?;
    let target = work.0.join("snapshot");
    output(engine(dir, "local-results")?.arg("--output").arg(&target))?;
    let html = fs::read_to_string(target.join("index.html")).map_err(error)?;
    let payload = html
        .split_once("id=\"result-data\">")
        .and_then(|(_, s)| s.split_once("</script>"))
        .ok_or("unsupported_report")?
        .0;
    let mut data: Value = serde_json::from_str(payload).map_err(error)?;
    let mut timing = None;
    let runs = data["runs"].as_array_mut().ok_or("unsupported_report")?;
    if let Some(id) = suite {
        let local = read_json(engine(dir, "local-list")?)?;
        let ids: std::collections::HashMap<_, _> = local["runs"]
            .as_array()
            .ok_or("unsupported_report")?
            .iter()
            .filter(|r| r["suiteId"].as_str() == Some(id))
            .filter_map(|r| Some((r["runId"].as_str()?, r["slot"].as_u64())))
            .collect();
        runs.retain_mut(|run| {
            if let Some(slot) = run["id"].as_str().and_then(|id| ids.get(id)) {
                run["slot"] = json!(slot);
                true
            } else {
                false
            }
        });
        hide_superseded_attempts(runs);
        timing = Some(timing_rows(
            local,
            env::var("COMPUTERNAME").ok().as_deref(),
        )?);
    }
    for run in runs {
        if let Some(obj) = run.as_object_mut() {
            obj.retain(|k, _| {
                matches!(
                    k.as_str(),
                    "id" | "recordedUtc"
                        | "target"
                        | "targetName"
                        | "scenario"
                        | "status"
                        | "slot"
                        | "readyMs"
                        | "warmupMs"
                        | "durationMs"
                        | "configuredDurationMs"
                        | "frameTimeline"
                        | "repetition"
                        | "fps"
                        | "resourceIntervals"
                        | "targetLiveness"
                        | "probeChecks"
                        | "rendererGpu"
                        | "gpu"
                )
            });
        }
        if let Some(samples) = run["resourceIntervals"].as_array_mut() {
            for s in samples {
                if let Some(m) = s.as_object_mut() {
                    m.remove("cpuLogicalPercent");
                }
            }
        }
    }
    if let Some(rows) = timing {
        data["timings"] = rows;
    }
    Ok(data)
}

#[derive(Deserialize, Debug, Clone, Copy)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Timing {
    warmup_ms: u64,
    duration_ms: u64,
    capture_ms: u64,
}
impl Timing {
    fn validate(self) -> Reply<()> {
        if self.warmup_ms > 120000
            || !(1000..=600000).contains(&self.duration_ms)
            || self.capture_ms >= self.duration_ms
        {
            return Err("invalid_timing".into());
        }
        Ok(())
    }
}

#[derive(Deserialize, Debug)]
#[serde(tag = "mode", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Bench {
        targets: Vec<String>,
        scenarios: Vec<String>,
        profile: String,
        gpu: String,
        timing: Option<Timing>,
    },
    Repair {
        suite: String,
        slots: Vec<usize>,
    },
    Resume {
        suite: String,
    },
}

fn ids(items: &[String]) -> Reply<String> {
    if items.is_empty()
        || items.len() > 4096
        || items.iter().any(|s| {
            s.is_empty()
                || s.len() > 64
                || s == "all"
                || !s
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"_-.".contains(&c))
        })
    {
        return Err("invalid_selection".into());
    }
    Ok(items.join(","))
}

fn bench_args(
    targets: &[String],
    scenarios: &[String],
    profile: &str,
    gpu: &str,
    fps: FpsPolicy,
    timing: Option<Timing>,
) -> Reply<Vec<String>> {
    let valid_adapter = gpu
        .strip_prefix("adapter:")
        .and_then(|s| s.split_once('_'))
        .is_some_and(|(a, b)| {
            [a, b].iter().all(|v| {
                v.len() == 10
                    && v.starts_with("0x")
                    && v[2..].bytes().all(|c| c.is_ascii_hexdigit())
            })
        });
    if !(gpu == "all" || valid_adapter) {
        return Err("invalid_selection".into());
    }
    let engine_profile = match (profile, timing) {
        ("quick" | "standard" | "comparison", None) => profile,
        ("custom", Some(values)) => {
            values.validate()?;
            "standard"
        }
        _ => return Err("invalid_timing".into()),
    };
    let mut options = vec![
        "--target".into(),
        ids(targets)?,
        "--scenario".into(),
        ids(scenarios)?,
        "--timing-profile".into(),
        engine_profile.into(),
        "--gpu".into(),
        gpu.into(),
        "--fps-method".into(),
        fps.method().into(),
    ];
    if let Some(t) = timing {
        options.extend([
            "--warmup-ms".into(),
            t.warmup_ms.to_string(),
            "--duration-ms".into(),
            t.duration_ms.to_string(),
            "--capture-ms".into(),
            t.capture_ms.to_string(),
        ]);
    }
    Ok(options)
}

fn retry_mode(session: &Value) -> &'static str {
    // A browser upload leaves no local receipt. Never replace a finalized ZIP.
    if session["archived"] == true {
        "--resume-slots"
    } else {
        "--repair-slots"
    }
}

fn repair_slots(session: &Value, numbers: &[usize]) -> Reply<String> {
    let steps = session["slots"].as_array().ok_or("invalid_session")?;
    let mut seen = HashSet::new();
    if numbers.is_empty()
        || numbers.len() > 4096
        || numbers.iter().any(|&n| {
            let step = steps.iter().find(|s| s["number"] == n);
            !seen.insert(n)
                || step.is_none_or(|s| {
                    s["status"] == "complete"
                        || s["completedOnRetry"] == true
                        || s["status"] == "deleted"
                        || s["retryable"] != true
                })
        })
    {
        return Err("invalid_selection".into());
    }
    Ok(numbers
        .iter()
        .map(usize::to_string)
        .collect::<Vec<_>>()
        .join(","))
}

pub fn measure(
    dir: &Path,
    request: Request,
    fps: &Reply<FpsPolicy>,
    signal: &Path,
    mut notify: impl FnMut(Value),
) -> Reply<Value> {
    let mut cmd = engine(dir, "bench")?;
    cmd.args(["--ui-events", "json", "--cancel-file"])
        .arg(signal);
    match &request {
        Request::Bench {
            targets,
            scenarios,
            profile,
            gpu,
            timing,
        } => {
            cmd.args(bench_args(
                targets,
                scenarios,
                profile,
                gpu,
                fps.clone()?,
                *timing,
            )?);
            // The embedded comparison preset overrides duration and places capture halfway through.
            if profile == "comparison" {
                if let Some(ms) = settings(dir, "profiles/embedded-benchmark.json")?
                    ["comparisonDurationMs"]
                    .as_u64()
                {
                    cmd.arg("--duration-ms").arg(ms.to_string());
                }
            }
        }
        Request::Repair { suite, .. } | Request::Resume { suite } => {
            let history = sessions(dir)?;
            let session = history["sessions"]
                .as_array()
                .and_then(|arr| arr.iter().find(|s| s["suiteId"].as_str() == Some(suite)))
                .ok_or("invalid_session")?;
            if session["readOnly"] == true
                || session["sent"] == true
                || session["hasDeletedMeasurement"] == true
                || !session["resumeBlockReason"].is_null()
            {
                return Err("locked".into());
            }
            cmd.arg("--resume")
                .arg(session["path"].as_str().ok_or("invalid_session")?);
            if let Request::Repair { slots, .. } = &request {
                cmd.arg(retry_mode(session))
                    .arg(repair_slots(session, slots)?);
            }
        }
    }
    let mut child = cmd
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(error)?;
    let mut stderr = child.stderr.take().unwrap();
    let errors = std::thread::spawn(move || {
        let mut message = String::new();
        let _ = stderr.read_to_string(&mut message);
        message
    });
    let mut failure = None;
    let mut discarded = false;
    let mut discard_failed = false;
    let mut published = false;
    for line in BufReader::new(child.stdout.take().unwrap()).split(b'\n') {
        match line {
            Ok(line) => {
                if let Some(bytes) = line.strip_prefix(b"EVENT ") {
                    match serde_json::from_slice(bytes) {
                        Ok(event) => {
                            let event: Value = event;
                            discarded |= event["type"] == "discarded";
                            discard_failed |= event["type"] == "discardFailed";
                            published |= event["type"] == "suiteSaved";
                            notify(event);
                        }
                        Err(e) => failure = Some(error(e)),
                    }
                }
            }
            Err(e) => {
                failure = Some(error(e));
                let _ = fs::write(signal, b"");
                break;
            }
        }
    }
    let status = child.wait().map_err(error)?;
    let message = errors.join().unwrap_or_default();
    if let Some(reason) = failure {
        return Err(reason);
    }
    Ok(
        json!({"code":status.code().unwrap_or(1),"cancelled":signal.exists()&&!published,
        "discarded":discarded,"discardFailed":discard_failed,
        "message":message.trim().chars().take(650).collect::<String>()}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preflight_only_checks_required_runtimes_and_writable_results() {
        let work = Scratch::new().unwrap();
        assert_eq!(
            check_installation(&work.0, false, false).unwrap_err(),
            "missing_engine"
        );
        fs::write(work.0.join("benchmark-studio.exe"), []).unwrap();
        assert_eq!(
            check_installation(&work.0, false, true).unwrap_err(),
            "missing_chrome"
        );
        fs::create_dir_all(work.0.join("runtime/chrome")).unwrap();
        fs::create_dir_all(work.0.join("runtime/bin")).unwrap();
        fs::write(work.0.join("runtime/chrome/chrome.exe"), []).unwrap();
        fs::write(work.0.join("runtime/bin/javaw.exe"), []).unwrap();
        check_installation(&work.0, true, true).unwrap();
        assert_eq!(fs::read_dir(work.0.join("results")).unwrap().count(), 0);
        assert_eq!(
            open_panel(&work.0, "en", Some("not-a-run")).unwrap_err(),
            "invalid_selection"
        );
    }
    #[test]
    fn upload_target_needs_a_valid_config_but_no_credential() {
        let work = Scratch::new().unwrap();
        let scripts = work.0.join("scripts");
        fs::create_dir(&scripts).unwrap();
        for (name, bytes) in [
            (
                "ui-upload.ps1",
                &include_bytes!("../../../scripts/ui-upload.ps1")[..],
            ),
            (
                "panel-url.ps1",
                include_bytes!("../../../scripts/panel-url.ps1"),
            ),
            (
                "send-result.ps1",
                include_bytes!("../../../scripts/send-result.ps1"),
            ),
            (
                "result-archive.ps1",
                include_bytes!("../../../scripts/result-archive.ps1"),
            ),
        ] {
            fs::write(scripts.join(name), bytes).unwrap();
        }
        let address = work.0.join("panel.url");
        assert_eq!(
            verify_panel(&work.0, "https://example.test/?x=1", false).unwrap_err(),
            "panel_address"
        );
        assert_eq!(
            verify_panel(&work.0, "file:///no", false).unwrap_err(),
            "panel_address"
        );
        assert!(!address.exists());
        fs::write(&address, "http://user:pass@example.test/").unwrap();
        assert_eq!(
            upload_destination(&work.0).unwrap_err(),
            "upload_configuration_invalid"
        );
        fs::write(&address, "https://example.test/bench").unwrap();
        assert_eq!(
            upload_destination(&work.0).unwrap(),
            "https://example.test/bench/"
        );
    }
    #[test]
    fn resumed_results_keep_unfinished_slots_and_unassigned_readings() {
        let mut runs = vec![
            json!({"slot":7,"status":"partial"}),
            json!({"slot":8,"status":"partial"}),
            json!({"slot":7,"status":"complete"}),
            json!({"slot":7,"status":"failed"}),
            json!({"status":"partial"}),
        ];
        hide_superseded_attempts(&mut runs);
        assert_eq!(
            runs,
            vec![
                json!({"slot":8,"status":"partial"}),
                json!({"slot":7,"status":"complete"}),
                json!({"status":"partial"}),
            ]
        );
    }
    #[test]
    #[ignore = "requires a local runner and an archived suite with frame timestamps"]
    fn archived_suite_matches_timing_history() {
        let root = PathBuf::from(env::var_os("STUDIO_TEST_ROOT").unwrap());
        let suite = env::var("STUDIO_TEST_SUITE").unwrap();
        let data = analysis(&root, Some(&suite)).unwrap();
        let runs = data["runs"].as_array().unwrap();
        assert!(!runs.is_empty());
        for completed in runs.iter().filter(|r| r["status"] == "complete") {
            assert!(
                runs.iter()
                    .all(|r| r["slot"] != completed["slot"] || r["status"] == "complete"),
                "A resumed slot must not also show its interrupted attempt"
            );
        }
        assert!(runs.iter().all(|r| r["slot"].as_u64().is_some()
            && r.get("computer").is_none()
            && r.get("capture").is_none()));
        assert!(runs
            .iter()
            .any(|r| r["frameTimeline"]["frameMs"].is_array()));
        assert_eq!(data["timings"], timings(&root).unwrap());
        let rows = data["timings"].as_array().unwrap();
        for row in rows.iter().filter(|x| x["suiteId"] == suite) {
            assert!(runs.iter().any(|r| r["id"] == row["runId"]
                && r["slot"] == row["slot"]
                && r["readyMs"] == row["readyMs"]));
        }
        println!(
            "{} archived runs, {} local timing rows",
            runs.len(),
            rows.len()
        );
    }
    #[test]
    fn forecast_uses_only_local_completed_rows_and_strips_private_fields() {
        let data = json!({"runs":[
            {"target":"a","computerName":"PC","status":"complete","readyMs":230,"archivePath":"x"},
            {"target":"b","computerName":"pc","status":"failed"},
            {"target":"c","computerName":"elsewhere","status":"complete"},
            {"target":"d","status":"complete","rendererAdapterLuid":"123"}
        ]});
        assert_eq!(
            timing_rows(data, Some("pc")).unwrap(),
            json!([
                {"target":"a","readyMs":230},{"target":"d"}
            ])
        );
        assert!(timing_rows(json!({}), None).is_err());
    }
    #[test]
    fn missing_or_empty_results_do_not_open_a_report() {
        let work = Scratch::new().unwrap();
        assert_eq!(local_report(&work.0, "tr").unwrap_err(), "empty");
        let results = work.0.join("results");
        fs::create_dir(&results).unwrap();
        assert_eq!(local_report(&work.0, "en").unwrap_err(), "empty");
        fs::write(results.join("example.zip"), b"").unwrap();
        fs::write(work.0.join("benchmark-studio.exe"), b"").unwrap();
        let command = local_report(&work.0, "tr").unwrap();
        assert_eq!(command.get_args().last().unwrap(), "tr");
    }

    #[test]
    fn dashboard_rejects_invalid_addresses_without_opening_a_browser() {
        let work = Scratch::new().unwrap();
        let scripts = work.0.join("scripts");
        fs::create_dir(&scripts).unwrap();
        fs::write(
            scripts.join("open-dashboard.ps1"),
            include_bytes!("../../../scripts/open-dashboard.ps1"),
        )
        .unwrap();
        fs::write(
            scripts.join("panel-url.ps1"),
            include_bytes!("../../../scripts/panel-url.ps1"),
        )
        .unwrap();
        for address in [
            "",
            "# not configured",
            "file:///bad",
            "https://user:pass@localhost/",
            "http://a/\nhttps://b/",
        ] {
            fs::write(work.0.join("panel.url"), address).unwrap();
            assert_eq!(open_dashboard(&work.0, "tr").unwrap_err(), "panel_address");
        }
    }

    #[test]
    fn typed_options_reject_foreign_flags_and_paths() {
        let targets = vec!["sample-web".into()];
        let scenarios = vec!["mix".into(), "track".into()];
        let args = bench_args(
            &targets,
            &scenarios,
            "comparison",
            "adapter:0x00000000_0x001234ab",
            FpsPolicy::Application,
            None,
        )
        .unwrap();
        assert_eq!(args[3], "mix,track");
        assert!(!args.contains(&"--output".into()));
        assert!(ids(&["x,y".into()]).is_err());
        assert!(ids(&["../app".into()]).is_err());
        for option in ["default", "integrated", "discrete", "adapter:abc"] {
            assert!(bench_args(
                &targets,
                &scenarios,
                "quick",
                option,
                FpsPolicy::PresentMon,
                None
            )
            .is_err());
        }
        assert!(
            serde_json::from_str::<Request>(r#"{"mode":"resume","suite":"x","path":"C:/"}"#)
                .is_err()
        );
    }
    #[test]
    fn package_controls_fps_even_if_webview_supplies_a_method() {
        let root = Scratch::new().unwrap();
        assert_eq!(FpsPolicy::load(&root.0).unwrap(), FpsPolicy::PresentMon);
        let path = root.0.join("fps.json");
        fs::write(&path, br#"{"useCustomFps":true}"#).unwrap();
        let configured = FpsPolicy::load(&root.0).unwrap();
        fs::write(&path, br#"{"useCustomFps":false}"#).unwrap();
        assert_eq!(FpsPolicy::load(&root.0).unwrap(), FpsPolicy::PresentMon);
        assert_eq!(configured.method(), "custom");
        fs::write(&path, br#"{"useCustomFps":"true"}"#).unwrap();
        assert_eq!(FpsPolicy::load(&root.0).unwrap_err(), "invalid_fps_config");
        let mut body = json!({"mode":"bench","targets":["web"],"scenarios":["one"],"profile":"quick","gpu":"all"});
        assert!(serde_json::from_value::<Request>(body.clone()).is_ok());
        body["method"] = json!("custom");
        assert!(serde_json::from_value::<Request>(body).is_err());
    }

    #[test]
    fn accepts_custom_timing_only_with_valid_explicit_values() {
        let make = |profile: &str, timing| {
            bench_args(
                &["demo".into()],
                &["one".into()],
                profile,
                "all",
                FpsPolicy::PresentMon,
                timing,
            )
        };
        let t = Timing {
            warmup_ms: 120000,
            duration_ms: 600000,
            capture_ms: 599999,
        };
        let args = make("custom", Some(t)).unwrap();
        for (key, value) in [
            ("--timing-profile", "standard"),
            ("--warmup-ms", "120000"),
            ("--duration-ms", "600000"),
            ("--capture-ms", "599999"),
            ("--fps-method", "presentmon"),
        ] {
            assert!(args.windows(2).any(|v| v[0] == key && v[1] == value));
        }
        assert!(make("custom", None).is_err());
        assert!(make("comparison", Some(t)).is_err());
        for invalid in [
            Timing {
                warmup_ms: 120001,
                ..t
            },
            Timing {
                duration_ms: 999,
                capture_ms: 0,
                ..t
            },
            Timing {
                capture_ms: 600000,
                ..t
            },
            Timing {
                duration_ms: 600001,
                ..t
            },
        ] {
            assert!(make("custom", Some(invalid)).is_err());
        }
        let min = Timing {
            warmup_ms: 0,
            duration_ms: 1000,
            capture_ms: 0,
        };
        assert!(make("custom", Some(min)).is_ok());
    }

    #[test]
    fn finalized_archives_always_retry_as_linked_sessions() {
        assert_eq!(retry_mode(&json!({"archived":true})), "--resume-slots");
        assert_eq!(retry_mode(&json!({"archived":false})), "--repair-slots");
        let session = json!({"slots":[{"number":1,"status":"partial","retryable":true,"completedOnRetry":true}]});
        assert!(repair_slots(&session, &[1]).is_err());
    }

    #[test]
    fn only_distinct_unfinished_slots_can_be_repaired() {
        let s = json!({"slots":[{"number":1,"status":"complete","retryable":true},{"number":2,"status":"partial","retryable":true},{"number":5,"status":"failed","retryable":true}]});
        assert_eq!(repair_slots(&s, &[2, 5]).unwrap(), "2,5");
        for slots in [&[1, 2][..], &[2, 2], &[3], &[]] {
            assert!(repair_slots(&s, slots).is_err())
        }
    }
}
