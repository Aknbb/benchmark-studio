use crate::{err, package, preparation::Preparation, Result};
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Read,
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
};

const MANIFEST_LIMIT: u64 = 64 * 1024;
const REPARSE_POINT: u32 = 0x400;

type Manifests = BTreeMap<String, (Vec<u8>, Vec<PathBuf>)>;

#[derive(Default)]
pub(super) struct DatasetCheck {
    manifests: Option<Manifests>,
    verified: BTreeSet<(PathBuf, String)>,
    files: BTreeMap<PathBuf, String>,
}

fn checksum_valid(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn relative_member(value: &str) -> bool {
    value
        .split('/')
        .all(|part| crate::catalog::identifier(part) && !part.ends_with('.'))
}

fn checksum_manifests(root: &Path, preparation: &mut Preparation) -> Result<Manifests> {
    preparation.start("dataset_inventory", None, None)?;
    let mut directories = vec![root.to_path_buf()];
    let mut manifests = Manifests::new();
    while let Some(path) = directories.pop() {
        for file in fs::read_dir(path)? {
            let file = file?;
            let metadata = fs::symlink_metadata(file.path())?;
            preparation.advance()?;
            if metadata.file_attributes() & REPARSE_POINT != 0 {
                continue;
            }
            if metadata.is_dir() {
                directories.push(file.path());
                continue;
            }
            let name = file.file_name();
            let name = name.to_str().unwrap_or("");
            if metadata.is_file()
                && (1..=MANIFEST_LIMIT).contains(&metadata.len())
                && (name.ends_with(".sha256")
                    || (name.starts_with("SHA256SUMS") && name.ends_with(".txt")))
            {
                let mut bytes = Vec::new();
                fs::File::open(file.path())?
                    .take(MANIFEST_LIMIT + 1)
                    .read_to_end(&mut bytes)?;
                if bytes.len() as u64 <= MANIFEST_LIMIT {
                    manifests
                        .entry(package::digest(&bytes))
                        .or_insert_with(|| (bytes, Vec::new()))
                        .1
                        .push(file.path());
                }
            }
        }
    }
    Ok(manifests)
}

fn asset_path(root: &Path, relative: &str) -> Result<PathBuf> {
    let path = root.join(relative);
    let real = path.canonicalize()?;
    if !real.starts_with(root) || !real.is_file() {
        return err("Benchmark dataset paths must refer to files inside the package.");
    }
    Ok(real)
}

impl DatasetCheck {
    pub(super) fn verify(
        &mut self,
        root: &Path,
        binding: &[u8],
        preparation: &mut Preparation,
    ) -> Result<()> {
        let binding = binding.strip_prefix(b"\xef\xbb\xbf").unwrap_or(binding);
        let Ok(binding) = serde_json::from_slice::<Value>(binding) else {
            return Ok(());
        };
        let definition = binding["catalogDefinition"]
            .as_str()
            .or_else(|| binding["pilotDefinition"].as_str());
        if !definition.is_some_and(|path| path.starts_with("examples/"))
            && binding.get("datasetRoot").is_none()
        {
            return Ok(());
        }
        let definition = definition
            .filter(|path| path.starts_with("examples/") && relative_member(path))
            .ok_or("The benchmark dataset definition path is invalid.")?;
        let expected = binding["datasetSha256"]
            .as_str()
            .filter(|value| checksum_valid(value))
            .ok_or("The benchmark dataset checksum in the scenario binding is invalid.")?;
        let root = root.canonicalize()?;
        if self.manifests.is_none() {
            self.manifests = Some(checksum_manifests(&root.join("examples"), preparation)?);
        }
        let (bytes, locations) = self
            .manifests
            .as_ref()
            .and_then(|manifests| manifests.get(expected))
            .ok_or("The benchmark dataset checksum manifest is missing or has changed.")?;
        let mut members = BTreeMap::new();
        for line in std::str::from_utf8(bytes)?.lines() {
            let (checksum, member) = line
                .split_once("  ")
                .filter(|(checksum, member)| checksum_valid(checksum) && relative_member(member))
                .ok_or("The benchmark dataset checksum manifest is invalid.")?;
            if members.insert(member, checksum).is_some() {
                return err("The benchmark dataset checksum manifest contains a duplicate file.");
            }
        }
        let declared_root = binding
            .get("datasetRoot")
            .map(|value| {
                value
                    .as_str()
                    .map(|path| path.trim_end_matches('/'))
                    .filter(|path| {
                        (*path == "examples" || path.starts_with("examples/"))
                            && relative_member(path)
                    })
                    .ok_or("The benchmark dataset root is invalid.")
            })
            .transpose()?;
        let candidates: BTreeSet<_> = members
            .keys()
            .filter_map(|member| definition.strip_suffix(*member)?.strip_suffix('/'))
            .filter(|directory| {
                (*directory == "examples" || directory.starts_with("examples/"))
                    && declared_root.is_none_or(|declared| declared == *directory)
                    && locations
                        .iter()
                        .any(|path| path.starts_with(root.join(directory)))
            })
            .collect();
        if candidates.len() != 1 {
            return err("The benchmark dataset manifest must identify one root for the scenario definition.");
        }
        let directory = root.join(candidates.first().unwrap()).canonicalize()?;
        if !directory.starts_with(&root) {
            return err("Benchmark dataset paths must refer to files inside the package.");
        }
        let key = (directory.clone(), expected.to_owned());
        if self.verified.contains(&key) {
            return Ok(());
        }
        preparation.start("dataset_files", None, Some(members.len()))?;
        for (member, checksum) in members {
            let path = asset_path(&directory, member).map_err(|error| {
                format!("Could not read the benchmark dataset file {member}. {error}")
            })?;
            if !self.files.contains_key(&path) {
                self.files.insert(path.clone(), preparation.hash(&path)?);
            }
            if self.files[&path] != checksum {
                return err(format!("The benchmark dataset file has changed: {member}."));
            }
            preparation.advance()?;
        }
        self.verified.insert(key);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn checks_nested_manifests_and_detects_geometry_changes_with_the_same_binding() -> Result<()> {
        let scratch = super::super::Scratch::new(crate::new_id()?)?;
        let root = &scratch.dir;
        let dir = root.join("examples/sample/inputs/benchmark");
        fs::create_dir_all(dir.join("sample-data"))?;
        fs::write(dir.join("sample-data/definition.json"), b"{}")?;
        let geometry = dir.join("sample-data/items.json");
        fs::write(&geometry, b"first geometry")?;
        let checksums = format!(
            "{}  sample-data/definition.json\n{}  sample-data/items.json\n",
            package::digest(b"{}"),
            package::file_digest(&geometry)?
        );
        fs::write(dir.join("sample-data/special.sha256"), &checksums)?;
        let binding = serde_json::to_vec(&json!({
            "catalogDefinition": "examples/sample/inputs/benchmark/sample-data/definition.json",
            "datasetSha256": package::digest(checksums.as_bytes()),
        }))?;
        DatasetCheck::default().verify(root, &binding, &mut Preparation::default())?;
        fs::write(&geometry, b"other geometry")?;
        let failure = DatasetCheck::default()
            .verify(root, &binding, &mut Preparation::default())
            .unwrap_err();
        assert!(failure.to_string().contains("sample-data/items.json"));
        Ok(())
    }
}
