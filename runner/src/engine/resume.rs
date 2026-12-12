use super::{powershell, runtime, Catalog, Step};
use crate::{err, package, preparation::Preparation, Cli, Options, Result};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    env,
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    os::windows::fs::{MetadataExt, OpenOptionsExt},
    path::{Component, Path, PathBuf},
    process::Stdio,
    time::UNIX_EPOCH,
};
use uuid::Uuid;

const PLAN_FILE: &str = "benchmark-plan.json";
const PERIOD_FILE: &str = "studio-benchmark-period.json";
const PARTIAL_PLAN_FILE: &str = ".benchmark-plan.partial";
const LOCK_FILE: &str = "benchmark-session.lock";
const PLAN_LIMIT: u64 = 16 * 1024 * 1024;
const REPARSE_POINT: u32 = 0x400;
const PERIOD_CHANGED: &str = "The benchmark period or client package changed. Use the original sprint package or start a new benchmark.";
const HISTORY_ONLY: &str = "This session was saved in another installation or with an earlier client. You can open its measurements in Local Results.";
const ARCHIVE_ONLY: &str = "Only the completed benchmark ZIP is available. You can open its measurements in Local Results.";
const RUNNER_VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Plan {
    schema_version: u32,
    pub(super) suite_id: String,
    pub(super) started_utc: String,
    pub(super) options: Options,
    pub(super) language: String,
    root: PathBuf,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    runner_version: Option<String>,
    environment: String,
    pub(super) slots: Vec<Slot>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) benchmark_period: Option<BenchmarkPeriod>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) retry_of: Option<RetryOf>,
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct BenchmarkPeriod {
    sprint_id: String,
    release_id: String,
    bundle_id: String,
    source_sha256: String,
}

impl BenchmarkPeriod {
    fn valid(&self) -> bool {
        let lowercase_hex = |value: &str, length| {
            value.len() == length
                && value
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        };
        Uuid::parse_str(&self.sprint_id).is_ok_and(|id| id.to_string() == self.sprint_id)
            && lowercase_hex(&self.release_id, 32)
            && lowercase_hex(&self.source_sha256, 64)
            && self.bundle_id.len() <= 64
            && self.bundle_id.split('-').all(|part| {
                !part.is_empty()
                    && part
                        .bytes()
                        .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
            })
    }
}

fn benchmark_period(root: &Path) -> Result<Option<BenchmarkPeriod>> {
    let path = root.join(PERIOD_FILE);
    match fs::symlink_metadata(&path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        outcome => {
            outcome?;
        }
    }
    ordinary(&path, false)?;
    let mut raw = Vec::new();
    File::open(path)?.take(2049).read_to_end(&mut raw)?;
    if raw.len() > 2048 {
        return err("The benchmark period configuration exceeds its size limit.");
    }
    let period: BenchmarkPeriod = serde_json::from_slice(&raw)
        .map_err(|error| format!("Invalid benchmark period configuration: {error}"))?;
    if !period.valid() {
        return err("Invalid benchmark period or release identity in the client package.");
    }
    Ok(Some(period))
}

impl Plan {
    fn check_installation(&self, root: &Path) -> Result<()> {
        if self.root != root || self.runner_version.as_deref() != Some(RUNNER_VERSION) {
            return err(HISTORY_ONLY);
        }
        Ok(())
    }

    pub(super) fn check_period(&self, root: &Path) -> Result<()> {
        if self.benchmark_period != benchmark_period(root)? {
            return err(PERIOD_CHANGED);
        }
        Ok(())
    }

    pub(super) fn check_environment(&self, cli: &Cli, preparation: &mut Preparation) -> Result<()> {
        if self.environment != environment(cli, preparation)? {
            return err("The benchmark environment changed. Restore the original hardware, Windows, driver and client configuration before resuming, or start a new benchmark.");
        }
        Ok(())
    }

    pub(super) fn application_id(&self) -> Option<&str> {
        self.slots.first()?.application_id.as_deref()
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct RetryOf {
    pub(super) suite_id: String,
    pub(super) slots: Vec<usize>,
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Slot {
    pub(super) target: Value,
    pub(super) scenario: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) application_id: Option<String>,
    pub(super) data: Value,
    pub(super) settings: Value,
    target_manifest: String,
    scenario_manifest: String,
    runtime_entry: String,
}

fn settings_match(current: &Value, mut saved: Value) -> bool {
    // The optional label is descriptive. Saved slots retain the actual numeric settings.
    if let Some(profile) = current.get("timingProfile") {
        saved["timingProfile"] = profile.clone();
    }
    let adapter = &current["requestedAdapter"];
    let original = &saved["requestedAdapter"];
    if adapter["name"].is_string()
        && adapter["name"] == original["name"]
        && adapter["pnpId"] == original["pnpId"]
        && adapter["luid"].as_str().is_some_and(super::valid_luid)
    {
        saved["requestedAdapter"]["luid"] = adapter["luid"].clone();
    }
    *current == saved
}

impl Slot {
    pub(super) fn difference(&self, saved: &Self, selected_retry: bool) -> Option<&'static str> {
        if self.target != saved.target
            || self.target_manifest != saved.target_manifest
            || self.runtime_entry != saved.runtime_entry
        {
            return Some("application version, manifest, or runtime");
        }
        if self.scenario != saved.scenario
            || self.scenario_manifest != saved.scenario_manifest
            || self.application_id != saved.application_id
        {
            return Some("scenario version or definition");
        }
        if self.data["sha256"]["targetArtifacts"] != saved.data["sha256"]["targetArtifacts"] {
            return Some("installed application files");
        }
        let mut data = self.data.clone();
        if saved.data["sha256"].get("targetEntry").is_none() {
            if let Some(hashes) = data["sha256"].as_object_mut() {
                hashes.remove("targetEntry");
            }
        }
        if data != saved.data {
            return Some("benchmark input files");
        }
        let mut settings = saved.settings.clone();
        if selected_retry {
            if let Some(fields) = settings.as_object_mut() {
                fields.remove("comparison");
            }
        }
        (!settings_match(&self.settings, settings)).then_some("timing or GPU settings")
    }
}

pub(super) fn slots(
    cli: &Cli,
    steps: &[Step<'_>],
    preparation: &mut Preparation,
) -> Result<Vec<Slot>> {
    let hash_target = benchmark_period(&cli.root)?.is_some();
    let mut artifacts = super::artifacts::ArtifactCheck::open(&cli.root, hash_target)?;
    let mut datasets = super::dataset::DatasetCheck::default();
    let mut runtime_hashes = BTreeMap::new();
    let mut data = BTreeMap::new();
    steps
        .iter()
        .map(|step| {
            preparation.check()?;
            let pair = step.pair;
            let t = pair.target;
            let s = pair.scenario;
            let runtime_entry = if let Some(hash) = runtime_hashes.get(t.id.as_str()) {
                hash
            } else {
                let exe = if t.kind == "native" {
                    t.entry_file(&cli.root)?
                } else {
                    runtime(&cli.root, &t.kind)?
                };
                preparation.start("runtime_files", Some(&t.id), Some(1))?;
                let hash = preparation.hash(&exe)?;
                preparation.advance()?;
                runtime_hashes.entry(t.id.as_str()).or_insert(hash)
            };
            let pair_key = (t.id.as_str(), s.id.as_str());
            let identity = if let Some(value) = data.get(&pair_key) {
                value
            } else {
                let file = s.target_file(&cli.root, t)?;
                if let Some((_, bytes)) = &file {
                    datasets.verify(&cli.root, bytes, preparation)?;
                }
                let artifacts = artifacts.verify(t, preparation)?;
                let identity = super::result_data(
                    &cli.root,
                    pair,
                    file.as_ref().map(|(_, bytes)| bytes.as_slice()),
                    hash_target,
                    artifacts,
                    preparation,
                )?;
                data.entry(pair_key).or_insert(identity)
            };
            Ok(Slot {
                target: json!({"id":t.id,"version":t.version,"kind":t.kind}),
                scenario: json!({"id":s.id,"version":s.version}),
                application_id: s.application_id.clone(),
                data: identity.clone(),
                settings: super::result_settings(step)?,
                target_manifest: package::digest(&serde_json::to_vec(t)?),
                scenario_manifest: package::digest(&serde_json::to_vec(s)?),
                runtime_entry: runtime_entry.clone(),
            })
        })
        .collect()
}

fn environment(cli: &Cli, preparation: &mut Preparation) -> Result<String> {
    preparation.start("environment", None, None)?;
    let measure = cli.root.join("scripts/measure.ps1");
    let measure_hash = preparation.hash(&measure).map_err(|error| {
        format!(
            "Could not read the benchmark measurement helper {}: {error}",
            measure.display()
        )
    })?;
    let probe = powershell()
        .arg("-Command")
        .arg(r#"
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$os = Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -ErrorAction SilentlyContinue
$cpu = (Get-ItemProperty -LiteralPath 'HKLM:\HARDWARE\DESCRIPTION\System\CentralProcessor\0' -ErrorAction SilentlyContinue).ProcessorNameString
$machine = (Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Cryptography' -Name MachineGuid -ErrorAction SilentlyContinue).MachineGuid
$graphicsKey = 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}'
$graphics = @(Get-ChildItem -LiteralPath $graphicsKey -ErrorAction SilentlyContinue |
    Where-Object PSChildName -Match '^\d{4}$' | Sort-Object PSChildName |
    ForEach-Object { Get-ItemProperty -LiteralPath $_.PSPath -ErrorAction SilentlyContinue |
        Select-Object MatchingDeviceId,DriverVersion,DriverDesc })
[ordered]@{
    machine = $machine; computer = [Environment]::MachineName; cpu = $cpu; graphics = $graphics
    build = if ($os) { $os.CurrentBuildNumber + '.' + $os.UBR } else { [Environment]::OSVersion.Version.ToString() }
} | ConvertTo-Json -Depth 4 -Compress
"#)
        .stdin(Stdio::null())
        .output()?;
    preparation.check_now()?;
    if !probe.status.success() {
        return err(format!(
            "Could not verify the Windows benchmark environment: {}",
            String::from_utf8_lossy(&probe.stderr).trim()
        ));
    }
    let mut identity: Value = serde_json::from_slice(&probe.stdout)?;
    let mut memory_kib = 0u64;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetPhysicallyInstalledSystemMemory(total_kib: *mut u64) -> i32;
    }
    let memory_available = unsafe { GetPhysicallyInstalledSystemMemory(&mut memory_kib) } != 0;
    identity["ramKiB"] = json!(memory_available.then_some(memory_kib));
    identity["logicalProcessors"] =
        json!(std::thread::available_parallelism().ok().map(|n| n.get()));
    identity["runner"] = preparation.hash(&env::current_exe()?)?.into();
    identity["measure"] = measure_hash.into();
    identity["assets"] = assets_stamp(&cli.root, preparation)?.into();
    Ok(package::digest(&serde_json::to_vec(&identity)?))
}

fn assets_stamp(root: &Path, preparation: &mut Preparation) -> Result<String> {
    // Record the supplemental assets without reading the large datasets into the OS cache.
    // The workload's declared input files and executable are also content-hashed per slot.
    let mut runtime_logs = BTreeSet::new();
    let log_profile = root.join("profiles/runtime-logs.json");
    if log_profile.try_exists()? {
        ordinary(&log_profile, false)?;
        for name in crate::catalog::json_file::<Vec<String>>(&log_profile)? {
            let path = Path::new(&name);
            if name.contains('\\')
                || !name.starts_with("examples/")
                || path.extension().and_then(|value| value.to_str()) != Some("log")
                || path
                    .components()
                    .any(|part| !matches!(part, Component::Normal(_)))
            {
                return err(
                    "runtime-logs.json requires package-relative log paths under examples/.",
                );
            }
            runtime_logs.insert(root.join(path));
        }
    }
    let mut directories = vec![root.join("examples")];
    let native = root.join("scripts/native");
    if native.is_dir() {
        directories.push(native);
    }
    let mut files = BTreeMap::new();
    preparation.start("asset_inventory", None, None)?;
    while let Some(directory) = directories.pop() {
        ordinary(&directory, true)?;
        for entry in fs::read_dir(directory)? {
            preparation.check()?;
            let entry = entry?;
            let path = entry.path();
            // Launchers may rewrite this diagnostic log during a session.
            if runtime_logs.contains(&path) && entry.file_type()?.is_file() {
                continue;
            }
            let metadata = fs::symlink_metadata(&path)?;
            if metadata.is_dir() && metadata.file_attributes() & REPARSE_POINT == 0 {
                directories.push(path);
            } else {
                let modified = metadata.modified()?.duration_since(UNIX_EPOCH).ok();
                let relative = path.strip_prefix(root)?.to_string_lossy().into_owned();
                files.insert(relative, (metadata.len(), modified));
                preparation.advance()?;
            }
        }
    }
    Ok(package::digest(&serde_json::to_vec(&files)?))
}

pub(super) struct SessionDirectory {
    pub(super) path: PathBuf,
    _lock: File,
}

fn ordinary(path: &Path, directory: bool) -> Result<()> {
    let meta = fs::symlink_metadata(path)?;
    if meta.file_attributes() & REPARSE_POINT != 0
        || if directory {
            !meta.is_dir()
        } else {
            !meta.is_file()
        }
    {
        return err("Unexpected link or file type in the benchmark session.");
    }
    Ok(())
}

fn open_lock(path: &Path, create_new: bool) -> Result<File> {
    Ok(OpenOptions::new()
        .write(true)
        .create(true)
        .create_new(create_new)
        .truncate(false)
        .share_mode(0)
        .custom_flags(0x0020_0000) // FILE_FLAG_OPEN_REPARSE_POINT
        .open(path.join(LOCK_FILE))
        .map_err(|error| format!("Could not lock the benchmark session. Close any other running instance and try again: {error}"))?)
}

fn lock(path: &Path) -> Result<File> {
    let file = open_lock(path, false)?;
    let meta = file.metadata()?;
    if meta.file_attributes() & REPARSE_POINT != 0 || !meta.is_file() {
        return err("Invalid benchmark session lock.");
    }
    Ok(file)
}

fn persist_new_session(path: &Path, raw: &[u8]) -> Result<File> {
    let measurements = path.join("measurements");
    let temp = path.join(PARTIAL_PLAN_FILE);
    let mut created_files = Vec::new();
    let mut created_measurements = false;
    let result = (|| {
        let session_lock = open_lock(path, true)?;
        created_files.push(path.join(LOCK_FILE));
        fs::create_dir(&measurements)?;
        created_measurements = true;
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temp)?;
        created_files.push(temp.clone());
        file.write_all(raw)?;
        file.sync_all()?;
        drop(file);
        fs::rename(temp, path.join(PLAN_FILE))?;
        Ok(session_lock)
    })();
    if result.is_err() {
        for file in created_files {
            let _ = fs::remove_file(file);
        }
        if created_measurements {
            let _ = fs::remove_dir(measurements);
        }
        let _ = fs::remove_dir(path);
    }
    result
}

pub(super) fn output(cli: &Cli, started: DateTime<Utc>, id: Uuid) -> PathBuf {
    cli.opts
        .output
        .clone()
        .unwrap_or_else(|| cli.root.join("results"))
        .join(started.format("%Y-%m-%d").to_string())
        .join(format!("{}-{id}", started.format("%H%M%SZ")))
}

fn read_plan(path: &Path) -> Result<(Plan, Uuid, DateTime<Utc>)> {
    let manifest = path.join(PLAN_FILE);
    ordinary(&manifest, false)?;
    let mut data = Vec::new();
    File::open(manifest)?
        .take(PLAN_LIMIT + 1)
        .read_to_end(&mut data)?;
    if data.len() as u64 > PLAN_LIMIT {
        return err("Benchmark plan exceeds the local size limit.");
    }
    let plan: Plan = serde_json::from_slice(&data)
        .map_err(|error| format!("Invalid saved benchmark plan: {error}"))?;
    let id = Uuid::parse_str(&plan.suite_id)?;
    let started = DateTime::parse_from_rfc3339(&plan.started_utc)?.with_timezone(&Utc);
    if plan.schema_version != 1
        || !plan.root.is_absolute()
        || plan.runner_version.as_deref().is_some_and(str::is_empty)
        || plan.suite_id != id.to_string()
        || plan
            .benchmark_period
            .as_ref()
            .is_some_and(|period| !period.valid())
        || !(1..=4096).contains(&plan.slots.len())
        || plan.slots.iter().any(|slot| {
            slot.application_id.as_deref() != plan.application_id()
                || slot
                    .application_id
                    .as_deref()
                    .is_some_and(|id| !crate::catalog::identifier(id) || slot.target["id"] != id)
        })
        || !matches!(plan.language.as_str(), "en" | "tr")
        || plan
            .options
            .output
            .as_ref()
            .is_some_and(|base| !base.is_absolute())
        || plan.retry_of.as_ref().is_some_and(|retry| {
            Uuid::parse_str(&retry.suite_id)
                .ok()
                .is_none_or(|source| source == id || source.to_string() != retry.suite_id)
                || retry.slots.len() != plan.slots.len()
                || retry.slots.iter().any(|slot| !(1..=4096).contains(slot))
        })
    {
        return err("The benchmark plan does not belong to this client or is invalid.");
    }
    Ok((plan, id, started))
}

fn local_plan(path: &Path, root: &Path) -> Result<(PathBuf, Plan, DateTime<Utc>)> {
    if !path.is_absolute() {
        return err("The benchmark session path must be absolute.");
    }
    let path = std::path::absolute(path)?;
    let date = path.parent().ok_or("Missing benchmark date directory.")?;
    let base = date
        .parent()
        .ok_or("Missing benchmark results directory.")?;
    ordinary(base, true)?;
    ordinary(date, true)?;
    ordinary(&path, true)?;
    if base.canonicalize()? != root.join("results") {
        return err("Only sessions in this client's local results folder can be opened.");
    }
    let (plan, id, started) = read_plan(&path)?;
    if path.canonicalize()?
        != root
            .join("results")
            .join(started.format("%Y-%m-%d").to_string())
            .join(format!("{}-{id}", started.format("%H%M%SZ")))
    {
        return err("The saved benchmark plan is in a different session directory.");
    }
    Ok((path, plan, started))
}

fn deleted_slots(directory: &Path, count: usize) -> Result<BTreeSet<usize>> {
    let markers = directory.join("benchmark-deleted");
    if !markers.try_exists()? {
        return Ok(Default::default());
    }
    ordinary(&markers, true)?;
    let mut deleted = BTreeSet::new();
    for entry in fs::read_dir(markers)? {
        let path = entry?.path();
        let number = path
            .file_stem()
            .and_then(|stem| stem.to_str())
            .and_then(|stem| stem.parse::<usize>().ok())
            .filter(|number| (1..=count).contains(number));
        let Some(number) = number else { continue };
        if path.extension().is_none_or(|ext| ext != "json") {
            continue;
        }
        ordinary(&path, false)?;
        let mut bytes = Vec::new();
        File::open(path)?.take(4097).read_to_end(&mut bytes)?;
        if bytes.len() > 4096 {
            return err("Invalid deleted measurement marker.");
        }
        let marker: Value = serde_json::from_slice(&bytes)?;
        if marker["schemaVersion"] != 1
            || marker["runId"].as_str().and_then(|id| {
                Uuid::parse_str(id)
                    .ok()
                    .map(|value| value.to_string() == id)
            }) != Some(true)
        {
            return err("Invalid deleted measurement marker.");
        }
        deleted.insert(number - 1);
    }
    Ok(deleted)
}

impl SessionDirectory {
    // Only called for a directory freshly created by this invocation, with
    // its exclusive lock still held. Never recursively delete a directory.
    pub(super) fn discard_empty(self) -> Result<()> {
        ordinary(&self.path, true)?;
        let measurements = self.path.join("measurements");
        ordinary(&measurements, true)?;
        fs::remove_dir(measurements)?;
        fs::remove_file(self.path.join(PLAN_FILE))?;
        drop(self._lock);
        fs::remove_file(self.path.join(LOCK_FILE))?;
        fs::remove_dir(self.path)?;
        Ok(())
    }
    pub(super) fn create(
        cli: &Cli,
        started: DateTime<Utc>,
        id: Uuid,
        slots: Vec<Slot>,
        retry_of: Option<RetryOf>,
        preparation: &mut Preparation,
    ) -> Result<(Self, Plan)> {
        let plan = Plan {
            schema_version: 1,
            suite_id: id.to_string(),
            started_utc: started.to_rfc3339(),
            options: cli.opts.clone(),
            language: cli.benchmark_language.clone(),
            root: cli.root.canonicalize()?,
            runner_version: Some(RUNNER_VERSION.into()),
            environment: environment(cli, preparation)?,
            benchmark_period: benchmark_period(&cli.root)?,
            slots,
            retry_of,
        };
        let raw = serde_json::to_vec(&plan)?;
        if raw.len() as u64 > PLAN_LIMIT {
            return err("Benchmark plan exceeds the local size limit.");
        }
        let path = output(cli, started, id);
        preparation.start("session", None, Some(1))?;
        let date = path.parent().ok_or("Invalid session date directory.")?;
        fs::create_dir_all(date).map_err(|error| {
            format!(
                "Could not create the benchmark results directory {}: {error}",
                date.display()
            )
        })?;
        ordinary(date, true)?;
        fs::create_dir(&path).map_err(|error| {
            format!(
                "Could not create the benchmark session directory {}: {error}",
                path.display()
            )
        })?;
        let dir = Self {
            _lock: persist_new_session(&path, &raw)?,
            path,
        };
        if let Err(error) = preparation.advance().and_then(|_| preparation.finish()) {
            // A cancelled setup has no measurements to recover.
            if super::controls::discard_requested(cli) {
                if let Err(e) = dir.discard_empty() {
                    super::event(cli, json!({"type":"discardFailed","reason":e.to_string()}));
                    return Err(e);
                }
            }
            return Err(error);
        }
        Ok((dir, plan))
    }

    pub(super) fn open(path: &Path, cli: &mut Cli) -> Result<(Self, Plan, Uuid, DateTime<Utc>)> {
        if !path.is_absolute() {
            return err("The benchmark session path must be absolute.");
        }
        let path = std::path::absolute(path)?;
        ordinary(&path, true)?;
        ordinary(
            path.parent().ok_or("Missing benchmark date directory.")?,
            true,
        )?;
        let (plan, id, started) = read_plan(&path)?;
        plan.check_installation(&cli.root.canonicalize()?)?;
        cli.opts = plan.options.clone();
        cli.benchmark_language.clone_from(&plan.language);
        if path.canonicalize()? != output(cli, started, id).canonicalize()? {
            return err("The saved benchmark plan is in a different session directory.");
        }
        ordinary(&path.join("measurements"), true)?;
        plan.check_period(&cli.root)?;
        let dir = Self {
            _lock: lock(&path)?,
            path,
        };
        Ok((dir, plan, id, started))
    }

    pub(super) fn read_local(path: &Path, root: &Path) -> Result<Plan> {
        let root = root.canonicalize()?;
        let (path, plan, _) = local_plan(path, &root)?;
        plan.check_installation(&root)?;
        ordinary(&path.join("measurements"), true)?;
        Ok(plan)
    }

    pub(super) fn open_for_retry(path: &Path, root: &Path) -> Result<(Self, Plan)> {
        let root = root.canonicalize()?;
        let (path, plan, _) = local_plan(path, &root)?;
        plan.check_installation(&root)?;
        ordinary(&path.join("measurements"), true)?;
        plan.check_period(&root)?;
        let dir = Self {
            _lock: lock(&path)?,
            path,
        };
        Ok((dir, plan))
    }
}

pub(super) struct SavedSlot {
    pub(super) path: PathBuf,
    pub(super) status: Value,
    pub(super) reason: Value,
    recorded: String,
}

pub(super) struct Recovery {
    pub(super) slots: Vec<Option<SavedSlot>>,
    pub(super) retries: BTreeMap<usize, Value>,
    pub(super) deleted: BTreeSet<usize>,
    completed: BTreeSet<usize>,
    // Only verified archives from this exact plan may be retired by an in-place retry.
    attempts: BTreeMap<usize, Vec<PathBuf>>,
    latest: BTreeMap<usize, Attempt>,
}

#[derive(Clone)]
struct Attempt {
    recorded: Option<DateTime<Utc>>,
    run_id: String,
    status: String,
    reason: Value,
}

impl Attempt {
    fn from_result(result: &Value) -> Option<Self> {
        let metrics = &result["metrics"];
        let status @ ("complete" | "partial" | "failed" | "cancelled") =
            metrics["status"].as_str()?
        else {
            return None;
        };
        Some(Self {
            recorded: result["recordedUtc"]
                .as_str()
                .and_then(|value| DateTime::parse_from_rfc3339(value).ok())
                .map(|time| time.with_timezone(&Utc)),
            run_id: result["runId"].as_str()?.into(),
            status: status.into(),
            reason: metrics["reason"].clone(),
        })
    }

    fn key(&self) -> (Option<DateTime<Utc>>, &str) {
        (self.recorded, &self.run_id)
    }
}

impl Recovery {
    pub(super) fn validate_repair(&self, numbers: &[usize]) -> Result<()> {
        if numbers.is_empty() || !self.deleted.is_empty() {
            return err("Select unfinished steps in an intact session.");
        }
        for number in numbers {
            let Some(index) = number.checked_sub(1).filter(|i| *i < self.slots.len()) else {
                return err("Invalid benchmark step.");
            };
            if self.completed.contains(&index)
                || self.slots[index]
                    .as_ref()
                    .is_some_and(|s| s.status == "complete")
                || self
                    .retries
                    .get(&index)
                    .is_some_and(|r| r["reason"] == "saved_measurement_integrity_failed")
            {
                return err(format!("Benchmark step {number} cannot be replaced."));
            }
        }
        Ok(())
    }

    pub(super) fn prepare_repair(
        &self,
        numbers: &[usize],
        plan: &Plan,
        directory: &Path,
    ) -> Result<Option<PathBuf>> {
        self.validate_repair(numbers)?;
        let name = format!("{}.benchmark-suite.zip", plan.suite_id);
        let receipts = plan.root.join("private/ui-submissions");
        if receipts.try_exists()? {
            let sent = format!("{name}.sent");
            for entry in fs::read_dir(receipts)? {
                let file = entry?.file_name();
                let file = file.to_string_lossy();
                if file == sent || file.starts_with(&format!("{sent}-")) {
                    return err("This benchmark has already been sent. Start a new benchmark.");
                }
            }
        }
        let archive = directory.join(&name);
        if !archive.try_exists()? {
            return Ok(None);
        }
        ordinary(&archive, false)?;
        // A final ZIP can include partial measurements. Require its exact members on
        // disk before withdrawing it from publication, including the unselected ones.
        let header = package::local_suite(&archive, |name, measurement, bytes| {
            let index = measurement["benchmarkSuite"]["index"].as_u64().unwrap_or(0) as usize;
            let saved = index
                .checked_sub(1)
                .and_then(|i| self.slots.get(i))
                .and_then(Option::as_ref)
                .ok_or("Missing saved measurement. The original ZIP was kept.")?;
            if saved.path.file_name().and_then(|n| n.to_str()) != Some(name)
                || fs::read(&saved.path)? != bytes
            {
                return err("A saved measurement changed. The original ZIP was kept.");
            }
            Ok(())
        })?;
        if header["suiteId"] != plan.suite_id
            || header["count"] != plan.slots.len()
            || header["applicationId"].as_str() != plan.application_id()
        {
            return err("The session already contains a conflicting final benchmark archive.");
        }
        let previous = directory.join(format!(".{}.previous", crate::new_id()?));
        fs::rename(archive, &previous)?;
        Ok(Some(previous))
    }

    // Preserve each previous attempt as a diagnostic, outside the .benchmark.zip
    // namespace scanned by history, reports and suite assembly.
    #[cfg(test)]
    pub(super) fn retire_attempts(&self, index: usize) -> Result<()> {
        self.retire_tracked(index, &mut Vec::new())
    }

    pub(super) fn retire_tracked(
        &self,
        index: usize,
        retired: &mut Vec<(PathBuf, PathBuf)>,
    ) -> Result<()> {
        for path in self.attempts.get(&index).into_iter().flatten() {
            ordinary(path, false)?;
            let backup = path.with_extension("attempt.zip");
            if backup.try_exists()? {
                return err("A diagnostic archive with this name already exists.");
            }
            fs::rename(path, &backup)?;
            retired.push((backup, path.clone()));
        }
        Ok(())
    }

    fn record_attempt(&mut self, index: usize, attempt: Attempt) {
        if self.deleted.contains(&index) {
            return;
        }
        if attempt.status == "complete" && attempt.reason != "target_exited_early" {
            self.completed.insert(index);
        }
        if self
            .latest
            .get(&index)
            .is_none_or(|old| old.key() < attempt.key())
        {
            self.latest.insert(index, attempt);
        }
    }
}

#[derive(Default)]
struct RetryHistory {
    completed: bool,
    latest: Option<(Attempt, String)>,
}

fn slot_index(result: &Value, plan: &Plan, method: &str, verify: bool) -> Option<usize> {
    let suite = &result["benchmarkSuite"];
    let runner = result["runnerVersion"].as_str()?;
    if suite["id"] != plan.suite_id
        || suite["count"] != plan.slots.len()
        || suite["completion"] != "suite-archive"
        || runner.is_empty()
        || (verify && runner != RUNNER_VERSION)
        || plan
            .runner_version
            .as_ref()
            .is_some_and(|version| runner != version)
        || result["metrics"]["fpsMethod"] != method
    {
        return None;
    }
    let index = usize::try_from(suite["index"].as_u64()?)
        .ok()?
        .checked_sub(1)?;
    let slot = plan.slots.get(index)?;
    let period = serde_json::to_value(&plan.benchmark_period).ok()?;
    let retry = plan.retry_of.as_ref().map_or(
        Value::Null,
        |retry| json!({"suiteId":retry.suite_id,"slot":retry.slots[index]}),
    );
    (result["target"] == slot.target
        && result["scenario"] == slot.scenario
        && result["applicationId"].as_str() == slot.application_id.as_deref()
        && result["benchmarkPeriod"] == period
        && result["benchmarkRetry"] == retry
        && result["data"] == slot.data
        && settings_match(&result["settings"], slot.settings.clone()))
    .then_some(index)
}

#[cfg(test)]
pub(super) fn recover(dir: &Path, plan: &Plan, method: &str) -> Result<Recovery> {
    recover_preparing(dir, plan, method, &mut Preparation::default())
}

pub(super) fn recover_preparing(
    dir: &Path,
    plan: &Plan,
    method: &str,
    preparation: &mut Preparation,
) -> Result<Recovery> {
    preparation.start("recovery", None, None)?;
    scan(dir, plan, method, true, preparation)
}

pub(super) fn can_retry_slot(
    catalog: &Catalog,
    slot: &Slot,
    method: &str,
) -> (Option<String>, Option<String>, bool) {
    let target = catalog
        .targets
        .iter()
        .find(|item| slot.target["id"] == item.id);
    let scenario = catalog
        .scenarios
        .iter()
        .find(|item| slot.scenario["id"] == item.id);
    let compatible = target.zip(scenario).is_some_and(|(target, scenario)| {
        slot.target["kind"] == target.kind
            && slot.target["version"] == target.version
            && slot.scenario["version"] == scenario.version
            && slot.application_id == scenario.application_id
            && scenario.supports(target)
            && (method != "custom" || target.frame_report_source.is_some())
    });
    (
        target.map(|item| item.name.clone()),
        scenario.map(|item| item.name.clone()),
        compatible,
    )
}

pub(super) fn local_sessions(root: &Path) -> Result<Value> {
    let root = root.canonicalize()?;
    let base = root.join("results");
    if !base.try_exists()? {
        return Ok(json!({"sessions":[]}));
    }
    ordinary(&base, true)?;
    let catalog = Catalog::load(&root)?;
    let current_period = benchmark_period(&root);
    let required = crate::catalog::require_all_scenarios(&root)?;
    let mut found = Vec::new();
    for entry in fs::read_dir(&base)? {
        let date = entry?.path();
        if ordinary(&date, true).is_err() {
            continue;
        }
        for entry in fs::read_dir(&date)? {
            let path = entry?.path();
            if let Ok((path, plan, started)) = local_plan(&path, &root) {
                let archive = path.join(format!("{}.benchmark-suite.zip", plan.suite_id));
                let archived = ordinary(&archive, false).is_ok();
                if let Ok((recovery, archive_only)) =
                    scan_history(&path, &plan, archived.then_some(archive.as_path()))
                {
                    found.push((started, path, plan, recovery, archived, archive_only));
                }
            }
        }
    }
    found.sort_by_key(|(started, _, _, _, _, _)| std::cmp::Reverse(*started));
    let mut retries = BTreeMap::<(String, usize), RetryHistory>::new();
    let mut result = Vec::new();
    for (_, path, plan, recovery, archived, archive_only) in found {
        let older_installation = plan.check_installation(&root).is_err();
        let read_only = older_installation || archive_only;
        let resume_block = if older_installation {
            Some(HISTORY_ONLY.into())
        } else if archive_only {
            Some(ARCHIVE_ONLY.into())
        } else if required && !super::policy::covers_plan(&catalog, &plan) {
            Some("scenario_policy".into())
        } else {
            match &current_period {
                Ok(period) if plan.benchmark_period != *period => Some(PERIOD_CHANGED.into()),
                Ok(_) => None,
                Err(error) => Some(error.to_string()),
            }
        };
        let method = plan.options.fps_method.key();
        let mut slots = Vec::new();
        for (index, slot) in plan.slots.iter().enumerate() {
            let latest_local = recovery.latest.get(&index);
            let deleted = recovery.deleted.contains(&index);
            let status = if deleted {
                "deleted"
            } else {
                latest_local.map_or("pending", |run| run.status.as_str())
            };
            let inherited = retries
                .remove(&(plan.suite_id.clone(), index + 1))
                .unwrap_or_default();
            let completed_here = recovery.completed.contains(&index);
            let completed = completed_here || (!deleted && inherited.completed);
            let latest = latest_local
                .map(|attempt| (attempt, &plan.suite_id))
                .into_iter()
                .chain(
                    inherited
                        .latest
                        .as_ref()
                        .map(|(attempt, suite)| (attempt, suite)),
                )
                .max_by_key(|(attempt, _)| attempt.key());
            if let Some(source) = &plan.retry_of {
                if let Some((attempt, suite)) = latest {
                    let key = (source.suite_id.clone(), source.slots[index]);
                    let history = retries.entry(key).or_default();
                    history.completed |= completed_here || inherited.completed;
                    if history
                        .latest
                        .as_ref()
                        .is_none_or(|(old, _)| old.key() < attempt.key())
                    {
                        history.latest = Some((attempt.clone(), suite.clone()));
                    }
                }
            }
            let (target_name, scenario_name, compatible) = can_retry_slot(&catalog, slot, method);
            slots.push(json!({
                "number": index + 1, "targetId": slot.target["id"], "targetVersion": slot.target["version"],
                "targetName":target_name, "scenarioId": slot.scenario["id"], "scenarioVersion": slot.scenario["version"],
                "scenarioName":scenario_name, "gpuName": slot.settings["requestedAdapter"]["name"],
                "gpuPreference": slot.settings["requestedGpu"], "repetition": slot.settings["comparison"]["repetition"],
                "status": status, "reason": latest_local.map(|attempt| &attempt.reason),
                "retryable": !deleted && compatible && resume_block.is_none(),
                "hasCompleted": completed, "completedOnRetry": completed && !completed_here,
                "latestStatus": latest.filter(|_| !deleted).map(|(attempt, _)| &attempt.status),
                "latestReason": latest.filter(|_| !deleted).map(|(attempt, _)| &attempt.reason),
                "retryStatus": inherited.latest.as_ref().map(|(attempt, _)| &attempt.status),
                "retrySuiteId": inherited.latest.as_ref().map(|(_, suite)| suite),
                "retryBlockReason": (!compatible && !read_only).then_some("saved_target_or_scenario_unavailable"),
            }));
        }
        result.push(json!({
            "path":path, "suiteId":plan.suite_id, "startedUtc":plan.started_utc, "archived":archived, "readOnly":read_only,
            "retryOf":plan.retry_of, "slots":slots, "applicationId":plan.application_id(),
            "hasDeletedMeasurement":!recovery.deleted.is_empty(), "resumeBlockReason":resume_block,
            "requireAllScenarios":required,
        }));
    }
    Ok(json!({"sessions":result}))
}

fn scan_history(path: &Path, plan: &Plan, archive: Option<&Path>) -> Result<(Recovery, bool)> {
    let dir = path.join("measurements");
    let method = plan.options.fps_method.key();
    let archive_only = archive.is_some()
        && fs::symlink_metadata(&dir)
            .is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound);
    if !archive_only {
        ordinary(&dir, true)?;
    }
    let mut recovery = scan(&dir, plan, method, false, &mut Preparation::default())?;
    if let Some(archive) = archive.filter(|_| {
        recovery
            .slots
            .iter()
            .enumerate()
            .any(|(index, slot)| slot.is_none() && !recovery.deleted.contains(&index))
    }) {
        let mut members = Vec::new();
        if package::local_suite(archive, |_, result, _| {
            let index = slot_index(result, plan, method, false)
                .ok_or("The benchmark archive does not match the saved plan.")?;
            if let Some(attempt) = Attempt::from_result(result) {
                members.push((index, attempt));
            }
            Ok(())
        })
        .is_ok()
        {
            for (index, attempt) in members {
                recovery.record_attempt(index, attempt);
            }
        }
    }
    Ok((recovery, archive_only))
}

fn scan(
    dir: &Path,
    plan: &Plan,
    method: &str,
    verify: bool,
    preparation: &mut Preparation,
) -> Result<Recovery> {
    let mut recovery = Recovery {
        slots: (0..plan.slots.len()).map(|_| None).collect(),
        retries: BTreeMap::new(),
        deleted: deleted_slots(
            dir.parent().ok_or("Missing session directory.")?,
            plan.slots.len(),
        )?,
        completed: BTreeSet::new(),
        attempts: BTreeMap::new(),
        latest: BTreeMap::new(),
    };
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if !verify && error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(recovery)
        }
        Err(error) => return Err(error.into()),
    };
    for entry in entries {
        let path = entry?.path();
        preparation.advance()?;
        let Some(id) = path
            .file_name()
            .and_then(|name| name.to_str())
            .and_then(|name| name.strip_suffix(".benchmark.zip"))
            .and_then(|name| Uuid::parse_str(name).ok())
        else {
            continue;
        };
        if ordinary(&path, false).is_err() {
            continue;
        }
        let Ok(header) = package::measurement_manifest(&path) else {
            continue;
        };
        let Some(index) = slot_index(&header, plan, method, verify) else {
            continue;
        };
        if recovery.deleted.contains(&index) || header["runId"] != id.to_string() {
            continue;
        }
        let result = if verify {
            let Ok((result, _)) = package::local_result(&path, false) else {
                recovery.retries.insert(
                    index,
                    json!({"status":"failed","reason":"saved_measurement_integrity_failed"}),
                );
                continue;
            };
            result
        } else {
            header
        };
        if result["runId"] != id.to_string()
            || slot_index(&result, plan, method, verify) != Some(index)
        {
            continue;
        }
        let metrics = &result["metrics"];
        let recorded = result["recordedUtc"].as_str().unwrap_or("");
        if let Some(attempt) = Attempt::from_result(&result) {
            recovery.record_attempt(index, attempt);
            if verify {
                recovery
                    .attempts
                    .entry(index)
                    .or_default()
                    .push(path.clone());
            }
        }
        if package::suite_eligible(metrics) {
            if verify && recovery.slots[index].is_some() {
                return err("Two saved measurements claim the same benchmark slot. Resolve the duplicate before resuming.");
            }
            if recovery.slots[index]
                .as_ref()
                .is_none_or(|saved| saved.recorded.as_str() <= recorded)
            {
                recovery.slots[index] = Some(SavedSlot {
                    path,
                    status: metrics["status"].clone(),
                    reason: metrics["reason"].clone(),
                    recorded: recorded.into(),
                });
            }
        } else {
            recovery.retries.insert(
                index,
                json!({"status":metrics["status"],"reason":metrics["reason"]}),
            );
        }
    }
    Ok(recovery)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn required_scenarios_use_saved_pairs_not_repeat_counts() -> Result<()> {
        let mut saved = plan()?;
        let catalog = Catalog {
            targets: vec![serde_json::from_value(json!({
                "schemaVersion":1,"id":"native","version":"1","name":"App","kind":"native",
                "entry":"app.exe","capabilities":["timed"]
            }))?],
            scenarios: (1..=3)
                .map(|n| {
                    serde_json::from_value(json!({
                        "schemaVersion":1,"id":format!("test-{n}"),"version":"1","name":"Test",
                        "workload":"timed","dataVersion":"1","warmupMs":0,"durationMs":1000
                    }))
                })
                .collect::<serde_json::Result<Vec<_>>>()?,
        };
        assert!(super::super::policy::covers_plan(&catalog, &saved));
        saved.slots[2].scenario = saved.slots[0].scenario.clone();
        assert!(!super::super::policy::covers_plan(&catalog, &saved));
        Ok(())
    }

    fn plan() -> Result<Plan> {
        Ok(Plan {
            schema_version: 1,
            suite_id: crate::new_id()?.to_string(),
            started_utc: "2026-11-28T00:00:00+00:00".into(),
            options: Options {
                fps_method: crate::FpsMethod::Custom,
                ..Options::default()
            },
            language: "en".into(),
            root: std::env::current_dir()?,
            runner_version: Some(RUNNER_VERSION.into()),
            environment: "fixture".into(),
            benchmark_period: None,
            retry_of: None,
            slots: (1..=3)
                .map(|index| Slot {
                    target: json!({"id":"native","version":"1","kind":"native"}),
                    scenario: json!({"id":format!("test-{index}"),"version":"1"}),
                    application_id: None,
                    data: json!({"version":"1","sha256":{"targetEntry":"fixture"}}),
                    settings: json!({"warmupMs":0,"durationMs":1000,"captureMs":100,
                        "requestedGpu":"default","comparison":{"seed":42,"repetition":1,"repetitions":3}}),
                    target_manifest: "fixture".into(),
                    scenario_manifest: "fixture".into(),
                    runtime_entry: "fixture".into(),
                })
                .collect(),
        })
    }

    fn measurement(
        dir: &Path,
        plan: &Plan,
        index: usize,
        status: &str,
        reason: Value,
    ) -> Result<PathBuf> {
        let slot = &plan.slots[index - 1];
        let result = json!({
            "schemaVersion":1,"runId":crate::new_id()?.to_string(),
            "runnerVersion":plan.runner_version.as_deref().unwrap_or("0.8.2"),"recordedUtc":plan.started_utc,
            "benchmarkSuite":{"id":plan.suite_id,"count":plan.slots.len(),"index":index,"completion":"suite-archive"},
            "benchmarkRetry":plan.retry_of.as_ref().map(|retry| json!({"suiteId":retry.suite_id,"slot":retry.slots[index - 1]})),
            "target":slot.target,"scenario":slot.scenario,"data":slot.data,"settings":slot.settings,
            "workload":{},"runtime":{},
            "metrics":{"status":status,"reason":reason,"fpsMethod":"custom","samples":[],
                "cpu":{},"ram":{},"display":{},"gpu":{},"frames":{},"environment":{},"timing":{},
                "capture":{"file":null,"reason":"fixture"}}
        });
        package::publish(dir, &result, dir)
    }

    fn write_local_plan(root: &Path, plan: &Plan) -> Result<PathBuf> {
        let started = DateTime::parse_from_rfc3339(&plan.started_utc)?.with_timezone(&Utc);
        let path = root
            .join("results")
            .join(started.format("%Y-%m-%d").to_string())
            .join(format!("{}-{}", started.format("%H%M%SZ"), plan.suite_id));
        fs::create_dir_all(path.join("measurements"))?;
        fs::write(path.join(PLAN_FILE), serde_json::to_vec(plan)?)?;
        Ok(path)
    }

    #[test]
    fn declared_diagnostic_log_does_not_change_the_supplemental_asset_stamp() -> Result<()> {
        let scratch = super::super::Scratch::new(crate::new_id()?)?;
        let renderer = scratch.dir.join("examples/custom/renderer");
        let other = scratch.dir.join("examples/custom/another-target");
        fs::create_dir_all(&renderer)?;
        fs::create_dir_all(&other)?;
        fs::create_dir(scratch.dir.join("profiles"))?;
        fs::write(
            scratch.dir.join("profiles/runtime-logs.json"),
            b"[\"examples/custom/renderer/last-run.log\"]",
        )?;
        let input = renderer.join("scene-input.json");
        let other_log = other.join("last-run.log");
        fs::write(&input, b"{}")?;
        fs::write(&other_log, b"original")?;
        let mut preparation = Preparation::default();
        let original = assets_stamp(&scratch.dir, &mut preparation)?;

        let log = renderer.join("last-run.log");
        fs::write(&log, b"first launch")?;
        assert_eq!(assets_stamp(&scratch.dir, &mut preparation)?, original);
        fs::write(&log, b"second launch, additional information")?;
        assert_eq!(assets_stamp(&scratch.dir, &mut preparation)?, original);

        fs::write(&input, b"{\"updated\": true}")?;
        let changed_input = assets_stamp(&scratch.dir, &mut preparation)?;
        assert_ne!(changed_input, original);
        fs::write(&other_log, b"another target's asset changed")?;
        assert_ne!(assets_stamp(&scratch.dir, &mut preparation)?, changed_input);
        Ok(())
    }

    #[test]
    fn lists_moved_and_old_archives_without_allowing_recovery() -> Result<()> {
        let scratch = super::super::Scratch::new(crate::new_id()?)?;
        let root = scratch.dir.canonicalize()?;
        for moved in [false, true] {
            let mut plan = plan()?;
            plan.root = if moved {
                root.join("previous")
            } else {
                root.clone()
            };
            plan.runner_version = moved.then(|| RUNNER_VERSION.into());
            plan.slots.truncate(1);
            let path = write_local_plan(&root, &plan)?;
            let directory = path.join("measurements");
            let result = measurement(&directory, &plan, 1, "complete", Value::Null)?;
            let archive = package::publish_suite(
                &path,
                plan.suite_id.parse()?,
                None,
                std::slice::from_ref(&result),
                || false,
            )?;
            let before = package::file_digest(&archive)?;
            fs::remove_file(result)?;
            fs::remove_dir(directory)?;

            let payload = local_sessions(&root)?;
            let session = payload["sessions"]
                .as_array()
                .unwrap()
                .iter()
                .find(|session| session["suiteId"] == plan.suite_id)
                .unwrap();
            assert_eq!(session["slots"][0]["status"], "complete");
            assert_eq!(session["slots"][0]["hasCompleted"], true);
            assert_eq!(session["slots"][0]["retryable"], false);
            assert_eq!(session["readOnly"], true);
            assert_eq!(session["archived"], true);
            assert!(SessionDirectory::read_local(&path, &root).is_err());
            assert!(SessionDirectory::open_for_retry(&path, &root).is_err());
            assert!(!path.join(LOCK_FILE).exists());
            assert_eq!(package::file_digest(&archive)?, before);
        }
        Ok(())
    }

    #[test]
    fn keeps_successful_retry_when_a_later_retry_fails() -> Result<()> {
        let scratch = super::super::Scratch::new(crate::new_id()?)?;
        let root = scratch.dir.canonicalize()?;
        let mut original = plan()?;
        original.root = root.clone();
        original.slots.truncate(1);
        let path = write_local_plan(&root, &original)?;
        measurement(
            &path.join("measurements"),
            &original,
            1,
            "failed",
            json!("first_failure"),
        )?;
        let mut newest_retry = String::new();
        for (time, status, reason) in [
            ("2026-11-28T00:00:01+00:00", "complete", Value::Null),
            (
                "2026-11-28T00:00:02+00:00",
                "failed",
                json!("second_failure"),
            ),
        ] {
            let mut retry = plan()?;
            retry.root = root.clone();
            retry.started_utc = time.into();
            retry.slots.truncate(1);
            retry.retry_of = Some(RetryOf {
                suite_id: original.suite_id.clone(),
                slots: vec![1],
            });
            let path = write_local_plan(&root, &retry)?;
            measurement(&path.join("measurements"), &retry, 1, status, reason)?;
            newest_retry = retry.suite_id;
        }
        let payload = local_sessions(&root)?;
        let slot = &payload["sessions"][2]["slots"][0];
        assert_eq!(slot["status"], "failed");
        assert_eq!(slot["hasCompleted"], true);
        assert_eq!(slot["completedOnRetry"], true);
        assert_eq!(slot["latestStatus"], "failed");
        assert_eq!(slot["latestReason"], "second_failure");
        assert_eq!(slot["retrySuiteId"], newest_retry);
        Ok(())
    }

    #[test]
    fn missing_measurement_helper_leaves_no_session_output() -> Result<()> {
        let scratch = super::super::Scratch::new(crate::new_id()?)?;
        let cli = Cli {
            mode: "bench".into(),
            root: scratch.dir.clone(),
            opts: Options::default(),
            signal: None,
            file: None,
            restart: None,
            resume: None,
            resume_slots: None,
            repair: false,
            run_id: None,
            run_ids: None,
            ui_events: false,
            language: None,
            benchmark_language: "en".into(),
        };
        let started = "2026-11-28T00:00:00Z".parse()?;
        let error = SessionDirectory::create(
            &cli,
            started,
            crate::new_id()?,
            plan()?.slots,
            None,
            &mut Preparation::default(),
        )
        .err()
        .ok_or("The session unexpectedly started without the measurement helper.")?;
        assert!(error.to_string().contains("measurement helper"));
        assert!(!scratch.dir.join("results").exists());
        Ok(())
    }

    #[test]
    fn discard_fresh_session_only_removes_its_own_files() -> Result<()> {
        let scratch = super::super::Scratch::new(crate::new_id()?)?;
        for protected in [false, true] {
            let dir = scratch.dir.join(crate::new_id()?.to_string());
            fs::create_dir(&dir)?;
            let lock = persist_new_session(&dir, b"{}")?;
            let active = SessionDirectory {
                path: dir.clone(),
                _lock: lock,
            };
            let foreign = dir.join("measurements/foreign");
            if protected {
                fs::write(&foreign, b"untouched")?;
            }
            let result = active.discard_empty();
            if protected {
                assert!(result.is_err());
                assert_eq!(fs::read(foreign)?, b"untouched");
                assert!(dir.join(PLAN_FILE).exists());
            } else {
                result?;
                assert!(!dir.exists());
            }
        }
        Ok(())
    }

    #[test]
    fn discard_repair_restores_the_original_measurement_bytes() -> Result<()> {
        let scratch = super::super::Scratch::new(crate::new_id()?)?;
        let plan = plan()?;
        let original = measurement(
            &scratch.dir,
            &plan,
            2,
            "partial",
            json!("custom_frame_report_missing"),
        )?;
        let stable = measurement(&scratch.dir, &plan, 1, "complete", Value::Null)?;
        let before = fs::read(&original)?;
        let recovery = recover(&scratch.dir, &plan, "custom")?;
        let mut changes = super::super::Changes::default();
        recovery.retire_tracked(1, &mut changes.retired)?;
        let new = measurement(&scratch.dir, &plan, 2, "complete", Value::Null)?;
        changes.added.push(new.clone());
        assert!(!original.exists());
        changes.undo()?;
        assert!(!new.exists());
        assert!(stable.exists());
        assert_eq!(fs::read(original)?, before);
        Ok(())
    }

    #[test]
    fn failed_plan_publish_removes_only_session_files_it_created() -> Result<()> {
        let scratch = super::super::Scratch::new(crate::new_id()?)?;
        let session = scratch.dir.join("session");
        let conflicting_plan = session.join(PLAN_FILE);
        fs::create_dir_all(&conflicting_plan)?;
        let original = conflicting_plan.join("original");
        fs::write(&original, b"preserve this file")?;

        assert!(persist_new_session(&session, b"{}").is_err());
        assert_eq!(fs::read(original)?, b"preserve this file");
        for name in ["measurements", LOCK_FILE, PARTIAL_PLAN_FILE] {
            assert!(!session.join(name).exists());
        }
        Ok(())
    }

    #[test]
    fn restores_eligible_archive_bytes_and_retries_unfinished_slots() -> Result<()> {
        let scratch = super::super::Scratch::new(crate::new_id()?)?;
        let plan = plan()?;
        let first = measurement(&scratch.dir, &plan, 1, "complete", Value::Null)?;
        let second = measurement(
            &scratch.dir,
            &plan,
            2,
            "partial",
            json!("custom_frame_report_missing"),
        )?;
        let third = measurement(
            &scratch.dir,
            &plan,
            3,
            "partial",
            json!("target_exited_early"),
        )?;
        let before = package::file_digest(&first)?;
        let recovered = recover(&scratch.dir, &plan, "custom")?;
        assert_eq!(recovered.slots[0].as_ref().unwrap().path, first);
        assert_eq!(recovered.slots[1].as_ref().unwrap().path, second);
        assert_eq!(recovered.slots[1].as_ref().unwrap().status, "partial");
        assert!(recovered.slots[2].is_none());
        assert_eq!(recovered.retries[&2]["reason"], "target_exited_early");
        assert_eq!(package::file_digest(&first)?, before);
        assert!(third.is_file());
        assert!(recover(&scratch.dir, &plan, "presentmon")?
            .slots
            .iter()
            .all(Option::is_none));
        Ok(())
    }

    #[test]
    fn repairs_only_selected_partial_slots_and_protects_delivered_suites() -> Result<()> {
        let scratch = super::super::Scratch::new(crate::new_id()?)?;
        let mut plan = plan()?;
        plan.root = scratch.dir.clone();
        let id = Uuid::parse_str(&plan.suite_id)?;
        let dir = write_local_plan(&scratch.dir, &plan)?;
        let measurements = dir.join("measurements");
        let first = measurement(&measurements, &plan, 1, "complete", Value::Null)?;
        let old = measurement(&measurements, &plan, 2, "partial", json!("missing"))?;
        let last = measurement(&measurements, &plan, 3, "partial", json!("missing"))?;
        let members = [first.clone(), old.clone(), last.clone()];
        let archive = package::publish_suite(&dir, id, None, &members, || false)?;
        let recovered = recover(&measurements, &plan, "custom")?;
        for numbers in [&[0][..], &[4], &[1, 2], &[]] {
            assert!(recovered.prepare_repair(numbers, &plan, &dir).is_err());
        }
        let receipts = plan.root.join("private/ui-submissions");
        fs::create_dir_all(&receipts)?;
        let receipt = receipts.join(format!("{id}.benchmark-suite.zip.sent"));
        fs::write(&receipt, b"{}")?;
        assert!(recovered.prepare_repair(&[2], &plan, &dir).is_err());
        fs::remove_file(receipt)?;
        assert!(archive.is_file());
        let previous = recovered.prepare_repair(&[2], &plan, &dir)?.unwrap();
        assert!(previous.is_file() && !archive.exists());
        recovered.retire_attempts(1)?;
        assert!(old.with_extension("attempt.zip").is_file());
        let next = measurement(&measurements, &plan, 2, "complete", Value::Null)?;
        let updated = recover(&measurements, &plan, "custom")?;
        assert!(updated.validate_repair(&[2]).is_err());
        updated.validate_repair(&[3])?;
        let current: Vec<_> = updated.slots.into_iter().map(|s| s.unwrap().path).collect();
        assert_eq!(current, [first, next, last]);
        assert_eq!(
            archive,
            package::publish_suite(&dir, id, None, &current, || false)?
        );
        assert_eq!(package::verify(&archive)?["suiteId"], plan.suite_id);
        Ok(())
    }

    #[test]
    fn retains_diagnostics_and_replaces_only_the_interrupted_slot() -> Result<()> {
        let scratch = super::super::Scratch::new(crate::new_id()?)?;
        let plan = plan()?;
        let kept = measurement(&scratch.dir, &plan, 1, "complete", Value::Null)?;
        let interrupted = measurement(
            &scratch.dir,
            &plan,
            2,
            "partial",
            json!("target_window_not_foreground"),
        )?;
        let mismatch = measurement(
            &scratch.dir,
            &plan,
            3,
            "partial",
            json!("requested_gpu_adapter_mismatch"),
        )?;
        let before = recover(&scratch.dir, &plan, "custom")?;
        assert_eq!(before.retries[&1]["reason"], "target_window_not_foreground");
        assert_eq!(
            before.retries[&2]["reason"],
            "requested_gpu_adapter_mismatch"
        );

        let retry = measurement(&scratch.dir, &plan, 2, "complete", Value::Null)?;
        let after = recover(&scratch.dir, &plan, "custom")?;
        assert_eq!(after.slots[0].as_ref().unwrap().path, kept);
        assert_eq!(after.slots[1].as_ref().unwrap().path, retry);
        assert!(after.slots[2].is_none());
        assert!(interrupted.is_file() && mismatch.is_file());
        Ok(())
    }

    #[test]
    fn rejects_competing_resume_and_ambiguous_eligible_archives() -> Result<()> {
        let scratch = super::super::Scratch::new(crate::new_id()?)?;
        let session_lock = lock(&scratch.dir)?;
        assert!(lock(&scratch.dir).is_err());
        drop(session_lock);
        assert!(lock(&scratch.dir).is_ok());
        let plan = plan()?;
        measurement(&scratch.dir, &plan, 1, "complete", Value::Null)?;
        measurement(&scratch.dir, &plan, 1, "complete", Value::Null)?;
        assert!(recover(&scratch.dir, &plan, "custom").is_err());
        Ok(())
    }

    #[test]
    fn respects_removed_measurements_and_keeps_partial_status() -> Result<()> {
        let scratch = super::super::Scratch::new(crate::new_id()?)?;
        let directory = scratch.dir.join("measurements");
        fs::create_dir(&directory)?;
        let plan = plan()?;
        let first = measurement(&directory, &plan, 1, "complete", Value::Null)?;
        let second = measurement(
            &directory,
            &plan,
            2,
            "partial",
            json!("target_exited_early"),
        )?;
        let markers = scratch.dir.join("benchmark-deleted");
        fs::create_dir(&markers)?;
        let id = first
            .file_name()
            .unwrap()
            .to_str()
            .unwrap()
            .strip_suffix(".benchmark.zip")
            .unwrap();
        fs::write(
            markers.join("1.json"),
            json!({"schemaVersion":1,"runId":id}).to_string(),
        )?;
        let recovered = recover(&directory, &plan, "custom")?;
        assert!(recovered.deleted.contains(&0));
        assert!(recovered.slots.iter().all(Option::is_none));
        assert!(!recovered.latest.contains_key(&0));
        assert_eq!(recovered.latest[&1].status, "partial");
        assert_eq!(recovered.retries[&1]["reason"], "target_exited_early");
        assert!(first.is_file() && second.is_file());
        Ok(())
    }
}
