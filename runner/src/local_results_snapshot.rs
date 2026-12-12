use crate::{
    local_results::data::{
        fps_diagnostic, fps_reading, frame_times, gpu_engine_peak, logical_processors,
        observed_frames, repetition_context, target_liveness,
    },
    local_results::{archives::verified_runs, load},
    package, Result,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Write},
    path::Path,
};

const TEMPLATE: &str = include_str!("../../local-dashboard/index.html");
const STYLE: &str = include_str!("../../local-dashboard/style.css");
const I18N: &str = include_str!("../../local-dashboard/i18n.js");
const TIMELINE: &str = include_str!("../../dashboard/timeline.js");
const APP: &str = include_str!("../../local-dashboard/app.js");
pub(super) const ICON_NAME: &str = "benchmark-studio.ico";
const ICON: &[u8] = include_bytes!("../../dashboard/benchmark-studio.ico");
const MAX_CAPTURE_PIXELS: u64 = 33_554_432;

pub fn write(root: &Path, destination: &Path, language: &str) -> Result<()> {
    let captures = destination.join("captures");
    fs::create_dir(&captures)?;

    let mut runs = Vec::new();
    let mut skipped = 0;
    for run in verified_runs(root, true, &mut skipped) {
        let id = run.id.to_string();
        let mut capture_name = None;
        let mut capture_too_large = false;
        if let Some(bytes) = run.capture {
            let (width, height) = package::png_size(&bytes).ok_or("missing capture dimensions")?;
            capture_too_large = width.saturating_mul(height) > MAX_CAPTURE_PIXELS;
            if !capture_too_large {
                let name = format!("{id}.png");
                write_new(&captures.join(&name), &bytes)?;
                capture_name = Some(name);
            }
        }
        runs.push(view_run(
            &run.data,
            &id,
            capture_name.as_deref(),
            capture_too_large,
        ));
    }

    let data = json!({ "language": language, "runs": runs, "skipped": skipped });
    write_new(&destination.join(ICON_NAME), ICON)?;
    write_new(
        &destination.join("index.html"),
        render_page(&data)?.as_bytes(),
    )?;
    Ok(())
}

fn write_new(path: &Path, data: &[u8]) -> io::Result<()> {
    let mut file = File::create_new(path)?;
    if let Err(error) = file.write_all(data) {
        drop(file);
        let _ = fs::remove_file(path);
        return Err(error);
    }
    Ok(())
}

fn short(value: &Value) -> Option<&str> {
    value
        .as_str()
        .filter(|text| text.encode_utf16().take(301).count() <= 300)
}

fn frame_timeline(metrics: &Value, duration: f64) -> Option<Value> {
    let source = &metrics["frameTimeline"];
    let start = source["startMs"].as_f64()?;
    let end = source["endMs"].as_f64()?;
    let times = source["frameMs"].as_array()?;
    let name = short(&source["source"])?;
    let complete = source["complete"].as_bool()?;
    if source["version"].as_u64() != Some(1)
        || name.is_empty()
        || !(0.0..=duration).contains(&start)
        || !(start..=duration).contains(&end)
        || times.len() > 65536
    {
        return None;
    }
    let mut previous = start;
    for time in times {
        let ms = time.as_u64()? as f64;
        if !(previous..=end).contains(&ms) {
            return None;
        }
        previous = ms;
    }
    Some(
        json!({"version":1,"source":name,"startMs":start,"endMs":end,"complete":complete,"frameMs":times}),
    )
}

fn probe_checks(metrics: &Value, duration: f64) -> Option<Vec<Value>> {
    target_liveness(metrics)?;
    let checks = metrics["targetLiveness"]["checks"].as_array()?;
    if checks.len() > 4096 {
        return None;
    }
    let mut previous = 0.0;
    checks
        .iter()
        .map(|check| {
            let start = check["startMs"].as_f64()?;
            let end = check["endMs"].as_f64()?;
            let outcome = check["outcome"].as_str()?;
            if !matches!(outcome, "response" | "timeout")
                || !(previous..=duration).contains(&start)
                || !(start..=duration).contains(&end)
            {
                return None;
            }
            previous = end;
            Some(json!({"startMs":start,"endMs":end,"outcome":outcome}))
        })
        .collect()
}

fn number(value: &Value) -> Option<&Value> {
    value
        .as_f64()
        .filter(|number| (0.0..1e20).contains(number))
        .map(|_| value)
}

fn array(value: &Value) -> impl Iterator<Item = &Value> {
    value.as_array().into_iter().flatten()
}

fn view_run(
    result: &Value,
    id: &str,
    capture_name: Option<&str>,
    capture_too_large: bool,
) -> Value {
    let metrics = &result["metrics"];
    let environment = &metrics["environment"];
    let display = &metrics["display"]["initial"];
    let viewport = &metrics["display"]["mapViewportAtReady"];
    let gpu = &metrics["gpu"];
    let requested = &result["settings"]["requestedAdapter"];
    let capture = &metrics["capture"];
    let hud = &metrics["hudFps"];
    let (fps_method, fps) = fps_reading(metrics);
    let renderer = &gpu["renderer"];
    let renderer_adapter = renderer["status"]
        .as_str()
        .filter(|state| state.eq_ignore_ascii_case("verified"))
        .and_then(|_| renderer["adapterLuid"].as_str().filter(|id| !id.is_empty()))
        .and_then(|id| {
            array(&gpu["adapters"]).find(|adapter| {
                adapter["luid"]
                    .as_str()
                    .is_some_and(|luid| luid.eq_ignore_ascii_case(id))
            })
        });
    let modules: Vec<_> = array(&environment["memoryModules"])
        .map(|module| {
            json!({
                "capacityBytes": number(&module["capacityBytes"]),
                "configuredSpeedMHz": number(&module["configuredSpeedMHz"])
            })
        })
        .collect();
    let adapters: Vec<_> = array(&gpu["adapters"])
        .filter_map(|adapter| short(&adapter["name"]).filter(|name| !name.is_empty()))
        .collect();
    let capture_reason = if capture_too_large {
        Some("local_capture_too_large")
    } else {
        short(&capture["reason"])
    };
    let mut run = json!({
        "id": id,
        "recordedUtc": short(&result["recordedUtc"]),
        "target": short(&result["target"]["id"]),
        "targetVersion": short(&result["target"]["version"]),
        "runtimeVersion": short(&result["runtime"]["version"]),
        "scenario": short(&result["scenario"]["id"]),
        "scenarioVersion": short(&result["scenario"]["version"]),
        "applicationId": short(&result["applicationId"]),
        "status": short(&metrics["status"]),
        "readyMs": number(&metrics["timing"]["readyMs"]),
        "durationMs": number(&metrics["timing"]["elapsedMs"]),
        "sampleCount": array(&metrics["samples"]).count(),
        "computer": short(&environment["computerName"]),
        "cpuModel": short(&environment["cpuName"]),
        "cpuPercent": number(&metrics["cpu"]["averagePercent"]),
        "cpuReason": short(&metrics["cpu"]["reason"]),
        "ramBytes": number(&metrics["ram"]["averageBytes"]),
        "ramReason": short(&metrics["ram"]["reason"]),
        "systemRamBytes": number(&environment["totalPhysicalBytes"]),
        "memoryModulesReason": short(&environment["memoryModulesReason"]),
        "memoryModules": modules,
        "gpu": short(&gpu["observed"]),
        "gpuPreference": short(&gpu["requested"]),
        "requestedGpu": short(&requested["name"]),
        "requestedGpuId": short(&requested["luid"]),
        "requestedGpuStatus": short(&gpu["requestedAdapterStatus"]),
        "gpuStatus": short(&gpu["status"]),
        "gpuReason": short(&gpu["reason"]),
        "gpuPreferenceReason": short(&gpu["preferenceReason"]),
        "rendererGpu": renderer_adapter.and_then(|adapter| short(&adapter["name"])),
        "rendererGpuReason": short(&renderer["reason"]),
        "gpuAdapters": adapters,
        "hud": (!hud.is_null()).then(|| json!({
            "fps": number(&hud["fps"]),
            "count": number(&hud["count"]),
            "attempts": number(&hud["attempts"]),
            "windowMs": number(&hud["windowMs"]),
            "reason": short(&hud["reason"])
        })),
        "screen": [number(&display["monitorWidth"]), number(&display["monitorHeight"])],
        "client": [number(&display["clientWidth"]), number(&display["clientHeight"])],
        "viewport": [number(&viewport["width"]), number(&viewport["height"])],
        "capture": capture_name,
        "captureAtMs": number(&capture["atMs"]),
        "capturePixelsReadAtMs": number(&capture["pixelsReadAtMs"]),
        "captureDimensions": [number(&capture["width"]), number(&capture["height"])],
        "captureReason": capture_reason
    });
    run["targetName"] = json!(short(&result["targetName"]));
    run["displayRefreshHz"] = json!(number(&environment["displayRefreshHz"]));
    run["powerSource"] = json!(short(&environment["powerSource"]));
    run["chromeEnergySaverPreference"] = json!(short(&environment["chromeEnergySaverPreference"]));
    run["repetition"] = json!(repetition_context(result));
    run["fpsDiagnostic"] = json!(fps_diagnostic(metrics).map(|diagnostic| diagnostic.key()));
    run["targetLiveness"] = json!(target_liveness(metrics));
    let duration = result["settings"]["durationMs"]
        .as_f64()
        .unwrap_or_default();
    run["frameTimeline"] = json!(frame_timeline(metrics, duration));
    run["probeChecks"] = json!(probe_checks(metrics, duration));
    run["gpuEnginePeak"] = json!(gpu_engine_peak(metrics));
    run["logicalProcessors"] = json!(logical_processors(metrics));
    let resources = load::report(metrics);
    run["resourceIntervals"] = json!(load::ResourceReport::intervals(resources.as_ref(), metrics));
    run["resourceLoad"] = json!(resources);
    run["fps"] = json!({
        "method": fps_method,
        "source": short(&fps["source"]),
        "scope": short(&fps["scope"]),
        "version": short(&fps["version"]),
        "fps": number(&fps["fps"]),
        "frameTimes": frame_times(fps_method, fps),
        "count": number(&fps["count"]),
        "attempts": number(&fps["attempts"]),
        "windowMs": number(&fps["windowMs"]),
        "reason": match metrics["reason"].as_str() {
            reason @ Some("target_ready_timeout" | "target_exited_early") if fps["fps"].is_null() => reason,
            _ => short(&fps["reason"]),
        }
    });
    if let Some((count, duration)) = observed_frames(result) {
        let reading = &mut run["fps"];
        reading["fps"] = json!(count as f64 * 1000.0 / duration as f64);
        reading["scope"] = json!("observed_frame_lower_bound");
        reading["count"] = json!(count);
        reading["windowMs"] = json!(duration);
    }
    for (key, setting) in [
        ("warmupMs", "warmupMs"),
        ("configuredDurationMs", "durationMs"),
        ("configuredCaptureMs", "captureMs"),
    ] {
        if let Some(value) = number(&result["settings"][setting]) {
            run[key] = value.clone();
        }
    }
    run
}

fn lf(value: &str) -> String {
    value.replace("\r\n", "\n").replace('\r', "\n")
}

fn render_page(data: &Value) -> Result<String> {
    let script = lf(&format!("{I18N}\n{TIMELINE}\n{APP}"));
    let hash = base64(&Sha256::digest(script.as_bytes()));
    let style = lf(STYLE);
    let data = serde_json::to_string(data)?
        .replace('<', "\\u003c")
        .replace('>', "\\u003e")
        .replace('&', "\\u0026");
    let template = lf(TEMPLATE);
    let mut page = String::with_capacity(template.len() + style.len() + script.len() + data.len());
    let mut remaining = template.as_str();
    while let Some((prefix, token)) = remaining.split_once("@@") {
        let (name, suffix) = token
            .split_once("@@")
            .ok_or("unclosed snapshot template token")?;
        page.push_str(prefix);
        page.push_str(match name {
            "SCRIPT_HASH" => &hash,
            "LOCAL_STYLE" => &style,
            "LOCAL_SCRIPT" => &script,
            "RESULT_DATA" => &data,
            _ => return crate::err(format!("unknown snapshot template token {name}")),
        });
        remaining = suffix;
    }
    page.push_str(remaining);
    Ok(page)
}

fn base64(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut encoded = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let first = chunk[0];
        let second = chunk.get(1).copied().unwrap_or(0);
        let third = chunk.get(2).copied().unwrap_or(0);
        let digits = [
            first >> 2,
            (first & 3) << 4 | second >> 4,
            (second & 15) << 2 | third >> 6,
            third & 63,
        ];
        for (index, digit) in digits.into_iter().enumerate() {
            encoded.push(if index > chunk.len() {
                '='
            } else {
                DIGITS[digit as usize] as char
            });
        }
    }
    encoded
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_prefix_counts_toward_the_full_window_without_a_final_counter() {
        let mut data = json!({
            "settings": { "durationMs": 20_000 },
            "metrics": { "status": "partial", "reason": "custom_frame_report_missing",
                "fpsMethod": "custom", "timing": {"elapsedMs": 20_010},
                "applicationFrames": { "source": "opengl_swap_complete", "reason": "custom_frame_report_missing",
                    "count": null, "fps": null, "windowMs": null },
                "frameTimeline": { "version": 1, "source": "opengl_swap_complete", "complete": false,
                    "startMs": 30, "endMs": 7000, "frameMs": [500, 3000] },
            }
        });
        let run = view_run(&data, "id", None, false);
        assert_eq!(run["fps"]["scope"], "observed_frame_lower_bound");
        assert_eq!(run["fps"]["fps"], 0.1);
        assert_eq!(run["fps"]["count"], 2);
        assert_eq!(run["fps"]["windowMs"], 20_000);
        assert_eq!(run["fpsDiagnostic"], "missingCustomReport");
        data["metrics"]["frameTimeline"]["frameMs"] = json!([]);
        assert!(view_run(&data, "id", None, false)["fps"]["fps"].is_null());
    }

    #[test]
    fn only_display_fields_are_retained_and_zero_is_a_reading() {
        let data = json!({
            "target": {"id": "demo", "privatePath": "secret"},
            "scenario": {"id": "🧪".repeat(151)},
            "settings": {"warmupMs": 0, "durationMs": 5000, "captureMs": false, "private": "secret"},
            "metrics": {
                "samples": [{"pid": 7}, {"pid": 9}],
                "cpu": {"averagePercent": -1},
                "ram": {"averageBytes": 1e20},
                "environment": {"memoryModules": [{"capacityBytes": 8, "serial": "secret"}]},
                "hudFps": {"fps": 0, "attempts": "10", "diagnostics": "secret"},
                "gpu": {
                    "observed": "fallback",
                    "renderer": {"status": "verified", "adapterLuid": "AB"},
                    "adapters": [{"name": "rendered", "luid": "ab"}, {"name": {"value": "secret"}}]
                }
            }
        });
        let run = view_run(&data, "test", None, true);
        assert_eq!(run["target"], "demo");
        assert!(run["scenario"].is_null());
        assert_eq!(run["warmupMs"], 0);
        assert_eq!(run["configuredDurationMs"], 5000);
        assert!(run.get("configuredCaptureMs").is_none());
        assert_eq!(run["sampleCount"], 2);
        assert!(run["cpuPercent"].is_null() && run["ramBytes"].is_null());
        assert_eq!(run["hud"]["fps"], 0);
        assert!(run["hud"]["attempts"].is_null());
        assert_eq!(run["gpu"], "fallback");
        assert_eq!(run["rendererGpu"], "rendered");
        assert_eq!(run["gpuAdapters"], json!(["rendered"]));
        assert_eq!(run["captureReason"], "local_capture_too_large");
        assert!(!run.to_string().contains("secret"));
        assert!(!run.to_string().contains("pid"));
    }

    #[test]
    fn template_data_cannot_close_the_script_or_expand_tokens() {
        assert_eq!(
            base64(&Sha256::digest(b"abc")),
            "ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0="
        );
        let data = json!({ "name": "</ScRiPt>&@@LOCAL_SCRIPT@@ é" });
        let page = render_page(&data).unwrap();
        let json = page
            .split_once("id=\"result-data\">")
            .unwrap()
            .1
            .split_once("</script>")
            .unwrap()
            .0;
        assert_eq!(serde_json::from_str::<Value>(json).unwrap(), data);
        assert!(json.contains("\\u003c/ScRiPt\\u003e\\u0026@@LOCAL_SCRIPT@@"));
        let script = page
            .split_once("<script type=\"module\">")
            .unwrap()
            .1
            .split_once("</script>")
            .unwrap()
            .0;
        assert!(!script.contains('\r'));
        assert!(page.contains(&format!(
            "'sha256-{}'",
            base64(&Sha256::digest(script.as_bytes()))
        )));
    }
}
