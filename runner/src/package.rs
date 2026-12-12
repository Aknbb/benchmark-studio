use crate::{err, Result};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    fs::{self, File, OpenOptions},
    io::{Cursor, Read, Seek, Write},
    path::{Path, PathBuf},
};
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

pub fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
#[cfg(test)]
pub fn file_digest(path: &Path) -> Result<String> {
    let mut hash = Sha256::new();
    std::io::copy(&mut File::open(path)?, &mut hash)?;
    Ok(format!("{:x}", hash.finalize()))
}

pub(crate) fn file_digest_with(
    path: &Path,
    mut update: impl FnMut(u64, u64) -> Result<()>,
) -> Result<String> {
    let mut file = File::open(path)?;
    let total = file.metadata()?.len();
    let mut read = 0u64;
    let mut buffer = [0u8; 64 * 1024];
    let mut hash = Sha256::new();
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
        read += count as u64;
        update(read, total)?;
    }
    Ok(format!("{:x}", hash.finalize()))
}
pub fn png_size(data: &[u8]) -> Option<(u64, u64)> {
    if data.len() < 33 || &data[..8] != b"\x89PNG\r\n\x1a\n" || &data[12..16] != b"IHDR" {
        return None;
    }
    Some((
        u32::from_be_bytes(data[16..20].try_into().ok()?) as u64,
        u32::from_be_bytes(data[20..24].try_into().ok()?) as u64,
    ))
}

pub fn publish(output: &Path, result: &Value, dir: &Path) -> Result<PathBuf> {
    fs::create_dir_all(output)?;
    let id = result["runId"].as_str().ok_or("missing runId")?;
    let tmp = output.join(format!(".{id}.partial"));
    let dest = output.join(format!("{id}.benchmark.zip"));
    let file = OpenOptions::new().create_new(true).write(true).open(&tmp)?;
    let mut zip = ZipWriter::new(file);
    let mut members = BTreeMap::new();
    members.insert("result.json", serde_json::to_vec_pretty(result)?);
    if result["metrics"]["capture"]["file"] == "capture.png" {
        members.insert("capture.png", fs::read(dir.join("capture.png"))?);
    }
    let mut index = BTreeMap::new();
    for (name, data) in members {
        index.insert(name, json!({"bytes":data.len(),"sha256":digest(&data)}));
        zip.start_file(name, SimpleFileOptions::default())?;
        zip.write_all(&data)?;
    }
    zip.start_file("integrity.json", SimpleFileOptions::default())?;
    zip.write_all(&serde_json::to_vec_pretty(
        &json!({"schemaVersion":1,"members":index}),
    )?)?;
    zip.finish()?.sync_all()?;
    verify(&tmp)?;
    fs::rename(tmp, &dest)?;
    Ok(dest)
}

pub fn verify(path: &Path) -> Result<Value> {
    let file = File::open(path)?;
    if file.metadata()?.len() > MAX_SUITE_BYTES {
        return err("Benchmark exceeds the 256 MiB upload limit.");
    }
    let zip = ZipArchive::new(file)?;
    if zip.index_for_name("suite.json").is_some() {
        verify_suite(zip)
    } else {
        verify_result(zip)
    }
}

pub fn local_result(path: &Path, include_capture: bool) -> Result<(Value, Option<Vec<u8>>)> {
    let file = OpenOptions::new().read(true).open(path)?;
    if file.metadata()?.len() > MAX_MEMBER_BYTES {
        return err("Local measurement exceeds the result-package limit.");
    }
    read_verified_result(ZipArchive::new(file)?, include_capture)
}

fn verify_result<R: Read + Seek>(zip: ZipArchive<R>) -> Result<Value> {
    Ok(read_verified_result(zip, false)?.0)
}

fn read_verified_result<R: Read + Seek>(
    mut zip: ZipArchive<R>,
    include_capture: bool,
) -> Result<(Value, Option<Vec<u8>>)> {
    if !(2..=3).contains(&zip.len()) {
        return err("unexpected ZIP member count");
    }
    let mut members = BTreeMap::new();
    for i in 0..zip.len() {
        let mut member = zip.by_index(i)?;
        let name = member.name().to_owned();
        let limit = match name.as_str() {
            "capture.png" => 64 * 1024 * 1024,
            "result.json" => 8 * 1024 * 1024,
            "integrity.json" => 2048,
            _ => return err("unexpected ZIP member"),
        };
        if member.size() > limit || members.contains_key(&name) {
            return err("oversize or duplicate ZIP member");
        }
        let mut data = Vec::new();
        member.by_ref().take(limit + 1).read_to_end(&mut data)?;
        if data.len() as u64 > limit {
            return err("oversize expanded member");
        }
        members.insert(name, data);
    }
    let index: Value = serde_json::from_slice(
        &members
            .remove("integrity.json")
            .ok_or("missing integrity.json")?,
    )?;
    let entries = index["members"]
        .as_object()
        .ok_or("missing integrity members")?;
    if index["schemaVersion"] != 1 || entries.len() != members.len() {
        return err("invalid integrity index");
    }
    for (name, data) in &members {
        if entries.get(name) != Some(&json!({"bytes":data.len(),"sha256":digest(data)})) {
            return err(format!("integrity mismatch: {name}"));
        }
    }
    let r: Value =
        serde_json::from_slice(members.get("result.json").ok_or("missing result.json")?)?;
    if r["schemaVersion"] != 1 || uuid::Uuid::parse_str(r["runId"].as_str().unwrap_or("")).is_err()
    {
        return err("invalid result version or runId");
    }
    for key in [
        "target", "scenario", "data", "settings", "metrics", "workload", "runtime",
    ] {
        if !r[key].is_object() {
            return err(format!("invalid result.{key}"));
        }
    }
    if application_id(&r)?
        .is_some_and(|id| r["target"]["id"] != id || !r["benchmarkSuite"].is_object())
    {
        return err(
            "result.applicationId requires a benchmark suite and must match the measured target.",
        );
    }
    let m = &r["metrics"];
    if !matches!(
        m["status"].as_str(),
        Some("complete" | "partial" | "cancelled" | "failed")
    ) || !m["samples"].is_array()
    {
        return err("invalid measurements");
    }
    for key in [
        "cpu",
        "ram",
        "display",
        "gpu",
        "capture",
        "frames",
        "environment",
        "timing",
    ] {
        if !m[key].is_object() {
            return err(format!("invalid metrics.{key}"));
        }
    }
    let capture = &m["capture"];
    if let Some(bytes) = members.get("capture.png") {
        let size = png_size(bytes).ok_or("invalid PNG header")?;
        if capture["file"] != "capture.png"
            || capture["width"] != size.0
            || capture["height"] != size.1
            || size.0 == 0
            || size.1 == 0
        {
            return err("capture dimensions or reference mismatch");
        }
    } else if !capture["file"].is_null() || capture["reason"].as_str().unwrap_or("").is_empty() {
        return err("missing capture or reason");
    }
    let image = if include_capture {
        members.remove("capture.png")
    } else {
        None
    };
    Ok((r, image))
}

const MAX_SUITE_BYTES: u64 = 256 * 1024 * 1024;
const MAX_MEMBER_BYTES: u64 = 72 * 1024 * 1024 + 6144;

fn application_id(value: &Value) -> Result<Option<&str>> {
    value
        .get("applicationId")
        .map(|id| {
            id.as_str()
                .filter(|id| crate::catalog::identifier(id))
                .ok_or_else(|| "Invalid applicationId.".into())
        })
        .transpose()
}

fn suite_count(header: &Value) -> Result<usize> {
    header["count"]
        .as_u64()
        .filter(|n| (1..=4096).contains(n))
        .map(|n| n as usize)
        .ok_or_else(|| "Invalid benchmark measurement count.".into())
}

fn canonical_uuid(value: &Value) -> Result<uuid::Uuid> {
    let text = value.as_str().ok_or("Missing benchmark UUID.")?;
    let id = uuid::Uuid::parse_str(text)?;
    if id.to_string() != text {
        return err("Invalid benchmark UUID format.");
    }
    Ok(id)
}

fn verify_suite(zip: ZipArchive<File>) -> Result<Value> {
    inspect_suite(zip, |_, _, _, _| Ok(()))
}

pub(crate) fn local_suite(
    path: &Path,
    mut visitor: impl FnMut(&str, &Value, &[u8]) -> Result<()>,
) -> Result<Value> {
    local_suite_contents(path, |name, result, bytes, _| visitor(name, &result, bytes))
}

pub(crate) fn local_suite_contents(
    path: &Path,
    visitor: impl FnMut(&str, Value, &[u8], Option<Vec<u8>>) -> Result<()>,
) -> Result<Value> {
    let file = File::open(path)?;
    if file.metadata()?.len() > MAX_SUITE_BYTES {
        return err("Benchmark exceeds the upload limit.");
    }
    inspect_suite(ZipArchive::new(file)?, visitor)
}

fn inspect_suite(
    mut zip: ZipArchive<File>,
    mut visitor: impl FnMut(&str, Value, &[u8], Option<Vec<u8>>) -> Result<()>,
) -> Result<Value> {
    let header: Value = {
        let member = zip.by_name("suite.json")?;
        if member.compression() != zip::CompressionMethod::Stored || member.size() > 4096 {
            return err("Invalid benchmark completion manifest.");
        }
        serde_json::from_reader(member.take(4097))?
    };
    let count = suite_count(&header)?;
    let id = canonical_uuid(&header["suiteId"])?;
    let application_id = application_id(&header)?;
    if header["schemaVersion"] != 1 || zip.len() != count + 1 {
        return err("Incomplete benchmark archive.");
    }
    let mut slots = HashSet::with_capacity(count);
    let mut ids = HashSet::with_capacity(count);
    for i in 0..zip.len() {
        let mut member = zip.by_index(i)?;
        let name = member.name().to_owned();
        if name == "suite.json" {
            continue;
        }
        if member.compression() != zip::CompressionMethod::Stored
            || member.size() > MAX_MEMBER_BYTES
        {
            return err("Invalid benchmark measurement archive.");
        }
        let mut data = Vec::with_capacity(member.size() as usize);
        member
            .by_ref()
            .take(MAX_MEMBER_BYTES + 1)
            .read_to_end(&mut data)?;
        if data.len() as u64 != member.size() {
            return err("Invalid benchmark measurement size.");
        }
        let (result, capture) = read_verified_result(ZipArchive::new(Cursor::new(&data))?, true)?;
        let run_id = canonical_uuid(&result["runId"])?;
        let suite = &result["benchmarkSuite"];
        let index = suite["index"]
            .as_u64()
            .ok_or("Missing benchmark measurement index.")?;
        if name != format!("{run_id}.benchmark.zip")
            || suite["id"] != id.to_string()
            || suite_count(suite)? != count
            || result["applicationId"].as_str() != application_id
            || index == 0
            || index > count as u64
            || !slots.insert(index)
            || !ids.insert(run_id)
        {
            return err("Duplicate or unrelated benchmark measurement.");
        }
        if !suite_member_valid(&result["metrics"]) {
            return err("Benchmark contains an unfinished measurement.");
        }
        visitor(&name, result, &data, capture)?;
    }
    if slots.len() != count {
        return err("Incomplete benchmark archive.");
    }
    Ok(header)
}

fn suite_member_valid(metrics: &Value) -> bool {
    matches!(metrics["status"].as_str(), Some("complete" | "partial"))
        && metrics["reason"] != "target_exited_early"
}

pub(crate) fn suite_eligible(metrics: &Value) -> bool {
    suite_member_valid(metrics)
        && !matches!(
            metrics["reason"].as_str(),
            Some(
                "target_window_not_foreground"
                    | "target_render_adapter_unobserved"
                    | "requested_gpu_adapter_mismatch"
                    | "requested_gpu_adapter_unavailable"
                    | "observed_gpu_type_unavailable"
                    | "observed_gpu_type_does_not_match_request"
            )
        )
}

pub fn publish_suite(
    output: &Path,
    id: uuid::Uuid,
    application_id: Option<&str>,
    members: &[PathBuf],
    cancelled: impl Fn() -> bool,
) -> Result<PathBuf> {
    let dest = output.join(format!("{id}.benchmark-suite.zip"));
    let scratch = output.join(format!(".{}.suite.partial", crate::new_id()?));
    let file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&scratch)?;
    let published = (|| -> Result<()> {
        let mut zip = ZipWriter::new(file);
        let options =
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        zip.start_file("suite.json", options)?;
        let mut header = json!({"schemaVersion":1,"suiteId":id.to_string(),"count":members.len()});
        if let Some(application_id) = application_id {
            header["applicationId"] = json!(application_id);
        }
        serde_json::to_writer(&mut zip, &header)?;
        let mut bytes = 0u64;
        for path in members {
            if cancelled() {
                return err("Benchmark cancelled before submission.");
            }
            let mut measurement = File::open(path)?;
            let size = measurement.metadata()?.len();
            if size > MAX_MEMBER_BYTES || size > MAX_SUITE_BYTES.saturating_sub(bytes) {
                return err("Benchmark exceeds the upload size limit. Individual measurements are saved locally.");
            }
            let name = path
                .file_name()
                .and_then(|name| name.to_str())
                .ok_or("Invalid measurement filename.")?;
            zip.start_file(name, options)?;
            bytes += std::io::copy(&mut measurement, &mut zip)?;
        }
        zip.finish()?.sync_all()?;
        verify(&scratch)?;
        if cancelled() {
            return err("Benchmark cancelled before submission.");
        }
        fs::rename(&scratch, &dest)?;
        Ok(())
    })();
    if published.is_err() {
        let _ = fs::remove_file(&scratch);
    }
    published?;
    Ok(dest)
}

pub(crate) fn measurement_manifest(path: &Path) -> Result<Value> {
    let file = File::open(path)?;
    if file.metadata()?.len() > MAX_MEMBER_BYTES {
        return err("Local measurement exceeds the result-package limit.");
    }
    let mut zip = ZipArchive::new(file)?;
    let manifest = zip.by_name("result.json")?;
    if manifest.size() > 8 * 1024 * 1024 {
        return err("Measurement manifest is too large.");
    }
    Ok(serde_json::from_reader(manifest.take(8 * 1024 * 1024 + 1))?)
}

pub fn assemble_legacy(path: &Path) -> Result<PathBuf> {
    let first = verify(path)?;
    let suite = &first["benchmarkSuite"];
    if suite.is_null() || suite.get("completion").is_some() {
        return err("Choose a measurement from an older benchmark. New benchmarks create their submission automatically at completion.");
    }
    let id = canonical_uuid(&suite["id"])?;
    let count = suite_count(suite)?;
    let application_id = application_id(&first)?;
    let directory = path
        .canonicalize()?
        .parent()
        .ok_or("Missing results directory.")?
        .to_owned();
    let dest = directory.join(format!("{id}.benchmark-suite.zip"));
    if dest.exists() {
        let header = verify(&dest)?;
        if header["suiteId"] != suite["id"]
            || header["count"] != suite["count"]
            || header["applicationId"].as_str() != application_id
        {
            return err("Conflicting benchmark archive.");
        }
        return Ok(dest);
    }
    let mut members = Vec::new();
    for item in fs::read_dir(&directory)? {
        let item = item?;
        if !item.file_type()?.is_file()
            || !item
                .file_name()
                .to_string_lossy()
                .ends_with(".benchmark.zip")
        {
            continue;
        }
        let Ok(result) = measurement_manifest(&item.path()) else {
            continue;
        };
        if result["benchmarkSuite"]["id"] == suite["id"] {
            if result["benchmarkSuite"].get("completion").is_some() {
                return err("This benchmark requires finalization by its runner.");
            }
            members.push(item.path());
        }
    }
    if members.len() != count {
        return err("All original measurements from the same completed benchmark are required.");
    }
    members.sort();
    publish_suite(&directory, id, application_id, &members, || false)
}
