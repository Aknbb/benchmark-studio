use crate::{
    catalog::{self, Catalog, Scenario, ScenarioSet, Target},
    err, package,
    preparation::{Cancelled, Preparation},
    session::{Round, Session, SessionProtocol, FRAME_REPORT_GRACE_MS},
    Cli, FpsMethod, Options, Result, TimingProfile,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashSet},
    env, fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use uuid::Uuid;

mod artifacts;
mod controls;
mod dataset;
mod policy;
mod resume;
mod retry;

pub(crate) use artifacts::VERSION as ARTIFACTS_VERSION;

pub fn powershell() -> Command {
    let mut cmd = Command::new(
        Path::new(&env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into()))
            .join("System32/WindowsPowerShell/v1.0/powershell.exe"),
    );
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
    ]);
    cmd
}

struct Scratch {
    dir: PathBuf,
    base: PathBuf,
}
impl Scratch {
    fn new(id: Uuid) -> Result<Self> {
        let base = env::temp_dir();
        let dir = base.join(format!("benchmark-studio-{id}"));
        fs::create_dir(&dir)?;
        Ok(Self { dir, base })
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        if self.dir.parent() == Some(&self.base)
            && self
                .dir
                .file_name()
                .and_then(|s| s.to_str())
                .and_then(|s| s.strip_prefix("benchmark-studio-"))
                .is_some_and(|s| Uuid::parse_str(s).is_ok())
        {
            for attempt in 0..10 {
                match fs::remove_dir_all(&self.dir) {
                    Ok(()) => break,
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => break,
                    // Windows Chrome teardown can briefly retain a profile handle.
                    Err(e) if matches!(e.raw_os_error(), Some(32 | 33 | 145)) && attempt < 9 => {
                        thread::sleep(Duration::from_millis(100 * (attempt + 1)));
                    }
                    Err(e) => {
                        eprintln!("Temporary files {}: {e}", self.dir.display());
                        break;
                    }
                }
            }
        }
    }
}

fn runtime(root: &Path, kind: &str) -> Result<PathBuf> {
    if kind == "web" {
        let chrome = root.join("runtime/chrome/chrome.exe");
        if chrome.is_file() {
            return Ok(chrome);
        }
        return err(format!(
            "Package Chrome for Testing is missing: {}",
            chrome.display()
        ));
    }
    let mut paths = vec![root.join("runtime/bin/javaw.exe")];
    if let Some(v) = env::var_os("JAVA_HOME") {
        paths.push(PathBuf::from(v).join("bin/javaw.exe"));
    }
    if let Some(p) = env::var_os("PATH") {
        paths.extend(env::split_paths(&p).map(|d| d.join("javaw.exe")));
    }
    paths
        .into_iter()
        .find(|p| p.is_absolute() && p.is_file())
        .ok_or_else(|| "Java 11+ runtime is missing".into())
}

fn native_launch_path(path: PathBuf) -> PathBuf {
    let Some(verbatim) = path.to_str().and_then(|value| value.strip_prefix(r"\\?\")) else {
        return path;
    };
    let normal = if let Some(network) = verbatim.strip_prefix(r"UNC\") {
        format!(r"\\{network}")
    } else if verbatim.as_bytes().get(1..3) == Some(b":\\") {
        verbatim.to_owned()
    } else {
        return path;
    };
    // Some Windows runtimes accept only a conventional image path. Keep the
    // canonical form if conversion can change the file or exceed MAX_PATH.
    if normal.encode_utf16().count() < 260 {
        let candidate = PathBuf::from(normal);
        if candidate
            .canonicalize()
            .is_ok_and(|resolved| resolved == path)
        {
            return candidate;
        }
    }
    path
}

fn selected(query: &str, id: &str) -> bool {
    query == "all" || query.split(',').any(|v| v == id)
}
fn check_selection(query: &str, ids: &[&str]) -> Result<()> {
    if query != "all" {
        for id in query.split(',') {
            if !ids.contains(&id) {
                return err(format!("unknown selection: {id}"));
            }
        }
    }
    Ok(())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum GpuPreference {
    Default,
    Integrated,
    Discrete,
}

impl GpuPreference {
    fn key(self) -> &'static str {
        match self {
            Self::Default => "default",
            Self::Integrated => "integrated",
            Self::Discrete => "discrete",
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Default => "Windows default",
            Self::Integrated => "Integrated GPU",
            Self::Discrete => "Discrete GPU",
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
enum GpuSelection {
    All,
    Adapter(String),
    Preference(GpuPreference),
}

impl GpuSelection {
    fn from_option(gpu: Option<&str>, suite: bool) -> Result<Self> {
        use GpuPreference::{Default, Discrete, Integrated};
        match gpu {
            None if suite => Ok(Self::All),
            Some("all") if suite => Ok(Self::All),
            Some("all") => err("GPU selection 'all' requires the bench command"),
            None | Some("default") => Ok(Self::Preference(Default)),
            Some("integrated") => Ok(Self::Preference(Integrated)),
            Some("discrete") => Ok(Self::Preference(Discrete)),
            Some(value) if value.strip_prefix("adapter:").is_some_and(valid_luid) => {
                Ok(Self::Adapter(value[8..].to_ascii_lowercase()))
            }
            _ => err(
                "Invalid GPU selection. Use adapter:<LUID>, all, default, integrated, or discrete.",
            ),
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct AdapterIdentity {
    name: String,
    luid: String,
    pnp_id: String,
}

#[derive(Deserialize)]
struct InventoryAdapter {
    #[serde(flatten)]
    identity: AdapterIdentity,
    integrated: Option<bool>,
}

#[derive(Debug)]
struct GpuPass {
    preference: GpuPreference,
    adapter: Option<AdapterIdentity>,
}

impl GpuPass {
    fn name(&self) -> &str {
        self.adapter
            .as_ref()
            .map_or(self.preference.label(), |adapter| &adapter.name)
    }
}

fn valid_luid(value: &str) -> bool {
    value.split_once('_').is_some_and(|(high, low)| {
        [high, low].iter().all(|word| {
            word.len() == 10
                && word.starts_with("0x")
                && word.as_bytes()[2..].iter().all(u8::is_ascii_hexdigit)
        })
    })
}

fn parse_gpu_inventory(stdout: &str) -> Result<Vec<GpuPass>> {
    let adapters: Vec<InventoryAdapter> =
        serde_json::from_str(stdout.trim_start_matches('\u{feff}'))
            .map_err(|error| format!("invalid GPU inventory JSON: {error}"))?;
    let mut seen = HashSet::new();
    let mut passes = Vec::new();
    for mut adapter in adapters {
        adapter.identity.luid.make_ascii_lowercase();
        let valid_text = |value: &str| !value.trim().is_empty() && value.chars().count() <= 256;
        if !valid_luid(&adapter.identity.luid)
            || !valid_text(&adapter.identity.name)
            || !valid_text(&adapter.identity.pnp_id)
        {
            return err("GPU inventory contains an invalid adapter name, LUID, or hardware ID");
        }
        if seen.insert(adapter.identity.luid.clone()) {
            let preference = match adapter.integrated {
                Some(true) => GpuPreference::Integrated,
                Some(false) => GpuPreference::Discrete,
                None => GpuPreference::Default,
            };
            passes.push(GpuPass {
                preference,
                adapter: Some(adapter.identity),
            });
        }
    }
    if passes.is_empty() {
        return err("no physical graphics adapters were reported");
    }
    Ok(passes)
}

fn cancelled(cli: &Cli) -> bool {
    cli.signal.as_ref().is_some_and(|path| path.is_file())
}

fn discover_gpus(cli: &Cli) -> Result<Option<Vec<GpuPass>>> {
    let scratch = Scratch::new(crate::new_id()?)?;
    let stdout = scratch.dir.join("inventory.json");
    let stderr = scratch.dir.join("inventory.err");
    let script = cli.root.join("scripts/list-gpus.ps1");
    if !script.is_file() {
        return err(format!("inventory helper missing at {}", script.display()));
    }
    let mut child = powershell()
        .arg("-File")
        .arg(script)
        .stdin(Stdio::null())
        .stdout(fs::File::create(&stdout)?)
        .stderr(fs::File::create(&stderr)?)
        .spawn()?;
    let started = Instant::now();
    let status = loop {
        let status = child.try_wait();
        if let Ok(Some(status)) = status {
            break status;
        }
        let cancelled = cancelled(cli);
        let timed_out = started.elapsed() >= Duration::from_secs(30);
        if cancelled || timed_out || status.is_err() {
            // The helper only inventories adapters and owns no benchmark target.
            let _ = child.kill();
            child.wait()?;
            if cancelled {
                return Ok(None);
            }
            status?;
            return err("GPU inventory helper timed out");
        }
        thread::sleep(Duration::from_millis(50));
    };
    if !status.success() {
        let stderr = fs::read(&stderr)?;
        return err(format!(
            "GPU inventory helper exited {status}: {}",
            String::from_utf8_lossy(&stderr).trim()
        ));
    }
    parse_gpu_inventory(&fs::read_to_string(&stdout)?).map(Some)
}

#[derive(Clone, Copy)]
struct Timing {
    duration: u64,
    warm: u64,
    capture: u64,
}

#[derive(Clone, Copy)]
struct Pair<'a> {
    target: &'a Target,
    scenario: &'a Scenario,
    timing: Timing,
}

fn resolve_pairs<'a>(o: &Options, catalog: &'a Catalog, suite: bool) -> Result<Vec<Pair<'a>>> {
    let target = o
        .target
        .as_deref()
        .unwrap_or(if suite { "all" } else { "web" });
    let scenario = o
        .scenario
        .as_deref()
        .unwrap_or(if suite { "all" } else { "icons" });
    check_selection(
        target,
        &catalog
            .targets
            .iter()
            .map(|t| t.id.as_str())
            .collect::<Vec<_>>(),
    )?;
    check_selection(
        scenario,
        &catalog
            .scenarios
            .iter()
            .map(|s| s.id.as_str())
            .collect::<Vec<_>>(),
    )?;
    let application_set = matches!(o.scenario_set, Some(ScenarioSet::Application));
    let scenarios: Vec<_> = catalog
        .scenarios
        .iter()
        .filter(|s| selected(scenario, &s.id))
        .filter(|s| scenario != "all" || application_set || s.application_id.is_none())
        .collect();
    if let Some(application_id) = scenarios.iter().find_map(|s| s.application_id.as_deref()) {
        if o.target.as_deref() != Some(application_id)
            || scenarios
                .iter()
                .any(|s| s.application_id.as_deref() != Some(application_id))
        {
            return err(
                "Select only scenarios for one application and specify its matching --target.",
            );
        }
    }
    let mut work = Vec::new();
    for t in catalog.targets.iter().filter(|t| selected(target, &t.id)) {
        for &s in &scenarios {
            if !s.supports(t) {
                println!(
                    "SKIP {} {}: incompatible scenario or unbound target",
                    t.id, s.id
                );
                continue;
            }
            if suite && o.fps_method == FpsMethod::Custom && t.frame_report_source.is_none() {
                if target != "all" {
                    return err(format!("Target {} does not implement Custom FPS.", t.id));
                }
                println!("SKIP {} {}: Custom FPS is unavailable", t.id, s.id);
                continue;
            }
            let quick =
                (suite && o.timing_profile == TimingProfile::Quick).then(|| s.quick_timing(&t.id));
            let duration = o
                .duration_ms
                .unwrap_or_else(|| quick.map_or(s.duration_ms, |t| t.duration_ms));
            let warm = o
                .warmup_ms
                .unwrap_or_else(|| quick.map_or(s.warmup_ms, |t| t.warmup_ms));
            let capture = o.capture_ms.unwrap_or_else(|| {
                if o.duration_ms.is_some() {
                    duration / 2
                } else {
                    quick.map_or(s.capture_ms.unwrap_or(duration / 2), |t| t.capture_ms)
                }
            });
            catalog::timing(warm, duration, capture)?;
            work.push(Pair {
                target: t,
                scenario: s,
                timing: Timing {
                    duration,
                    warm,
                    capture,
                },
            });
        }
    }
    if suite && work.is_empty() && o.fps_method == FpsMethod::Custom {
        return err("No compatible selected target implements Custom FPS.");
    }
    if work.is_empty() || (!suite && work.len() != 1) {
        return err("open requires one pair; bench requires at least one compatible pair");
    }
    Ok(work)
}

#[derive(Clone)]
struct Step<'a> {
    pair: Pair<'a>,
    gpu: &'a GpuPass,
    number: usize,
    gpu_number: usize,
    gpu_count: usize,
    target_number: usize,
    target_count: usize,
    scenario_number: usize,
    scenario_count: usize,
    repetition: usize,
    comparison_seed: Option<u32>,
}

fn plan_steps<'a>(pairs: &[Pair<'a>], gpus: &'a [GpuPass]) -> Vec<Step<'a>> {
    let mut target_counts = BTreeMap::new();
    for pair in pairs {
        *target_counts.entry(pair.target.id.as_str()).or_insert(0) += 1;
    }
    let mut steps = Vec::new();
    for (gpu_index, gpu) in gpus.iter().enumerate() {
        let mut last_target = None;
        let mut target_number = 0;
        let mut scenario_number = 0;
        for &pair in pairs {
            let target_id = pair.target.id.as_str();
            if last_target != Some(target_id) {
                last_target = Some(target_id);
                target_number += 1;
                scenario_number = 0;
            }
            scenario_number += 1;
            steps.push(Step {
                pair,
                gpu,
                number: steps.len() + 1,
                gpu_number: gpu_index + 1,
                gpu_count: gpus.len(),
                target_number,
                target_count: target_counts.len(),
                scenario_number,
                scenario_count: target_counts[target_id],
                repetition: 1,
                comparison_seed: None,
            });
        }
    }
    steps
}

fn comparison_steps<'a>(base: &[Step<'a>], seed: u32) -> Vec<Step<'a>> {
    let mut state = u64::from(seed);
    let mut result = Vec::with_capacity(base.len() * 3);
    for repetition in 1..=3 {
        let mut round = base.to_vec();
        for i in (1..round.len()).rev() {
            state = state.wrapping_mul(6364136223846793005).wrapping_add(1);
            round.swap(i, ((state >> 32) as usize) % (i + 1));
        }
        for mut step in round {
            step.number = result.len() + 1;
            step.repetition = repetition;
            step.comparison_seed = Some(seed);
            result.push(step);
        }
    }
    result
}

pub fn execute(cli: Cli) -> Result<bool> {
    let _power = controls::PowerGuard::new(&cli);
    let mut preparation = Preparation::new(&cli);
    let outcome = prepare_and_run(cli, &mut preparation);
    match outcome {
        Err(error) if error.is::<Cancelled>() || preparation.check_now().is_err() => Ok(false),
        result => result,
    }
}

fn prepare_and_run(mut cli: Cli, preparation: &mut Preparation) -> Result<bool> {
    preparation.start("catalog", None, None)?;
    let catalog = Catalog::load_preparing(&cli.root, preparation)?;
    if cli.mode == "prepare-catalog" {
        let selection = if cli.opts.scenario_set.is_some() {
            catalog.with_scenario_set(
                &cli.root,
                cli.opts.scenario_set,
                cli.opts.target.as_deref(),
            )?
        } else {
            None
        };
        preparation.finish()?;
        println!("{}", json!({"catalog":catalog,"selection":selection}));
        return Ok(true);
    }
    let required = cli.mode == "bench" && catalog::require_all_scenarios(&cli.root)?;
    if required && cli.resume_slots.is_some() {
        return err(policy::INCOMPLETE);
    }
    if cli.restart.is_some() {
        return retry::restart(cli, &catalog, preparation);
    }
    if cli.resume_slots.is_some() && !cli.repair {
        return retry::execute(cli, &catalog, preparation);
    }
    if let Some(path) = cli.resume.clone() {
        preparation.start("recovery", None, None)?;
        let session = resume::SessionDirectory::open(&path, &mut cli)?;
        if required && !policy::covers_plan(&catalog, &session.1) {
            return err(policy::INCOMPLETE);
        }
        return retry::resume(cli, &catalog, session, preparation);
    }
    if let Some(output) = &cli.opts.output {
        cli.opts.output = Some(std::path::absolute(output)?);
    }
    let suite = cli.mode == "bench";
    let selected_catalog = if required && cli.opts.scenario_set.is_none() {
        // Skip the normal preset. The entire shared catalog is the default here.
        None
    } else if suite && cli.opts.scenario.is_none() {
        let selected = catalog.with_scenario_set(
            &cli.root,
            cli.opts.scenario_set,
            cli.opts.target.as_deref(),
        )?;
        if selected.is_some() {
            cli.opts.scenario_set.get_or_insert(ScenarioSet::Normal);
        }
        selected
    } else {
        None
    };
    let full_catalog = &catalog;
    let catalog = selected_catalog.as_ref().unwrap_or(full_catalog);
    let gpu = GpuSelection::from_option(cli.opts.gpu.as_deref(), suite)?;
    let work = resolve_pairs(&cli.opts, catalog, suite)?;
    if required && !policy::covers_selection(full_catalog, &cli.opts, &work) {
        return err(policy::INCOMPLETE);
    }
    let comparison = suite && cli.opts.timing_profile == TimingProfile::Comparison;
    if cli.opts.comparison_seed.is_some() && !comparison {
        return err("--comparison-seed requires bench --timing-profile comparison");
    }
    if cancelled(&cli) {
        return Ok(false);
    }
    fps_preflight(&cli, &work, preparation)?;
    let gpus = match gpu {
        GpuSelection::All | GpuSelection::Adapter(_) => {
            preparation.start("gpu_inventory", None, None)?;
            let result = discover_gpus(&cli).map_err(|error| {
                format!("Cannot enumerate graphics cards: {error}. Check the graphics driver and GPU inventory.")
            })?;
            let Some(gpus) = result else {
                return Ok(false);
            };
            if let GpuSelection::Adapter(id) = &gpu {
                let card = gpus.into_iter().find(|pass| {
                    pass.adapter.as_ref().is_some_and(|card| card.luid == *id)
                }).ok_or("The selected graphics card is no longer available. Reopen Benchmark Studio to refresh the list.")?;
                vec![card]
            } else {
                gpus
            }
        }
        GpuSelection::Preference(preference) => vec![GpuPass {
            preference,
            adapter: None,
        }],
    };
    let suite_id = crate::new_id()?;
    let started = chrono::DateTime::<chrono::Utc>::from(std::time::SystemTime::now());
    let mut steps = plan_steps(&work, &gpus);
    if comparison {
        if steps.len() > 4096 / 3 {
            return err(
                "A comparison suite supports at most 4096 measurements including repetitions.",
            );
        }
        let seed = cli
            .opts
            .comparison_seed
            .unwrap_or_else(|| suite_id.as_fields().0);
        steps = comparison_steps(&steps, seed);
        println!("Comparison seed {seed}");
    }
    let suite_count = steps.len();
    if suite && suite_count > 4096 {
        return err("A benchmark suite supports at most 4096 measurements.");
    }
    let output = resume::output(&cli, started, suite_id);
    let locked_session = if suite {
        let current = resume::slots(&cli, &steps, preparation)?;
        Some(resume::SessionDirectory::create(
            &cli,
            started,
            suite_id,
            current,
            None,
            preparation,
        )?)
    } else {
        None
    };
    if !suite {
        preparation.finish()?;
    }
    run_schedule(&cli, steps, suite_id, output, locked_session, None)
}

pub fn local_sessions(root: &Path) -> Result<Value> {
    resume::local_sessions(root)
}

fn fps_preflight(cli: &Cli, work: &[Pair<'_>], preparation: &mut Preparation) -> Result<()> {
    if cli.mode != "bench" || cli.opts.fps_method != FpsMethod::Presentmon {
        return Ok(());
    }
    preparation.start("fps_preflight", None, None)?;
    let probe = powershell()
        .arg("-File")
        .arg(cli.root.join("scripts/check-presentmon.ps1"))
        .arg("-Root")
        .arg(&cli.root)
        .stdin(Stdio::null())
        .output()?;
    preparation.check_now()?;
    if probe.status.success() {
        return Ok(());
    }
    let reason = String::from_utf8_lossy(&probe.stdout);
    let reason = reason.trim();
    let reason = if reason.is_empty() {
        "presentmon_preflight_failed"
    } else {
        reason
    };
    let custom_available = work.iter().any(|p| p.target.frame_report_source.is_some());
    event(
        cli,
        json!({"type":"fpsUnavailable","reason":reason,"customAvailable":custom_available}),
    );
    let hint = match (cli.resume.is_some() || cli.restart.is_some(), custom_available) {
        (true, true) => " Restore PresentMon to run this saved session. To use Custom, start a new benchmark with --fps-method custom.",
        (true, false) => " Restore PresentMon to run this saved session.",
        (false, true) => " For a compatible target select Custom (--fps-method custom).",
        (false, false) => "",
    };
    err(format!("PresentMon: {reason}.{hint}"))
}

#[derive(Default)]
struct Changes {
    added: Vec<PathBuf>,
    retired: Vec<(PathBuf, PathBuf)>,
}
impl Changes {
    fn undo(&self) -> Result<()> {
        // No scanning by name. Only touch the exact files published or
        // withdrawn while holding this run's exclusive session lock.
        for path in &self.added {
            fs::remove_file(path)?;
        }
        for (backup, original) in self.retired.iter().rev() {
            if original.try_exists()? {
                return err("A previous result cannot be restored over a conflicting file.");
            }
            fs::rename(backup, original)?;
        }
        Ok(())
    }
}

struct Running {
    controls: controls::Controls,
    helper_running: bool,
    changes: Changes,
}

fn run_schedule(
    cli: &Cli,
    steps: Vec<Step<'_>>,
    suite_id: Uuid,
    output: PathBuf,
    locked_session: Option<(resume::SessionDirectory, resume::Plan)>,
    recovery: Option<resume::Recovery>,
) -> Result<bool> {
    let fresh = recovery.is_none();
    let mut run = Running {
        controls: controls::Controls::new(cli),
        helper_running: false,
        changes: Changes::default(),
    };
    let previous = if cli.repair {
        let (_, plan) = locked_session.as_ref().ok_or("Missing plan.")?;
        recovery
            .as_ref()
            .ok_or("Missing session.")?
            .prepare_repair(
                cli.resume_slots.as_deref().unwrap_or_default(),
                plan,
                &output,
            )?
    } else {
        None
    };
    if let Some(path) = &previous {
        run.changes.retired.push((
            path.clone(),
            output.join(format!("{suite_id}.benchmark-suite.zip")),
        ));
    }
    let outcome = run_steps(
        cli,
        steps,
        suite_id,
        &output,
        locked_session.as_ref(),
        recovery,
        &mut run,
    );
    if matches!(outcome, Ok(true)) {
        if let Some(path) = previous {
            let _ = fs::remove_file(path);
        }
    } else if controls::discard_requested(cli) {
        let rollback = run.changes.undo().and_then(|_| {
            if fresh {
                if let Some((dir, _)) = locked_session {
                    dir.discard_empty()?;
                }
            }
            Ok(())
        });
        match rollback {
            Ok(()) => event(cli, json!({"type":"discarded"})),
            Err(e) => {
                event(cli, json!({"type":"discardFailed","reason":e.to_string()}));
                return Err(e);
            }
        }
        return Ok(false);
    }
    outcome
}

fn run_steps(
    cli: &Cli,
    steps: Vec<Step<'_>>,
    suite_id: Uuid,
    output: &Path,
    locked_session: Option<&(resume::SessionDirectory, resume::Plan)>,
    mut recovery: Option<resume::Recovery>,
    run: &mut Running,
) -> Result<bool> {
    let suite = cli.mode == "bench";
    let suite_count = steps.len();
    let application_id = steps
        .first()
        .and_then(|step| step.pair.scenario.application_id.as_deref());
    let measurements = output.join("measurements");
    if cli.ui_events {
        let pairs: Vec<_> = steps
            .iter()
            .map(|step| {
                json!({"targetId":step.pair.target.id,"scenarioId":step.pair.scenario.id,
                "gpuNumber":step.gpu_number,"gpuCount":step.gpu_count,"gpuName":step.gpu.name(),
                "repetition":step.comparison_seed.map(|_| step.repetition)})
            })
            .collect();
        let retries: Vec<_> = recovery
            .as_ref()
            .into_iter()
            .flat_map(|r| {
                r.retries.iter().filter(|(index,_)|r.slots[**index].is_none()).map(|(index,prior)|json!({"number":index+1,"status":prior["status"],"reason":prior["reason"]}))
            })
            .collect();
        event(
            cli,
            json!({"type":"plan","total":steps.len(),"pairs":pairs,
            "sessionPath":locked_session.map(|(dir,_)| &dir.path),"retries":retries,
            "applicationId":application_id}),
        );
    }
    if suite {
        event(
            cli,
            json!({"type":"fps","method":cli.opts.fps_method.key()}),
        );
        if !cli.ui_events {
            println!("FPS method: {}", cli.opts.fps_method.key());
        }
    }
    let selected = cli.resume_slots.as_deref().filter(|_| cli.repair);
    let mut members = vec![None; suite_count];
    if let Some(recovery) = &mut recovery {
        for (index, saved) in recovery.slots.iter_mut().enumerate() {
            if selected.is_some_and(|numbers| numbers.contains(&(index + 1))) {
                continue;
            }
            if let Some(saved) = saved.take() {
                event(
                    cli,
                    json!({"type":"restored","number":index + 1,"path":saved.path,
                    "status":saved.status,"reason":saved.reason,"eligible":true}),
                );
                if !cli.ui_events {
                    println!(
                        "Restored {}/{}: {}",
                        index + 1,
                        suite_count,
                        saved.path.display()
                    );
                }
                members[index] = Some(saved.path);
            }
        }
    }
    let mut ok = true;
    for step in steps {
        let index = step.number - 1;
        if recovery
            .as_ref()
            .is_some_and(|prior| prior.deleted.contains(&index))
        {
            continue;
        }
        if members[index].is_some() {
            continue;
        }
        if selected.is_some_and(|numbers| !numbers.contains(&step.number)) {
            event(cli, json!({"type":"deferred","number":step.number}));
            ok = false;
            continue;
        }
        let mut retired = false;
        loop {
            if !run.controls.ready(cli, step.number) {
                return Ok(false);
            }
            let Pair {
                target, scenario, ..
            } = step.pair;
            event(
                cli,
                json!({"type":"step","number":step.number,"targetId":target.id,"scenarioId":scenario.id,
                "gpuNumber":step.gpu_number,"gpuCount":step.gpu_count,"gpuName":step.gpu.name(),
                "targetNumber":step.target_number,"targetCount":step.target_count,
                "scenarioNumber":step.scenario_number,"scenarioCount":step.scenario_count}),
            );
            println!(
                "{} {} / {} / {}",
                cli.mode,
                step.gpu.name(),
                target.name,
                scenario.name
            );
            if cli.repair && !retired {
                recovery
                    .as_ref()
                    .ok_or("Missing saved plan.")?
                    .retire_tracked(index, &mut run.changes.retired)?;
                retired = true;
            }
            // A supervision failure can leave the target's Job Object active in the helper.
            match run_pair(
                cli,
                &step,
                suite_id,
                suite_count,
                &measurements,
                run,
                locked_session.map(|(_, plan)| plan),
            ) {
                Ok(_) if cancelled(cli) => return Ok(false),
                Ok(None) if run.controls.interrupted() => {
                    event(
                        cli,
                        json!({"type":"interrupted","number":step.number,"reason":"session_locked"}),
                    );
                    continue;
                }
                Ok(Some(path)) => members[index] = Some(path),
                Ok(None) => ok &= !suite,
                Err(error) if suite && !run.helper_running => {
                    event(
                        cli,
                        json!({"type":"stepFailed","number":step.number,"reason":error.to_string()}),
                    );
                    if !cli.ui_events {
                        eprintln!(
                            "{} / {} / {}: {error}",
                            step.gpu.name(),
                            target.name,
                            scenario.name
                        );
                    }
                    ok = false;
                }
                Err(error) => return Err(error),
            }
            break;
        }
    }
    if suite && ok {
        if cancelled(cli) {
            return Ok(false);
        }
        let members: Vec<_> = members.into_iter().flatten().collect();
        if members.len() != suite_count {
            return Ok(false);
        }
        let path = match package::publish_suite(output, suite_id, application_id, &members, || {
            cancelled(cli)
        }) {
            Ok(path) => path,
            Err(_) if cancelled(cli) => return Ok(false),
            Err(error) => return Err(error),
        };
        event(
            cli,
            json!({"type":"suiteSaved","id":suite_id.to_string(),"count":suite_count,"path":path,"applicationId":application_id}),
        );
        if !cli.ui_events {
            println!("BENCHMARK {}", path.display());
            if locked_session.is_none_or(|(_, plan)| plan.retry_of.is_none())
                && cli.root.join("upload.json").is_file()
            {
                if let Err(error) = crate::transfer::send(&cli.root, &path) {
                    eprintln!("{error}");
                }
            }
        }
    }
    Ok(ok)
}

fn event(cli: &Cli, data: Value) {
    if cli.ui_events {
        println!("EVENT {data}");
    }
}

fn fallback(reason: &str, gpu: &str, exact_adapter: bool, method: FpsMethod) -> Value {
    let metric = |fields: &[&str]| {
        let mut v =
            json!({"source":"unavailable","scope":"windows_job_process_tree","reason":reason});
        for field in fields {
            v[*field] = Value::Null;
        }
        v
    };
    let mut metrics = json!({"status":"failed","reason":reason,"fpsMethod":method.key(),
        "cpu":metric(&["seconds","averagePercent","peakPercent","logicalProcessors"]),
        "ram":metric(&["averageBytes","peakBytes","averagePercent","peakPercent","totalPhysicalBytes"]),
        "display":metric(&["initial","final","changed"]),"capture":metric(&["file","width","height","atMs"]),
        "frames":{"source":"PresentMon.v2.ETW","scope":"target_window_pid_single_swap_chain",
            "reason":if method == FpsMethod::Presentmon {reason} else {"fps_method_not_selected"},"fps":null,"p95Ms":null,"count":null,"pid":null,"swapChain":null,"version":null,"windowMs":null},
        "gpu":{"requested":gpu,"method":"unapplied","observed":null,"status":"unverified","reason":reason,
            "preferenceReason":reason,"adapters":[],"observedEvidence":null},
        "environment":metric(&["computerName","windowsBuild","cpuName","logicalProcessors","totalPhysicalBytes","targetRuntimeVersion"]),
        "timing":metric(&["readyMs","warmupMs","plannedDurationMs","elapsedMs","samplePeriodMs","startUtc"]),
        "samples":[]});
    if exact_adapter {
        metrics["gpu"]["requestedAdapterStatus"] = "unverified".into();
        metrics["gpu"]["preferenceReason"] = "requested_gpu_adapter_unverified".into();
    }
    metrics
}

fn workload(kind: &str, duration: u64, rounds: &[Round]) -> Value {
    if kind == "timed" {
        return json!({"kind":kind});
    }
    if kind == "panzoom" {
        return json!({"kind":kind,"cameraClock":"elapsed-monotonic-ms","iconCount":10000,"positions":"fixed"});
    }
    let planned = duration.div_ceil(1000);
    let finished:Vec<_>=rounds.iter().map(|r|{
        let status=if r.changed!=10000{"incomplete"}else if r.start_offset_ms*1000+r.elapsed_us>((r.index+1)*1_000_000).min(duration*1000){"late"}else{"on_time"};
        json!({"index":r.index,"changed":r.changed,"elapsedUs":r.elapsed_us,"startOffsetMs":r.start_offset_ms,"status":status})
    }).collect();
    let missing: Vec<_> = (0..planned)
        .filter(|i| !rounds.iter().any(|r| r.index == *i))
        .collect();
    json!({"kind":kind,"iconCount":10000,"intervalMs":1000,"planned":planned,"missed":missing.len(),"missingIndices":missing,
        "onTime":finished.iter().filter(|r|r["status"]=="on_time").count(),"late":finished.iter().filter(|r|r["status"]=="late").count(),
        "incomplete":finished.iter().filter(|r|r["status"]=="incomplete").count(),"rounds":finished})
}

/// Confirmed completions can establish a lower bound even when the target's final counter is lost.
pub(crate) fn observed_frame_count(metrics: &Value, duration: u64) -> Option<usize> {
    let counter = &metrics["applicationFrames"];
    let trace = &metrics["frameTimeline"];
    if !(1000..=600_000).contains(&duration)
        || metrics["fpsMethod"] != "custom"
        || metrics["status"] != "partial"
        || metrics["reason"] != "custom_frame_report_missing"
        || counter["reason"] != "custom_frame_report_missing"
        || !["fps", "windowMs", "count"]
            .into_iter()
            .all(|key| counter.get(key) == Some(&Value::Null))
        || metrics["timing"]["elapsedMs"].as_f64()? < duration as f64
        || trace["version"].as_u64() != Some(1)
        || trace["complete"].as_bool() != Some(false)
        || trace["source"].as_str()?.is_empty()
        || trace["source"] != counter["source"]
    {
        return None;
    }
    let mut previous = trace["startMs"].as_u64()?;
    let end = trace["endMs"].as_u64()?;
    let events = trace["frameMs"].as_array()?;
    if previous > end || end > duration || !(1..=65_536).contains(&events.len()) {
        return None;
    }
    for event in events {
        let stamp = event.as_u64()?;
        if stamp < previous || stamp > end || stamp >= duration {
            return None;
        }
        previous = stamp;
    }
    Some(events.len())
}

fn result_data(
    root: &Path,
    pair: Pair<'_>,
    scenario_file: Option<&[u8]>,
    hash_target: bool,
    target_artifacts: Option<&str>,
    preparation: &mut Preparation,
) -> Result<Value> {
    let mut hashes = BTreeMap::new();
    let shared = pair.scenario.workload != "timed";
    let target_entry = !shared || hash_target;
    let total =
        usize::from(scenario_file.is_some()) + usize::from(target_entry) + 2 * usize::from(shared);
    if total > 0 {
        preparation.start("scenario_files", Some(&pair.scenario.id), Some(total))?;
    }
    if let Some(digest) = target_artifacts {
        hashes.insert("targetArtifacts", digest.to_owned());
    }
    if let Some(bytes) = scenario_file {
        hashes.insert("scenarioFile", package::digest(bytes));
        preparation.advance()?;
    }
    if target_entry {
        hashes.insert(
            "targetEntry",
            preparation.hash(&pair.target.entry_file(root)?)?,
        );
        preparation.advance()?;
    }
    if shared {
        for file in ["positions.tsv", "workload.cfg"] {
            hashes.insert(
                file,
                preparation.hash(&root.join("examples/shared").join(file))?,
            );
            preparation.advance()?;
        }
    }
    Ok(json!({"version":pair.scenario.data_version,"sha256":hashes}))
}

fn timing_profile(options: &Options, repeated: bool) -> Option<&'static str> {
    if repeated {
        return Some("comparison");
    }
    // A linked retry of selected comparison slots is not a new set of three.
    if options.timing_profile == TimingProfile::Comparison {
        return None;
    }
    if options.warmup_ms.is_some() || options.duration_ms.is_some() || options.capture_ms.is_some()
    {
        return Some("custom");
    }
    Some(if options.timing_profile == TimingProfile::Quick {
        "quick"
    } else {
        "standard"
    })
}

fn result_settings(step: &Step<'_>) -> Result<Value> {
    let Timing {
        warm,
        duration,
        capture,
    } = step.pair.timing;
    let mut settings = json!({"warmupMs":warm,"durationMs":duration,"captureMs":capture,
        "requestedGpu":step.gpu.preference.key()});
    if let Some(adapter) = &step.gpu.adapter {
        settings["requestedAdapter"] = serde_json::to_value(adapter)?;
    }
    if let Some(seed) = step.comparison_seed {
        settings["comparison"] = json!({"seed":seed,"repetition":step.repetition,"repetitions":3});
    }
    Ok(settings)
}

fn run_pair(
    cli: &Cli,
    step: &Step<'_>,
    suite_id: Uuid,
    suite_count: usize,
    measurements: &Path,
    run: &mut Running,
    plan: Option<&resume::Plan>,
) -> Result<Option<PathBuf>> {
    let planned_data = plan.map(|saved| &saved.slots[step.number - 1].data);
    let bench = cli.mode == "bench";
    let root = &cli.root;
    let Pair {
        target: t,
        scenario: s,
        timing: cfg,
    } = step.pair;
    let viewport = if t.kind == "web" { s.viewport() } else { None };
    let preference = step.gpu.preference.key();
    let adapter = step.gpu.adapter.as_ref();
    let id = crate::new_id()?;
    let run_id = id.to_string();
    let method = cli.opts.fps_method;
    let scratch = Scratch::new(id)?;
    let dir = &scratch.dir;
    let mut session = None;
    let mut data = json!({"version":s.data_version,"sha256":{}});
    let mut finalizing = false;
    let mut measure = || -> Result<Value> {
        let scenario_file = s.target_file(root, t)?;
        let config_uri = scenario_file.as_ref().map(|(uri, _)| uri.clone());
        if bench {
            if let Some((_, bytes)) = &scenario_file {
                dataset::DatasetCheck::default().verify(
                    root,
                    bytes,
                    &mut Preparation::default(),
                )?;
            }
            data = result_data(
                root,
                step.pair,
                scenario_file.as_ref().map(|(_, bytes)| bytes.as_slice()),
                planned_data.is_some_and(|data| data["sha256"].get("targetEntry").is_some()),
                planned_data.and_then(|data| data["sha256"]["targetArtifacts"].as_str()),
                &mut Preparation::default(),
            )?;
            if planned_data.is_some_and(|planned| planned != &data) {
                return err("The benchmark input changed after the plan was saved.");
            }
        }
        let custom = if bench && method == FpsMethod::Custom {
            Some((
                run_id.as_str(),
                t.frame_report_source
                    .as_deref()
                    .ok_or("Custom FPS source is missing")?,
            ))
        } else {
            None
        };
        let session = session.insert(Session::new(
            root,
            dir,
            bench,
            s.workload == "icons",
            cfg.duration,
            scenario_file.clone(),
            SessionProtocol { custom, viewport },
        )?);
        let url = session.url();
        let mut application_arguments = Vec::new();
        for argument in &t.arguments {
            if argument == "{scenarioFile}" {
                let (_, bytes) = scenario_file
                    .as_ref()
                    .ok_or("target argument requires a bound scenario file")?;
                let file = dir.join("scenario.json");
                fs::write(&file, bytes)?;
                application_arguments.push(file.display().to_string());
            } else if argument == "{sessionUrl}" {
                application_arguments.push(url.clone());
            } else {
                application_arguments.push(argument.clone());
            }
        }
        // The helper considers only windows owned by the target's process tree.
        let (default_title, window_class) = if t.kind == "web" {
            (format!("127.0.0.1_/{}", t.entry), "Chrome_WidgetWin_1")
        } else {
            (t.name.clone(), "SunAwtFrame")
        };
        let (title, class_fallback) = match t.window_title.as_deref() {
            Some(prefix) => (prefix, None),
            None => (default_title.as_str(), Some(window_class)),
        };
        let language = cli.benchmark_language.as_str();
        let java_renderer = t.java_renderer.as_deref().filter(|_| bench);
        let args = if t.kind == "web" {
            let scenario_query = config_uri.as_ref().map_or_else(String::new, |uri| {
                // Catalog paths contain ASCII identifiers and slash separators.
                format!("&scenarioFile={}", uri.replace('/', "%2F"))
            });
            let viewport_query = viewport.map_or_else(String::new, |(width, height)| {
                format!("&viewportWidth={width}&viewportHeight={height}")
            });
            let mut args = vec![
                format!("--user-data-dir={}", dir.join("chrome-profile").display()),
                if language == "tr" {
                    "--lang=tr"
                } else {
                    "--lang=en-US"
                }
                .into(),
                "--no-first-run".into(),
                "--no-default-browser-check".into(),
                "--disable-background-networking".into(),
                "--disable-component-update".into(),
                "--disable-sync".into(),
                "--disable-extensions".into(),
                "--disable-infobars".into(),
                "--disable-background-mode".into(),
                "--no-proxy-server".into(),
                if let Some((width, height)) = viewport {
                    format!("--window-size={width},{height}")
                } else {
                    "--window-size=1000,800".into()
                },
                format!(
                "--app={url}/{}?scenario={}&mode={}&scenarioId={}&lang={language}{scenario_query}{viewport_query}",
                t.entry, s.workload, cli.mode, s.id
            ),
            ];
            if viewport.is_some() {
                args.push("--start-fullscreen".into());
                args.push("--force-device-scale-factor=1".into());
            }
            args
        } else if t.kind == "java" {
            let mut args = Vec::new();
            if java_renderer == Some("java2d") {
                args.extend([
                    "--add-opens=java.desktop/sun.java2d.opengl=ALL-UNNAMED".into(),
                    "--add-opens=java.desktop/sun.java2d.pipe.hw=ALL-UNNAMED".into(),
                    "-Dsun.java2d.d3d=false".into(),
                    "-Dsun.java2d.opengl=true".into(),
                ]);
            }
            if java_renderer.is_some() {
                args.extend([
                    format!(
                        "-Dbenchmark.studio.rendererPath={}",
                        dir.join("java-renderer.json").display()
                    ),
                    format!("-Dbenchmark.studio.rendererToken={id}"),
                ]);
            }
            args.extend([
                "-cp".into(),
                root.join(&t.entry).display().to_string(),
                t.main_class.clone().unwrap(),
            ]);
            if t.window_ready() {
                args.extend(application_arguments);
            } else {
                args.extend([url, s.workload.clone(), cli.mode.clone()]);
                if let Some(uri) = config_uri {
                    args.push(uri);
                    args.push(s.id.clone());
                }
            }
            args
        } else {
            application_arguments
        };
        let exe = if t.kind == "native" {
            native_launch_path(t.entry_file(root)?)
        } else {
            runtime(root, &t.kind)?
        };
        let cwd = if t.kind == "native" {
            exe.parent().unwrap_or(root)
        } else {
            root
        };
        let spec = json!({"exe":exe,"args":args,"cwd":cwd,"dir":dir,"readiness":if t.window_ready() {"window"} else {"protocol"},"mode":cli.mode,"warmupMs":cfg.warm,"durationMs":cfg.duration,"captureMs":cfg.capture,
            "requestGpu":preference,"requestedAdapter":adapter,"windowTitle":title,"targetKind":t.kind,"runnerPid":std::process::id(),
            "root":root,"fpsMethod":method.key(),"frameReportGraceMs":FRAME_REPORT_GRACE_MS,"javaRenderer":java_renderer.is_some(),
            "javaRendererKind":java_renderer,"javaRendererToken":java_renderer.map(|_| id.to_string()),
            "nativeRenderer":t.native_renderer.as_deref(),
            "nativeRendererToken":t.native_renderer.as_ref().filter(|_| bench).map(|_| id.to_string()),
            "framebufferCapture":t.framebuffer_capture.as_ref(),
            "readyTimeoutMs":t.ready_timeout_ms,"scopedJavaGpuPreference":t.scoped_java_gpu_preference.unwrap_or(false),
            "windowTitleAlternate":null,"windowClassFallback":class_fallback,
            "viewport":viewport.map(|(width, height)| json!({"width":width,"height":height}))});
        let specfile = dir.join("spec.json");
        fs::write(&specfile, serde_json::to_vec(&spec)?)?;
        let mut cmd = powershell();
        cmd.arg("-File")
            .arg(root.join("scripts/measure.ps1"))
            .arg("-Spec")
            .arg(specfile)
            .stdin(Stdio::null());
        if run.controls.abort_attempt(cli, true) {
            return Ok(Value::Null);
        }
        let mut child = cmd.spawn()?;
        run.helper_running = true;
        let mut warmed = false;
        let mut announced = false;
        let mut reported_preflight = [false; 4];
        let status = loop {
            if let Some(v) = child.try_wait()? {
                break v;
            }
            if run.controls.abort_attempt(cli, false) && !dir.join("cancel").exists() {
                fs::write(dir.join("cancel"), b"")?;
            }
            if bench
                && !warmed
                && dir.join("ready").is_file()
                && (viewport.is_none() || dir.join("viewport-verified").is_file())
            {
                warmed = true;
                event(
                    cli,
                    json!({"type":"warmup","durationMs":cfg.warm,"measurementMs":cfg.duration}),
                );
            }
            if bench && cli.ui_events {
                for (index, (file, stage, status)) in [
                    ("foreground-wait", "foreground", "waiting"),
                    ("gpu-check", "gpu", "checking"),
                    ("gpu-verified", "gpu", "verified"),
                    ("foreground-lost", "foreground", "lost"),
                ]
                .into_iter()
                .enumerate()
                {
                    let path = dir.join(file);
                    if reported_preflight[index] || !path.is_file() {
                        continue;
                    }
                    reported_preflight[index] = true;
                    let adapter_name = if status == "verified" {
                        fs::read_to_string(path).ok()
                    } else {
                        None
                    };
                    event(
                        cli,
                        json!({"type":"preflight","stage":stage,"status":status,
                            "adapterName":adapter_name}),
                    );
                }
            }
            if bench && !announced && dir.join("go").is_file() {
                announced = true;
                println!("MEASURE {} ms", cfg.duration);
                event(cli, json!({"type":"measure","durationMs":cfg.duration}));
                std::io::stdout().flush()?;
            }
            if bench && !finalizing && dir.join("finalizing").is_file() {
                finalizing = true;
                event(cli, json!({"type":"finalizing"}));
            }
            thread::sleep(Duration::from_millis(50));
        };
        run.helper_running = false;
        if !bench {
            return if status.success() {
                Ok(Value::Null)
            } else {
                err(format!("open failed: {status}"))
            };
        }
        if !dir.join("metrics.json").is_file() {
            return err(format!(
                "measurement helper exited {status} before writing metrics"
            ));
        }
        catalog::json_file(&dir.join("metrics.json"))
    };
    let outcome = measure();
    if !run.helper_running && run.controls.abort_attempt(cli, true) {
        return Ok(None);
    }
    let mut metrics = match outcome {
        Ok(metrics) if bench => metrics,
        Ok(_) => return Ok(None),
        Err(error) if bench && !run.helper_running => {
            fallback(&error.to_string(), preference, adapter.is_some(), method)
        }
        Err(error) => return Err(error),
    };
    if !finalizing {
        event(cli, json!({"type":"finalizing"}));
    }
    let observed_viewport = session.as_ref().and_then(Session::viewport);
    metrics["display"]["mapViewportAtReady"] = match observed_viewport {
        Some((w, h)) => {
            json!({"width":w,"height":h,"unit":"physical_px","source":"target_first_draw","reason":null})
        }
        None => {
            json!({"width":null,"height":null,"unit":"physical_px","source":"target_first_draw","reason":"target_viewport_not_reported"})
        }
    };
    if viewport.is_some() && viewport != observed_viewport && metrics["status"] == "complete" {
        let reason = if observed_viewport.is_some() {
            "target_viewport_mismatch"
        } else {
            "target_viewport_not_reported"
        };
        metrics["status"] = "partial".into();
        metrics["reason"] = reason.into();
        metrics["display"]["reason"] = reason.into();
    }
    if method == FpsMethod::Custom {
        let completed_window = matches!(metrics["status"].as_str(), Some("complete" | "partial"))
            && metrics["reason"] != "target_exited_early"
            && metrics["timing"]["elapsedMs"]
                .as_f64()
                .is_some_and(|ms| ms >= cfg.duration as f64);
        let frame_report = session
            .as_ref()
            .filter(|_| completed_window)
            .and_then(Session::frame_report);
        let count = frame_report.map(|report| report.count);
        if let Some(timeline) = session
            .as_ref()
            .and_then(|session| session.frame_timeline(count))
        {
            metrics["frameTimeline"] = timeline;
        }
        let reason = if count.is_some() {
            Value::Null
        } else if completed_window {
            "custom_frame_report_missing".into()
        } else {
            "custom_measurement_incomplete".into()
        };
        metrics["applicationFrames"] = json!({"count":count, "windowMs":count.map(|_| cfg.duration),
            "fps":count.map(|n| n as f64 * 1000.0 / cfg.duration as f64),
            "source":t.frame_report_source,"version":"1","reason":reason});
        if let Some(times) = frame_report.and_then(|report| report.frame_times) {
            metrics["applicationFrames"]["frameTimes"] = json!(times);
        }
        if count.is_none()
            && (metrics["status"] == "complete"
                || metrics["reason"] == "one_or_more_measurements_unavailable")
        {
            metrics["status"] = "partial".into();
            metrics["reason"] = reason;
        }
    }
    let rounds = session.as_ref().map_or_else(Vec::new, Session::rounds);
    let effort = workload(&s.workload, cfg.duration, &rounds);
    let missing =
        effort["missed"].as_u64().unwrap_or(0) + effort["incomplete"].as_u64().unwrap_or(0);
    if missing > 0 && metrics["status"] == "complete" {
        metrics["status"] = "partial".into();
        metrics["reason"] = "Incomplete icon rounds".into();
    }
    let observed = observed_frame_count(&metrics, cfg.duration);
    if let Some(count) = observed {
        metrics["observedFrameRate"] = json!({"kind":"lower_bound","count":count,"windowMs":cfg.duration,
            "fps":count as f64 * 1000.0 / cfg.duration as f64});
    }
    crate::resource_load::annotate(&mut metrics, cfg.duration);
    let mut result = json!({"schemaVersion":1,"runId":id.to_string(),"recordedUtc":chrono::DateTime::<chrono::Utc>::from(std::time::SystemTime::now()).to_rfc3339(),"runnerVersion":env!("CARGO_PKG_VERSION"),
        "target":{"id":t.id,"version":t.version,"kind":t.kind},"targetName":t.name,
        "scenario":{"id":s.id,"version":s.version},"data":data,
        "settings":result_settings(step)?,
        "workload":effort,"metrics":metrics,"runtime":{"kind":t.kind,"version":metrics["environment"]["targetRuntimeVersion"]}});
    if bench {
        if let Some(profile) = timing_profile(&cli.opts, step.comparison_seed.is_some()) {
            result["settings"]["timingProfile"] = json!(profile);
        }
    }
    result["benchmarkSuite"] = json!({"id":suite_id.to_string(),"index":step.number,"count":suite_count,"completion":"suite-archive"});
    if let Some(application_id) = &s.application_id {
        result["applicationId"] = json!(application_id);
    }
    if let Some(plan) = plan {
        if let Some(period) = &plan.benchmark_period {
            result["benchmarkPeriod"] = serde_json::to_value(period)?;
        }
        if let Some(retry) = &plan.retry_of {
            result["benchmarkRetry"] =
                json!({"suiteId": retry.suite_id, "slot": retry.slots[step.number - 1]});
        }
    }
    let dest = package::publish(measurements, &result, dir)?;
    run.changes.added.push(dest.clone());
    let usable = package::suite_eligible(&metrics);
    let fps_metric = &metrics[if method == FpsMethod::Custom {
        "applicationFrames"
    } else {
        "frames"
    }];
    let gpu = &metrics["gpu"];
    let mut renderer = gpu["renderer"].clone();
    if let (Some(luid), Some(adapters)) =
        (renderer["adapterLuid"].as_str(), gpu["adapters"].as_array())
    {
        let mut matching = adapters
            .iter()
            .filter(|item| item["luid"].as_str() == Some(luid));
        if let Some(item) = matching.next() {
            if matching.next().is_none() {
                renderer["adapterName"] = item["name"].clone();
            }
        }
    }
    println!("RESULT {} {}", metrics["status"], dest.display());
    let mut liveness = metrics["targetLiveness"].clone();
    if let Some(summary) = liveness.as_object_mut() {
        summary.remove("checks");
    }
    event(
        cli,
        json!({"type":"saved","number":step.number,"path":dest,"status":metrics["status"],"eligible":usable,
            "reason":metrics["reason"],"displayReason":metrics["display"]["reason"],
            "captureReason":metrics["capture"]["reason"],"cpuReason":metrics["cpu"]["reason"],"ramReason":metrics["ram"]["reason"],
            "fpsMethod":method.key(),"fpsSource":fps_metric["source"],
            "fps":fps_metric["fps"],"fpsReason":fps_metric["reason"],"fpsSamples":fps_metric["count"],
            "observedFrameRate":metrics["observedFrameRate"],
            "targetLiveness":liveness,
            "gpuRequestedAdapter":adapter,"gpuRequestedAdapterStatus":gpu["requestedAdapterStatus"],
            "gpuPreflightAdapterName":gpu["preflightAdapterName"],
            "gpuObserved":gpu["observed"],"gpuStatus":gpu["status"],
            "gpuReason":gpu["reason"],"gpuPreferenceReason":gpu["preferenceReason"],"gpuRenderer":renderer}),
    );
    if effort["kind"] == "icons" {
        println!(
            "Icon rounds · on time {} · late {} · incomplete {} · missed {}",
            effort["onTime"], effort["late"], effort["incomplete"], effort["missed"]
        );
    }
    for (metric, field, label) in [
        ("cpu", "averagePercent", "Average CPU"),
        ("ram", "averagePercent", "Average RAM"),
    ] {
        if let Some(pct) = metrics[metric][field].as_f64() {
            println!("{label} {pct:.2}%");
        }
    }
    if let Some(model) = gpu["observed"].as_str() {
        let status = gpu["status"].as_str().unwrap_or("unverified");
        println!("Observed GPU: {model} ({status})");
    }
    if let Some(model) = renderer["adapterName"].as_str() {
        println!("Verified rendering adapter: {model}");
    }
    if let Some(status) = gpu["requestedAdapterStatus"].as_str() {
        println!("Requested adapter verification: {status}");
    }
    if let Some(reason) = gpu["preferenceReason"].as_str() {
        println!("GPU preference: {reason}");
    }
    if !cli.ui_events {
        match (fps_metric["fps"].as_f64(), observed) {
            (Some(value), _) => {
                let precision = if value > 0.0 && value < 0.005 { 3 } else { 2 };
                println!(
                    "{}: {value:.precision$} FPS ({} frames)",
                    fps_metric["source"], fps_metric["count"]
                );
            }
            (None, Some(count)) => {
                let floor = (count as u64 * 10_000_000 / cfg.duration) as f64 / 10_000.0;
                println!("Observed at least {floor:.4} FPS ({count} confirmed frames in {} ms). Final frame report missing.", cfg.duration);
            }
            (None, None) => {
                let reason = match metrics["reason"].as_str() {
                    Some(reason @ ("target_ready_timeout" | "target_exited_early")) => reason,
                    _ => fps_metric["reason"]
                        .as_str()
                        .unwrap_or("measurement_unavailable"),
                };
                println!("FPS unknown ({reason}).");
            }
        }
        let liveness = &metrics["targetLiveness"];
        let subject = if liveness["source"] == "chrome_cdp_renderer_main_thread" {
            "Chrome page main thread"
        } else {
            "Target window"
        };
        if liveness["status"] == "unresponsive" {
            println!(
                "{subject} missed {} of {} response checks during measurement.",
                liveness["unresponsiveSamples"], liveness["samples"]
            );
        } else if fps_metric["reason"] == "custom_frame_report_missing"
            || fps_metric["fps"].as_f64() == Some(0.0)
        {
            if liveness["status"] == "responsive" {
                println!(
                    "{subject} answered all {} response checks during measurement.",
                    liveness["samples"]
                );
            } else {
                println!("There is insufficient evidence to determine whether the target stalled.");
            }
        }
    }
    for (key, label) in [
        ("cpu", "CPU"),
        ("ram", "RAM"),
        ("capture", "Capture"),
        ("display", "Display"),
        ("gpu", "GPU"),
    ] {
        if let Some(reason) = metrics[key]["reason"].as_str() {
            println!("{label}: {reason}");
        }
    }
    if let Some(reason) = metrics["reason"].as_str() {
        println!("{reason}");
    }
    Ok(usable.then_some(dest))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn observed_count_uses_an_authenticated_prefix_when_the_final_report_is_missing() {
        let mut metrics = json!({
            "fpsMethod":"custom", "status":"partial", "reason":"custom_frame_report_missing",
            "timing":{"elapsedMs":20014.9},
            "applicationFrames":{"source":"opengl_swap_complete", "fps":null, "count":null,
                "windowMs":null, "reason":"custom_frame_report_missing"},
            "frameTimeline":{"version":1, "source":"opengl_swap_complete", "complete":false,
                "startMs":60,"endMs":7300,"frameMs":[7221,7221]}
        });
        assert_eq!(observed_frame_count(&metrics, 20000), Some(2));
        for (pointer, bad_value) in [
            ("/frameTimeline/frameMs", json!([])),
            ("/frameTimeline/frameMs", json!([7299, 7221])),
            ("/frameTimeline/frameMs", json!([7301])),
            ("/frameTimeline/source", json!("unrelated")),
            ("/frameTimeline/complete", json!(true)),
            ("/timing/elapsedMs", json!(18500)),
            ("/applicationFrames/fps", json!(0)),
            ("/reason", json!("target_exited_early")),
        ] {
            let old = metrics.pointer_mut(pointer).unwrap().take();
            *metrics.pointer_mut(pointer).unwrap() = bad_value;
            assert_eq!(observed_frame_count(&metrics, 20000), None, "{pointer}");
            *metrics.pointer_mut(pointer).unwrap() = old;
        }
    }

    fn inventory() -> Vec<GpuPass> {
        parse_gpu_inventory(
            r#"[
                {"name":"GPU A","luid":"0x00000000_0x0000000a","integrated":false,"pnpId":"PCI A"},
                {"name":"GPU A duplicate","luid":"0X00000000_0X0000000A","integrated":false,"pnpId":"PCI A"},
                {"name":"GPU B","luid":"0x00000000_0x0000000b","integrated":false,"pnpId":"PCI B"},
                {"name":"GPU C","luid":"0x00000000_0x0000000c","integrated":null,"pnpId":"PCI C"},
                {"name":"GPU D","luid":"0x00000000_0x0000000d","integrated":true,"pnpId":"PCI D"}
            ]"#,
        )
        .unwrap()
    }

    #[test]
    fn gpu_default_depends_on_mode_and_profile_override() {
        let profile: Options = serde_json::from_value(json!({"target":"web"})).unwrap();
        assert_eq!(
            GpuSelection::from_option(profile.gpu.as_deref(), true).unwrap(),
            GpuSelection::All
        );
        assert_eq!(
            GpuSelection::from_option(profile.gpu.as_deref(), false).unwrap(),
            GpuSelection::Preference(GpuPreference::Default)
        );
        for preference in [
            GpuPreference::Default,
            GpuPreference::Integrated,
            GpuPreference::Discrete,
        ] {
            for suite in [true, false] {
                assert_eq!(
                    GpuSelection::from_option(Some(preference.key()), suite).unwrap(),
                    GpuSelection::Preference(preference)
                );
            }
        }
        assert!(GpuSelection::from_option(Some("all"), false).is_err());
    }

    #[test]
    fn recorded_profile_is_independent_of_the_resolved_times() {
        let mut options = Options::default();
        assert_eq!(timing_profile(&options, false), Some("quick"));
        options.timing_profile = TimingProfile::Standard;
        assert_eq!(timing_profile(&options, false), Some("standard"));
        options.duration_ms = Some(4000);
        assert_eq!(timing_profile(&options, false), Some("custom"));
        options.timing_profile = TimingProfile::Comparison;
        assert_eq!(timing_profile(&options, true), Some("comparison"));
        assert_eq!(timing_profile(&options, false), None);
    }

    #[test]
    fn benchmark_timing_defaults_to_quick_and_accepts_explicit_profiles() {
        let catalog = Catalog {
            targets: vec![serde_json::from_value(json!({
                "schemaVersion":1,"id":"web","version":"1","name":"Web","kind":"web",
                "entry":"test.html","capabilities":["icons"]
            }))
            .unwrap()],
            scenarios: vec![serde_json::from_value(json!({
                "schemaVersion":1,"id":"icons","version":"1","name":"Icons","workload":"icons",
                "dataVersion":"1","warmupMs":5000,"durationMs":15000,"captureMs":7500
            }))
            .unwrap()],
        };
        let timings = |options: &Options, suite| {
            let timing = resolve_pairs(options, &catalog, suite).unwrap()[0].timing;
            (timing.warm, timing.duration, timing.capture)
        };
        let scenario_timing = (5000, 15000, 7500);
        assert_eq!(timings(&Options::default(), true), (3000, 4000, 3000));
        assert_eq!(timings(&Options::default(), false), scenario_timing);
        for (profile, expected) in [
            (json!({"target":"web"}), (3000, 4000, 3000)),
            (json!({"timingProfile":"quick"}), (3000, 4000, 3000)),
            (json!({"timingProfile":"standard"}), scenario_timing),
            (json!({"timingProfile":"comparison"}), scenario_timing),
            (json!({"durationMs":2000}), (3000, 2000, 1000)),
        ] {
            assert_eq!(
                timings(&serde_json::from_value(profile).unwrap(), true),
                expected
            );
        }
    }

    #[test]
    fn benchmark_quick_timing_varies_only_for_the_matching_target() {
        let make_target = |id| {
            serde_json::from_value(json!({
                "schemaVersion":1,"id":id,"version":"1","name":id,"kind":"web",
                "entry":"test.html","capabilities":["timed"]
            }))
            .unwrap()
        };
        let catalog = Catalog {
            targets: vec![make_target("sample-web"), make_target("sample-native")],
            scenarios: vec![serde_json::from_value(json!({
                "schemaVersion":1,"id":"tracks","version":"1","name":"Tracks","workload":"timed",
                "dataVersion":"1","warmupMs":5000,"durationMs":15000,"captureMs":7500,
                "quickTimingByTarget":{"sample-native":{"warmupMs":3000,"durationMs":20000,"captureMs":10000}}
            }))
            .unwrap()],
        };
        let timings = |options, suite| {
            resolve_pairs(&serde_json::from_value(options).unwrap(), &catalog, suite)
                .unwrap()
                .iter()
                .map(|p| (p.timing.warm, p.timing.duration, p.timing.capture))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            timings(json!({"timingProfile":"quick"}), true),
            [(3000, 4000, 3000), (3000, 20000, 10000)]
        );
        let standard = (5000, 15000, 7500);
        for profile in ["standard", "comparison"] {
            assert_eq!(
                timings(json!({"timingProfile":profile}), true),
                [standard; 2]
            );
        }
        assert_eq!(
            timings(json!({"target":"sample-native","scenario":"tracks"}), false),
            [standard]
        );
        for (options, expected) in [
            (
                json!({"target":"sample-native","durationMs":2000}),
                (3000, 2000, 1000),
            ),
            (
                json!({"target":"sample-native","warmupMs":50,"captureMs":750}),
                (50, 20000, 750),
            ),
            (
                json!({"target":"sample-native","warmupMs":0,"durationMs":1000,"captureMs":0}),
                (0, 1000, 0),
            ),
        ] {
            assert_eq!(timings(options, true), [expected]);
        }
    }

    #[test]
    fn inventory_deduplicates_luid_and_keeps_same_class_adapters() {
        let gpus = inventory();
        let names: Vec<_> = gpus.iter().map(GpuPass::name).collect();
        assert_eq!(names, ["GPU A", "GPU B", "GPU C", "GPU D"]);
        assert_eq!(gpus[0].preference, GpuPreference::Discrete);
        assert_eq!(gpus[1].preference, GpuPreference::Discrete);
        assert_eq!(gpus[2].preference, GpuPreference::Default);
        assert_eq!(gpus[3].preference, GpuPreference::Integrated);
        assert_eq!(
            serde_json::to_value(gpus[1].adapter.as_ref().unwrap()).unwrap(),
            json!({"luid":"0x00000000_0x0000000b","name":"GPU B","pnpId":"PCI B"})
        );
        assert!(parse_gpu_inventory("[]").is_err());
        assert!(parse_gpu_inventory("{}").is_err());
        assert!(parse_gpu_inventory(
            r#"[{"name":"GPU","luid":"unknown","integrated":null,"pnpId":""}]"#
        )
        .is_err());
    }

    #[test]
    fn application_scenarios_require_an_explicit_matching_scope() -> Result<()> {
        let target = |id| {
            serde_json::from_value(json!({
                "schemaVersion":1,"id":id,"version":"1","name":id,"kind":"web",
                "entry":"test.html","capabilities":["timed"]
            }))
        };
        let scenario = |id, owner: Option<&str>| {
            let mut value = json!({
                "schemaVersion":1,"id":id,"version":"1","name":id,"workload":"timed",
                "dataVersion":"1","warmupMs":0,"durationMs":1000
            });
            if let Some(owner) = owner {
                value["applicationId"] = json!(owner);
                value["targetFiles"] = json!({(owner):"examples/custom/scenario.json"});
            }
            serde_json::from_value(value)
        };
        let catalog = Catalog {
            targets: vec![target("sample-web")?, target("sample-java")?],
            scenarios: vec![
                scenario("shared", None)?,
                scenario("web-special", Some("sample-web"))?,
                scenario("sample-java-special", Some("sample-java"))?,
            ],
        };
        let explicit_all = Options {
            scenario: Some("all".into()),
            ..Options::default()
        };
        for options in [&Options::default(), &explicit_all] {
            let shared = resolve_pairs(options, &catalog, true)?;
            assert_eq!(shared.len(), 2);
            assert!(shared.iter().all(|pair| pair.scenario.id == "shared"));
        }
        let selected = Options {
            target: Some("sample-web".into()),
            scenario: Some("web-special".into()),
            ..Options::default()
        };
        assert_eq!(
            resolve_pairs(&selected, &catalog, true)?[0].target.id,
            "sample-web"
        );
        assert_eq!(
            resolve_pairs(&selected, &catalog, false)?[0].target.id,
            "sample-web"
        );
        let wrong_target = Options {
            target: Some("sample-java".into()),
            ..selected.clone()
        };
        assert!(resolve_pairs(&wrong_target, &catalog, true).is_err());
        let mixed = Options {
            scenario: Some("shared,web-special".into()),
            ..selected
        };
        assert!(resolve_pairs(&mixed, &catalog, true).is_err());
        let app_set = Some(ScenarioSet::Application);
        let scoped = catalog
            .with_scenario_set(Path::new("."), app_set, Some("sample-java"))?
            .unwrap();
        let app = Options {
            target: Some("sample-java".into()),
            scenario_set: app_set,
            ..Options::default()
        };
        let special = resolve_pairs(&app, &scoped, true)?;
        assert_eq!(special.len(), 1);
        assert!(policy::covers_selection(&catalog, &app, &special));
        assert_eq!(special[0].scenario.id, "sample-java-special");
        assert!(catalog
            .with_scenario_set(Path::new("."), app_set, Some("all"))
            .is_err());
        Ok(())
    }

    #[test]
    fn plan_orders_compatible_pairs_with_numbering_reset_per_gpu() {
        let target = |id, capabilities| {
            serde_json::from_value(json!({
                "schemaVersion":1,"id":id,"version":"1","name":id,"kind":"web",
                "entry":"test.html","capabilities":capabilities
            }))
            .unwrap()
        };
        let scenario = |id, workload| {
            serde_json::from_value(json!({
                "schemaVersion":1,"id":id,"version":"1","name":id,"workload":workload,
                "dataVersion":"1","warmupMs":0,"durationMs":1000
            }))
            .unwrap()
        };
        let catalog = Catalog {
            targets: vec![
                target("web", vec!["icons", "panzoom"]),
                target("other", vec!["panzoom"]),
            ],
            scenarios: vec![scenario("icons", "icons"), scenario("panzoom", "panzoom")],
        };
        let work = resolve_pairs(&Options::default(), &catalog, true).unwrap();
        assert!(policy::covers_selection(
            &catalog,
            &Options::default(),
            &work
        ));
        assert!(!policy::covers_selection(
            &catalog,
            &Options::default(),
            &work[1..]
        ));
        let other = Options {
            target: Some("other".into()),
            ..Default::default()
        };
        assert!(policy::covers_selection(&catalog, &other, &work[2..]));
        let gpus = inventory();
        let steps = plan_steps(&work, &gpus[..2]);
        assert_eq!(steps.len(), 6);
        let repeated = comparison_steps(&steps, 42);
        assert_eq!(repeated.len(), 18);
        let order = |steps: &[Step<'_>]| {
            steps
                .iter()
                .map(|step| (step.gpu_number, step.target_number, step.scenario_number))
                .collect::<Vec<_>>()
        };
        assert_eq!(order(&repeated), order(&comparison_steps(&steps, 42)));
        for (i, round) in repeated.chunks(steps.len()).enumerate() {
            assert_eq!(
                round
                    .iter()
                    .map(|step| step.repetition)
                    .collect::<HashSet<_>>(),
                HashSet::from([i + 1])
            );
            let mut scheduled = order(round);
            scheduled.sort_unstable();
            assert_eq!(scheduled, order(&steps));
        }
        let custom = Options {
            fps_method: FpsMethod::Custom,
            ..Default::default()
        };
        assert!(resolve_pairs(&custom, &catalog, true).is_err());
        for (index, step) in steps.iter().enumerate() {
            assert_eq!(step.number, index + 1);
            assert_eq!(step.gpu_number, index / 3 + 1);
            assert_eq!(step.gpu_count, 2);
            assert_eq!(step.target_count, 2);
            let expected = [
                ("web", "icons", 1, 1, 2),
                ("web", "panzoom", 1, 2, 2),
                ("other", "panzoom", 2, 1, 1),
            ];
            assert_eq!(
                (
                    step.pair.target.id.as_str(),
                    step.pair.scenario.id.as_str(),
                    step.target_number,
                    step.scenario_number,
                    step.scenario_count
                ),
                expected[index % 3]
            );
        }
    }

    #[test]
    fn missed_and_late_are_distinct() {
        let r = workload(
            "icons",
            3000,
            &[
                Round {
                    index: 0,
                    changed: 10000,
                    elapsed_us: 800,
                    start_offset_ms: 0,
                },
                Round {
                    index: 2,
                    changed: 10000,
                    elapsed_us: 2000,
                    start_offset_ms: 2999,
                },
            ],
        );
        assert_eq!(r["onTime"], 1);
        assert_eq!(r["late"], 1);
        assert_eq!(r["missingIndices"], json!([1]));
    }
    #[test]
    fn native_launch_uses_a_conventional_path_only_when_it_resolves_to_the_same_file() -> Result<()>
    {
        let scratch = Scratch::new(crate::new_id()?)?;
        let file = scratch.dir.join("sample.exe");
        fs::write(&file, b"sample executable path")?;
        let canonical = file.canonicalize()?;
        let launch = native_launch_path(canonical.clone());
        assert!(!launch.to_string_lossy().starts_with(r"\\?\"));
        assert_eq!(launch.canonicalize()?, canonical);

        let missing = canonical.with_file_name("missing.exe");
        assert_eq!(native_launch_path(missing.clone()), missing);
        let long = canonical.with_file_name(format!("{}.exe", "a".repeat(260)));
        assert_eq!(native_launch_path(long.clone()), long);
        Ok(())
    }

    #[test]
    fn bounds() {
        assert!(catalog::timing(0, 1000, 1000).is_err());
        assert!(catalog::timing(0, 1000, 0).is_ok());
    }
}
