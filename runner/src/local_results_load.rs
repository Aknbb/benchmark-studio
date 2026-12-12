use super::data::Language;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;

const MAX_ROLLUP_MS: f64 = 600_000.001;
const MAX_TRACE_MS: f64 = 630_000.0;
const MAX_SAMPLES: usize = 4096;
const MAX_LOGICAL_PROCESSORS: usize = 256;

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ResourceStats {
    mean_percent: Option<f64>,
    peak_percent: Option<f64>,
    valid_ms: f64,
    count: usize,
}

impl ResourceStats {
    fn valid(&self) -> bool {
        if self.count == 0 {
            return self.mean_percent.is_none()
                && self.peak_percent.is_none()
                && self.valid_ms == 0.0;
        }
        self.count <= MAX_SAMPLES
            && self.valid_ms > 0.0
            && self.valid_ms <= MAX_ROLLUP_MS
            && self.mean_percent.is_some_and(valid_percent)
            && self.peak_percent.is_some_and(valid_percent)
    }

    pub(crate) fn reading(&self, lang: Language) -> String {
        if self.count == 0 {
            return lang.get("Unavailable", "Ölçülemedi").into();
        }
        let mean = lang.reading(self.mean_percent, "%");
        let peak = lang.reading(self.peak_percent, "%");
        let covered = lang.reading(Some(self.valid_ms / 1000.0), "s");
        match lang {
            Language::English => format!(
                "Time-weighted mean {mean} · Sampled peak {peak} · {} intervals over {covered}",
                self.count
            ),
            Language::Turkish => format!(
                "Süre ağırlıklı ortalama {mean} · Ölçülen tepe {peak} · {covered} içinde {} aralık",
                self.count
            ),
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ResourceSummary {
    logical_cpu: Vec<ResourceStats>,
    target_thread: ResourceStats,
    gpu3d: ResourceStats,
    paired_samples: usize,
    paired_ms: f64,
    gpu_limited_ms: f64,
    cpu_limited_ms: f64,
    both_busy_ms: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ResourceReport<'a> {
    version: u8,
    assessment: &'a str,
    logical_processors: Vec<&'a str>,
    gpu_adapter_luid: Option<&'a str>,
    summary: ResourceSummary,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ResourceInterval {
    at_ms: f64,
    interval_ms: f64,
    target_cpu_percent: Option<f64>,
    #[serde(rename = "ramMiB")]
    ram_mib: Option<f64>,
    target_thread_percent: Option<f64>,
    gpu3d_percent: Option<f64>,
    cpu_logical_percent: Option<Vec<Option<f64>>>,
}

fn valid_percent(value: f64) -> bool {
    (0.0..=100.0).contains(&value)
}

fn distance(value: &Value) -> Option<f64> {
    value
        .as_f64()
        .filter(|value| (0.0..=MAX_TRACE_MS).contains(value))
}

fn utilization(value: &Value) -> Option<f64> {
    value.as_f64().filter(|value| valid_percent(*value))
}

fn logical_id(id: &str) -> bool {
    let Some((group, index)) = id.split_once(':') else {
        return false;
    };
    group.len() <= 5
        && index.len() <= 2
        && group.parse::<u16>().is_ok()
        && index.parse::<u8>().is_ok_and(|index| index < 64)
}

fn valid_luid(luid: &str) -> bool {
    let Some((high, low)) = luid.split_once('_') else {
        return false;
    };
    [high, low].iter().all(|half| {
        let bytes = half.as_bytes();
        bytes.len() == 10
            && bytes[..2].eq_ignore_ascii_case(b"0x")
            && bytes[2..].iter().all(u8::is_ascii_hexdigit)
    })
}

pub(crate) fn report(metrics: &Value) -> Option<ResourceReport<'_>> {
    let evidence = &metrics["resourceLoad"];
    if evidence["version"].as_u64() != Some(1) {
        return None;
    }
    let mut assessment = evidence["assessment"].as_str()?;
    if !matches!(
        assessment,
        "gpu_likely"
            | "cpu_likely"
            | "both_busy"
            | "no_clear_limit"
            | "near_refresh"
            | "unresponsive"
            | "no_frames"
            | "insufficient_data"
    ) {
        return None;
    }
    let ids = evidence["logicalProcessors"].as_array()?;
    if ids.len() > MAX_LOGICAL_PROCESSORS {
        return None;
    }
    let mut seen = HashSet::new();
    let logical_processors = ids
        .iter()
        .map(|id| id.as_str().filter(|id| logical_id(id) && seen.insert(*id)))
        .collect::<Option<Vec<_>>>()?;
    let mut summary = ResourceSummary::deserialize(&evidence["summary"]).ok()?;
    if summary.logical_cpu.len() != logical_processors.len()
        || !summary.logical_cpu.iter().all(ResourceStats::valid)
        || !summary.target_thread.valid()
        || !summary.gpu3d.valid()
        || summary.paired_samples > MAX_SAMPLES
        || !(0.0..=MAX_ROLLUP_MS).contains(&summary.paired_ms)
        || ![
            summary.gpu_limited_ms,
            summary.cpu_limited_ms,
            summary.both_busy_ms,
        ]
        .iter()
        .all(|duration| (0.0..=summary.paired_ms).contains(duration))
    {
        return None;
    }
    let renderer = &metrics["gpu"]["renderer"];
    let gpu_adapter_luid = evidence["gpuAdapterLuid"].as_str().filter(|luid| {
        valid_luid(luid)
            && renderer["status"] == "verified"
            && renderer["adapterLuid"]
                .as_str()
                .is_some_and(|verified| luid.eq_ignore_ascii_case(verified))
    });
    if gpu_adapter_luid.is_none() {
        summary.gpu3d = ResourceStats::default();
        summary.paired_samples = 0;
        summary.paired_ms = 0.0;
        summary.gpu_limited_ms = 0.0;
        summary.cpu_limited_ms = 0.0;
        summary.both_busy_ms = 0.0;
        if matches!(
            assessment,
            "gpu_likely" | "cpu_likely" | "both_busy" | "no_clear_limit"
        ) {
            assessment = "insufficient_data";
        }
    }
    Some(ResourceReport {
        version: 1,
        assessment,
        logical_processors,
        gpu_adapter_luid,
        summary,
    })
}

impl ResourceReport<'_> {
    pub(crate) fn assessment(&self) -> &str {
        self.assessment
    }

    pub(crate) fn intervals(report: Option<&Self>, metrics: &Value) -> Vec<ResourceInterval> {
        metrics["samples"]
            .as_array()
            .into_iter()
            .flatten()
            .take(MAX_SAMPLES)
            .filter_map(|sample| {
                let at_ms = distance(&sample["atMs"])?;
                let interval_ms = distance(&sample["intervalMs"]).filter(|ms| *ms > 0.0)?;
                let target_cpu_percent = utilization(&sample["cpuPercent"]);
                let target_thread_percent =
                    report.and_then(|_| utilization(&sample["targetThreadPercent"]));
                let gpu3d_percent = report
                    .and_then(|r| r.gpu_adapter_luid)
                    .and_then(|_| utilization(&sample["gpu3dPercent"]));
                let cpu_logical_percent = sample["cpuLogicalPercent"]
                    .as_array()
                    .filter(|values| {
                        report.is_some_and(|r| values.len() == r.logical_processors.len())
                    })
                    .map(|values| values.iter().map(utilization).collect());
                Some(ResourceInterval {
                    at_ms,
                    interval_ms,
                    target_cpu_percent,
                    ram_mib: sample["ramBytes"]
                        .as_u64()
                        .map(|bytes| bytes as f64 / 1048576.0),
                    target_thread_percent,
                    gpu3d_percent,
                    cpu_logical_percent,
                })
            })
            .collect()
    }

    pub(crate) fn title(&self, lang: Language) -> &'static str {
        match self.assessment {
            "gpu_likely" => lang.get("Likely GPU limit", "Muhtemel darboğaz GPU"),
            "cpu_likely" => lang.get("Likely CPU limit", "Muhtemel darboğaz CPU"),
            "both_busy" => lang.get("CPU and GPU were both busy", "CPU ve GPU birlikte yoğundu"),
            "no_clear_limit" => lang.get(
                "No clear CPU or GPU limit",
                "Belirgin bir CPU veya GPU darboğazı belirlenemedi",
            ),
            "near_refresh" => lang.get(
                "FPS close to display refresh",
                "FPS ekran yenileme hızına yakın",
            ),
            "unresponsive" => lang.get(
                "Target responsiveness interrupted",
                "Hedefin yanıtı kesintiye uğradı",
            ),
            "no_frames" => lang.get(
                "Frame rate inconclusive for bottleneck assessment",
                "FPS ile darboğaz belirlenemedi",
            ),
            _ => lang.get(
                "Insufficient load evidence",
                "Darboğazı belirlemek için veri yetersiz",
            ),
        }
    }

    pub(crate) fn evidence(&self, lang: Language) -> String {
        let summary = &self.summary;
        let paired = lang.reading(Some(summary.paired_ms / 1000.0), "s");
        let localized_span = |value: f64| lang.reading(Some(value / 1000.0), "s");
        let span = match self.assessment {
            "gpu_likely" => localized_span(summary.gpu_limited_ms),
            "cpu_likely" => localized_span(summary.cpu_limited_ms),
            _ => localized_span(summary.both_busy_ms),
        };
        match (self.assessment, lang) {
            ("gpu_likely", Language::English) => format!("GPU at least 90% with CPU below 80% for {span} of {paired} paired measurement time."),
            ("gpu_likely", Language::Turkish) => format!("Eşleşen {paired} ölçümün {span} bölümünde GPU en az %90, CPU %80’in altındaydı."),
            ("cpu_likely", Language::English) => format!("Target CPU at least 90% with GPU below 80% for {span} of {paired} paired measurement time."),
            ("cpu_likely", Language::Turkish) => format!("Eşleşen {paired} ölçümün {span} bölümünde hedef CPU en az %90, GPU %80’in altındaydı."),
            ("both_busy", Language::English) => format!("CPU and GPU both reached 90% for {span} of {paired} paired measurement time. A single limiting resource is undetermined."),
            ("both_busy", Language::Turkish) => format!("Eşleşen {paired} ölçümün {span} bölümünde CPU ve GPU birlikte en az %90’a ulaştı. Tek bir darboğaz belirlenemedi."),
            ("near_refresh", _) => lang.get(
                "The measured frame rate is close to the display’s refresh rate.",
                "Ölçülen kare hızı, ekranın yenileme hızına yakın.",
            ).into(),
            ("unresponsive", _) => lang.get(
                "Independent response checks showed unresponsiveness.",
                "Bağımsız yanıt denetimlerinde hedef yanıt vermedi.",
            ).into(),
            ("no_frames", _) => lang.get(
                "The hardware assessment requires a final FPS reading above zero.",
                "Donanım değerlendirmesi için sıfırdan büyük bir son FPS değeri gerekiyor.",
            ).into(),
            ("no_clear_limit", Language::English) => format!(
                "Of {paired} with both measured, CPU pressure with GPU headroom lasted {}, GPU pressure with CPU headroom {}, and both busy {}.",
                localized_span(summary.cpu_limited_ms), localized_span(summary.gpu_limited_ms), localized_span(summary.both_busy_ms),
            ),
            ("no_clear_limit", Language::Turkish) => format!(
                "Eşleşen süre {paired}. Diğerinde kapasite varken CPU baskısı {}, GPU baskısı {}, ikisi birlikte {}.",
                localized_span(summary.cpu_limited_ms), localized_span(summary.gpu_limited_ms), localized_span(summary.both_busy_ms),
            ),
            _ => lang.get(
                "Paired CPU and GPU measurement coverage was insufficient for an estimate.",
                "CPU ve GPU’nun birlikte ölçüldüğü süre tahmin için yetersizdi.",
            ).into(),
        }
    }

    pub(crate) fn coverage(&self, lang: Language) -> String {
        let paired = lang.reading(Some(self.summary.paired_ms / 1000.0), "s");
        let count = self.summary.paired_samples;
        match lang {
            Language::English => format!("{count} paired intervals covering {paired}"),
            Language::Turkish => format!("{paired} süren {count} eşleşen aralık"),
        }
    }

    pub(crate) fn thread(&self) -> &ResourceStats {
        &self.summary.target_thread
    }

    pub(crate) fn gpu(&self) -> &ResourceStats {
        &self.summary.gpu3d
    }

    pub(crate) fn cores(&self) -> impl Iterator<Item = (&str, &ResourceStats)> {
        self.logical_processors
            .iter()
            .copied()
            .zip(&self.summary.logical_cpu)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn metrics() -> Value {
        json!({
            "gpu": {"renderer": {"status":"verified", "adapterLuid":"0X123456AB_0X123456CD"}},
            "resourceLoad": {
                "version": 1, "assessment":"gpu_likely", "logicalProcessors":["0:5","1:0"],
                "gpuAdapterLuid":"0x123456ab_0x123456cd",
                "summary":{
                    "logicalCpu":[
                        {"meanPercent":0.0,"peakPercent":0.0,"validMs":2000,"count":2},
                        {"meanPercent":null,"peakPercent":null,"validMs":0,"count":0}
                    ],
                    "targetThread":{"meanPercent":30.4,"peakPercent":40,"validMs":2000,"count":2},
                    "gpu3d":{"meanPercent":98.1,"peakPercent":100,"validMs":2000,"count":2},
                    "pairedSamples":2,"pairedMs":2000,"gpuLimitedMs":2000,"cpuLimitedMs":0,"bothBusyMs":0
                }
            },
            "samples":[
                {"atMs":1000, "intervalMs":1000, "targetThreadPercent":40, "gpu3dPercent":100},
                {"atMs":2000, "intervalMs":1000, "targetThreadPercent":null, "gpu3dPercent":0}
            ]
        })
    }

    #[test]
    fn host_and_target_stats_preserve_null_and_measured_zero() {
        let metrics = metrics();
        let report = report(&metrics).unwrap();
        assert_eq!(report.title(Language::English), "Likely GPU limit");
        assert!(report.evidence(Language::English).contains("2 s of 2 s"));
        let rows: Vec<_> = report.cores().collect();
        assert_eq!(rows[0].0, "0:5");
        assert!(rows[0].1.reading(Language::English).contains("mean 0%"));
        assert_eq!(rows[1].1.reading(Language::English), "Unavailable");
        let intervals = ResourceReport::intervals(Some(&report), &metrics);
        assert_eq!(intervals[1].target_thread_percent, None);
        assert_eq!(intervals[1].gpu3d_percent, Some(0.0));
    }

    #[test]
    fn adapter_mismatch_cannot_support_a_gpu_or_cpu_assessment() {
        let mut metrics = metrics();
        metrics["gpu"]["renderer"]["adapterLuid"] = "0x00000000_0x00000000".into();
        let report = report(&metrics).unwrap();
        assert_eq!(report.assessment(), "insufficient_data");
        assert_eq!(report.gpu().count, 0);
        assert_eq!(report.thread().count, 2);
        assert!(ResourceReport::intervals(Some(&report), &metrics)
            .iter()
            .all(|sample| sample.gpu3d_percent.is_none()));
        assert_eq!(report.cores().count(), 2);
    }

    #[test]
    fn time_selection_can_use_basic_samples_without_a_resource_report() {
        let samples = json!({"samples":[
            {"atMs": 100, "intervalMs": 100, "cpuPercent": 0, "gpu3dPercent": 99, "ramBytes": 1572864},
            {"atMs": 200, "intervalMs": 100, "ramBytes": null}
        ]});
        let rows = ResourceReport::intervals(None, &samples);
        assert_eq!(rows[0].target_cpu_percent, Some(0.0));
        assert_eq!(rows[0].gpu3d_percent, None);
        assert_eq!(rows[0].ram_mib, Some(1.5));
        assert_eq!(rows[1].ram_mib, None);
    }

    #[test]
    fn malformed_logical_processor_index_hides_unreliable_resource_rows() {
        let mut metrics = metrics();
        metrics["resourceLoad"]["logicalProcessors"][0] = "0:64".into();
        assert!(report(&metrics).is_none());
        assert!(report(&json!({})).is_none());
    }

    #[test]
    fn maximum_window_keeps_its_last_timer_sample_and_rounded_rollup() {
        let mut metrics = metrics();
        metrics["resourceLoad"]["summary"]["pairedMs"] = json!(600_000.000_000_1);
        metrics["resourceLoad"]["summary"]["logicalCpu"][0]["validMs"] = json!(600_000.000_000_1);
        metrics["samples"][1]["atMs"] = json!(600_010);
        metrics["samples"][1]["cpuLogicalPercent"] = json!([71.2, null]);
        let report = report(&metrics).unwrap();
        let intervals = ResourceReport::intervals(Some(&report), &metrics);
        assert_eq!(intervals[1].at_ms, 600_010.0);
        assert_eq!(
            intervals[1].cpu_logical_percent,
            Some(vec![Some(71.2), None])
        );
    }
}
