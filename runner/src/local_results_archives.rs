use crate::{package, Result};
use serde_json::Value;
use std::{
    collections::HashSet,
    fs::{self, Metadata},
    io,
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
    time::SystemTime,
};
use uuid::Uuid;

const REPARSE_POINT: u32 = 0x400;

fn archives(directory: PathBuf, skipped: &mut usize) -> Vec<(bool, Option<SystemTime>, PathBuf)> {
    let mut pending = vec![directory];
    let mut found = Vec::new();
    while let Some(directory) = pending.pop() {
        match fs::symlink_metadata(&directory) {
            Ok(meta) if meta.is_dir() && !reparse(&meta) => {}
            Err(error) if error.kind() != io::ErrorKind::NotFound => {
                *skipped += 1;
                continue;
            }
            _ => continue,
        }
        let Ok(entries) = fs::read_dir(directory) else {
            *skipped += 1;
            continue;
        };
        for entry in entries {
            let Ok(entry) = entry else {
                *skipped += 1;
                continue;
            };
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if reparse(&meta) {
                continue;
            }
            if meta.is_dir() && entry.file_name() != crate::local_management::TRASH {
                pending.push(entry.path());
            } else if meta.is_file() {
                let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
                let suite = name.ends_with(".benchmark-suite.zip");
                if suite || name.ends_with(".benchmark.zip") || name.ends_with(".mapbench.zip") {
                    found.push((suite, meta.modified().ok(), entry.path()));
                }
            }
        }
    }
    // Match local-list: prefer loose files, then the newest copy of each kind.
    found.sort_unstable_by(|a, b| {
        a.0.cmp(&b.0)
            .then_with(|| b.1.cmp(&a.1))
            .then_with(|| a.2.cmp(&b.2))
    });
    found
}

fn reparse(meta: &Metadata) -> bool {
    meta.file_attributes() & REPARSE_POINT != 0
}

pub(crate) struct VerifiedRun {
    pub id: Uuid,
    pub path: PathBuf,
    pub data: Value,
    pub capture: Option<Vec<u8>>,
}

fn read_archive(
    path: &Path,
    suite: bool,
    with_images: bool,
    seen: &HashSet<Uuid>,
) -> Result<Vec<VerifiedRun>> {
    let mut batch = Vec::new();
    let meta = fs::symlink_metadata(path)?;
    if !meta.is_file() || reparse(&meta) {
        return Ok(batch);
    }
    let mut add = |data: Value, capture: Option<Vec<u8>>| -> Result<()> {
        let id = Uuid::parse_str(data["runId"].as_str().ok_or("missing runId")?)?;
        if !seen.contains(&id) {
            batch.push(VerifiedRun {
                id,
                path: path.to_owned(),
                data,
                capture: capture.filter(|_| with_images),
            });
        }
        Ok(())
    };
    if suite {
        // A late validation failure must discard the entire suite, including its run IDs.
        package::local_suite_contents(path, |_, data, _, capture| add(data, capture))?;
    } else {
        let (data, capture) = package::local_result(path, with_images)?;
        add(data, capture)?;
    }
    Ok(batch)
}

pub(crate) fn verified_runs<'a>(
    root: &Path,
    with_images: bool,
    skipped: &'a mut usize,
) -> impl Iterator<Item = VerifiedRun> + 'a {
    let mut seen = HashSet::new();
    archives(root.join("results"), skipped)
        .into_iter()
        .flat_map(
            move |(suite, _, path)| match read_archive(&path, suite, with_images, &seen) {
                Ok(batch) => {
                    seen.extend(batch.iter().map(|run| run.id));
                    batch
                }
                Err(_) => {
                    *skipped += 1;
                    Vec::new()
                }
            },
        )
}
