use crate::{err, local_results::data, package, Result};
use chrono::DateTime;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    os::windows::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
};
use uuid::Uuid;

const REPARSE_POINT: u32 = 0x0400;
const OPEN_REPARSE_POINT: u32 = 0x0020_0000;
pub(crate) const TRASH: &str = ".local-results-trash";
const PLAN: &str = "benchmark-plan.json";
const DELETED: &str = "benchmark-deleted";
const MAX_CAPTURE_PIXELS: u64 = 33_554_432;

fn ordinary(path: &Path, directory: bool) -> Result<fs::Metadata> {
    let metadata = fs::symlink_metadata(path)?;
    if metadata.file_attributes() & REPARSE_POINT != 0
        || (directory && !metadata.is_dir())
        || (!directory && !metadata.is_file())
    {
        return err("A local result path is not an ordinary file or directory.");
    }
    Ok(metadata)
}

fn ascending(root: &Path, path: &Path, directory: bool) -> Result<()> {
    let relative = path.strip_prefix(root)?;
    let mut paths = relative.components().peekable();
    let mut current = root.to_owned();
    ordinary(root, true)?;
    while let Some(component) = paths.next() {
        if !matches!(component, std::path::Component::Normal(_)) {
            return err("Invalid local result path.");
        }
        current.push(component);
        ordinary(&current, paths.peek().is_some() || directory)?;
    }
    Ok(())
}

fn open_lock(path: &Path) -> Result<File> {
    let file = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .share_mode(0)
        .custom_flags(OPEN_REPARSE_POINT)
        .open(path)
        .map_err(|error| {
            format!("A benchmark or another results operation is using this session: {error}")
        })?;
    let metadata = file.metadata()?;
    if metadata.file_attributes() & REPARSE_POINT != 0 || !metadata.is_file() {
        return err("Invalid local results lock file.");
    }
    Ok(file)
}

fn result_root(root: &Path) -> Result<Option<PathBuf>> {
    let path = root.canonicalize()?.join("results");
    match fs::symlink_metadata(&path) {
        Ok(_) => {
            ordinary(&path, true)?;
            Ok(Some(path))
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

#[derive(Clone)]
struct Record {
    run_id: Uuid,
    suite_id: Option<Uuid>,
    slot: Option<u64>,
    slot_identity: String,
    row: Value,
}

fn slot_identity(value: &Value) -> String {
    let identity = json!([
        value["target"],
        value["scenario"],
        value["applicationId"],
        value["data"],
        value["settings"]
    ]);
    package::digest(identity.to_string().as_bytes())
}

impl Record {
    fn from_result(result: &Value) -> Result<Self> {
        let run_id = uuid_field(&result["runId"])?;
        let suite = &result["benchmarkSuite"];
        let metrics = &result["metrics"];
        let gpu = &metrics["gpu"];
        let renderer = gpu["renderer"]["adapterLuid"]
            .as_str()
            .filter(|_| gpu["renderer"]["status"] == "verified")
            .and_then(|luid| {
                gpu["adapters"].as_array()?.iter().find_map(|adapter| {
                    let adapter_luid = adapter["luid"].as_str()?;
                    adapter_luid
                        .eq_ignore_ascii_case(luid)
                        .then(|| adapter["name"].as_str())
                        .flatten()
                })
            });
        let observed = renderer.or_else(|| gpu["observed"].as_str());
        let requested = result["settings"]["requestedAdapter"]["name"].as_str();
        let model = observed.or(requested);
        let capture = &metrics["capture"];
        let capture_area = capture["width"]
            .as_u64()
            .unwrap_or_default()
            .saturating_mul(capture["height"].as_u64().unwrap_or_default());
        let reading = data::fps_reading(metrics);
        let suite_id = uuid_field(&suite["id"]).ok();
        let slot = suite["index"].as_u64();
        Ok(Self {
            run_id,
            suite_id,
            slot,
            slot_identity: slot_identity(result),
            row: json!({
                "runId":run_id.to_string(),
                "recordedUtc":result["recordedUtc"],
                "scenario":result["scenario"]["id"],
                "scenarioVersion":result["scenario"]["version"],
                "applicationId":result["applicationId"],
                "target":result["target"]["id"],
                "targetName":result["targetName"],
                "targetVersion":result["target"]["version"],
                "gpu":model,
                "gpuVerified":observed.is_some(),
                "fps":reading.1["fps"],
                "fpsMethod":reading.0,
                "frameCount":if reading.0 == "ocr" { None } else { reading.1["count"].as_u64() },
                "p95FrameMs":data::frame_times(reading.0, reading.1).and_then(|times| times["p95Ms"].as_f64()),
                "readyMs":metrics["timing"]["readyMs"],
                "warmupMs":result["settings"]["warmupMs"],
                "durationMs":result["settings"]["durationMs"],
                "requestedGpu":result["settings"]["requestedGpu"],
                "rendererAdapterLuid":gpu["renderer"]["adapterLuid"],
                "viewportWidth":metrics["display"]["mapViewportAtReady"]["width"],
                "viewportHeight":metrics["display"]["mapViewportAtReady"]["height"],
                "repetition":data::repetition_context(result),
                "cpuPercent":metrics["cpu"]["averagePercent"],
                "ramMiB":metrics["ram"]["averageBytes"].as_f64().map(|n| n / 1_048_576.0),
                "status":metrics["status"],
                "reason":metrics["reason"],
                "capture":capture["file"] == "capture.png" && capture_area > 0 && capture_area <= MAX_CAPTURE_PIXELS,
                "captureWidth":capture["width"],
                "captureHeight":capture["height"],
                "captureReason":capture["reason"],
                "suiteId":suite_id.map(|id| id.to_string()),
                "slot":slot,
                "computerName":metrics["environment"]["computerName"],
            }),
        })
    }
}

struct Artifact {
    path: PathBuf,
    records: Vec<Record>,
    suite: bool,
    modified: Option<std::time::SystemTime>,
    bytes: u64,
}

fn uuid_field(field: &Value) -> Result<Uuid> {
    let text = field.as_str().ok_or("Missing local run ID.")?;
    let id = Uuid::parse_str(text)?;
    if id.to_string() != text {
        return err("Invalid local run ID.");
    }
    Ok(id)
}

fn scan(root: &Path) -> Result<(Vec<Artifact>, usize)> {
    let mut stack = vec![root.to_owned()];
    let mut files = Vec::new();
    let mut skipped = 0usize;
    while let Some(directory) = stack.pop() {
        let items = fs::read_dir(&directory)?;
        for entry in items {
            let entry = entry?;
            let path = entry.path();
            let metadata = fs::symlink_metadata(&path)?;
            if metadata.file_attributes() & REPARSE_POINT != 0 {
                continue;
            }
            if metadata.is_dir() && entry.file_name() != TRASH {
                stack.push(path);
            } else if metadata.is_file() {
                let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
                let mut records = Vec::new();
                let suite = name.ends_with(".benchmark-suite.zip");
                let result = if suite {
                    package::local_suite(&path, |_, result, _| {
                        records.push(Record::from_result(result)?);
                        Ok(())
                    })
                    .map(|_| ())
                } else if name.ends_with(".benchmark.zip") || name.ends_with(".mapbench.zip") {
                    package::local_result(&path, false).and_then(|(result, _)| {
                        records.push(Record::from_result(&result)?);
                        Ok(())
                    })
                } else {
                    continue;
                };
                if result.is_ok() {
                    files.push(Artifact {
                        path,
                        records,
                        suite,
                        modified: metadata.modified().ok(),
                        bytes: metadata.len(),
                    });
                } else {
                    skipped += 1;
                }
            }
        }
    }
    files.sort_unstable_by(|a, b| {
        a.suite
            .cmp(&b.suite)
            .then_with(|| b.modified.cmp(&a.modified))
            .then_with(|| a.path.cmp(&b.path))
    });
    Ok((files, skipped))
}

pub(crate) fn list(root: &Path) -> Result<Value> {
    let Some(root) = result_root(root)? else {
        return Ok(json!({"runs":[],"skipped":0}));
    };
    let (files, skipped) = scan(&root)?;
    let mut rows = BTreeMap::new();
    for file in files {
        for mut record in file.records {
            record.row["archivePath"] = json!(display_path(&file.path));
            rows.entry(record.run_id).or_insert(record.row);
        }
    }
    let mut rows: Vec<_> = rows.into_values().collect();
    let date = |row: &Value| {
        row["recordedUtc"]
            .as_str()
            .and_then(|text| DateTime::parse_from_rfc3339(text).ok())
    };
    rows.sort_by_key(|row| std::cmp::Reverse(date(row)));
    Ok(json!({"runs":rows,"skipped":skipped}))
}

fn display_path(path: &Path) -> String {
    let text = path.to_string_lossy();
    if let Some(unc) = text.strip_prefix(r"\?UNC") {
        return format!(r"\{unc}");
    }
    text.strip_prefix(r"\?").unwrap_or(&text).to_string()
}

pub(crate) fn inspect_image(path: &Path, run_id: Uuid) -> Result<(Value, Option<Vec<u8>>)> {
    ordinary(path, false)?;
    if path.file_name().is_some_and(|name| {
        name.to_string_lossy()
            .to_ascii_lowercase()
            .ends_with(".benchmark-suite.zip")
    }) {
        let mut found = None;
        package::local_suite_contents(path, |_, result, _, capture| {
            if uuid_field(&result["runId"])? == run_id {
                found = Some((result, capture));
            }
            Ok(())
        })?;
        return found.ok_or_else(|| "The local measurement is missing.".into());
    }
    let (result, capture) = package::local_result(path, true)?;
    if uuid_field(&result["runId"])? != run_id {
        return err("The local measurement changed while its image was opening.");
    }
    Ok((result, capture))
}

fn named_capture(root: &Path, id: Uuid) -> Result<Option<(Value, Option<Vec<u8>>)>> {
    let name = format!("{id}.benchmark.zip");
    let mut stack = vec![root.to_path_buf()];
    while let Some(directory) = stack.pop() {
        let file = directory.join(&name);
        if ordinary(&file, false).is_ok() {
            ascending(root, &file, false)?;
            if let Ok((result, Some(image))) = inspect_image(&file, id) {
                return Ok(Some((result, Some(image))));
            }
        }
        for item in fs::read_dir(&directory)? {
            let item = item?;
            let path = item.path();
            if item.file_name() != TRASH && ordinary(&path, true).is_ok() {
                stack.push(path);
            }
        }
    }
    Ok(None)
}

pub(crate) fn open(root: &Path, id: &str, output: &Path) -> Result<Value> {
    let id = Uuid::parse_str(id)?;
    let root = result_root(root)?.ok_or("No local measurements found.")?;
    if !output.is_absolute()
        || !output
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("png"))
    {
        return err("Specify an absolute, new PNG path.");
    }
    let (result, image) = if let Some(capture) = named_capture(&root, id)? {
        capture
    } else {
        let (files, _) = scan(&root)?;
        let file = files
            .iter()
            .find(|file| file.records.iter().any(|record| record.run_id == id))
            .ok_or("The local measurement is missing.")?;
        ascending(&root, &file.path, false)?;
        inspect_image(&file.path, id)?
    };
    let image = image.ok_or("The measurement has no screenshot.")?;
    let (width, height) = package::png_size(&image).ok_or("Invalid screenshot.")?;
    if width.saturating_mul(height) == 0
        || width.saturating_mul(height) > MAX_CAPTURE_PIXELS
        || result["metrics"]["capture"]["width"] != width
        || result["metrics"]["capture"]["height"] != height
    {
        return err("Invalid screenshot dimensions.");
    }
    write_new(output, &image)?;
    Ok(json!({"file":display_path(output),"width":width,"height":height}))
}

fn write_new(path: &Path, data: &[u8]) -> Result<()> {
    let mut file = OpenOptions::new().write(true).create_new(true).open(path)?;
    let written = file.write_all(data).and_then(|_| file.sync_all());
    drop(file);
    if let Err(error) = written {
        let _ = fs::remove_file(path);
        return Err(error.into());
    }
    Ok(())
}

fn plan_path(file: &Artifact) -> Option<PathBuf> {
    let parent = file.path.parent()?;
    let session = if parent.file_name()? == "measurements" {
        parent.parent()?
    } else {
        parent
    };
    let candidate = session.join(PLAN);
    match fs::symlink_metadata(&candidate) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => None,
        _ => Some(candidate),
    }
}

fn read_plan(path: &Path) -> Result<(Uuid, Vec<String>)> {
    const LIMIT: u64 = 16 * 1024 * 1024;
    if ordinary(path, false)?.len() > LIMIT {
        return err("Benchmark plan is too large.");
    }
    let plan: Value = serde_json::from_reader(File::open(path)?.take(LIMIT + 1))?;
    if plan["schemaVersion"] != 1 {
        return err("Invalid benchmark plan.");
    }
    let id = uuid_field(&plan["suiteId"])?;
    let slots = plan["slots"].as_array().ok_or("Missing benchmark slots.")?;
    Ok((id, slots.iter().map(slot_identity).collect()))
}

fn ensure_directory(path: &Path) -> Result<()> {
    match fs::create_dir(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
            ordinary(path, true).map(|_| ())
        }
        Err(error) => Err(error.into()),
    }
}

struct Move {
    from: PathBuf,
    to: PathBuf,
}

struct Transaction {
    moved: Vec<Move>,
    created: Vec<PathBuf>,
}

impl Transaction {
    fn rollback(self) -> Vec<String> {
        let mut errors = Vec::new();
        for forward in self.moved.into_iter().rev() {
            if let Err(error) = fs::rename(&forward.to, &forward.from) {
                errors.push(format!("{}: {error}", forward.from.display()));
            }
        }
        for path in self.created.into_iter().rev() {
            if let Err(error) = fs::remove_file(&path) {
                errors.push(format!("{}: {error}", path.display()));
            }
        }
        errors
    }
}

pub(crate) fn delete(root: &Path, ids: &str) -> Result<Value> {
    let selected = ids
        .split(',')
        .map(Uuid::parse_str)
        .collect::<std::result::Result<BTreeSet<_>, _>>()?;
    if selected.is_empty() || selected.len() > 4096 {
        return err("Select between one and 4096 local measurements.");
    }
    let root = result_root(root)?.ok_or("No local measurements found.")?;
    let _management_lock = open_lock(&root.join(".local-results.lock"))?;
    let (files, _) = scan(&root)?;
    let mut affected = Vec::new();
    let mut found = BTreeSet::new();
    for file in &files {
        let ids = file.records.iter().map(|record| record.run_id);
        let matching: Vec<_> = ids.filter(|id| selected.contains(id)).collect();
        if !matching.is_empty() {
            affected.push(file);
            found.extend(matching);
        }
    }
    if found != selected {
        return err("A selected measurement is missing or has changed. Refresh Local Results and try again.");
    }

    let mut plans = BTreeMap::new();
    let mut session_locks = Vec::new();
    for plan in affected
        .iter()
        .filter_map(|file| plan_path(file))
        .collect::<BTreeSet<_>>()
    {
        ascending(&root, &plan, false)?;
        let session = plan
            .parent()
            .ok_or("Missing benchmark session directory.")?;
        session_locks.push(open_lock(&session.join("benchmark-session.lock"))?);
        plans.insert(plan.clone(), read_plan(&plan)?);
    }
    for file in &affected {
        ascending(&root, &file.path, false)?;
        let metadata = ordinary(&file.path, false)?;
        if metadata.len() != file.bytes || metadata.modified().ok() != file.modified {
            return err("A selected measurement changed. Refresh Local Results and try again.");
        }
    }

    let mut markers = BTreeMap::<PathBuf, Uuid>::new();
    for file in &affected {
        let Some(plan) = plan_path(file) else {
            continue;
        };
        let (suite_id, slots) = &plans[&plan];
        for record in &file.records {
            if !selected.contains(&record.run_id) || record.suite_id != Some(*suite_id) {
                continue;
            }
            let Some(slot) = record
                .slot
                .filter(|index| *index > 0 && *index <= slots.len() as u64)
            else {
                continue;
            };
            if slots[(slot - 1) as usize] != record.slot_identity {
                continue;
            }
            // Deleting an older failed attempt must keep the current measurement usable.
            let retained = files.iter().any(|other| {
                plan_path(other).as_ref() == Some(&plan)
                    && other.records.iter().any(|item| {
                        !selected.contains(&item.run_id)
                            && item.suite_id == Some(*suite_id)
                            && item.slot == Some(slot)
                            && item.slot_identity == record.slot_identity
                            && matches!(item.row["status"].as_str(), Some("partial" | "complete"))
                    })
            });
            if !retained {
                let dir = plan.parent().unwrap().join(DELETED);
                ensure_directory(&dir)?;
                let marker = dir.join(format!("{slot}.json"));
                match fs::symlink_metadata(&marker) {
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {
                        markers.entry(marker).or_insert(record.run_id);
                    }
                    _ => {
                        ordinary(&marker, false)?;
                    }
                }
            }
        }
    }

    let trash = root.join(TRASH);
    ensure_directory(&trash)?;
    let transaction_id = crate::new_id()?;
    let destination = trash.join(transaction_id.to_string());
    fs::create_dir(&destination)?;
    // Remove aggregate submission archives from the active results before removing their members.
    affected.sort_by_key(|file| !file.suite);
    let moves: Vec<_> = affected
        .iter()
        .enumerate()
        .map(|(i, file)| Move {
            from: file.path.clone(),
            to: destination.join(format!("{}.deleted", i + 1)),
        })
        .collect();
    let mut retained = BTreeMap::new();
    for file in affected.iter().filter(|file| file.suite) {
        let parent = file
            .path
            .parent()
            .ok_or("Missing benchmark archive directory.")?;
        let output = if plan_path(file).is_some() {
            parent.join("measurements")
        } else {
            parent.to_owned()
        };
        ensure_directory(&output)?;
        for record in &file.records {
            if selected.contains(&record.run_id) {
                continue;
            }
            let exists = files.iter().filter(|other| !other.suite).any(|other| {
                other.path.parent() == Some(&output)
                    && other
                        .records
                        .iter()
                        .any(|item| item.run_id == record.run_id)
            });
            if exists {
                continue;
            }
            let name = format!("{}.benchmark.zip", record.run_id);
            let target = output.join(&name);
            if fs::symlink_metadata(&target).is_ok() {
                return err("A retained benchmark measurement conflicts with an existing file.");
            }
            retained.entry(target).or_insert((file.path.clone(), name));
        }
    }

    let journal = json!({
        "schemaVersion":1,
        "runIds":selected.iter().map(Uuid::to_string).collect::<Vec<_>>(),
        "moves": moves.iter().map(|m| json!({"original":m.from.strip_prefix(&root).unwrap(),"backup":m.to.file_name()})).collect::<Vec<_>>(),
        "created":markers.keys().chain(retained.keys()).map(|path| path.strip_prefix(&root).unwrap()).collect::<Vec<_>>(),
    });
    write_new(
        &destination.join("transaction.json"),
        &serde_json::to_vec_pretty(&journal)?,
    )?;
    let mut transaction = Transaction {
        moved: Vec::new(),
        created: Vec::new(),
    };
    let apply = (|| -> Result<()> {
        // Keep an ordinary individual archive for each surviving measurement, even for suite-only imports.
        for (index, file) in affected.iter().filter(|file| file.suite).enumerate() {
            let targets: BTreeMap<_, _> = retained
                .iter()
                .filter(|(_, (source, _))| source == &file.path)
                .map(|(path, (_, name))| (name.as_str(), path))
                .collect();
            if targets.is_empty() {
                continue;
            }
            package::local_suite(&file.path, |name, _, data| {
                if let Some(path) = targets.get(name) {
                    let staged = destination.join(format!("{index}-{name}.retained"));
                    write_new(&staged, data)?;
                    fs::rename(staged, path)?;
                    transaction.created.push((*path).clone());
                }
                Ok(())
            })?;
        }
        let (suites, measurements): (Vec<_>, Vec<_>) = moves.into_iter().partition(|forward| {
            forward
                .from
                .to_string_lossy()
                .to_ascii_lowercase()
                .ends_with(".benchmark-suite.zip")
        });
        let quarantine = |forward: Move, transaction: &mut Transaction| -> Result<()> {
            ascending(&root, &forward.from, false)?;
            ascending(&root, forward.to.parent().unwrap(), true)?;
            fs::rename(&forward.from, &forward.to)?;
            transaction.moved.push(forward);
            Ok(())
        };
        for forward in suites {
            quarantine(forward, &mut transaction)?;
        }
        for (index, (path, run_id)) in markers.into_iter().enumerate() {
            ascending(&root, path.parent().unwrap(), true)?;
            let staged = destination.join(format!("{index}.marker"));
            write_new(
                &staged,
                &serde_json::to_vec(&json!({"schemaVersion":1,"runId":run_id.to_string()}))?,
            )?;
            fs::rename(staged, &path)?;
            transaction.created.push(path);
        }
        for forward in measurements {
            quarantine(forward, &mut transaction)?;
        }
        write_new(&destination.join("committed"), b"1\n")?;
        Ok(())
    })();
    if let Err(failure) = apply {
        let errors = transaction.rollback();
        if !errors.is_empty() {
            return err(format!(
                "Could not finish removing local measurements: {failure}. Review the recovery records at {}: {}",
                destination.display(),
                errors.join(", ")
            ));
        }
        return Err(failure);
    }
    Ok(json!({"deleted":selected.len(),"backup":display_path(&destination)}))
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR\0\0\0\x01\0\0\0\x01\x08\x02\0\0\0\x90\x77\x53\xde\0\0\0\x0cIDAT\x78\x9c\x63\x90\xeb\xb1\x01\0\x01\xb2\0\xe7\x98\x5e\x1b\x9d\0\0\0\0IEND\xae\x42\x60\x82";

    struct Fixture(PathBuf);

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn fixture() -> Result<Fixture> {
        let path = std::env::temp_dir().join(format!("local-result-test-{}", crate::new_id()?));
        fs::create_dir(&path)?;
        Ok(Fixture(path))
    }

    fn setup(
        root: &Path,
        application_id: Option<&str>,
    ) -> Result<(PathBuf, [PathBuf; 2], [String; 2])> {
        let suite = crate::new_id()?;
        let session = root
            .join("results/2026-11-30")
            .join(format!("100000Z-{suite}"));
        let measurements = session.join("measurements");
        fs::create_dir_all(&measurements)?;
        let mut slot = json!({"target":{"id":"demo"},"scenario":{"id":"test"},"data":{},"settings":{"durationMs":1000}});
        if let Some(id) = application_id {
            slot["applicationId"] = json!(id);
        }
        write_new(
            &session.join(PLAN),
            &serde_json::to_vec(
                &json!({"schemaVersion":1,"suiteId":suite.to_string(),"slots":[slot,slot]}),
            )?,
        )?;
        let metrics = json!({
            "status":"complete","cpu":{},"ram":{},"display":{},"gpu":{},
            "capture":{"file":null,"reason":"capture_time_not_reached"},
            "frames":{"fps":41.25},"environment":{},"timing":{},"samples":[]
        });
        let mut paths = Vec::new();
        let mut ids = Vec::new();
        for index in 1..=2 {
            let id = crate::new_id()?.to_string();
            let mut result = json!({
                "schemaVersion":1,"runId":id,"recordedUtc":"2026-11-30T10:00:00Z",
                "benchmarkSuite":{"id":suite.to_string(),"index":index,"count":2},
                "target":{"id":"demo"},"scenario":{"id":"test"},"data":{},"settings":{"durationMs":1000},
                "metrics":metrics,"workload":{},"runtime":{}
            });
            if index == 2 {
                fs::write(session.join("capture.png"), PNG)?;
                result["metrics"]["capture"] = json!({"file":"capture.png","width":1,"height":1});
                result["metrics"]["frameTimeline"] = json!({"version":1,"source":"presentmon",
                    "startMs":0,"endMs":1000,"complete":true,"frameMs":[20,40,60]});
            }
            if let Some(id) = application_id {
                result["applicationId"] = json!(id);
            }
            paths.push(package::publish(&measurements, &result, &session)?);
            ids.push(id);
        }
        fs::remove_file(session.join("capture.png"))?;
        let artifact = package::publish_suite(&session, suite, application_id, &paths, || false)?;
        // As in an imported aggregate where the member files never existed.
        fs::remove_file(&paths[1])?;
        Ok((artifact, paths.try_into().unwrap(), ids.try_into().unwrap()))
    }

    #[test]
    fn local_reports_read_each_suite_run_once_with_or_without_loose_files() -> Result<()> {
        let root = fixture()?;
        let (_, paths, ids) = setup(&root.0, Some("demo"))?;
        for loose in [true, false] {
            if !loose {
                fs::remove_file(&paths[0])?;
                fs::remove_dir(paths[0].parent().unwrap())?;
            }
            let native = data::load(&root.0);
            assert_eq!(native.skipped, 0);
            assert_eq!(native.runs.len(), 2);
            let output = root.0.join(format!("report-{loose}"));
            fs::create_dir(&output)?;
            crate::local_results_snapshot::write(&root.0, &output, "tr")?;
            let html = fs::read_to_string(output.join("index.html"))?;
            let embedded = html.split_once("id=\"result-data\">").unwrap().1;
            let report: Value = serde_json::from_str(embedded.split_once("</script>").unwrap().0)?;
            let rows = report["runs"].as_array().unwrap();
            assert_eq!(report["skipped"], 0);
            assert_eq!(rows.len(), 2);
            for id in &ids {
                assert!(rows.iter().any(|row| row["id"] == *id));
                assert!(native.runs.iter().any(|run| run.id.to_string() == *id));
            }
            assert_eq!(native.runs.iter().any(|run| run.path == paths[0]), loose);
            let archived = native
                .runs
                .iter()
                .find(|run| run.id.to_string() == ids[1])
                .unwrap();
            assert_eq!(archived.capture_bytes().as_deref(), Some(PNG));
            let row = rows.iter().find(|row| row["id"] == ids[1]).unwrap();
            assert_eq!(row["frameTimeline"]["frameMs"], json!([20, 40, 60]));
            assert_eq!(row["capture"], format!("{}.png", ids[1]));
            assert_eq!(
                fs::read(
                    output
                        .join("captures")
                        .join(row["capture"].as_str().unwrap())
                )?,
                PNG
            );
        }
        Ok(())
    }

    #[test]
    fn invalid_last_suite_member_does_not_publish_earlier_rows() -> Result<()> {
        let root = fixture()?;
        let (artifact, paths, ids) = setup(&root.0, None)?;
        fs::remove_file(&paths[0])?;
        let mut bytes = fs::read(&artifact)?;
        let last_name = format!("{}.benchmark.zip", ids[1]);
        let index = bytes
            .windows(last_name.len())
            .rposition(|b| b == last_name.as_bytes())
            .unwrap();
        bytes[index] = b'!';
        fs::write(artifact, bytes)?;
        let inventory = data::load(&root.0);
        assert!(inventory.runs.is_empty());
        assert_eq!(inventory.skipped, 1);
        let report = root.0.join("report");
        fs::create_dir(&report)?;
        crate::local_results_snapshot::write(&root.0, &report, "en")?;
        assert_eq!(fs::read_dir(report.join("captures"))?.count(), 0);
        assert!(!fs::read_to_string(report.join("index.html"))?.contains(&ids[0]));
        Ok(())
    }

    #[test]
    fn deleting_one_run_retires_suite_and_preserves_suite_only_members() -> Result<()> {
        let root = fixture()?;
        let (artifact, paths, ids) = setup(&root.0, Some("demo"))?;
        assert_eq!(package::verify(&artifact)?["applicationId"], "demo");
        let before = list(&root.0)?;
        assert_eq!(before["runs"].as_array().unwrap().len(), 2);
        assert_eq!(before["skipped"], 0);
        assert_eq!(before["runs"][0]["applicationId"], "demo");
        let removed = delete(&root.0, &ids[0])?;
        assert_eq!(removed["deleted"], 1);
        let after = list(&root.0)?;
        let items = after["runs"].as_array().unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0]["runId"], ids[1]);
        assert!(!artifact.exists());
        assert!(!paths[0].exists());
        assert_eq!(package::verify(&paths[1])?["runId"], ids[1]);
        let marker = artifact.parent().unwrap().join("benchmark-deleted/1.json");
        let tombstone: Value = serde_json::from_slice(&fs::read(marker)?)?;
        assert_eq!(tombstone["runId"], ids[0]);
        let backup = Path::new(removed["backup"].as_str().unwrap());
        assert!(backup.join("committed").is_file());
        assert!(package::verify(&backup.join("1.deleted")).is_ok());
        assert!(delete(&root.0, &ids[0]).is_err());
        Ok(())
    }

    #[test]
    fn active_session_prevents_any_archive_changes() -> Result<()> {
        let root = fixture()?;
        let (artifact, paths, ids) = setup(&root.0, None)?;
        let _active = open_lock(&artifact.parent().unwrap().join("benchmark-session.lock"))?;
        assert!(delete(&root.0, &ids[0]).is_err());
        assert!(artifact.exists());
        assert!(paths[0].exists());
        assert!(!paths[1].exists());
        Ok(())
    }
}
