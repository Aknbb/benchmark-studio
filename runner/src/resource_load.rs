use serde_json::{json, Value};

#[derive(Clone, Default)]
struct Reading {
    weighted: f64,
    peak: f64,
    ms: f64,
    count: u32,
}

impl Reading {
    fn observe(&mut self, value: Option<f64>, ms: f64) {
        if let Some(pct) = value {
            self.weighted += pct * ms;
            self.peak = self.peak.max(pct);
            self.ms += ms;
            self.count += 1;
        }
    }

    fn json(&self) -> Value {
        json!({"meanPercent":(self.count > 0).then(|| (self.weighted / self.ms).min(100.0)),
            "peakPercent":(self.count > 0).then_some(self.peak),"validMs":self.ms,"count":self.count})
    }
}

fn pct(value: &Value) -> Option<f64> {
    value.as_f64().filter(|n| (0.0..=100.0).contains(n))
}

pub fn annotate(metrics: &mut Value, duration_ms: u64) {
    let load = &metrics["resourceLoad"];
    if load["version"].as_u64() != Some(1) {
        return;
    }
    let duration = duration_ms as f64;
    let renderer = &metrics["gpu"]["renderer"];
    let verified = renderer["status"] == "verified"
        && load["gpuAdapterLuid"]
            .as_str()
            .zip(renderer["adapterLuid"].as_str())
            .is_some_and(|(a, b)| a.eq_ignore_ascii_case(b));
    let mut logical =
        vec![Reading::default(); load["logicalProcessors"].as_array().map_or(0, Vec::len)];
    let (mut thread, mut gpu) = (Reading::default(), Reading::default());
    let mut last_end: f64 = 0.0;
    let (mut paired, mut gpu_ms, mut cpu_ms, mut both_ms) = (0.0, 0.0, 0.0, 0.0);
    let mut count = 0;
    let period = metrics["timing"]["samplePeriodMs"]
        .as_f64()
        .unwrap_or(1000.0);
    for sample in metrics["samples"].as_array().into_iter().flatten() {
        let (Some(end), Some(interval)) = (sample["atMs"].as_f64(), sample["intervalMs"].as_f64())
        else {
            continue;
        };
        let span = end.min(duration) - (end - interval).max(last_end);
        if span <= 0.0 {
            continue;
        }
        last_end = end.min(duration);
        for (i, core) in logical.iter_mut().enumerate() {
            core.observe(pct(&sample["cpuLogicalPercent"][i]), span);
        }
        let thread_pct = pct(&sample["targetThreadPercent"]);
        let gpu_pct = pct(&sample["gpu3dPercent"]).filter(|_| verified);
        thread.observe(thread_pct, span);
        gpu.observe(gpu_pct, span);
        if let (Some(t), Some(g), Some(job)) = (thread_pct, gpu_pct, pct(&sample["cpuPercent"])) {
            if interval > 2.5 * period {
                continue;
            }
            paired += span;
            count += 1;
            let cpu = t.max(job);
            if g >= 90.0 && cpu < 80.0 {
                gpu_ms += span;
            } else if cpu >= 90.0 && g < 80.0 {
                cpu_ms += span;
            } else if g >= 90.0 && cpu >= 90.0 {
                both_ms += span;
            }
        }
    }
    let stream = match metrics["fpsMethod"].as_str() {
        Some("custom") => &metrics["applicationFrames"],
        Some("presentmon") => &metrics["frames"],
        _ => &Value::Null,
    };
    let fps = stream["fps"].as_f64().filter(|_| {
        stream["reason"].is_null()
            && stream["windowMs"].as_f64() == Some(duration)
            && stream["count"].as_u64().is_some()
    });
    let near_refresh = fps
        .zip(metrics["environment"]["displayRefreshHz"].as_f64())
        .is_some_and(|(f, hz)| hz > 0.0 && (f - hz).abs() <= hz * 0.05);
    // Summed QPC-derived intervals can land a few ulps below an exact boundary.
    let enough = |ms: f64, threshold: f64| ms + 1e-6 >= threshold;
    let assessment = if !matches!(metrics["status"].as_str(), Some("complete" | "partial"))
        || matches!(
            metrics["reason"].as_str(),
            Some(
                "target_exited_early" | "custom_measurement_incomplete" | "Incomplete icon rounds"
            )
        )
        || metrics["timing"]["elapsedMs"].as_f64().unwrap_or_default() < duration
    {
        "insufficient_data"
    } else if metrics["targetLiveness"]["status"] == "unresponsive" {
        "unresponsive"
    } else if fps.is_none_or(|fps| fps <= 0.0) {
        "no_frames"
    } else if count < 3 || !enough(paired, 3000.0_f64.max(0.80 * duration)) {
        "insufficient_data"
    } else if near_refresh {
        "near_refresh"
    } else if enough(gpu_ms, 0.70 * duration) {
        "gpu_likely"
    } else if enough(cpu_ms, 0.70 * duration) {
        "cpu_likely"
    } else if enough(both_ms, 0.70 * duration) {
        "both_busy"
    } else {
        "no_clear_limit"
    };
    metrics["resourceLoad"]["assessment"] = json!(assessment);
    metrics["resourceLoad"]["summary"] = json!({
        "logicalCpu":logical.iter().map(Reading::json).collect::<Vec<_>>(),
        "targetThread":thread.json(),"gpu3d":gpu.json(),"pairedSamples":count,"pairedMs":paired,
        "gpuLimitedMs":gpu_ms,"cpuLimitedMs":cpu_ms,"bothBusyMs":both_ms
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn metrics(thread: f64, gpu: f64) -> Value {
        json!({"status":"complete","fpsMethod":"custom","applicationFrames":{"fps":1,"count":4,"windowMs":4000},
            "resourceLoad":{"version":1,"logicalProcessors":["0:0","0:1"],"gpuAdapterLuid":"A"},
            "gpu":{"renderer":{"status":"verified","adapterLuid":"a"}},"timing":{"elapsedMs":4000,"samplePeriodMs":1000},
            "samples":(1..=4).map(|i| json!({"atMs":i*1000,"intervalMs":1000,"cpuPercent":8,
                "cpuLogicalPercent":[100,null],"targetThreadPercent":thread,"gpu3dPercent":gpu})).collect::<Vec<_>>()})
    }

    #[test]
    fn sustained_owned_load_is_required() {
        for (t, g, expected) in [
            (10., 95., "gpu_likely"),
            (95., 10., "cpu_likely"),
            (95., 95., "both_busy"),
            (30., 30., "no_clear_limit"),
            (85., 99., "no_clear_limit"),
        ] {
            let mut m = metrics(t, g);
            annotate(&mut m, 4000);
            assert_eq!(m["resourceLoad"]["assessment"], expected);
            assert!(m["resourceLoad"]["summary"]["logicalCpu"][1]["meanPercent"].is_null());
        }
        let mut m = metrics(95., 10.);
        m["samples"][1]["gpu3dPercent"] = Value::Null;
        annotate(&mut m, 4000);
        assert_eq!(m["resourceLoad"]["assessment"], "insufficient_data");
        assert_eq!(m["resourceLoad"]["summary"]["pairedMs"], 3000.0);
        m["targetLiveness"] = json!({"status":"unresponsive"});
        annotate(&mut m, 4000);
        assert_eq!(m["resourceLoad"]["assessment"], "unresponsive");
    }

    #[test]
    fn clipping_alignment_and_verified_gpu() {
        let mut m = metrics(95., 10.);
        m["samples"] = json!([
            {"atMs":1000,"intervalMs":1000,"targetThreadPercent":100},
            {"atMs":2500,"intervalMs":2000,"targetThreadPercent":0},
            {"atMs":4200,"intervalMs":1000,"targetThreadPercent":50}
        ]);
        annotate(&mut m, 4000);
        let s = &m["resourceLoad"]["summary"]["targetThread"];
        assert_eq!(s["validMs"], 3300.0);
        assert!((s["meanPercent"].as_f64().unwrap() - 140000.0 / 3300.0).abs() < 1e-8);
        let mut m = metrics(10., 99.);
        m["gpu"]["renderer"]["adapterLuid"] = json!("B");
        annotate(&mut m, 4000);
        assert_eq!(m["resourceLoad"]["summary"]["gpu3d"]["count"], 0);
        assert_eq!(m["resourceLoad"]["assessment"], "insufficient_data");
    }
}
