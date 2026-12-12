use super::{archives::verified_runs, load};
use chrono::DateTime;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    cmp::Ordering,
    collections::BTreeMap,
    path::{Path, PathBuf},
};

const MAX_CAPTURE_PIXELS: u64 = 33_554_432;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Language {
    English,
    Turkish,
}

impl Language {
    pub fn get(self, english: &'static str, turkish: &'static str) -> &'static str {
        match self {
            Self::English => english,
            Self::Turkish => turkish,
        }
    }

    pub fn optional(self, value: Option<&str>) -> &str {
        value.unwrap_or(self.get("Unavailable", "Ölçülemedi"))
    }

    pub fn number(self, value: f64) -> String {
        let mut result = format!("{value:.2}");
        if result.contains('.') {
            result.truncate(result.trim_end_matches('0').trim_end_matches('.').len());
        }
        if self == Self::Turkish {
            result = result.replace('.', ",");
        }
        result
    }

    pub fn fps_number(self, value: f64) -> String {
        if value > 0.0 && value < 0.005 {
            return self.get("<0.01", "<0,01").into();
        }
        self.number(value)
    }

    pub fn reading(self, value: Option<f64>, unit: &str) -> String {
        match value {
            Some(value) if unit == "%" && self == Self::Turkish => {
                format!("%{}", self.number(value))
            }
            Some(value) if unit == "%" => format!("{}%", self.number(value)),
            Some(value) if unit == "FPS" => format!("{} FPS", self.fps_number(value)),
            Some(value) => format!("{} {unit}", self.number(value)),
            None => self.get("Unavailable", "Ölçülemedi").into(),
        }
    }

    fn reason(self, result: &Value) -> Option<String> {
        let code = text(result)?;
        Some(match code {
            "hud_ocr_no_valid_samples" | "hud_ocr_unreadable" => self
                .get(
                    "No valid FPS readings were found in the target HUD.",
                    "Hedefin HUD alanında geçerli FPS değeri bulunamadı.",
                )
                .into(),
            "hud_ocr_frame_progress_unverified" => self
                .get(
                    "The visible scene did not show enough change to verify the HUD reading.",
                    "Görüntüdeki değişim HUD değerini doğrulamaya yetmedi.",
                )
                .into(),
            "custom_frame_report_missing" => self
                .get(
                    "The target did not return a complete frame report.",
                    "Hedef tam bir kare raporu göndermedi.",
                )
                .into(),
            "target_ready_timeout" => self
                .get(
                    "The target did not become ready in time.",
                    "Hedef zamanında hazır olmadı.",
                )
                .into(),
            "target_exited_early" => self
                .get(
                    "The target closed before the run ended.",
                    "Hedef koşu tamamlanmadan kapandı.",
                )
                .into(),
            "target_window_not_foreground" => self
                .get(
                    "The target window lost focus. Keep it in front during the retry.",
                    "Hedef pencere odağı kaybetti. Yeniden denerken hedefi ön planda tutun.",
                )
                .into(),
            "target_render_adapter_unobserved" => self
                .get(
                    "No physical GPU was confirmed for the target's rendering.",
                    "Hedefin çizim yaptığı fiziksel GPU saptanamadı.",
                )
                .into(),
            "requested_gpu_adapter_mismatch" => self
                .get(
                    "The measured GPU differs from the requested adapter.",
                    "Ölçülen GPU, istenen bağdaştırıcıdan farklı.",
                )
                .into(),
            "requested_gpu_renderer_unverified" => self
                .get(
                    "The target renderer could not verify the requested adapter.",
                    "Hedefin görüntü işleyicisi istenen bağdaştırıcıyı doğrulayamadı.",
                )
                .into(),
            "target_3d_gpu_engine_not_observed" => self
                .get(
                    "No 3D engine activity was attributed to the target.",
                    "Hedefte 3B motor etkinliği saptanmadı.",
                )
                .into(),
            "multiple_3d_gpu_adapters_observed" => self
                .get(
                    "Target activity was observed on multiple GPUs.",
                    "Hedef etkinliği birden fazla GPU’da gözlemlendi.",
                )
                .into(),
            "local_capture_too_large" => self
                .get(
                    "The capture is too large to display.",
                    "Görüntü gösterilemeyecek kadar büyük.",
                )
                .into(),
            _ => format!(
                "{} ({code})",
                self.get("Measurement unavailable", "Ölçüm mevcut değil")
            ),
        })
    }

    fn label(self, value: &str) -> &str {
        match value {
            "complete" => self.get("Complete", "Tamamlandı"),
            "partial" => self.get("Partial", "Kısmi"),
            "cancelled" => self.get("Cancelled", "İptal edildi"),
            "failed" => self.get("Failed", "Başarısız"),
            "default" => self.get("System default", "Sistem varsayılanı"),
            "integrated" => self.get("Integrated", "Tümleşik"),
            "discrete" => self.get("Discrete", "Harici"),
            "verified" => self.get("Verified", "Doğrulandı"),
            "observed" => self.get("Observed", "Gözlendi"),
            "unverified" => self.get("Unverified", "Doğrulanmadı"),
            "mismatch" => self.get(
                "Preference differs from observation",
                "Tercih gözlenen GPU’dan farklı",
            ),
            "web" => self.get("Web", "Web"),
            "java" => self.get("Java desktop", "Java masaüstü"),
            "icons" => self.get("10,000 moving icons", "10.000 hareketli ikon"),
            "panzoom" => self.get(
                "Automated pan and zoom",
                "Otomatik kaydırma ve yakınlaştırma",
            ),
            _ => value,
        }
    }
}

pub fn text(value: &Value) -> Option<&str> {
    value.as_str().filter(|value| {
        !value.trim().is_empty() && value.len() <= 1200 && !value.chars().any(char::is_control)
    })
}

fn reading(value: &Value) -> Option<f64> {
    value.as_f64().filter(|value| (0.0..1e20).contains(value))
}

pub(crate) fn fps_reading(metrics: &Value) -> (&'static str, &Value) {
    match metrics["fpsMethod"].as_str() {
        Some("presentmon") => ("presentmon", &metrics["frames"]),
        Some("custom") => ("custom", &metrics["applicationFrames"]),
        _ => ("ocr", &metrics["hudFps"]),
    }
}

pub(crate) fn observed_frames(result: &Value) -> Option<(usize, u64)> {
    let duration = result["settings"]["durationMs"].as_u64()?;
    let count = crate::engine::observed_frame_count(&result["metrics"], duration)?;
    Some((count, duration))
}

#[derive(Clone, Copy)]
pub(crate) enum FpsDiagnostic {
    StartupTimeout,
    ExitedBeforeMeasurement,
    ExitedEarly,
    MissingCustomReport,
    ZeroCompletedFrames,
    ZeroDisplayedFrames,
}

impl FpsDiagnostic {
    pub(crate) fn key(self) -> &'static str {
        match self {
            Self::StartupTimeout => "startupTimeout",
            Self::ExitedBeforeMeasurement => "exitedBeforeMeasurement",
            Self::ExitedEarly => "exitedEarly",
            Self::MissingCustomReport => "missingCustomReport",
            Self::ZeroCompletedFrames => "zeroCompletedFrames",
            Self::ZeroDisplayedFrames => "zeroDisplayedFrames",
        }
    }

    fn message(self, lang: Language) -> (&'static str, &'static str) {
        let (en, tr, en_detail, tr_detail) = match self {
            Self::StartupTimeout => (
                "Startup timed out", "Başlatma zaman aşımına uğradı",
                "The target did not become ready before the startup deadline.",
                "Hedef, başlatma için verilen sürede hazır olmadı.",
            ),
            Self::ExitedBeforeMeasurement => (
                "Target exited before measurement", "Hedef ölçüm başlamadan kapandı",
                "The target process exited before the FPS measurement window opened.",
                "Hedef süreç, FPS ölçüm aralığı başlamadan kapandı.",
            ),
            Self::ExitedEarly => (
                "Target exited early", "Hedef erken kapandı",
                "The target process exited before FPS measurement could finish.",
                "Hedef süreç, FPS ölçümü tamamlanamadan kapandı.",
            ),
            Self::MissingCustomReport => (
                "Frame report missing", "Kare raporu alınamadı",
                "The target sent no valid frame count for this measurement window. FPS is unknown.",
                "Hedef, ölçüm aralığı için geçerli bir kare sayısı bildirmedi. FPS bilinmiyor.",
            ),
            Self::ZeroCompletedFrames => (
                "Measured zero FPS", "Ölçülen FPS sıfır",
                "The target reported zero completed frames during the measurement window.",
                "Hedef, ölçüm aralığında tamamlanan kare sayısını sıfır olarak bildirdi.",
            ),
            Self::ZeroDisplayedFrames => (
                "Measured zero FPS", "Ölçülen FPS sıfır",
                "PresentMon recorded zero displayed frames during the measurement window.",
                "PresentMon, ölçüm aralığında ekranda gösterilen kare sayısını sıfır olarak kaydetti.",
            ),
        };
        (lang.get(en, tr), lang.get(en_detail, tr_detail))
    }

    fn has_resource_context(self) -> bool {
        matches!(
            self,
            Self::MissingCustomReport | Self::ZeroCompletedFrames | Self::ZeroDisplayedFrames
        )
    }
}

pub(crate) fn fps_diagnostic(metrics: &Value) -> Option<FpsDiagnostic> {
    let (method, frames) = fps_reading(metrics);
    match reading(&frames["fps"]) {
        None => match metrics["reason"].as_str() {
            Some("target_ready_timeout") => Some(FpsDiagnostic::StartupTimeout),
            Some("target_exited_early") if metrics["timing"]["elapsedMs"].is_null() => {
                Some(FpsDiagnostic::ExitedBeforeMeasurement)
            }
            Some("target_exited_early") => Some(FpsDiagnostic::ExitedEarly),
            _ if method == "custom" && frames["reason"] == "custom_frame_report_missing" => {
                Some(FpsDiagnostic::MissingCustomReport)
            }
            _ => None,
        },
        Some(0.0)
            if frames["reason"].is_null()
                && frames["count"].as_u64() == Some(0)
                && reading(&frames["windowMs"]).is_some_and(|value| value > 0.0) =>
        {
            match method {
                "custom" => Some(FpsDiagnostic::ZeroCompletedFrames),
                "presentmon" => Some(FpsDiagnostic::ZeroDisplayedFrames),
                _ => None,
            }
        }
        _ => None,
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TargetLiveness<'a> {
    source: &'a str,
    status: &'a str,
    samples: u64,
    unresponsive_samples: u64,
    reason: Option<&'a str>,
}

pub(crate) fn target_liveness(metrics: &Value) -> Option<TargetLiveness<'_>> {
    let evidence = &metrics["targetLiveness"];
    let source = evidence["source"].as_str()?;
    let status = evidence["status"].as_str()?;
    let samples = evidence["samples"].as_u64()?;
    let unresponsive_samples = evidence["unresponsiveSamples"].as_u64()?;
    let reason_value = evidence.get("reason")?;
    let reason = reason_value.as_str().filter(|reason| {
        matches!(
            *reason,
            "target_liveness_unavailable"
                | "target_liveness_insufficient_evidence"
                | "target_liveness_observation_interrupted"
        )
    });
    if !matches!(
        source,
        "win32_window_message_pump" | "chrome_cdp_renderer_main_thread"
    ) || unresponsive_samples > samples
        || samples > 4096
        || !match status {
            "responsive" => samples >= 2 && unresponsive_samples == 0 && reason_value.is_null(),
            "unresponsive" => unresponsive_samples >= 2 && reason_value.is_null(),
            "unknown" => reason.is_some(),
            _ => false,
        }
    {
        return None;
    }
    Some(TargetLiveness {
        source,
        status,
        samples,
        unresponsive_samples,
        reason,
    })
}

impl TargetLiveness<'_> {
    fn unresponsive_title(&self, lang: Language) -> Option<&'static str> {
        (self.status == "unresponsive").then(|| match self.source {
            "win32_window_message_pump" => lang.get(
                "Window did not respond during measurement",
                "Ölçüm sırasında pencere yanıt vermedi",
            ),
            _ => lang.get(
                "Chrome page did not respond during measurement",
                "Ölçüm sırasında Chrome sayfası yanıt vermedi",
            ),
        })
    }

    fn message(&self, lang: Language) -> String {
        let source = match self.source {
            "win32_window_message_pump" => lang.get(
                "Windows window message pump",
                "Windows pencere ileti döngüsü",
            ),
            _ => lang.get(
                "Chrome renderer main thread",
                "Chrome görüntü işleyicisinin ana iş parçacığı",
            ),
        };
        let (status, samples, unresponsive) =
            (self.status, self.samples, self.unresponsive_samples);
        let reading = match status {
            "responsive" => match lang {
                Language::English => format!("Responded to all {samples} checks during measurement."),
                Language::Turkish => format!("Ölçümdeki {samples} denetimin tümüne yanıt verdi."),
            },
            "unresponsive" => match lang {
                Language::English => format!("Did not respond to {unresponsive} of {samples} checks during measurement."),
                Language::Turkish => format!("Ölçümdeki {samples} denetimin {unresponsive} tanesine yanıt vermedi."),
            },
            _ => match lang {
                Language::English => format!("Response status unknown ({samples} checks, {unresponsive} without a response)."),
                Language::Turkish => format!("Yanıt durumu bilinmiyor ({samples} denetim, {unresponsive} yanıtsız)."),
            },
        };
        let reason = match self.reason {
            Some("target_liveness_unavailable") => {
                Some(lang.get("Probe unavailable.", "Yanıt denetimi kullanılamadı."))
            }
            Some("target_liveness_insufficient_evidence") => Some(lang.get(
                "Too few usable checks.",
                "Kullanılabilir denetim sayısı yetersiz.",
            )),
            Some("target_liveness_observation_interrupted") => Some(lang.get(
                "Checks were interrupted.",
                "Yanıt denetimleri kesintiye uğradı.",
            )),
            _ => None,
        };
        match reason {
            Some(reason) => format!("{source} · {reading} {reason}"),
            None => format!("{source} · {reading}"),
        }
    }
}

#[derive(serde::Serialize)]
pub(crate) struct GpuEnginePeak {
    percent: f64,
    samples: u64,
}

impl GpuEnginePeak {
    fn reading(&self, lang: Language) -> String {
        let (percent, samples) = (lang.reading(Some(self.percent), "%"), self.samples);
        match lang {
            Language::English => format!("{percent} ({samples} active samples)"),
            Language::Turkish => format!("{percent} ({samples} etkin örnek)"),
        }
    }

    fn message(&self, lang: Language) -> String {
        let label = lang.get(
            "Peak sampled 3D GPU engine load on the verified renderer adapter",
            "Çizim yapan GPU’da ölçülen en yüksek 3B motor kullanımı",
        );
        format!("{label} · {}.", self.reading(lang))
    }
}

pub(crate) fn gpu_engine_peak(metrics: &Value) -> Option<GpuEnginePeak> {
    let gpu = &metrics["gpu"];
    let renderer = &gpu["renderer"];
    let evidence = &gpu["observedEvidence"];
    if renderer["status"] != "verified"
        || evidence["source"] != "PDH.GPU Engine.engtype_3D+DXGI.AdapterLuid"
    {
        return None;
    }
    let luid = text(&renderer["adapterLuid"])?;
    let adapter = evidence["adapters"].as_array()?.iter().find(|adapter| {
        text(&adapter["luid"]).is_some_and(|observed| observed.eq_ignore_ascii_case(luid))
    })?;
    let percent = reading(&adapter["peakUtilizationPercent"]).filter(|value| *value <= 100.0)?;
    let samples = adapter["sampleCount"].as_u64().filter(|count| *count > 0)?;
    Some(GpuEnginePeak { percent, samples })
}

pub(crate) fn logical_processors(metrics: &Value) -> Option<u64> {
    [&metrics["cpu"], &metrics["environment"]]
        .into_iter()
        .find_map(|section| {
            section["logicalProcessors"]
                .as_u64()
                .filter(|count| *count > 0)
        })
}

pub(crate) fn frame_times(method: &str, frames: &Value) -> Option<Value> {
    if method == "ocr" {
        return None;
    }
    let times = &frames["frameTimes"];
    if times.is_object() {
        return Some(json!({
            "sampleCount": times["sampleCount"].as_u64(),
            "p50Ms": reading(&times["p50Ms"]),
            "p95Ms": reading(&times["p95Ms"]),
            "p99Ms": reading(&times["p99Ms"])
        }));
    }
    if method == "presentmon" {
        return reading(&frames["p95Ms"]).map(|p95| json!({"p95Ms": p95}));
    }
    None
}

fn comparison_adapter(result: &Value) -> Option<&str> {
    let gpu = &result["metrics"]["gpu"];
    if gpu["status"] == "mismatch" || gpu["requestedAdapterStatus"] == "mismatch" {
        return None;
    }
    let evidence = &gpu["observedEvidence"];
    if evidence["source"] != "PDH.GPU Engine.engtype_3D+DXGI.AdapterLuid" {
        return None;
    }
    let readings = evidence["adapters"].as_array()?;
    let renderer = &gpu["renderer"];
    let luid = if renderer["status"] == "verified" {
        renderer["adapterLuid"].as_str()?
    } else if renderer.is_null()
        && matches!(gpu["status"].as_str(), Some("observed" | "verified"))
        && readings.len() == 1
    {
        readings[0]["luid"].as_str()?
    } else {
        return None;
    };
    if !readings.iter().any(|item| {
        text(&item["luid"]).is_some_and(|value| value.eq_ignore_ascii_case(luid))
            && item["sampleCount"].as_u64().is_some_and(|count| count > 0)
            && reading(&item["peakUtilizationPercent"]).is_some_and(|percent| percent > 0.0)
    }) {
        return None;
    }
    let mut matching = gpu["adapters"]
        .as_array()?
        .iter()
        .filter(|item| text(&item["luid"]).is_some_and(|value| value.eq_ignore_ascii_case(luid)));
    let adapter = matching.next()?;
    if matching.next().is_some() || text(&adapter["name"]).is_none() {
        return None;
    }
    let settings = &result["settings"];
    let requested = &settings["requestedAdapter"];
    if !requested.is_null()
        && (!text(&requested["luid"]).is_some_and(|value| value.eq_ignore_ascii_case(luid))
            || !matches!(
                gpu["requestedAdapterStatus"].as_str(),
                None | Some("verified")
            ))
    {
        return None;
    }
    match settings["requestedGpu"].as_str() {
        Some("integrated") if adapter["integrated"] != true => None,
        Some("discrete") if adapter["integrated"] != false => None,
        _ => Some(luid),
    }
}

pub(crate) fn repetition_context(result: &Value) -> Option<Value> {
    if !result["benchmarkRetry"].is_null() {
        return None;
    }
    let settings = &result["settings"];
    let comparison = &settings["comparison"];
    let seed = comparison["seed"]
        .as_u64()
        .filter(|seed| u32::try_from(*seed).is_ok())?;
    let repetition = comparison["repetition"]
        .as_u64()
        .filter(|value| (1..=3).contains(value))?;
    let repetitions = comparison["repetitions"]
        .as_u64()
        .filter(|value| *value == 3)?;
    let suite = uuid::Uuid::parse_str(result["benchmarkSuite"]["id"].as_str()?).ok()?;
    let metrics = &result["metrics"];
    let (method, fps) = fps_reading(metrics);
    if method == "ocr" {
        return None;
    }
    let environment = &metrics["environment"];
    let gpu = &metrics["gpu"];
    let renderer = &gpu["renderer"];
    let adapter = comparison_adapter(result).map(str::to_ascii_lowercase);
    let initial = &metrics["display"]["initial"];
    let viewport = &metrics["display"]["mapViewportAtReady"];
    let period = &result["benchmarkPeriod"];
    let configuration = json!([
        suite.to_string(),
        seed,
        result["runnerVersion"],
        result["target"],
        result["scenario"],
        result["applicationId"],
        result["data"],
        result["runtime"],
        settings["warmupMs"],
        settings["durationMs"],
        settings["captureMs"],
        settings["requestedGpu"],
        settings["requestedAdapter"],
        method,
        fps["source"],
        fps["scope"],
        fps["version"],
        environment["computerName"],
        environment["cpuName"],
        environment["logicalProcessors"],
        environment["totalPhysicalBytes"],
        environment["windowsBuild"],
        environment["displayRefreshHz"],
        environment["powerSource"],
        environment["chromeEnergySaverPreference"],
        gpu["requested"],
        gpu["observed"],
        gpu["status"],
        gpu["method"],
        gpu["requestedAdapterStatus"],
        renderer["source"],
        renderer["status"],
        renderer["adapterLuid"],
        adapter,
        initial["monitorWidth"],
        initial["monitorHeight"],
        initial["clientWidth"],
        initial["clientHeight"],
        viewport["width"],
        viewport["height"],
        period,
        if period.is_object() {
            &metrics["timing"]["samplePeriodMs"]
        } else {
            &Value::Null
        }
    ]);
    Some(json!({
        "seed": seed, "repetition": repetition, "repetitions": repetitions,
        "group": format!("{:x}", Sha256::digest(configuration.to_string().as_bytes())),
        "eligible": metrics["status"] == "complete"
            && metrics["reason"] != "target_window_not_foreground"
            && metrics["display"]["reason"] != "target_window_not_foreground"
            && metrics["display"]["changed"] == false
            && adapter.is_some()
            && reading(&fps["fps"]).is_some()
    }))
}

fn fps_method_name(method: &str, lang: Language) -> &'static str {
    match method {
        "presentmon" => "PresentMon",
        "custom" => lang.get("Custom FPS", "Özel FPS"),
        _ => "HUD OCR",
    }
}

fn size(language: Language, width: &Value, height: &Value) -> String {
    match (width.as_u64(), height.as_u64()) {
        (Some(w), Some(h)) if w > 0 && h > 0 => format!("{w} × {h} px"),
        _ => language.get("Unavailable", "Ölçülemedi").into(),
    }
}

#[derive(Clone, Default)]
pub struct Inventory {
    pub runs: Vec<Run>,
    pub skipped: usize,
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum GpuModel {
    Measured(String),
    Requested(String),
    Unknown,
}

impl GpuModel {
    pub fn label(&self, lang: Language) -> String {
        match self {
            Self::Measured(name) => name.clone(),
            Self::Requested(name) => format!(
                "{name} ({})",
                lang.get("requested, unverified", "istendi, doğrulanmadı")
            ),
            Self::Unknown => lang.get("Unknown GPU", "Bilinmeyen GPU").into(),
        }
    }
}

#[derive(Clone)]
pub struct Run {
    pub path: PathBuf,
    pub id: uuid::Uuid,
    pub recorded: Option<DateTime<chrono::FixedOffset>>,
    pub computer: String,
    pub target: String,
    pub scenario: String,
    pub gpu: GpuModel,
    pub renderer: Option<String>,
    pub fps: Option<f64>,
    observed_frames: Option<(usize, u64)>,
    pub cpu: Option<f64>,
    pub ram: Option<f64>,
    pub capture: bool,
    result: Value,
    sample_count: usize,
    repetition_statistics: Option<(usize, [Option<f64>; 4])>,
}

impl Run {
    fn from_result(path: PathBuf, mut result: Value) -> Option<Self> {
        let id = uuid::Uuid::parse_str(text(&result["runId"])?).ok()?;
        let recorded =
            text(&result["recordedUtc"]).and_then(|s| DateTime::parse_from_rfc3339(s).ok());
        let metrics = &result["metrics"];
        let info = &metrics["gpu"];
        let adapters = info["adapters"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_default();
        let renderer = text(&info["renderer"]["adapterLuid"])
            .filter(|_| info["renderer"]["status"] == "verified")
            .and_then(|luid| {
                adapters.iter().find(|adapter| {
                    text(&adapter["luid"]).is_some_and(|id| id.eq_ignore_ascii_case(luid))
                })
            })
            .and_then(|adapter| text(&adapter["name"]));
        let observed = text(&info["observed"]);
        let requested = text(&result["settings"]["requestedAdapter"]["name"]);
        let gpu = match (renderer.or(observed), requested) {
            (Some(name), _) => GpuModel::Measured(name.into()),
            (None, Some(name)) => GpuModel::Requested(name.into()),
            (None, None) => GpuModel::Unknown,
        };
        let sample_count = metrics["samples"].as_array().map_or(0, Vec::len);
        let run = Self {
            path,
            id,
            recorded,
            computer: text(&metrics["environment"]["computerName"])
                .unwrap_or_default()
                .into(),
            target: text(&result["target"]["id"]).unwrap_or_default().into(),
            scenario: text(&result["scenario"]["id"]).unwrap_or_default().into(),
            gpu,
            renderer: renderer.map(str::to_owned),
            fps: reading(&fps_reading(metrics).1["fps"]),
            observed_frames: observed_frames(&result),
            cpu: reading(&metrics["cpu"]["averagePercent"]),
            ram: reading(&metrics["ram"]["averageBytes"]).map(|value| value / 1_048_576.0),
            capture: metrics["capture"]["file"] == "capture.png",
            result: Value::Null,
            sample_count,
            repetition_statistics: None,
        };
        result["metrics"]["samples"] = Value::Null;
        Some(Self { result, ..run })
    }

    pub fn title(&self, lang: Language) -> String {
        format!(
            "{} · {}",
            lang.label(&self.target),
            lang.label(&self.scenario)
        )
    }

    pub fn fps_text(&self, lang: Language, with_unit: bool) -> String {
        let value = if let Some((count, duration)) = self.observed_frames {
            let scaled = count as u64 * 10_000_000 / duration;
            let decimal = format!("{:.4}", scaled as f64 / 10_000.0);
            let lower = decimal.trim_end_matches('0').trim_end_matches('.');
            format!("≥ {}", lower.replace('.', lang.get(".", ",")))
        } else if let Some(value) = self.fps {
            lang.fps_number(value)
        } else {
            return lang.get("Unknown", "Bilinmiyor").into();
        };
        if with_unit {
            format!("{value} FPS")
        } else {
            value
        }
    }

    pub fn date(&self, lang: Language) -> String {
        self.recorded
            .map(|date| date.format("%Y-%m-%d %H:%M:%S %:z").to_string())
            .unwrap_or_else(|| lang.get("Unavailable", "Ölçülemedi").into())
    }

    pub fn capture_caption(&self, lang: Language) -> String {
        let capture = &self.result["metrics"]["capture"];
        if !self.capture {
            return lang.reason(&capture["reason"]).unwrap_or_else(|| {
                lang.get("No window capture", "Pencere görüntüsü yok")
                    .into()
            });
        }
        if !capture_within_limit(capture) {
            return lang
                .get(
                    "The capture is too large to display.",
                    "Görüntü gösterilemeyecek kadar büyük.",
                )
                .into();
        }
        let dimensions = size(lang, &capture["width"], &capture["height"]);
        let snapshot = lang.get("Single instant", "Tek bir an");
        let pixels = reading(&capture["pixelsReadAtMs"]);
        let mut caption = match pixels.or_else(|| reading(&capture["atMs"])) {
            Some(at_ms) => {
                let seconds = lang.reading(Some(at_ms / 1000.0), "s");
                let label = if pixels.is_some() {
                    lang.get("Pixels read", "Görüntünün okunduğu an")
                } else {
                    lang.get("Capture requested", "Görüntünün istendiği an")
                };
                format!("{snapshot} · {dimensions} · {label} {seconds}")
            }
            None => format!(
                "{snapshot} · {dimensions} · {}",
                lang.get("Capture time unavailable", "Yakalama zamanı bilinmiyor")
            ),
        };
        if self.show_capture_frame_note() {
            caption.push_str("\r\n");
            caption.push_str(lang.get(
                "The window can show its last frame even if rendering stops.",
                "Çizim dursa bile pencerede son kare görünebilir.",
            ));
        }
        caption
    }

    pub fn show_capture_frame_note(&self) -> bool {
        self.capture
            && fps_diagnostic(&self.result["metrics"])
                .is_some_and(FpsDiagnostic::has_resource_context)
    }

    pub fn diagnostics(&self, lang: Language) -> Option<(&'static str, Vec<String>)> {
        let metrics = &self.result["metrics"];
        let fps = fps_diagnostic(metrics);
        let liveness = target_liveness(metrics);
        let resources = load::report(metrics);
        if fps.is_none() && liveness.is_none() && resources.is_none() {
            return None;
        }
        let mut paragraphs = Vec::new();
        let fps_title = match fps {
            Some(diagnostic) => {
                let (title, detail) = diagnostic.message(lang);
                paragraphs.push(if self.observed_frames.is_some() {
                    lang.get("The final frame count did not arrive. The observed frames establish a minimum FPS for the full measurement window.",
                             "Son kare sayacı alınamadı. Gözlenen kareler, ölçüm süresinin tamamı için bir FPS alt sınırı verir.").into()
                } else { detail.into() });
                title
            }
            None if liveness.is_some() => lang.get("Target responsiveness", "Hedefin yanıt durumu"),
            None => resources.as_ref()?.title(lang),
        };
        let mut title = fps_title;
        if let Some(liveness) = liveness {
            if fps.is_none_or(FpsDiagnostic::has_resource_context) {
                title = liveness.unresponsive_title(lang).unwrap_or(fps_title);
            }
            paragraphs.push(liveness.message(lang));
        } else if matches!(fps, Some(FpsDiagnostic::MissingCustomReport)) {
            paragraphs.push(
                lang.get(
                    "No independent response checks were recorded. A freeze could not be verified.",
                    "Bu kayıtta bağımsız yanıt kontrolü yok. Donma doğrulanamadı.",
                )
                .into(),
            );
        }
        if fps.is_some_and(FpsDiagnostic::has_resource_context) {
            if self.cpu.is_some() {
                let reading = if let Some(count) = logical_processors(metrics) {
                    let share = lang.reading(Some(100.0 / count as f64), "%");
                    match lang {
                        Language::English => format!("One busy logical processor out of {count} contributes about {share} to the process-tree CPU average."),
                        Language::Turkish => format!("{count} mantıksal işlemciden biri tam kullanılırsa süreç ağacının CPU ortalamasına yaklaşık {share} katkı yapar."),
                    }
                } else {
                    lang.get(
                        "CPU averages the process tree across all logical processors.",
                        "CPU, süreç ağacının tüm mantıksal işlemcilerdeki kullanım ortalamasıdır.",
                    )
                    .into()
                };
                let waiting = lang.get(
                    "Waiting threads can use little CPU.",
                    "Bekleyen iş parçacıkları az CPU kullanabilir.",
                );
                paragraphs.push(format!("{reading} {waiting}"));
            }
            if resources.is_none() {
                paragraphs.push(gpu_engine_peak(metrics).map_or_else(
                    || {
                        lang.get(
                            "3D GPU engine load unavailable for the renderer adapter.",
                            "Çizim yapan GPU’nun 3B motor kullanımı ölçülemedi.",
                        )
                        .into()
                    },
                    |peak| peak.message(lang),
                ));
            }
        }
        if let Some(resources) = resources {
            let assessment = resources.title(lang);
            let evidence = resources.evidence(lang);
            if title == assessment {
                paragraphs.push(evidence);
            } else if matches!(
                resources.assessment(),
                "gpu_likely" | "cpu_likely" | "both_busy" | "no_clear_limit"
            ) {
                paragraphs.push(format!("{assessment} · {evidence}"));
            }
        }
        Some((title, paragraphs))
    }

    pub fn capture_bytes(&self) -> Option<Vec<u8>> {
        if !self.capture || !capture_within_limit(&self.result["metrics"]["capture"]) {
            return None;
        }
        let (result, bytes) = crate::local_management::inspect_image(&self.path, self.id).ok()?;
        if !capture_within_limit(&result["metrics"]["capture"]) {
            return None;
        }
        bytes
    }

    pub fn capture_too_large(&self) -> bool {
        !capture_within_limit(&self.result["metrics"]["capture"])
    }

    pub fn metric_sources(&self, lang: Language) -> [String; 3] {
        let (method, frames) = fps_reading(&self.result["metrics"]);
        let label = fps_method_name(method, lang);
        let fps = match (
            self.observed_frames,
            frames["count"].as_u64(),
            frames["attempts"].as_u64(),
        ) {
            (Some((count, duration)), _, _) => {
                let window = lang.reading(Some(duration as f64 / 1000.0), "s");
                format!(
                    "{count} {} / {window}",
                    lang.get("observed frames", "gözlenen kare")
                )
            }
            (_, Some(valid), Some(attempts)) => format!("{label} · {valid}/{attempts}"),
            _ if method == "custom" => {
                format!("{label} · {}", lang.optional(text(&frames["source"])))
            }
            _ => label.into(),
        };
        let count = self.sample_count;
        let samples = match count {
            1 => lang.get("sample", "örnek"),
            _ => lang.get("samples", "örnek"),
        };
        let cpu_scope = lang.get("Target process tree", "Hedef süreç ağacı");
        let ram_scope = lang.get("Private working set", "Özel çalışma kümesi");
        [
            fps,
            format!("{cpu_scope} · {count} {samples}"),
            format!("{ram_scope} · {count} {samples}"),
        ]
    }

    pub fn facts(&self, lang: Language) -> Vec<(&'static str, String)> {
        let m = &self.result["metrics"];
        let env = &m["environment"];
        let gpu = &m["gpu"];
        let request = &self.result["settings"]["requestedAdapter"];
        let display = &m["display"]["initial"];
        let (method, frames) = fps_reading(m);
        let resources = load::report(m);
        let mut facts = Vec::new();
        let mut row = |en, tr, value: String| facts.push((lang.get(en, tr), value));
        if let Some(resources) = &resources {
            let assessment = resources.title(lang);
            row(
                "Resource assessment",
                "Kaynak değerlendirmesi",
                format!("{assessment} · {}", resources.evidence(lang)),
            );
            row(
                "Paired CPU and GPU coverage",
                "Eşleşen CPU ve GPU ölçümü",
                resources.coverage(lang),
            );
            row(
                "Busiest target thread (one logical processor is 100%)",
                "Hedefin en yoğun iş parçacığı (bir mantıksal işlemci %100)",
                resources.thread().reading(lang),
            );
            row(
                "Target 3D engine load on verified rendering GPU",
                "Doğrulanan çizim GPU’sunda hedefin 3B motor kullanımı",
                resources.gpu().reading(lang),
            );
        }
        row(
            "Computer",
            "Bilgisayar",
            lang.optional(text(&env["computerName"])).into(),
        );
        row(
            "CPU model",
            "CPU modeli",
            lang.optional(text(&env["cpuName"])).into(),
        );
        row(
            "System RAM",
            "Sistem RAM’i",
            lang.reading(
                reading(&env["totalPhysicalBytes"]).map(|v| v / 1_073_741_824.0),
                "GiB",
            ),
        );
        row(
            "Renderer GPU",
            "İşleyici GPU’su",
            self.renderer
                .clone()
                .or_else(|| lang.reason(&gpu["renderer"]["reason"]))
                .unwrap_or_else(|| lang.get("Unknown", "Bilinmiyor").into()),
        );
        row(
            "Observed GPU",
            "Gözlenen GPU",
            lang.optional(text(&gpu["observed"])).into(),
        );
        if let Some(peak) = gpu_engine_peak(m).filter(|_| {
            resources.is_none()
                && !fps_diagnostic(m).is_some_and(FpsDiagnostic::has_resource_context)
        }) {
            row(
                "Peak sampled 3D GPU engine load on the verified renderer adapter",
                "Çizim yapan GPU’da ölçülen en yüksek 3B motor kullanımı",
                peak.reading(lang),
            );
        }
        if let Some(modules) = env["memoryModules"]
            .as_array()
            .filter(|modules| !modules.is_empty())
        {
            let modules = modules
                .iter()
                .map(|module| {
                    format!(
                        "{} · {}",
                        lang.reading(
                            reading(&module["capacityBytes"]).map(|v| v / 1_073_741_824.0),
                            "GiB"
                        ),
                        lang.reading(reading(&module["configuredSpeedMHz"]), "MHz")
                    )
                })
                .collect::<Vec<_>>()
                .join(" / ");
            row(
                "Installed memory modules",
                "Takılı bellek modülleri",
                modules,
            );
        }
        if let Some(reason) = lang.reason(&env["memoryModulesReason"]) {
            row("Memory inventory", "Bellek envanteri", reason);
        }
        row(
            "GPU preference",
            "GPU tercihi",
            lang.optional(text(&gpu["requested"]).map(|value| lang.label(value)))
                .into(),
        );
        if let Some(request_name) = text(&request["name"]) {
            let requested = match text(&request["luid"]) {
                Some(luid) => format!("{request_name} · {luid}"),
                None => request_name.into(),
            };
            row("Requested GPU", "İstenen GPU", requested);
        }
        if let Some(status) = text(&gpu["requestedAdapterStatus"])
            .or_else(|| (gpu["renderer"]["status"] == "verified").then_some("verified"))
            .or_else(|| text(&gpu["status"]))
        {
            row(
                "GPU verification",
                "GPU doğrulaması",
                lang.label(status).into(),
            );
        }
        if let Some(reason) = lang.reason(&gpu["preferenceReason"]) {
            row("GPU preference status", "GPU tercihi durumu", reason);
        }
        if let Some(reason) = lang
            .reason(&gpu["reason"])
            .filter(|_| gpu["reason"] != gpu["preferenceReason"])
        {
            row("Observed GPU status", "Gözlenen GPU durumu", reason);
        }
        if let Some(adapters) = gpu["adapters"]
            .as_array()
            .filter(|adapters| !adapters.is_empty())
        {
            let labels = adapters
                .iter()
                .filter_map(|adapter| text(&adapter["name"]))
                .collect::<Vec<_>>();
            row(
                "Available graphics adapters",
                "Mevcut grafik bağdaştırıcıları",
                labels.join(" · "),
            );
        }
        row(
            "Screen resolution",
            "Ekran çözünürlüğü",
            size(lang, &display["monitorWidth"], &display["monitorHeight"]),
        );
        row(
            "Window client area",
            "Pencere istemci alanı",
            size(lang, &display["clientWidth"], &display["clientHeight"]),
        );
        let viewport = &m["display"]["mapViewportAtReady"];
        row(
            "Content viewport",
            "İçerik alanı",
            size(lang, &viewport["width"], &viewport["height"]),
        );
        row(
            "Result",
            "Sonuç",
            lang.optional(text(&m["status"]).map(|status| lang.label(status)))
                .into(),
        );
        row("Recorded", "Kayıt zamanı", self.date(lang));
        row(
            "Time from launch to ready",
            "Başlatmadan hazır olana kadar",
            lang.reading(reading(&m["timing"]["readyMs"]).map(|v| v / 1000.0), "s"),
        );
        row(
            "Measurement duration",
            "Ölçüm süresi",
            lang.reading(reading(&m["timing"]["elapsedMs"]).map(|v| v / 1000.0), "s"),
        );
        let settings = &self.result["settings"];
        for (en, tr, key) in [
            ("Configured warm-up", "Ayarlanan ısınma", "warmupMs"),
            (
                "Configured duration",
                "Ayarlanan ölçüm süresi",
                "durationMs",
            ),
            ("Configured capture", "Ayarlanan yakalama anı", "captureMs"),
        ] {
            row(
                en,
                tr,
                lang.reading(reading(&settings[key]).map(|value| value / 1000.0), "s"),
            );
        }
        for (en, tr, key) in [
            ("Runtime version", "Çalışma ortamı sürümü", "runtime"),
            ("Target version", "Hedef sürümü", "target"),
            ("Scenario version", "Senaryo sürümü", "scenario"),
        ] {
            row(
                en,
                tr,
                lang.optional(text(&self.result[key]["version"])).into(),
            );
        }
        row(
            "Benchmark scope",
            "Test kapsamı",
            match text(&self.result["applicationId"]) {
                Some(id) => {
                    let name = text(&self.result["targetName"]).unwrap_or(id);
                    format!(
                        "{} {}",
                        name,
                        lang.get("special scenarios", "özel senaryoları")
                    )
                }
                None => lang.get("Shared benchmark", "Ortak test").into(),
            },
        );
        row("FPS", "FPS", self.fps_text(lang, true));
        row(
            "FPS source",
            "FPS kaynağı",
            self.metric_sources(lang)[0].clone(),
        );
        if let (Some(valid), Some(attempts)) =
            (frames["count"].as_u64(), frames["attempts"].as_u64())
        {
            row(
                "OCR samples read",
                "Okunan OCR örnekleri",
                format!("{valid} / {attempts}"),
            );
        }
        if let Some(window_ms) = reading(&frames["windowMs"]) {
            row(
                "FPS measurement window",
                "FPS ölçüm aralığı",
                lang.reading(Some(window_ms / 1000.0), "s"),
            );
        }
        let fps_reason = if self.fps.is_none()
            && matches!(
                m["reason"].as_str(),
                Some("target_ready_timeout" | "target_exited_early")
            ) {
            &m["reason"]
        } else {
            &frames["reason"]
        };
        if let Some(reason) = lang.reason(fps_reason) {
            row("FPS status", "FPS durumu", reason);
        }
        if let Some(times) = frame_times(method, frames) {
            let count = times["sampleCount"].as_u64();
            if let Some(count) = count {
                row(
                    "Measured frame intervals",
                    "Ölçülen kare aralığı sayısı",
                    count.to_string(),
                );
            }
            for (key, en, tr, minimum) in [
                (
                    "p50Ms",
                    "Typical frame interval (P50)",
                    "Tipik kare aralığı (P50)",
                    1,
                ),
                (
                    "p95Ms",
                    "95% of frame intervals at or below (P95)",
                    "Kare aralıklarının %95’i bu süreyi aşmadı (P95)",
                    20,
                ),
                (
                    "p99Ms",
                    "99% of frame intervals at or below (P99)",
                    "Kare aralıklarının %99’u bu süreyi aşmadı (P99)",
                    100,
                ),
            ] {
                if let Some(ms) = reading(&times[key]) {
                    row(en, tr, lang.reading(Some(ms), "ms"));
                } else if count.is_some_and(|n| n < minimum) {
                    row(
                        en,
                        tr,
                        match lang {
                            Language::Turkish => format!("En az {minimum} kare aralığı gerekir"),
                            Language::English => format!("Requires {minimum} intervals"),
                        },
                    );
                }
            }
        }
        if let Some(refresh) = reading(&env["displayRefreshHz"]) {
            row(
                "Display refresh rate",
                "Ekran yenileme hızı",
                lang.reading(Some(refresh), "Hz"),
            );
        }
        if let Some(power) = text(&env["powerSource"]) {
            row(
                "Power source",
                "Güç kaynağı",
                match power {
                    "ac" => lang.get("AC power", "Şebeke gücü"),
                    "battery" => lang.get("Battery", "Pil"),
                    _ => lang.get("Unknown", "Bilinmiyor"),
                }
                .into(),
            );
        }
        if env["chromeEnergySaverPreference"] == "disabled" {
            row(
                "Chrome Energy Saver preference",
                "Chrome Enerji Tasarrufu tercihi",
                lang.get("Disabled", "Devre dışı").into(),
            );
        }
        if let Some(context) = repetition_context(&self.result) {
            row(
                "Comparison seed",
                "Karşılaştırma tohumu",
                context["seed"].to_string(),
            );
            row(
                "Repetition",
                "Tekrar",
                format!("{} / {}", context["repetition"], context["repetitions"]),
            );
            if let Some((count, [median, mean, deviation, cv])) = self.repetition_statistics {
                row(
                    "Comparable FPS repetitions",
                    "Karşılaştırılabilir FPS tekrarları",
                    format!("{count} / 3"),
                );
                row("Median FPS", "Ortanca FPS", lang.reading(median, "FPS"));
                row("Mean FPS", "Ortalama FPS", lang.reading(mean, "FPS"));
                row(
                    "Sample standard deviation",
                    "Örneklem standart sapması",
                    lang.reading(deviation, "FPS"),
                );
                row(
                    "Coefficient of variation",
                    "Değişim katsayısı",
                    lang.reading(cv, "%"),
                );
            }
        }
        row(
            "Average target CPU",
            "Ortalama hedef CPU",
            lang.reading(self.cpu, "%"),
        );
        if let Some(reason) = lang.reason(&m["cpu"]["reason"]) {
            row("CPU status", "CPU durumu", reason);
        }
        row(
            "Average target RAM",
            "Ortalama hedef RAM",
            lang.reading(self.ram, "MiB"),
        );
        if let Some(reason) = lang.reason(&m["ram"]["reason"]) {
            row("RAM status", "RAM durumu", reason);
        }
        row(
            "Process samples",
            "Süreç örnekleri",
            self.sample_count.to_string(),
        );
        row(
            "CPU scope",
            "CPU kapsamı",
            lang.get(
                "Target process tree’s share of all logical processors",
                "Hedef süreç ağacının tüm mantıksal işlemcilerdeki payı",
            )
            .into(),
        );
        row(
            "RAM scope",
            "RAM kapsamı",
            lang.get(
                "Private working set of the target process tree",
                "Hedef süreç ağacının özel çalışma kümesi",
            )
            .into(),
        );
        if let Some(resources) = resources {
            for (id, stats) in resources.cores() {
                row(
                    "Host logical processor (all system activity)",
                    "Sistemin mantıksal işlemcisi (tüm sistem etkinliği)",
                    format!("{id} · {}", stats.reading(lang)),
                );
            }
        } else {
            row(
                "Resource load during measurement",
                "Ölçüm sırasındaki kaynak kullanımı",
                lang.get(
                    "This archive has no per-processor or target-thread readings and no synchronized GPU time series.",
                    "Bu arşivde mantıksal işlemci ve hedef iş parçacığı okumaları ile eşzamanlı GPU serisi yok.",
                )
                .into(),
            );
        }
        facts
    }
}

fn capture_within_limit(capture: &Value) -> bool {
    capture["width"]
        .as_u64()
        .unwrap_or(0)
        .saturating_mul(capture["height"].as_u64().unwrap_or(0))
        <= MAX_CAPTURE_PIXELS
}

pub fn load(root: &Path) -> Inventory {
    let mut inventory = Inventory::default();
    let mut skipped = 0;
    for run in verified_runs(root, false, &mut skipped) {
        match Run::from_result(run.path, run.data) {
            Some(run) => inventory.runs.push(run),
            None => inventory.skipped += 1,
        }
    }
    inventory.skipped += skipped;
    inventory.runs.sort_unstable_by(chronological);
    let contexts: Vec<_> = inventory
        .runs
        .iter()
        .map(|run| repetition_context(&run.result))
        .collect();
    let mut groups: BTreeMap<&str, BTreeMap<u64, Vec<f64>>> = BTreeMap::new();
    for (run, context) in inventory.runs.iter().zip(&contexts) {
        if let (Some(fps), Some(context)) = (run.fps, context) {
            if context["eligible"] == true {
                let group = context["group"].as_str().unwrap();
                let repetition = context["repetition"].as_u64().unwrap();
                groups
                    .entry(group)
                    .or_default()
                    .entry(repetition)
                    .or_default()
                    .push(fps);
            }
        }
    }
    for (run, context) in inventory.runs.iter_mut().zip(&contexts) {
        if let Some(context) = context {
            let mut samples: Vec<_> = groups
                .get(context["group"].as_str().unwrap())
                .into_iter()
                .flat_map(|group| group.values())
                .filter_map(|values| (values.len() == 1).then_some(values[0]))
                .collect();
            samples.sort_by(f64::total_cmp);
            let count = samples.len();
            let mut statistics = [None; 4];
            if count > 0 {
                let mean = samples.iter().sum::<f64>() / count as f64;
                statistics[0] = Some((samples[(count - 1) / 2] + samples[count / 2]) / 2.0);
                statistics[1] = Some(mean);
                if count > 1 {
                    let deviation = (samples
                        .iter()
                        .map(|value| (value - mean).powi(2))
                        .sum::<f64>()
                        / (count - 1) as f64)
                        .sqrt();
                    statistics[2] = Some(deviation);
                    statistics[3] = (mean > 0.0).then(|| 100.0 * deviation / mean);
                }
            }
            run.repetition_statistics = Some((count, statistics));
        }
    }
    inventory
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub enum Sort {
    #[default]
    Newest,
    Oldest,
    Metric(usize, bool),
}

fn chronological(left: &Run, right: &Run) -> Ordering {
    right
        .recorded
        .cmp(&left.recorded)
        .then_with(|| left.id.cmp(&right.id))
}

impl Sort {
    pub fn compare(self, left: &Run, right: &Run) -> Ordering {
        match self {
            Self::Newest => chronological(left, right),
            Self::Oldest => option_order(left.recorded, right.recorded, false)
                .then_with(|| left.id.cmp(&right.id)),
            Self::Metric(index, reverse) => {
                let a = [left.fps, left.cpu, left.ram][index];
                let b = [right.fps, right.cpu, right.ram][index];
                option_order(a, b, reverse).then_with(|| chronological(left, right))
            }
        }
    }
}

fn option_order<T: PartialOrd>(left: Option<T>, right: Option<T>, reverse: bool) -> Ordering {
    match (left, right) {
        (Some(a), Some(b)) => {
            let order = a.partial_cmp(&b).unwrap_or(Ordering::Equal);
            if reverse {
                order.reverse()
            } else {
                order
            }
        }
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => Ordering::Equal,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn comparison_result() -> Value {
        let luid = "0x00000000_0x00000001";
        json!({
            "benchmarkSuite": {"id":"d84a8f64-dc28-4380-a86c-3d5355af3721"},
            "settings": {"comparison":{"seed":4,"repetition":1,"repetitions":3}},
            "metrics": {
                "status":"complete", "display":{"changed":false},
                "gpu":{"status":"observed","adapters":[{"luid":luid,"name":"Test GPU"}],
                    "observedEvidence":{"source":"PDH.GPU Engine.engtype_3D+DXGI.AdapterLuid",
                        "adapters":[{"luid":luid,"sampleCount":1,"peakUtilizationPercent":40}]}},
                "timing":{"samplePeriodMs":1000},
                "fpsMethod":"custom", "applicationFrames":{"fps":24,"source":"jogl_display_complete"}
            }
        })
    }

    #[test]
    fn local_comparison_excludes_selected_retry_receipts() {
        let mut result = comparison_result();
        assert_eq!(repetition_context(&result).unwrap()["eligible"], true);
        result["benchmarkRetry"] =
            json!({"suiteId":"4ca7d5a9-64be-4242-a69e-2d3c06acfad6","slot":1});
        assert!(repetition_context(&result).is_none());
    }

    #[test]
    fn local_comparison_requires_gpu_evidence_and_foreground() {
        let mut result = comparison_result();
        result["metrics"]["display"]["reason"] = "target_window_not_foreground".into();
        assert_eq!(repetition_context(&result).unwrap()["eligible"], false);
        result["metrics"]["display"]["reason"] = Value::Null;
        result["settings"]["requestedAdapter"]["luid"] = "0x00000000_0x00000002".into();
        assert_eq!(repetition_context(&result).unwrap()["eligible"], false);
        result["settings"]["requestedAdapter"] = Value::Null;
        result["metrics"]["gpu"]["observedEvidence"] = Value::Null;
        assert_eq!(repetition_context(&result).unwrap()["eligible"], false);
    }

    #[test]
    fn local_pinned_comparisons_require_the_same_period_and_sample_period() {
        let mut first = comparison_result();
        let mut later = first.clone();
        let group = |result: &Value| repetition_context(result).unwrap()["group"].clone();
        later["metrics"]["timing"]["samplePeriodMs"] = 2000.into();
        assert_eq!(group(&first), group(&later));

        first["benchmarkPeriod"] = json!({"sprintId":"one","releaseId":"first","bundleId":"a"});
        later["benchmarkPeriod"] = first["benchmarkPeriod"].clone();
        assert_ne!(group(&first), group(&later));
        later["metrics"]["timing"]["samplePeriodMs"] = 1000.into();
        assert_eq!(group(&first), group(&later));
        later["benchmarkPeriod"]["releaseId"] = "second".into();
        assert_ne!(group(&first), group(&later));
    }

    #[test]
    fn sparse_fps_displays_differently_from_zero_and_missing() {
        let sparse = 1000.0 / 600_000.0;
        assert_eq!(Language::English.reading(Some(sparse), "FPS"), "<0.01 FPS");
        assert_eq!(Language::Turkish.reading(Some(sparse), "FPS"), "<0,01 FPS");
        assert_eq!(Language::English.reading(Some(0.0), "FPS"), "0 FPS");
        assert_eq!(Language::English.reading(None, "FPS"), "Unavailable");
        let mut observed = run(Value::Null, None, Value::Null);
        observed.observed_frames = Some((1, 15_000));
        assert_eq!(observed.fps_text(Language::Turkish, true), "≥ 0,0666 FPS");
        assert_eq!(observed.fps_text(Language::English, false), "≥ 0.0666");
    }

    fn run(gpu: Value, requested: Option<&str>, fps: Value) -> Run {
        let mut settings = json!({"warmupMs": 3000, "durationMs": 4000, "captureMs": 3000});
        if let Some(name) = requested {
            settings["requestedAdapter"] = json!({"name": name});
        }
        Run::from_result(
            PathBuf::new(),
            json!({
                "runId": "d84a8f64-dc28-4380-a86c-3d5355af3721",
                "settings": settings,
                "metrics": {"gpu": gpu, "hudFps": {"fps": fps}}
            }),
        )
        .unwrap()
    }

    #[test]
    fn unavailable_fps_retains_the_target_failure_reason() {
        let mut run = run(Value::Null, None, Value::Null);
        let metrics = &mut run.result["metrics"];
        metrics["fpsMethod"] = "custom".into();
        metrics["applicationFrames"] = json!({"reason":"custom_measurement_incomplete"});
        metrics["reason"] = "target_ready_timeout".into();
        assert!(run.facts(Language::English).contains(&(
            "FPS status",
            "The target did not become ready in time.".into()
        )));
    }

    #[test]
    fn known_fps_outcomes_are_distinct_from_missing_telemetry() {
        let key = |metrics: Value| fps_diagnostic(&metrics).map(FpsDiagnostic::key);
        let missing = json!({
            "fpsMethod": "custom", "applicationFrames": {"reason":"custom_frame_report_missing"}
        });
        assert_eq!(key(missing.clone()), Some("missingCustomReport"));
        let mut startup = missing.clone();
        startup["reason"] = "target_ready_timeout".into();
        assert_eq!(key(startup), Some("startupTimeout"));
        let mut exit = missing;
        exit["reason"] = "target_exited_early".into();
        assert_eq!(key(exit.clone()), Some("exitedBeforeMeasurement"));
        exit["timing"] = json!({"elapsedMs": 2100});
        assert_eq!(key(exit), Some("exitedEarly"));

        let mut custom = json!({
            "fpsMethod": "custom", "applicationFrames": {"count":0, "fps":0.0, "windowMs":20000}
        });
        assert_eq!(key(custom.clone()), Some("zeroCompletedFrames"));
        custom["applicationFrames"]["fps"] = 0.001.into();
        assert_eq!(key(custom), None);
        assert_eq!(
            key(json!({"fpsMethod":"custom", "applicationFrames":{"fps":0}})),
            None
        );
        assert_eq!(
            key(json!({"fpsMethod":"presentmon", "frames":{"reason":"presentmon_access_denied"}})),
            None
        );
        assert_eq!(key(json!({"hudFps":{"fps":0}})), None);
    }

    #[test]
    fn independent_evidence_keeps_its_source_and_counts() {
        let mut metrics = json!({
            "targetLiveness": {
                "source": "chrome_cdp_renderer_main_thread", "status": "unresponsive",
                "samples": 8, "unresponsiveSamples": 3, "reason": null
            },
            "gpu": {
                "renderer": {"status": "verified", "adapterLuid": "A"},
                "observedEvidence": {
                    "source": "PDH.GPU Engine.engtype_3D+DXGI.AdapterLuid",
                    "adapters": [
                        {"luid":"B", "sampleCount":4, "peakUtilizationPercent":70},
                        {"luid":"a", "sampleCount":2, "peakUtilizationPercent":30}
                    ]
                }
            }
        });
        let probe = target_liveness(&metrics).unwrap();
        assert_eq!(
            probe.message(Language::English),
            "Chrome renderer main thread · Did not respond to 3 of 8 checks during measurement."
        );
        assert_eq!(gpu_engine_peak(&metrics).unwrap().percent, 30.0);
        let mut responsive_fps = run(Value::Null, None, json!(60));
        responsive_fps.result["metrics"]["targetLiveness"] = metrics["targetLiveness"].clone();
        assert_eq!(
            responsive_fps.diagnostics(Language::Turkish).unwrap().0,
            "Ölçüm sırasında Chrome sayfası yanıt vermedi"
        );
        responsive_fps.result["metrics"]["hudFps"]["fps"] = Value::Null;
        responsive_fps.result["metrics"]["reason"] = "target_ready_timeout".into();
        assert_eq!(
            responsive_fps.diagnostics(Language::English).unwrap().0,
            "Startup timed out"
        );
        metrics["targetLiveness"]["unresponsiveSamples"] = 1.into();
        assert!(target_liveness(&metrics).is_none());
        metrics["targetLiveness"]["unresponsiveSamples"] = 9.into();
        assert!(target_liveness(&metrics).is_none());
        metrics["targetLiveness"]["status"] = "unknown".into();
        metrics["targetLiveness"]["unresponsiveSamples"] = 1.into();
        assert!(target_liveness(&metrics).is_none());
        metrics["targetLiveness"]["reason"] = "target_liveness_insufficient_evidence".into();
        assert!(target_liveness(&metrics).is_some());
        metrics["gpu"]["renderer"]["adapterLuid"] = "c".into();
        assert!(gpu_engine_peak(&metrics).is_none());
        assert!(target_liveness(&json!({})).is_none());
    }

    #[test]
    fn gpu_uses_verified_renderer_then_observed_model() {
        let verified = run(
            json!({
                "observed": "other GPU",
                "renderer": {"status": "verified", "adapterLuid": "a"},
                "adapters": [{"luid": "A", "name": "renderer GPU"}]
            }),
            Some("requested-only"),
            json!(60),
        );
        assert_eq!(verified.gpu, GpuModel::Measured("renderer GPU".into()));
        let observed = run(
            json!({
                "observed": "other GPU",
                "renderer": {"status": "unverified", "adapterLuid": "a"},
                "adapters": [{"luid": "A", "name": "renderer GPU"}]
            }),
            Some("requested-only"),
            json!(20),
        );
        assert_eq!(observed.gpu, GpuModel::Measured("other GPU".into()));
        let unknown = run(json!({"requested": "discrete"}), None, Value::Null);
        assert_eq!(unknown.gpu, GpuModel::Unknown);
        assert!(unknown
            .facts(Language::English)
            .contains(&("Configured duration", "4 s".into())));
        assert!(unknown
            .facts(Language::Turkish)
            .contains(&("Ayarlanan ısınma", "3 s".into())));
    }

    #[test]
    fn requested_gpu_has_its_own_filter_identity_and_localized_label() {
        let name = "Intel(R) UHD Graphics 630";
        let requested = run(
            json!({"requested": "integrated", "requestedAdapterStatus": "unverified"}),
            Some(name),
            Value::Null,
        );
        let measured = run(json!({"observed": name}), Some(name), Value::Null);
        assert_eq!(requested.gpu, GpuModel::Requested(name.into()));
        assert_ne!(requested.gpu, measured.gpu);
        assert_eq!(measured.gpu.label(Language::English), name);
        assert_eq!(
            requested.gpu.label(Language::English),
            "Intel(R) UHD Graphics 630 (requested, unverified)"
        );
        assert_eq!(
            requested.gpu.label(Language::Turkish),
            "Intel(R) UHD Graphics 630 (istendi, doğrulanmadı)"
        );
        let facts = requested.facts(Language::English);
        assert!(facts.contains(&("Requested GPU", name.into())));
        assert!(facts.contains(&("Renderer GPU", "Unknown".into())));
        assert!(facts.contains(&("Observed GPU", "Unavailable".into())));
        assert!(facts.contains(&("GPU verification", "Unverified".into())));
    }

    #[test]
    fn sortable_metrics_keep_missing_readings_last_in_both_directions() {
        let high = run(Value::Null, None, json!(60));
        let low = run(Value::Null, None, json!(20));
        let missing = run(Value::Null, None, Value::Null);
        assert!(Sort::Metric(0, false).compare(&low, &high).is_lt());
        assert!(Sort::Metric(0, true).compare(&high, &low).is_lt());
        for reverse in [false, true] {
            assert!(Sort::Metric(0, reverse).compare(&low, &missing).is_lt());
        }
    }
}
