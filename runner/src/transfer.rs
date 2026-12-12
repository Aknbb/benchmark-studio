use crate::{engine, err, Result};
use std::path::Path;

pub fn send(root: &Path, file: &Path) -> Result<()> {
    let status = engine::powershell()
        .arg("-File")
        .arg(root.join("scripts/send-result.ps1"))
        .arg("-Root")
        .arg(root)
        .arg("-File")
        .arg(file)
        .status()?;
    if !status.success() {
        return err("The result is saved locally. Run submit to try again.");
    }
    if let Some(name) = file.file_name().and_then(|name| name.to_str()) {
        if name.ends_with(".benchmark-suite.zip") {
            let receipts = root.join("private/ui-submissions");
            std::fs::create_dir_all(&receipts)?;
            let marker = receipts.join(format!("{name}.sent"));
            if !marker.try_exists()? {
                std::fs::File::create_new(marker)?;
            }
        }
    }
    Ok(())
}
