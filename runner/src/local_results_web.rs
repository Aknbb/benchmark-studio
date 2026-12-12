use crate::{err, local_results, local_results_snapshot, new_id, Result};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    env, fs,
    os::windows::{ffi::OsStrExt, fs::MetadataExt},
    path::{Path, PathBuf},
    ptr::null,
};

#[link(name = "shell32")]
extern "system" {
    fn ShellExecuteW(
        owner: isize,
        operation: *const u16,
        file: *const u16,
        parameters: *const u16,
        directory: *const u16,
        show: i32,
    ) -> isize;
}

// Only directories created exclusively by this invocation are removed on error.
struct Staging(PathBuf);

impl Staging {
    fn create(parent: &Path) -> Result<Self> {
        let path = parent.join(format!("building-{}", new_id()?));
        fs::create_dir(&path)?;
        Ok(Self(path))
    }
}

impl Drop for Staging {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn export(root: &Path, output: &Path, language: &str) -> Result<()> {
    let output = std::path::absolute(output)?;
    if output.exists() {
        return err("Choose a new output directory for the local results report.");
    }
    let parent = output.parent().ok_or("Missing output directory parent.")?;
    fs::create_dir_all(parent)?;
    let staging = Staging::create(parent)?;
    local_results_snapshot::write(root, &staging.0, language)?;
    fs::rename(&staging.0, &output)?;
    println!("{}", output.join("index.html").display());
    Ok(())
}

fn report_cache(root: &Path) -> Result<PathBuf> {
    let package = fs::canonicalize(root)?;
    let key = Sha256::digest(package.as_os_str().as_encoded_bytes());
    let base = env::temp_dir().join("BenchmarkStudio-WebResults");
    let cache = base.join(format!("{key:x}"));
    ensure_cache_directory(&base)?;
    ensure_cache_directory(&cache)?;
    Ok(cache)
}

fn ensure_cache_directory(path: &Path) -> Result<()> {
    match fs::create_dir(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            let metadata = fs::symlink_metadata(path)?;
            if metadata.is_dir() && metadata.file_attributes() & 0x400 == 0 {
                Ok(())
            } else {
                err(format!(
                    "Expected a regular report cache directory at {}.",
                    path.display()
                ))
            }
        }
        Err(error) => Err(error.into()),
    }
}

fn publish(root: &Path, language: &str) -> Result<PathBuf> {
    let cache = report_cache(root)?;
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(cache.join("publish.lock"))?;
    lock.lock()?;
    let staging = Staging::create(&cache)?;
    local_results_snapshot::write(root, &staging.0, language)?;

    let captures = cache.join("captures");
    ensure_cache_directory(&captures)?;
    let mut current = HashSet::new();
    for entry in fs::read_dir(staging.0.join("captures"))? {
        let entry = entry?;
        let name = entry.file_name();
        fs::rename(entry.path(), captures.join(&name))?;
        current.insert(name);
    }
    // Publish the document only when every image it references is ready. A stable
    // URL also lets an existing tab reload the report after a new benchmark.
    let icon = local_results_snapshot::ICON_NAME;
    fs::rename(staging.0.join(icon), cache.join(icon))?;
    let page = cache.join("index.html");
    fs::rename(staging.0.join("index.html"), &page)?;
    for entry in fs::read_dir(&captures)?.flatten() {
        let path = entry.path();
        if path.extension().is_some_and(|ext| ext == "png")
            && path
                .file_stem()
                .and_then(|name| name.to_str())
                .is_some_and(|name| uuid::Uuid::parse_str(name).is_ok())
            && !current.contains(&entry.file_name())
        {
            let _ = fs::remove_file(path);
        }
    }
    Ok(page)
}

pub fn show(root: &Path, language: Option<&str>, output: Option<&Path>) -> Result<()> {
    let language = match language {
        Some("tr") => "tr",
        None if fs::read_to_string(root.join("private/ui-language.txt"))
            .is_ok_and(|value| value.trim() == "tr") =>
        {
            "tr"
        }
        _ => "en",
    };
    if let Some(output) = output {
        return export(root, output, language);
    }
    let page = publish(root, language)?;
    let filename: Vec<_> = page.as_os_str().encode_wide().chain(Some(0)).collect();
    let operation: Vec<_> = "open".encode_utf16().chain(Some(0)).collect();
    let result =
        unsafe { ShellExecuteW(0, operation.as_ptr(), filename.as_ptr(), null(), null(), 1) };
    match result {
        33.. => Ok(()),
        // A bare Windows installation may have no HTML file association.
        31 => local_results::show(root, Some(language)),
        _ => err(format!(
            "Windows could not open {} (ShellExecute {result}).",
            page.display()
        )),
    }
}
