use crate::bridge::error;
use serde_json::Value;
use std::{
    collections::HashMap,
    fs::{self, File},
    io::Read,
    os::windows::fs::MetadataExt,
    path::Path,
    sync::Mutex,
};

#[derive(Default)]
struct Index {
    screenshots: HashMap<(String, String), String>,
    artwork: HashMap<(String, usize), String>,
}

#[derive(Default)]
pub struct References(Mutex<Index>);

fn references(data: &Value) -> Index {
    let mut result = Index::default();
    for scene in data["scenarios"].as_array().into_iter().flatten() {
        let Some(id) = scene["id"].as_str() else {
            continue;
        };
        if let Some(assets) = scene["previewAssets"].as_array() {
            for (index, asset) in assets.iter().take(32).enumerate() {
                if let Some(path) = asset["path"].as_str().filter(|p| valid_name(p)) {
                    result.artwork.insert((id.into(), index), path.into());
                }
            }
        }
        if let Some(table) = scene["expectedImagesByTarget"].as_object() {
            for (target, file) in table {
                if let Some(path) = file.as_str() {
                    result
                        .screenshots
                        .insert((id.into(), target.clone()), path.into());
                }
            }
        }
        if let Some(file) = scene["expectedImage"].as_str() {
            result
                .screenshots
                .insert((id.into(), String::new()), file.into());
        } else if let Some(version) = scene["version"].as_str() {
            result.screenshots.insert(
                (id.into(), String::new()),
                format!("examples/reference/scenarios/{id}/{version}.png"),
            );
        }
    }
    result
}

impl References {
    pub fn refresh(&self, data: &Value) -> Result<(), String> {
        *self.0.lock().map_err(error)? = references(data);
        Ok(())
    }
    pub fn lookup(&self, id: String, target: String) -> Result<String, String> {
        self.0
            .lock()
            .map_err(error)?
            .screenshots
            .get(&(id, target))
            .cloned()
            .ok_or_else(|| "missing_reference".into())
    }
    pub fn artwork(&self, id: String, index: usize) -> Result<String, String> {
        self.0
            .lock()
            .map_err(error)?
            .artwork
            .get(&(id, index))
            .cloned()
            .ok_or_else(|| "missing_reference".into())
    }
}

fn valid_name(name: &str) -> bool {
    name.starts_with("examples/")
        && name.ends_with(".png")
        && name.len() <= 1024
        && name.split('/').all(|part| {
            !part.is_empty() && !part.ends_with(['.', ' ']) && !part.contains(['\\', ':', '\0'])
        })
}

pub const REFERENCE_LIMIT: u64 = 16 * 1024 * 1024;
pub const ARTWORK_LIMIT: u64 = 2 * 1024 * 1024;

pub fn read_png(root: &Path, name: &str, limit: u64) -> Result<Vec<u8>, String> {
    const REPARSE_POINT: u32 = 0x400;
    if !valid_name(name) {
        return Err("invalid_reference".into());
    }
    let mut path = root.to_owned();
    for part in name.split('/') {
        path.push(part);
        if fs::symlink_metadata(&path)
            .map_err(error)?
            .file_attributes()
            & REPARSE_POINT
            != 0
        {
            return Err("invalid_reference".into());
        }
    }
    let file = File::open(path).map_err(error)?;
    let meta = file.metadata().map_err(error)?;
    if !meta.is_file() || meta.len() > limit {
        return Err("invalid_reference".into());
    }
    let mut bytes = Vec::new();
    file.take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(error)?;
    if bytes.len() as u64 > limit || !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("invalid_reference".into());
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn artwork_is_scoped_to_the_scenario_and_catalog_order() {
        let images = References::default();
        images
            .refresh(&serde_json::json!({"scenarios":[{
                "id":"mix", "expectedImagesByTarget":{"1":"examples/full.png"},
                "previewAssets":[{"path":"../outside.png"},{"path":"examples/bus.png"}]
            }]}))
            .unwrap();
        assert!(images.artwork("mix".into(), 0).is_err());
        assert!(images.artwork("other".into(), 1).is_err());
        assert!(images.artwork("mix".into(), 2).is_err());
        assert_eq!(images.artwork("mix".into(), 1).unwrap(), "examples/bus.png");
        assert_eq!(
            images.lookup("mix".into(), "1".into()).unwrap(),
            "examples/full.png"
        );
        images
            .refresh(&serde_json::json!({"scenarios":[]}))
            .unwrap();
        assert!(images.artwork("mix".into(), 1).is_err());
    }

    #[test]
    fn resolves_only_packaged_images() {
        assert!(valid_name("examples/reference/a/1.0.png"));
        for bad in [
            "examples/../a.png",
            "examples//a.png",
            "examples/C:/a.png",
            "examples/a\\b.png",
            "private/secret.png",
            "examples/a.svg",
            "examples/.. /a.png",
        ] {
            assert!(!valid_name(bad));
        }
        let idx = References::default();
        idx.refresh(&serde_json::json!({"scenarios":[{"id":"demo","version":"1","expectedImagesByTarget":{"one":"examples/demo.png"}}]})).unwrap();
        assert_eq!(
            idx.lookup("demo".into(), "one".into()).unwrap(),
            "examples/demo.png"
        );
        assert!(idx.lookup("demo".into(), "two".into()).is_err());
        assert_eq!(
            idx.lookup("demo".into(), "".into()).unwrap(),
            "examples/reference/scenarios/demo/1.png"
        );
    }
}
