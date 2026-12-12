use crate::{err, Result};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    io::{Read, Take},
    path::{Component, Path, PathBuf},
};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Target {
    pub schema_version: u32,
    pub id: String,
    pub version: String,
    pub name: String,
    pub kind: String,
    pub entry: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub main_class: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window_title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub readiness: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ready_timeout_ms: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scoped_java_gpu_preference: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub framebuffer_capture: Option<FramebufferCapture>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draw_report_source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frame_report_source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hud_ocr: Option<HudOcr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub java_renderer: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native_renderer: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub arguments: Vec<String>,
    pub capabilities: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FramebufferCapture {
    java_property: String,
    file_prefix: String,
    source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HudOcr {
    label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    fraction_digits: Option<u8>,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl HudOcr {
    fn check(&self) -> Result<()> {
        if !valid_text(&self.label, 64, false)
            || self.fraction_digits.is_some_and(|places| places > 2)
            || self.x < 0.0
            || self.y < 0.0
            || self.width <= 0.0
            || self.height <= 0.0
            || self.x + self.width > 1.0
            || self.y + self.height > 1.0
        {
            return err("hudOcr requires a printable label, a rectangle within the target client, and optionally fractionDigits 0..2");
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Scenario {
    pub schema_version: u32,
    pub id: String,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "optional_string"
    )]
    pub application_id: Option<String>,
    pub version: String,
    pub name: String,
    pub workload: String,
    pub data_version: String,
    pub warmup_ms: u64,
    pub duration_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub capture_ms: Option<u64>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "scenario_viewport"
    )]
    viewport: Option<ScenarioViewport>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    quick_timing_by_target: Option<BTreeMap<String, QuickTiming>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    details: BTreeMap<String, String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "optional_string"
    )]
    expected_image: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    expected_images_by_target: Option<BTreeMap<String, String>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "optional_string"
    )]
    reference_target_id: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    preview_assets: Vec<PreviewAsset>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    translations: Option<ScenarioTranslations>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    target_files: Option<BTreeMap<String, String>>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ScenarioViewport {
    width: u32,
    height: u32,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QuickTiming {
    pub warmup_ms: u64,
    pub duration_ms: u64,
    pub capture_ms: u64,
}

impl Default for QuickTiming {
    fn default() -> Self {
        Self {
            warmup_ms: 3000,
            duration_ms: 4000,
            capture_ms: 3000,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ScenarioTranslations {
    tr: ScenarioText,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ScenarioText {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    details: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PreviewAsset {
    path: String,
    label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    detail_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    translations: Option<PreviewTranslations>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct PreviewTranslations {
    tr: PreviewText,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PreviewText {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    detail_key: Option<String>,
}

const SCENARIO_FILE_LIMIT: u64 = 2 * 1024 * 1024;
const EXPECTED_IMAGE_LIMIT: u64 = 8 * 1024 * 1024;
const PREVIEW_ASSET_LIMIT: u64 = 2 * 1024 * 1024;

#[derive(Deserialize)]
struct OfficialScenario {
    id: String,
}

#[derive(Serialize)]
pub struct Catalog {
    pub targets: Vec<Target>,
    pub scenarios: Vec<Scenario>,
}

pub fn require_all_scenarios(root: &Path) -> Result<bool> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct Policy {
        require_all_scenarios: bool,
    }
    let path = root.join("scenario-policy.json");
    let text = match fs::read_to_string(&path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return err(format!("{}: {e}", path.display())),
    };
    // Serde also accepts positional structs such as [false]. Require the named setting.
    let json = text.trim_start_matches('\u{feff}');
    if !json.trim_start().starts_with('{') {
        return err(format!("{}: expected a JSON object", path.display()));
    }
    let policy: Policy =
        serde_json::from_str(json).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(policy.require_all_scenarios)
}

#[derive(Deserialize, Serialize, Debug, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum ScenarioSet {
    Normal,
    Stress,
    Application,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ScenarioSets {
    normal: Vec<String>,
    stress: Vec<String>,
}

pub(crate) fn identifier(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        && !s.starts_with('.')
}

fn optional_string<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> std::result::Result<Option<String>, D::Error> {
    String::deserialize(deserializer).map(Some)
}

fn scenario_viewport<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> std::result::Result<Option<ScenarioViewport>, D::Error> {
    let viewport = ScenarioViewport::deserialize(deserializer)?;
    if ![viewport.width, viewport.height]
        .iter()
        .all(|dimension| (1..=8192).contains(dimension))
    {
        return Err(serde::de::Error::custom(
            "viewport width and height must be integers from 1 through 8192",
        ));
    }
    Ok(Some(viewport))
}

pub fn json_file<T: serde::de::DeserializeOwned>(path: &Path) -> Result<T> {
    let raw = fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(serde_json::from_str(raw.trim_start_matches('\u{feff}'))
        .map_err(|e| format!("{}: {e}", path.display()))?)
}

fn path_under(root: &Path, path: &Path) -> Result<PathBuf> {
    if path
        .components()
        .any(|c| !matches!(c, Component::Normal(_)))
    {
        return err("entry must be a package-relative path");
    }
    let resolved = root.join(path).canonicalize()?;
    let examples = root.join("examples").canonicalize()?;
    if !examples.starts_with(root.canonicalize()?) || !resolved.starts_with(examples) {
        return err("entry outside examples");
    }
    Ok(resolved)
}

fn asset(root: &Path, path: &str, extension: &str, limit: u64) -> Result<Take<fs::File>> {
    if !path.starts_with("examples/")
        || !path.ends_with(extension)
        || path.split('/').any(|part| !identifier(part))
    {
        return err(format!(
            "expected a package-relative {extension} path under examples/"
        ));
    }
    let file = fs::File::open(path_under(root, Path::new(path))?)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() || metadata.len() == 0 || metadata.len() > limit {
        return err(format!("asset {path} exceeds the size limit or is empty"));
    }
    Ok(file.take(limit + 1))
}

fn valid_text(text: &str, limit: usize, multiline: bool) -> bool {
    !text.trim().is_empty()
        && text.chars().count() <= limit
        && text
            .chars()
            .all(|c| !c.is_control() || (multiline && matches!(c, '\n' | '\r' | '\t')))
}

fn check_scenario_text(
    name: Option<&str>,
    description: Option<&str>,
    details: &BTreeMap<String, String>,
) -> Result<()> {
    if name.is_some_and(|s| !valid_text(s, 160, false))
        || description.is_some_and(|s| !valid_text(s, 3000, true))
        || details.len() > 64
        || details
            .iter()
            .any(|(key, value)| !valid_text(key, 120, false) || !valid_text(value, 2000, true))
    {
        return err("invalid scenario name, description or details");
    }
    Ok(())
}

fn common(v: u32, id: &str, version: &str, name: &str) -> Result<()> {
    if v != 1 || !identifier(id) || !identifier(version) || name.trim().is_empty() {
        return err("invalid schemaVersion/id/version/name");
    }
    Ok(())
}

impl Target {
    pub fn window_ready(&self) -> bool {
        self.kind == "native" || self.readiness.as_deref() == Some("window")
    }

    pub fn entry_file(&self, root: &Path) -> Result<PathBuf> {
        let entry = path_under(root, Path::new(&self.entry))?;
        match &self.main_class {
            Some(class) => path_under(
                root,
                &Path::new(&self.entry).join(format!("{}.class", class.replace('.', "/"))),
            ),
            None => Ok(entry),
        }
    }

    fn check(&self, root: &Path) -> Result<()> {
        common(self.schema_version, &self.id, &self.version, &self.name)?;
        if self
            .ready_timeout_ms
            .is_some_and(|ms| !(1000..=600000).contains(&ms))
        {
            return err("readyTimeoutMs must be between 1000 and 600000");
        }
        if self.scoped_java_gpu_preference.is_some() && self.kind != "java" {
            return err("scopedJavaGpuPreference requires a Java target");
        }
        if self.framebuffer_capture.as_ref().is_some_and(|capture| {
            self.kind != "java"
                || !identifier(&capture.java_property)
                || !identifier(&capture.file_prefix)
                || !valid_text(&capture.source, 64, false)
        }) {
            return err(
                "framebufferCapture requires a Java target, valid identifiers and a capture source",
            );
        }
        if let Some(source) = &self.frame_report_source {
            if !identifier(source) || !source.as_bytes()[0].is_ascii_alphanumeric() {
                return err("frameReportSource must be a stable measurement source identifier");
            }
            if self.window_ready()
                && self.kind != "web"
                && !self.arguments.iter().any(|a| a == "{sessionUrl}")
            {
                return err("window-ready custom FPS targets require a {sessionUrl} argument");
            }
        }
        if let Some(hud) = &self.hud_ocr {
            hud.check()?;
        }
        if self.java_renderer.as_deref().is_some_and(|renderer| {
            !matches!(renderer, "java2d" | "sdl_opengl" | "jogl_opengl")
                || self.kind != "java"
                || self.window_ready()
        }) {
            return err(
                "javaRenderer requires a protocol-ready Java target using java2d, sdl_opengl or jogl_opengl",
            );
        }
        if self
            .native_renderer
            .as_deref()
            .is_some_and(|renderer| self.kind != "native" || renderer != "d3d11")
        {
            return err("nativeRenderer requires a native target using d3d11");
        }
        if let Some(source) = self.draw_report_source.as_deref() {
            if self.window_ready()
                || !matches!(
                    (self.kind.as_str(), source),
                    ("web", "canvas2d_draw_complete") | ("java", "swing_paint_complete")
                )
            {
                return err("drawReportSource requires a matching protocol-ready renderer");
            }
        }
        let entry = path_under(root, Path::new(&self.entry))?;
        if self.entry.contains('\\') || self.entry.split('/').any(|part| !identifier(part)) {
            return err("entry requires slash-separated identifiers");
        }
        if self.window_title.as_ref().is_some_and(|title| {
            title.trim().is_empty()
                || title.chars().count() > 160
                || title.chars().any(char::is_control)
        }) {
            return err("windowTitle must contain 1 to 160 printable characters");
        }
        if self
            .readiness
            .as_deref()
            .is_some_and(|v| !matches!(v, "window" | "protocol"))
            || (self.kind == "native" && self.readiness.as_deref() == Some("protocol"))
            || self.arguments.len() > 128
            || self
                .arguments
                .iter()
                .any(|arg| arg.len() > 4096 || arg.chars().any(char::is_control))
            || (!self.arguments.is_empty() && (!self.window_ready() || self.kind == "web"))
        {
            return err("invalid target readiness or application arguments");
        }
        if self.window_ready() && self.capabilities.iter().any(|cap| cap != "timed") {
            return err("window readiness requires the timed capability");
        }
        match self.kind.as_str() {
            "native"
                if entry.is_file()
                    && self.entry.to_ascii_lowercase().ends_with(".exe")
                    && self.main_class.is_none()
                    && self.window_title.is_some() => {}
            "web"
                if entry.is_file()
                    && self.entry.ends_with(".html")
                    && self.main_class.is_none() => {}
            "java"
                if entry.is_dir()
                    && self.main_class.as_ref().is_some_and(|s| {
                        s.split('.')
                            .all(|part| identifier(part) && !part.contains('-'))
                            && entry
                                .join(format!("{}.class", s.replace('.', "/")))
                                .is_file()
                    }) => {}
            _ => return err("invalid kind/entry/mainClass or missing compiled target"),
        }
        if self.capabilities.is_empty() || self.capabilities.iter().any(|s| !supported_workload(s))
        {
            return err("invalid capabilities");
        }
        Ok(())
    }
}

impl Scenario {
    pub fn supports(&self, target: &Target) -> bool {
        target.capabilities.contains(&self.workload)
            && self
                .target_files
                .as_ref()
                .is_none_or(|files| files.contains_key(&target.id))
    }

    pub fn quick_timing(&self, target_id: &str) -> QuickTiming {
        self.quick_timing_by_target
            .as_ref()
            .and_then(|timings| timings.get(target_id))
            .copied()
            .unwrap_or_default()
    }

    pub fn viewport(&self) -> Option<(u32, u32)> {
        self.viewport.map(|size| (size.width, size.height))
    }

    pub fn target_file(&self, root: &Path, target: &Target) -> Result<Option<(String, Vec<u8>)>> {
        self.target_files
            .as_ref()
            .and_then(|files| files.get(&target.id))
            .map(|path| Ok((format!("/{path}"), read_scenario_file(root, path)?)))
            .transpose()
    }

    fn check(&self, root: &Path) -> Result<()> {
        common(self.schema_version, &self.id, &self.version, &self.name)?;
        if !supported_workload(&self.workload) || !identifier(&self.data_version) {
            return err("invalid workload/dataVersion");
        }
        if let Some(id) = &self.application_id {
            if !identifier(id)
                || !self
                    .target_files
                    .as_ref()
                    .is_some_and(|files| files.len() == 1 && files.contains_key(id))
            {
                return err(
                    "applicationId requires exactly one targetFiles binding for the same target",
                );
            }
        }
        check_scenario_text(Some(&self.name), self.description.as_deref(), &self.details)?;
        if let Some(labels) = &self.translations {
            check_scenario_text(
                labels.tr.name.as_deref(),
                labels.tr.description.as_deref(),
                &labels.tr.details,
            )?;
        }
        self.check_references(root)?;
        if self.preview_assets.len() > 32 {
            return err("previewAssets supports up to 32 previews");
        }
        for preview in &self.preview_assets {
            preview.check(root)?;
        }
        if let Some(files) = &self.target_files {
            if files.is_empty() || files.len() > 64 {
                return err("targetFiles must supply 1 to 64 target bindings");
            }
            for (id, path) in files {
                if !identifier(id) {
                    return err("invalid targetFiles target identifier");
                }
                read_scenario_file(root, path)?;
            }
        }
        if let Some(timings) = &self.quick_timing_by_target {
            if timings.is_empty() || timings.len() > 64 {
                return err("quickTimingByTarget must supply 1 to 64 target timings");
            }
            for (id, quick) in timings {
                if !identifier(id) {
                    return err("invalid quickTimingByTarget target identifier");
                }
                timing(quick.warmup_ms, quick.duration_ms, quick.capture_ms)
                    .map_err(|e| format!("quickTimingByTarget.{id}: {e}"))?;
            }
        }
        timing(
            self.warmup_ms,
            self.duration_ms,
            self.capture_ms.unwrap_or(self.duration_ms / 2),
        )
    }

    fn check_references(&self, root: &Path) -> Result<()> {
        let check = |path: &str| {
            check_scenario_screenshot(root, path).map_err(|error| {
                format!(
                    "Scenario {} {} requires a valid reference screenshot at {path}: {error}",
                    self.id, self.version
                )
            })
        };
        let conventional = format!(
            "examples/reference/scenarios/{}/{}.png",
            self.id, self.version
        );
        let images = self.expected_images_by_target.as_ref();
        if self
            .reference_target_id
            .as_ref()
            .is_some_and(|id| !images.is_some_and(|paths| paths.contains_key(id)))
        {
            return err("referenceTargetId must name a target in expectedImagesByTarget");
        }
        if let Some(paths) = images {
            if paths.is_empty() || paths.len() > 64 {
                return err("expectedImagesByTarget must supply 1 to 64 references");
            }
            for (id, path) in paths {
                if !identifier(id)
                    || self
                        .application_id
                        .as_ref()
                        .is_some_and(|owner| owner != id)
                    || self
                        .target_files
                        .as_ref()
                        .is_some_and(|files| !files.contains_key(id))
                {
                    return err(format!("Invalid expectedImagesByTarget target '{id}'"));
                }
                check(path)?;
            }
        }
        if let Some(path) = &self.expected_image {
            check(path)?;
        } else if images.is_none() || root.join(&conventional).try_exists()? {
            check(&conventional)?;
        }
        Ok(())
    }
}

impl PreviewAsset {
    fn check(&self, root: &Path) -> Result<()> {
        check_preview_text(
            Some(&self.label),
            self.description.as_deref(),
            self.detail_key.as_deref(),
        )?;
        if let Some(labels) = &self.translations {
            check_preview_text(
                labels.tr.label.as_deref(),
                labels.tr.description.as_deref(),
                labels.tr.detail_key.as_deref(),
            )?;
        }
        if self.path.len() > 240 || self.path.split('/').any(|part| part.ends_with('.')) {
            return err("invalid previewAssets path");
        }
        check_png(root, &self.path, PREVIEW_ASSET_LIMIT, 2048, 2048 * 2048)
    }
}

fn check_preview_text(
    label: Option<&str>,
    description: Option<&str>,
    detail_key: Option<&str>,
) -> Result<()> {
    if label.is_some_and(|text| !valid_text(text, 120, false))
        || description.is_some_and(|text| !valid_text(text, 500, true))
        || detail_key.is_some_and(|text| !valid_text(text, 120, false))
    {
        return err("invalid previewAssets label, description or detailKey");
    }
    Ok(())
}

fn check_png(root: &Path, path: &str, limit: u64, dimension: u32, pixels: u64) -> Result<()> {
    let mut png = asset(root, path, ".png", limit)?;
    let mut header = [0; 24];
    png.read_exact(&mut header)?;
    let width = u32::from_be_bytes(header[16..20].try_into().unwrap());
    let height = u32::from_be_bytes(header[20..24].try_into().unwrap());
    if !header.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR")
        || !(1..=dimension).contains(&width)
        || !(1..=dimension).contains(&height)
        || u64::from(width) * u64::from(height) > pixels
    {
        return err(format!("invalid PNG dimensions or signature: {path}"));
    }
    Ok(())
}

fn check_scenario_screenshot(root: &Path, path: &str) -> Result<()> {
    use std::os::windows::fs::MetadataExt;

    let mut file = asset(root, path, ".png", EXPECTED_IMAGE_LIMIT)?;
    let mut local = root.to_path_buf();
    for component in path.split('/') {
        local.push(component);
        if fs::symlink_metadata(&local)?.file_attributes() & 0x400 != 0 {
            return err("reference screenshots must use ordinary package files");
        }
    }
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    let size = crate::package::png_size(&bytes).filter(|&(width, height)| {
        (1..=8192).contains(&width) && (1..=8192).contains(&height) && width * height <= 16_777_216
    });
    if bytes.len() > EXPECTED_IMAGE_LIMIT as usize || size.is_none() || !valid_png_chunks(&bytes) {
        return err("invalid PNG structure, size or checksum");
    }
    if !crate::local_results::can_decode_png(&bytes)? {
        return err("the PNG image data cannot be decoded");
    }
    Ok(())
}

fn valid_png_chunks(bytes: &[u8]) -> bool {
    if bytes.get(8..12) != Some(&13u32.to_be_bytes()) {
        return false;
    }
    let mut chunks = &bytes[8..];
    let mut compressed_bytes = 0usize;
    let mut zlib_header = [0; 2];
    while chunks.len() >= 12 {
        let length = u32::from_be_bytes(chunks[..4].try_into().unwrap()) as usize;
        if length > chunks.len() - 12 {
            return false;
        }
        let content = &chunks[4..length + 8];
        let checksum = u32::from_be_bytes(chunks[length + 8..length + 12].try_into().unwrap());
        if crc32fast::hash(content) != checksum {
            return false;
        }
        chunks = &chunks[length + 12..];
        match &content[..4] {
            b"IDAT" => {
                let offset = compressed_bytes.min(2);
                let count = length.min(2 - offset);
                zlib_header[offset..offset + count].copy_from_slice(&content[4..4 + count]);
                compressed_bytes += length;
            }
            b"IEND" => {
                let [method, flags] = zlib_header;
                return length == 0
                    && chunks.is_empty()
                    && compressed_bytes >= 6
                    && method & 0x0f == 8
                    && method >> 4 <= 7
                    && flags & 0x20 == 0
                    && u16::from_be_bytes(zlib_header).is_multiple_of(31);
            }
            _ => (),
        }
    }
    false
}

#[cfg(test)]
mod screenshot_tests {
    use super::*;
    use serde_json::json;

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR\0\0\0\x01\0\0\0\x01\x08\x02\0\0\0\x90\x77\x53\xde\0\0\0\x0cIDAT\x78\x9c\x63\x90\xeb\xb1\x01\0\x01\xb2\0\xe7\x98\x5e\x1b\x9d\0\0\0\0IEND\xae\x42\x60\x82";

    #[test]
    fn scenario_viewport_requires_integer_physical_dimensions() -> Result<()> {
        let mut manifest = json!({"schemaVersion": 1,"id":"demo","version":"1.0","name":"Demo",
            "workload":"timed","dataVersion":"1","warmupMs":0,"durationMs":1000});
        let legacy = serde_json::from_value::<Scenario>(manifest.clone())?;
        assert_eq!(legacy.viewport(), None);
        assert!(serde_json::to_value(legacy)?.get("viewport").is_none());
        for (width, height) in [(1920, 1080), (1, 8192)] {
            manifest["viewport"] = json!({"width":width,"height":height});
            let scenario = serde_json::from_value::<Scenario>(manifest.clone())?;
            assert_eq!(scenario.viewport(), Some((width, height)));
            assert_eq!(
                serde_json::to_value(scenario)?["viewport"],
                manifest["viewport"]
            );
        }
        for invalid in [
            json!(null),
            json!({"width":1920}),
            json!({"width":1920,"height":1080,"unit":"physical_px"}),
            json!({"width":1920.0,"height":1080}),
            json!({"width":true,"height":1080}),
            json!({"width":-1,"height":1080}),
            json!({"width":0,"height":1080}),
            json!({"width":1920,"height":8193}),
        ] {
            manifest["viewport"] = invalid;
            assert!(
                serde_json::from_value::<Scenario>(manifest.clone()).is_err(),
                "{manifest}"
            );
        }
        Ok(())
    }

    #[test]
    fn scenario_screenshot_requires_decodable_png_and_respects_explicit_paths() -> Result<()> {
        let root = std::env::temp_dir().join(format!("studio-screenshot-{}", crate::new_id()?));
        let definition = json!({"schemaVersion": 1,"id":"demo","version":"1.0","name":"Demo",
            "workload":"timed","dataVersion":"1","warmupMs":0,"durationMs":1000});
        let scenario: Scenario = serde_json::from_value(definition.clone())?;
        let fallback = root.join("examples/reference/scenarios/demo/1.0.png");
        fs::create_dir_all(fallback.parent().unwrap())?;
        let result = (|| -> Result<()> {
            assert!(scenario
                .check(&root)
                .unwrap_err()
                .to_string()
                .contains("demo/1.0.png"));
            fs::write(&fallback, &PNG[..33])?;
            assert!(scenario.check(&root).is_err());
            let mut corrupt = PNG.to_vec();
            corrupt[41] = 0;
            let checksum = crc32fast::hash(&corrupt[37..53]).to_be_bytes();
            corrupt[53..57].copy_from_slice(&checksum);
            fs::write(&fallback, corrupt)?;
            assert!(scenario.check(&root).is_err());
            fs::write(&fallback, PNG)?;
            scenario.check(&root)?;
            let mut explicit = definition;
            explicit["expectedImage"] = json!("examples/alternate.png");
            let explicit: Scenario = serde_json::from_value(explicit)?;
            assert!(explicit
                .check(&root)
                .unwrap_err()
                .to_string()
                .contains("examples/alternate.png"));
            fs::write(root.join("examples/alternate.png"), PNG)?;
            explicit.check(&root)
        })();
        fs::remove_dir_all(&root)?;
        result
    }
}

fn read_scenario_file(root: &Path, path: &str) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    asset(root, path, ".json", SCENARIO_FILE_LIMIT)?.read_to_end(&mut bytes)?;
    if bytes.len() > SCENARIO_FILE_LIMIT as usize {
        return err("a scenario file exceeds the 2 MiB size limit");
    }
    if !serde_json::from_slice::<serde_json::Value>(
        bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes),
    )?
    .is_object()
    {
        return err("target scenario file must contain a JSON object");
    }
    Ok(bytes)
}

fn supported_workload(workload: &str) -> bool {
    matches!(workload, "icons" | "panzoom" | "timed")
}

pub fn timing(warm: u64, duration: u64, capture: u64) -> Result<()> {
    if warm > 120000 || !(1000..=600000).contains(&duration) || capture >= duration {
        return err("warmup-ms 0..120000, duration-ms 1000..600000, capture-ms < duration-ms");
    }
    Ok(())
}

fn read_collection<T: serde::de::DeserializeOwned>(
    root: &Path,
    kind: &str,
    preparation: &mut crate::preparation::Preparation,
    check: impl Fn(&T) -> Result<String>,
) -> Result<Vec<T>> {
    preparation.start("catalog", Some(kind), None)?;
    let entries = match fs::read_dir(root.join("schemas/catalog").join(kind)) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error.into()),
    };
    let mut paths = Vec::new();
    for entry in entries {
        preparation.check()?;
        let path = entry?.path();
        if path.extension().is_some_and(|ext| ext == "json") {
            paths.push(path);
            preparation.advance()?;
        }
    }
    paths.sort();
    preparation.start("catalog", Some(kind), Some(paths.len()))?;
    let mut ids = HashSet::new();
    let mut out = Vec::new();
    for path in paths {
        let item = json_file(&path)?;
        let id = check(&item).map_err(|e| format!("{}: {e}", path.display()))?;
        if !ids.insert(id.clone()) {
            return err(format!("{}: duplicate id {id}", path.display()));
        }
        out.push(item);
        preparation.advance()?;
    }
    Ok(out)
}

impl Catalog {
    pub fn load(root: &Path) -> Result<Self> {
        Self::load_preparing(root, &mut crate::preparation::Preparation::default())
    }

    pub(crate) fn load_preparing(
        root: &Path,
        preparation: &mut crate::preparation::Preparation,
    ) -> Result<Self> {
        let targets = read_collection(root, "targets", preparation, |t: &Target| {
            t.check(root)?;
            Ok(t.id.clone())
        })?;
        let scenarios = read_collection(root, "scenarios", preparation, |s: &Scenario| {
            s.check(root)?;
            Self::check_application_target(&targets, s)?;
            Ok(s.id.clone())
        })?;
        let mut catalog = Self { targets, scenarios };
        let index = root.join("profiles/scenario-order.json");
        let official: Vec<OfficialScenario> = if index.try_exists()? {
            json_file(&index)?
        } else {
            Vec::new()
        };
        catalog.sort_scenarios(
            &official
                .iter()
                .map(|entry| entry.id.as_str())
                .collect::<Vec<_>>(),
        );
        Ok(catalog)
    }

    fn check_application_target(targets: &[Target], scenario: &Scenario) -> Result<()> {
        if let Some(id) = &scenario.application_id {
            if !targets
                .iter()
                .any(|target| target.id == *id && scenario.supports(target))
            {
                return err(format!(
                    "applicationId '{id}' must name an installed target that supports the scenario"
                ));
            }
        }
        for id in scenario
            .expected_images_by_target
            .iter()
            .flat_map(|paths| paths.keys())
        {
            if !targets
                .iter()
                .any(|target| target.id == *id && scenario.supports(target))
            {
                return err(format!(
                    "Reference target '{id}' must name an installed target that supports the scenario"
                ));
            }
        }
        Ok(())
    }

    pub fn with_scenario_set(
        &self,
        root: &Path,
        requested: Option<ScenarioSet>,
        target: Option<&str>,
    ) -> Result<Option<Self>> {
        if matches!(requested, Some(ScenarioSet::Application)) {
            let target = target
                .and_then(|id| self.targets.iter().find(|t| t.id == id && id != "all"))
                .ok_or(
                    "The application scenario set requires --target with one installed target ID.",
                )?;
            return Ok(Some(Self {
                targets: vec![target.clone()],
                scenarios: self
                    .scenarios
                    .iter()
                    .filter(|scenario| {
                        scenario.application_id.as_deref() == Some(target.id.as_str())
                    })
                    .cloned()
                    .collect(),
            }));
        }
        let path = root.join("profiles/scenario-sets.json");
        if !path.try_exists()? {
            return match requested {
                Some(_) => err(format!(
                    "Scenario sets are not installed: {}",
                    path.display()
                )),
                None => Ok(None),
            };
        }
        let sets: ScenarioSets = json_file(&path)?;
        let (name, ids) = match requested.unwrap_or(ScenarioSet::Normal) {
            ScenarioSet::Normal => ("normal", sets.normal),
            ScenarioSet::Stress => ("stress", sets.stress),
            ScenarioSet::Application => unreachable!(),
        };
        if ids.is_empty() {
            return err(format!(
                "{}: scenario set '{name}' is empty",
                path.display()
            ));
        }
        let mut seen = HashSet::new();
        let mut scenarios = Vec::with_capacity(ids.len());
        for id in &ids {
            if !seen.insert(id) {
                return err(format!(
                    "{}: scenario set '{name}' contains duplicate ID '{id}'",
                    path.display()
                ));
            }
            let scenario = self
                .scenarios
                .iter()
                .find(|scenario| &scenario.id == id)
                .ok_or_else(|| {
                    format!(
                        "{}: scenario set '{name}' references unknown ID '{id}'",
                        path.display()
                    )
                })?;
            if scenario.application_id.is_some() {
                return err(format!(
                    "{}: shared scenario set '{name}' cannot include application scenario '{id}'",
                    path.display()
                ));
            }
            scenarios.push(scenario.clone());
        }
        Ok(Some(Self {
            targets: self.targets.clone(),
            scenarios,
        }))
    }

    pub(crate) fn sort_scenarios(&mut self, official_ids: &[&str]) {
        self.scenarios.sort_by_cached_key(|scenario| {
            official_ids
                .iter()
                .position(|&id| id == scenario.id)
                .unwrap_or(usize::MAX)
        });
    }
    pub fn import(&self, root: &Path, source: &Path) -> Result<()> {
        let value: serde_json::Value = json_file(source)?;
        let (kind, id, exists) = if value.get("kind").is_some() {
            let t: Target = serde_json::from_value(value.clone())?;
            t.check(root)?;
            (
                "targets",
                t.id.clone(),
                self.targets.iter().any(|v| v.id == t.id),
            )
        } else {
            let s: Scenario = serde_json::from_value(value.clone())?;
            s.check(root)?;
            Self::check_application_target(&self.targets, &s)?;
            (
                "scenarios",
                s.id.clone(),
                self.scenarios.iter().any(|v| v.id == s.id),
            )
        };
        if exists {
            return err(format!("duplicate id: {id}"));
        }
        let dest = root.join("schemas/catalog").join(kind);
        fs::create_dir_all(&dest)?;
        let tmp = dest.join(format!("{}.temporary", crate::new_id()?));
        fs::write(&tmp, serde_json::to_vec_pretty(&value)?)?;
        let result = move_new(&tmp, &dest.join(format!("{id}.json")));
        if tmp.exists() {
            fs::remove_file(tmp)?;
        }
        Ok(result?)
    }
}

// MoveFileW publishes the completed file on NTFS and exFAT without overwriting another import.
fn move_new(from: &Path, to: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn MoveFileW(from: *const u16, to: *const u16) -> i32;
    }
    let wide = |p: &Path| {
        p.as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect::<Vec<_>>()
    };
    let from = wide(from);
    let to = wide(to);
    if unsafe { MoveFileW(from.as_ptr(), to.as_ptr()) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}
