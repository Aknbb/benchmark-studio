mod catalog;
mod engine;
mod local_management;
mod local_results;
mod local_results_snapshot;
mod local_results_web;
mod package;
mod preparation;
mod resource_load;
mod session;
mod transfer;

use catalog::{json_file, Catalog, ScenarioSet};
use serde::{Deserialize, Serialize};
use std::{
    env,
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::ExitCode,
};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
fn err<T>(s: impl Into<String>) -> Result<T> {
    Err(s.into().into())
}

fn new_id() -> Result<uuid::Uuid> {
    #[link(name = "ole32")]
    extern "system" {
        fn CoCreateGuid(out: *mut [u32; 4]) -> i32;
    }
    let mut value = [0u32; 4];
    // CoCreateGuid writes one 16-byte GUID, aligned to a DWORD, and returns S_OK.
    if unsafe { CoCreateGuid(&mut value) } != 0 {
        return err("Windows GUID creation failed");
    }
    let mut bytes = [0; 16];
    for (slot, word) in bytes.as_chunks_mut::<4>().0.iter_mut().zip(value) {
        slot.copy_from_slice(&word.to_ne_bytes());
    }
    Ok(uuid::Uuid::from_bytes_le(bytes))
}

fn owned_console_window() -> isize {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetConsoleProcessList(processes: *mut u32, count: u32) -> u32;
        fn GetConsoleWindow() -> isize;
    }
    let mut process = 0;
    // A shell or terminal that started this process shares the console, so only
    // hide a console that Windows allocated exclusively for Benchmark Studio.
    if unsafe { GetConsoleProcessList(&mut process, 1) } == 1 && process == std::process::id() {
        return unsafe { GetConsoleWindow() };
    }
    0
}

fn show_console(window: isize, visible: bool) {
    #[link(name = "user32")]
    extern "system" {
        fn ShowWindow(window: isize, command: i32) -> i32;
    }
    if window != 0 {
        // SW_SHOW restores startup diagnostics on failure. SW_HIDE keeps the WPF
        // launcher as the sole visible window when started from Explorer.
        unsafe { ShowWindow(window, if visible { 5 } else { 0 }) };
    }
}

#[derive(Deserialize, Serialize, Default, Debug, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum FpsMethod {
    #[default]
    Presentmon,
    Custom,
}

impl FpsMethod {
    fn key(self) -> &'static str {
        match self {
            Self::Presentmon => "presentmon",
            Self::Custom => "custom",
        }
    }
}

#[derive(Deserialize, Serialize, Default, Debug, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum TimingProfile {
    Standard,
    #[default]
    Quick,
    Comparison,
}

#[derive(Deserialize, Serialize, Default, Debug, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
struct Options {
    target: Option<String>,
    scenario: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    scenario_set: Option<ScenarioSet>,
    gpu: Option<String>,
    fps_method: FpsMethod,
    timing_profile: TimingProfile,
    comparison_seed: Option<u32>,
    warmup_ms: Option<u64>,
    duration_ms: Option<u64>,
    capture_ms: Option<u64>,
    output: Option<PathBuf>,
}

struct Cli {
    mode: String,
    opts: Options,
    root: PathBuf,
    signal: Option<PathBuf>,
    restart: Option<PathBuf>,
    resume: Option<PathBuf>,
    resume_slots: Option<Vec<usize>>,
    repair: bool,
    run_id: Option<String>,
    run_ids: Option<String>,
    file: Option<PathBuf>,
    ui_events: bool,
    language: Option<String>,
    benchmark_language: String,
}

fn parse() -> Result<Cli> {
    let binary = env::current_exe()?;
    let root = binary
        .ancestors()
        .skip(1)
        .find(|p| p.join("scripts/measure.ps1").is_file())
        .unwrap_or(Path::new("."))
        .to_owned();
    parse_args(root, env::args().skip(1))
}

fn parse_args(root: PathBuf, mut args: impl Iterator<Item = String>) -> Result<Cli> {
    let mode = args.next().unwrap_or_else(|| "ui".into());
    let mut pairs = Vec::new();
    while let Some(k) = args.next() {
        pairs.push((
            k.clone(),
            args.next()
                .ok_or_else(|| format!("{k}: missing argument"))?,
        ));
    }
    let root = std::path::absolute(
        pairs
            .iter()
            .rfind(|(key, _)| key == "--root")
            .map_or(root, |(_, value)| PathBuf::from(value)),
    )?;
    let mut signal = None;
    let mut file = None;
    let mut restart = None;
    let mut resume = None;
    let mut resume_slots = None;
    let mut repair = false;
    let mut run_id = None;
    let mut run_ids = None;
    let mut ui_events = false;
    let mut language = None;
    if pairs.iter().any(|(key, _)| key == "--scenario")
        && pairs.iter().any(|(key, _)| key == "--scenario-set")
    {
        return err("Choose either --scenario or --scenario-set.");
    }
    if pairs.iter().any(|(key, _)| key == "--resume")
        && (mode != "bench"
            || pairs.iter().any(|(key, _)| {
                !matches!(
                    key.as_str(),
                    "--resume"
                        | "--resume-slots"
                        | "--repair-slots"
                        | "--root"
                        | "--cancel-file"
                        | "--ui-events"
                )
            }))
    {
        return err("--resume is a bench option and reuses the saved benchmark settings.");
    }
    if pairs.iter().any(|(key, _)| key == "--restart")
        && (mode != "bench"
            || pairs.iter().any(|(key, _)| {
                !matches!(
                    key.as_str(),
                    "--restart" | "--root" | "--cancel-file" | "--ui-events"
                )
            }))
    {
        return err(
            "--restart is a bench option and starts a fresh session with the saved selections.",
        );
    }
    let mut opts: Options = if let Some((_, profile)) = pairs.iter().find(|(k, _)| k == "--profile")
    {
        json_file(Path::new(profile))?
    } else {
        Options::default()
    };
    for (k, v) in pairs {
        match k.as_str() {
            "--root" | "--profile" => (),
            "--target" => opts.target = Some(v),
            "--scenario" => {
                opts.scenario = Some(v);
                opts.scenario_set = None;
            }
            "--scenario-set" => {
                opts.scenario_set = Some(serde_json::from_value(v.into())?);
                opts.scenario = None;
            }
            "--warmup-ms" => opts.warmup_ms = Some(v.parse()?),
            "--duration-ms" => opts.duration_ms = Some(v.parse()?),
            "--capture-ms" => opts.capture_ms = Some(v.parse()?),
            "--gpu" => opts.gpu = Some(v),
            "--fps-method" => opts.fps_method = serde_json::from_value(v.into())?,
            "--timing-profile" => opts.timing_profile = serde_json::from_value(v.into())?,
            "--comparison-seed" => opts.comparison_seed = Some(v.parse()?),
            "--output" => opts.output = Some(v.into()),
            "--cancel-file" => signal = Some(v.into()),
            "--restart" => restart = Some(v.into()),
            "--resume" => resume = Some(v.into()),
            "--resume-slots" | "--repair-slots" if mode == "bench" => {
                if resume_slots.is_some() {
                    return err("Choose only one set of benchmark steps.");
                }
                repair = k == "--repair-slots";
                let mut values = Vec::new();
                let mut unique = std::collections::HashSet::new();
                for slot in v.split(',') {
                    let number = slot.parse::<usize>()?;
                    if number == 0 || !unique.insert(number) || values.len() >= 4096 {
                        return err("Choose up to 4096 distinct, positive benchmark slot numbers.");
                    }
                    values.push(number);
                }
                resume_slots = Some(values);
            }
            "--run-id" if mode == "local-open" => run_id = Some(v),
            "--run-ids" if mode == "local-delete" => run_ids = Some(v),
            "--file" => file = Some(v.into()),
            "--ui-events" if v == "json" => ui_events = true,
            "--language" if mode == "local-results" && matches!(v.as_str(), "en" | "tr") => {
                language = Some(v)
            }
            _ => return err(format!("unknown option {k}")),
        }
    }
    if resume_slots.is_some() && resume.is_none() {
        return err("Selected steps require bench --resume PATH.");
    }
    if opts.scenario_set.is_some() {
        if !matches!(mode.as_str(), "bench" | "list" | "prepare-catalog") {
            return err("--scenario-set requires the bench or list command");
        }
        if opts.scenario.is_some() {
            return err("Choose either scenario or scenarioSet in the run profile");
        }
    }
    Ok(Cli {
        mode,
        opts,
        root,
        signal,
        restart,
        resume,
        resume_slots,
        repair,
        run_id,
        run_ids,
        file,
        ui_events,
        language,
        benchmark_language: if env::var("BENCHMARK_STUDIO_LANGUAGE").as_deref() == Ok("tr") {
            "tr"
        } else {
            "en"
        }
        .into(),
    })
}

fn run() -> Result<bool> {
    let cli = parse()?;
    if cli.mode == "--benchmark-period-version" {
        println!("1");
        return Ok(true);
    }
    if cli.mode == "--benchmark-artifacts-version" {
        println!("{}", engine::ARTIFACTS_VERSION);
        return Ok(true);
    }
    if matches!(cli.mode.as_str(), "--help" | "-h" | "help") {
        println!("benchmark-studio [ui|list|open|bench|import|verify|submit|assemble-suite|local-results|local-list|local-open|local-delete|local-sessions]\n  --root PATH --profile JSON --target ID|all --scenario ID|all --gpu adapter:<LUID>|all|default|integrated|discrete\n  bench and list accept --scenario-set normal|stress when those shared sets are installed\n  bench defaults to Normal when installed; --scenario all selects all shared scenarios\n  bench and list accept --scenario-set application --target ID for a target's special scenarios\n  bench and open accept --target ID --scenario ID for one special scenario\n  list without a scenario set shows the full catalog\n  --fps-method presentmon|custom --timing-profile quick|standard|comparison --comparison-seed N\n  --warmup-ms MS --duration-ms MS --capture-ms MS --output DIR --file PATH\n  bench --resume ABSOLUTE_SESSION_PATH reuses the saved settings\n  bench --resume PATH --resume-slots 1,3 runs selected steps in a separate session\n  bench --resume PATH --repair-slots 1,3 completes only selected unfinished steps in place\n  bench --restart PATH runs all saved steps in a new session\n  local-results [--language en|tr] [--output NEW_DIR to save the web report]\n  local-list and local-sessions emit JSON\n  local-open --run-id UUID --output NEW_PNG; local-delete --run-ids UUID[,UUID]\n  bench defaults to PresentMon and one quick pass on each physical adapter\n  quick defaults to a 3 s warm-up, 4 s measurement, and capture 3 s into measurement\n  scenarios can override quick timing for individual targets");
        return Ok(true);
    }
    if cli.mode == "local-results" {
        let console = owned_console_window();
        show_console(console, false);
        let opened = local_results_web::show(
            &cli.root,
            cli.language.as_deref(),
            cli.opts.output.as_deref(),
        );
        if opened.is_err() {
            show_console(console, true);
        }
        opened?;
        return Ok(true);
    }
    let local = match cli.mode.as_str() {
        "local-list" => Some(local_management::list(&cli.root)?),
        "local-open" => Some(local_management::open(
            &cli.root,
            cli.run_id
                .as_deref()
                .ok_or("local-open --run-id UUID --output FILE")?,
            cli.opts
                .output
                .as_deref()
                .ok_or("local-open --run-id UUID --output FILE")?,
        )?),
        "local-delete" => Some(local_management::delete(
            &cli.root,
            cli.run_ids
                .as_deref()
                .ok_or("local-delete --run-ids UUID[,UUID]")?,
        )?),
        "local-sessions" => Some(engine::local_sessions(&cli.root)?),
        _ => None,
    };
    if let Some(data) = local {
        println!("{}", serde_json::to_string(&data)?);
        return Ok(true);
    }
    if cli.mode == "ui" {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let console = owned_console_window();
        show_console(console, false);
        let status = engine::powershell()
            .creation_flags(CREATE_NO_WINDOW)
            .arg("-STA")
            .arg("-File")
            .arg(cli.root.join("scripts/ui.ps1"))
            .arg("-Runner")
            .arg(env::current_exe()?)
            .arg("-Root")
            .arg(&cli.root)
            .status();
        if !matches!(&status, Ok(code) if code.success()) {
            show_console(console, true);
        }
        let status = status?;
        return Ok(status.success());
    }
    if cli.mode == "assemble-suite" {
        let path =
            package::assemble_legacy(cli.file.as_deref().ok_or("assemble-suite --file PATH")?)?;
        println!("{}", path.display());
        return Ok(true);
    }
    if cli.mode == "submit" {
        let file = cli.file.as_deref().ok_or("submit --file PATH")?;
        let validated = package::verify(file)?;
        if validated.get("benchmarkSuite").is_some() {
            return err("Submit the completed .benchmark-suite.zip. Individual measurements are for local inspection.");
        }
        transfer::send(&cli.root, file)?;
        return Ok(true);
    }
    if cli.mode == "verify" {
        let r = package::verify(cli.file.as_deref().ok_or("verify --file PATH")?)?;
        if let Some(id) = r.get("suiteId") {
            println!("Benchmark {id}, {} measurements", r["count"]);
            return Ok(true);
        }
        println!(
            "{} {} {} {}",
            r["runId"], r["target"]["id"], r["scenario"]["id"], r["metrics"]["status"]
        );
        return Ok(true);
    }
    if matches!(cli.mode.as_str(), "bench" | "open" | "prepare-catalog") {
        return engine::execute(cli);
    }
    let catalog = Catalog::load(&cli.root)?;
    match cli.mode.as_str() {
        "list" => {
            let catalog = if cli.opts.scenario_set.is_some() {
                catalog
                    .with_scenario_set(
                        &cli.root,
                        cli.opts.scenario_set,
                        cli.opts.target.as_deref(),
                    )?
                    .unwrap_or(catalog)
            } else {
                catalog
            };
            if catalog::require_all_scenarios(&cli.root)? {
                let mut inventory = serde_json::to_value(&catalog)?;
                inventory["requireAllScenarios"] = true.into();
                println!("{}", serde_json::to_string_pretty(&inventory)?);
            } else {
                println!("{}", serde_json::to_string_pretty(&catalog)?);
            }
            Ok(true)
        }
        "import" => {
            catalog.import(&cli.root, cli.file.as_deref().ok_or("import --file PATH")?)?;
            Ok(true)
        }
        _ => err(format!("unknown command: {}", cli.mode)),
    }
}

fn main() -> ExitCode {
    match run() {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::from(2),
        Err(e) => {
            eprintln!("{e}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod cli_tests {
    use super::*;

    #[test]
    fn repair_uses_one_explicit_selection_from_a_saved_plan() {
        let parse = |args: &[&str]| {
            parse_args(
                PathBuf::from("."),
                args.iter().map(|value| value.to_string()),
            )
        };
        let command = |numbers| parse(&["bench", "--resume", "plan", "--repair-slots", numbers]);
        let cli = command("2,5").unwrap();
        assert!(cli.repair);
        assert_eq!(cli.resume_slots, Some(vec![2, 5]));
        for value in ["", "0", "2,2", "1,-1", "3,"] {
            assert!(command(value).is_err());
        }
        assert!(parse(&["bench", "--repair-slots", "2"]).is_err());
        assert!(parse(&[
            "bench",
            "--resume",
            "plan",
            "--resume-slots",
            "3",
            "--repair-slots",
            "1"
        ])
        .is_err());
        assert!(
            !parse(&["bench", "--resume", "plan", "--resume-slots", "2"])
                .unwrap()
                .repair
        );
    }
}
