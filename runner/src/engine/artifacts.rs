use crate::{err, preparation::Preparation, Result};
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File},
    io::{ErrorKind, Read},
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
};

pub(crate) const VERSION: u32 = 1;
const MANIFEST: &str = "studio-benchmark-artifacts.json";
const MANIFEST_LIMIT: u64 = 4 * 1024 * 1024;
const PACKAGE_LIMIT: u64 = 128 * 1024;
const REPARSE_POINT: u32 = 0x400;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Inventory {
    schema_version: u32,
    targets: BTreeMap<String, BTreeMap<String, String>>,
}

pub(super) struct ArtifactCheck {
    root: PathBuf,
    inventory: Option<Inventory>,
    verified_targets: BTreeMap<String, String>,
    files: BTreeMap<String, String>,
    directories: BTreeSet<PathBuf>,
}

fn read_package_file(root: &Path, name: &str, limit: u64) -> Result<Option<Vec<u8>>> {
    let file = root.join(name);
    let metadata = match fs::symlink_metadata(&file) {
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        outcome => outcome?,
    };
    if !metadata.is_file() || metadata.file_attributes() & REPARSE_POINT != 0 {
        return err(format!(
            "{name} must be an ordinary file in the client package."
        ));
    }
    let mut bytes = Vec::new();
    File::open(file)?.take(limit + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return err(format!(
            "{name} exceeds the client package file size limit."
        ));
    }
    Ok(Some(bytes))
}

fn requires_inventory(root: &Path) -> Result<bool> {
    let Some(bytes) = read_package_file(root, "package.json", PACKAGE_LIMIT)? else {
        return Ok(false);
    };
    let package: Value =
        serde_json::from_slice(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes))
            .map_err(|error| format!("Invalid client package manifest: {error}"))?;
    Ok(package["benchmarkArtifactsVersion"].as_u64() == Some(u64::from(VERSION)))
}

fn is_checksum(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn valid_member(path: &str) -> bool {
    path.chars().count() <= 4096
        && path.bytes().filter(|&byte| byte == b'/').count() <= 63
        && path.split('/').all(|part| {
            let stem = part.split('.').next().unwrap_or("").trim_end();
            let device = stem.to_ascii_uppercase();
            let numbered_device = device
                .strip_prefix("COM")
                .or_else(|| device.strip_prefix("LPT"))
                .is_some_and(|number| {
                    matches!(
                        number,
                        "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                    )
                });
            !part.is_empty()
                && part.encode_utf16().count() <= 255
                && !part.ends_with([' ', '.'])
                && !part
                    .chars()
                    .any(|ch| ch <= '\u{1f}' || ch == '\u{7f}' || "<>:\"\\|?*".contains(ch))
                && !matches!(
                    device.as_str(),
                    "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
                )
                && !numbered_device
        })
}

fn file_hash(
    root: &Path,
    directories: &mut BTreeSet<PathBuf>,
    member: &str,
    preparation: &mut Preparation,
) -> Result<String> {
    let mut parts = member.split('/');
    let file_name = parts
        .next_back()
        .ok_or("Missing benchmark application filename.")?;
    let mut path = root.to_path_buf();
    for part in parts {
        path.push(part);
        if !directories.contains(&path) {
            let metadata = fs::symlink_metadata(&path)?;
            if !metadata.is_dir() || metadata.file_attributes() & REPARSE_POINT != 0 {
                return err("Application files must be contained in ordinary package directories.");
            }
            directories.insert(path.clone());
        }
    }
    path.push(file_name);
    let metadata = fs::symlink_metadata(&path)?;
    if !metadata.is_file() || metadata.file_attributes() & REPARSE_POINT != 0 {
        return err("Application files must be ordinary files in the client package.");
    }
    preparation.hash(&path)
}

impl ArtifactCheck {
    pub(super) fn open(root: &Path, pinned: bool) -> Result<Self> {
        let inventory = match read_package_file(root, MANIFEST, MANIFEST_LIMIT)? {
            Some(bytes) => {
                let inventory: Inventory = serde_json::from_slice(&bytes)
                    .map_err(|error| format!("Invalid benchmark application manifest: {error}"))?;
                if inventory.schema_version != VERSION {
                    return err("Unsupported benchmark application manifest version.");
                }
                Some(inventory)
            }
            None if pinned && requires_inventory(root)? => {
                return err("The benchmark application manifest is missing. Restore the original sprint package.");
            }
            None => None,
        };
        Ok(Self {
            root: root.canonicalize()?,
            inventory,
            verified_targets: BTreeMap::new(),
            files: BTreeMap::new(),
            directories: BTreeSet::new(),
        })
    }

    pub(super) fn verify(
        &mut self,
        target: &crate::catalog::Target,
        preparation: &mut Preparation,
    ) -> Result<Option<&str>> {
        let Some(inventory) = &self.inventory else {
            return Ok(None);
        };
        let target_id = &target.id;
        if !self.verified_targets.contains_key(target_id) {
            let files = inventory.targets.get(target_id).ok_or_else(|| {
                format!("The benchmark application manifest is missing the target {target_id}.")
            })?;
            let entry = if let Some(class) = &target.main_class {
                format!("{}/{}.class", target.entry, class.replace('.', "/"))
            } else {
                target.entry.clone()
            };
            if !files.contains_key(&entry) {
                return err(format!(
                    "The benchmark application manifest is missing the entry file {entry}."
                ));
            }
            preparation.start("application_files", Some(target_id), Some(files.len()))?;
            let mut names = BTreeSet::new();
            let mut fingerprint = Sha256::new();
            for (member, expected) in files {
                if !valid_member(member)
                    || !is_checksum(expected)
                    || !names.insert(member.to_lowercase())
                {
                    return err(format!(
                        "Invalid benchmark application manifest entry: {member}."
                    ));
                }
                if !self.files.contains_key(member) {
                    let digest = file_hash(&self.root, &mut self.directories, member, preparation)
                        .map_err(|error| {
                            format!(
                                "Could not read the benchmark application file {member}: {error}"
                            )
                        })?;
                    self.files.insert(member.clone(), digest);
                }
                if self.files[member] != *expected {
                    return err(format!(
                        "The benchmark application file has changed: {member}."
                    ));
                }
                fingerprint.update(expected);
                fingerprint.update(b"  ");
                fingerprint.update(member);
                fingerprint.update(b"\n");
                preparation.advance()?;
            }
            self.verified_targets
                .insert(target_id.clone(), format!("{:x}", fingerprint.finalize()));
        }
        Ok(self.verified_targets.get(target_id).map(String::as_str))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::package;
    use serde_json::json;

    #[test]
    fn detects_a_changed_dependency_when_the_entry_is_unchanged() -> Result<()> {
        let scratch = super::super::Scratch::new(crate::new_id()?)?;
        let root = &scratch.dir;
        let entry = "examples/sample-web/index.html";
        let target = serde_json::from_value(json!({
            "schemaVersion": 1, "id": "sample-web", "version": "1.0.0", "name": "Sample Web",
            "kind": "web", "entry": entry, "capabilities": ["timed"]
        }))?;
        let dependencies = [
            "examples/sample-web/entry.mjs",
            "examples/sample-web/lib/helper.js",
            "assets/render-config.json",
        ];
        let mut files = BTreeMap::new();
        let original = b"original artifact";
        for member in [entry].into_iter().chain(dependencies) {
            let path = root.join(member);
            fs::create_dir_all(path.parent().unwrap())?;
            fs::write(path, original)?;
            files.insert(member, package::digest(original));
        }
        fs::write(
            root.join(MANIFEST),
            serde_json::to_vec(
                &json!({"schemaVersion": VERSION, "targets": {"sample-web": files}}),
            )?,
        )?;
        let expected = package::digest(
            files
                .iter()
                .map(|(path, hash)| format!("{hash}  {path}\n"))
                .collect::<String>()
                .as_bytes(),
        );
        assert_eq!(
            ArtifactCheck::open(root, true)?.verify(&target, &mut Preparation::default())?,
            Some(expected.as_str())
        );
        for member in dependencies {
            fs::write(root.join(member), b"modified artifact")?;
            let error = ArtifactCheck::open(root, true)?
                .verify(&target, &mut Preparation::default())
                .unwrap_err();
            assert!(error.to_string().contains(member));
            assert_eq!(fs::read(root.join(entry))?, original);
            fs::write(root.join(member), original)?;
        }
        Ok(())
    }

    #[test]
    fn requires_the_inventory_only_for_a_capable_sprint_package() -> Result<()> {
        let scratch = super::super::Scratch::new(crate::new_id()?)?;
        let root = &scratch.dir;
        assert!(ArtifactCheck::open(root, true).is_ok());
        fs::write(
            root.join("package.json"),
            br#"{"benchmarkPeriodVersion":1}"#,
        )?;
        assert!(ArtifactCheck::open(root, true).is_ok());
        fs::write(
            root.join("package.json"),
            br#"{"benchmarkArtifactsVersion":1}"#,
        )?;
        assert!(ArtifactCheck::open(root, false).is_ok());
        assert!(
            matches!(ArtifactCheck::open(root, true), Err(error) if error.to_string().contains("manifest is missing"))
        );
        Ok(())
    }

    #[test]
    fn only_accepts_ordinary_windows_relative_paths() {
        assert!(valid_member("lib/native/Video Adapter ğ.dll"));
        assert!(!valid_member("examples/../foreign.dll"));
        assert!(!valid_member("/root/foreign.dll"));
        assert!(!valid_member("C:/root/foreign.dll"));
        assert!(!valid_member("examples\\root\\foreign.dll"));
        assert!(!valid_member("examples/aux.dll"));
        assert!(!valid_member("examples/file.dll "));
    }
}
