use crate::{err, Result};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

pub const FRAME_REPORT_GRACE_MS: u64 = 8000;
const FRAME_REPORT_GRACE: Duration = Duration::from_millis(FRAME_REPORT_GRACE_MS);
const FRAME_START_GRACE: Duration = Duration::from_millis(500);

struct FrameReportSession {
    run_id: String,
    token: String,
    source: String,
    started_at: Option<Instant>,
    issued_at: Option<Instant>,
    measurement: Option<FrameMeasurement>,
    timeline: Option<FrameTimeline>,
}

const MAX_FRAME_EVENTS: usize = 65_536;
const FRAME_BATCH_SIZE: usize = 128;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FrameProgress {
    run_id: String,
    token: String,
    source: String,
    start_ms: u64,
    offset: usize,
    through_ms: u64,
    closed: bool,
    frame_ms: Vec<u64>,
}

struct FrameTimeline {
    start_ms: u64,
    through_ms: u64,
    closed: bool,
    frames: Vec<u64>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FrameMeasurement {
    pub count: u32,
    pub frame_times: Option<FrameTimes>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FrameTimes {
    sample_count: u32,
    p50_ms: Option<f64>,
    p95_ms: Option<f64>,
    p99_ms: Option<f64>,
}

impl FrameTimes {
    fn valid(&self, count: u32, window_ms: u64) -> bool {
        let percentiles = [self.p50_ms, self.p95_ms, self.p99_ms];
        self.sample_count == count.saturating_sub(1)
            && percentiles
                .into_iter()
                .zip([1, 20, 100])
                .all(|(ms, minimum)| {
                    if self.sample_count < minimum {
                        ms.is_none()
                    } else {
                        ms.is_some_and(|ms| (0.0..window_ms as f64).contains(&ms))
                    }
                })
            && self.p50_ms.zip(self.p95_ms).is_none_or(|(a, b)| a <= b)
            && self.p95_ms.zip(self.p99_ms).is_none_or(|(a, b)| a <= b)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FrameReport {
    schema_version: u8,
    run_id: String,
    token: String,
    source: String,
    count: u32,
    window_ms: u64,
    frame_times: Option<FrameTimes>,
}

#[derive(Clone, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Round {
    pub index: u64,
    pub changed: u64,
    pub elapsed_us: u64,
    pub start_offset_ms: u64,
}

#[derive(Clone)]
struct Endpoint {
    root: PathBuf,
    dir: PathBuf,
    go_path: PathBuf,
    authority: String,
    bench: bool,
    icons: bool,
    duration: u64,
    scenario_file: Option<(String, Arc<[u8]>)>,
    stop: Arc<AtomicBool>,
    rounds: Arc<Mutex<BTreeMap<u64, Round>>>,
    viewport: Arc<Mutex<Option<(u32, u32)>>>,
    requested_viewport: Option<(u32, u32)>,
    frame_report: Option<Arc<Mutex<FrameReportSession>>>,
}

#[derive(Default)]
pub struct SessionProtocol<'a> {
    pub custom: Option<(&'a str, &'a str)>,
    pub viewport: Option<(u32, u32)>,
}

pub struct Session {
    state: Endpoint,
    worker: Option<thread::JoinHandle<()>>,
}

impl Session {
    pub fn new(
        root: &Path,
        dir: &Path,
        bench: bool,
        icons: bool,
        duration: u64,
        scenario_file: Option<(String, Vec<u8>)>,
        protocol: SessionProtocol<'_>,
    ) -> Result<Self> {
        let listener = TcpListener::bind("127.0.0.1:0")?;
        listener.set_nonblocking(true)?;
        let state = Endpoint {
            authority: listener.local_addr()?.to_string(),
            root: root.join("examples").canonicalize()?,
            dir: dir.into(),
            go_path: dir.join("go"),
            bench,
            icons,
            duration,
            scenario_file: scenario_file.map(|(path, bytes)| (path, bytes.into())),
            stop: Default::default(),
            rounds: Default::default(),
            viewport: Default::default(),
            requested_viewport: protocol.viewport,
            frame_report: if let Some((run_id, source)) = protocol.custom.filter(|_| bench) {
                uuid::Uuid::parse_str(run_id)?;
                if source.len() > 64
                    || !source
                        .as_bytes()
                        .first()
                        .is_some_and(u8::is_ascii_alphanumeric)
                    || !source
                        .bytes()
                        .all(|ch| ch.is_ascii_alphanumeric() || b"._-".contains(&ch))
                {
                    return err("invalid frame report source");
                }
                Some(Arc::new(Mutex::new(FrameReportSession {
                    run_id: run_id.into(),
                    token: crate::new_id()?.to_string(),
                    source: source.into(),
                    started_at: None,
                    issued_at: None,
                    measurement: None,
                    timeline: None,
                })))
            } else {
                None
            },
        };
        let server = state.clone();
        let worker = thread::spawn(move || {
            let active = Arc::new(AtomicUsize::new(0));
            let mut watch_go = server.frame_report.as_ref();
            while !server.stop.load(Ordering::Acquire) {
                if let Some(frame_report) = watch_go.filter(|_| server.go_path.is_file()) {
                    frame_report
                        .lock()
                        .unwrap()
                        .started_at
                        .get_or_insert_with(Instant::now);
                    watch_go = None;
                }
                match listener.accept() {
                    Ok((stream, _)) if active.load(Ordering::Relaxed) < 24 => {
                        let ep = server.clone();
                        let count = active.clone();
                        count.fetch_add(1, Ordering::Relaxed);
                        thread::spawn(move || {
                            let _ = ep.handle(stream);
                            count.fetch_sub(1, Ordering::Relaxed);
                        });
                    }
                    Ok(_) => (),
                    Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(2))
                    }
                    Err(_) => break,
                }
            }
        });
        Ok(Self {
            state,
            worker: Some(worker),
        })
    }
    pub fn url(&self) -> String {
        format!("http://{}", self.state.authority)
    }
    pub fn viewport(&self) -> Option<(u32, u32)> {
        *self.state.viewport.lock().unwrap()
    }
    pub fn frame_report(&self) -> Option<FrameMeasurement> {
        self.state
            .frame_report
            .as_ref()?
            .lock()
            .unwrap()
            .measurement
    }
    pub fn rounds(&self) -> Vec<Round> {
        self.state
            .rounds
            .lock()
            .unwrap()
            .values()
            .cloned()
            .collect()
    }

    pub fn frame_timeline(&self, final_count: Option<u32>) -> Option<serde_json::Value> {
        let session = self.state.frame_report.as_ref()?.lock().unwrap();
        let trace = session.timeline.as_ref()?;
        if final_count.is_some_and(|count| {
            (count as usize) < trace.frames.len()
                || (trace.closed && count as usize != trace.frames.len())
        }) {
            return None;
        }
        let duration = self.state.duration;
        let frames: Vec<_> = trace
            .frames
            .iter()
            .map(|ms| trace.start_ms + ms)
            .take_while(|ms| *ms < duration)
            .collect();
        Some(
            serde_json::json!({"version":1,"source":session.source,"startMs":trace.start_ms,
            "endMs":(trace.start_ms + trace.through_ms).min(duration),
            "complete":trace.closed && final_count == u32::try_from(trace.frames.len()).ok(),
            "frameMs":frames}),
        )
    }
}
impl Drop for Session {
    fn drop(&mut self) {
        self.state.stop.store(true, Ordering::Release);
        if let Some(h) = self.worker.take() {
            let _ = h.join();
        }
    }
}

fn response(stream: &mut TcpStream, code: &str, mime: &str, body: &[u8]) -> Result<()> {
    response_with_headers(stream, code, mime, "", body)
}

fn response_with_headers(
    stream: &mut TcpStream,
    code: &str,
    mime: &str,
    headers: &str,
    body: &[u8],
) -> Result<()> {
    response_head(stream, code, mime, headers, body.len() as u64)?;
    Ok(stream.write_all(body)?)
}

fn response_head(
    stream: &mut TcpStream,
    code: &str,
    mime: &str,
    headers: &str,
    size: u64,
) -> Result<()> {
    write!(stream,"HTTP/1.1 {code}\r\nContent-Type: {mime}\r\nContent-Length: {size}\r\nCache-Control: no-store\r\nConnection: close\r\nX-Content-Type-Options: nosniff\r\n{headers}\r\n")?;
    Ok(())
}

fn asset_mime(path: &Path) -> Option<&'static str> {
    Some(match path.extension()?.to_str()? {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css",
        "tsv" | "cfg" | "csv" | "txt" => "text/plain; charset=utf-8",
        "json" => "application/json",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "wasm" => "application/wasm",
        "ktx2" => "image/ktx2",
        _ => return None,
    })
}

impl Endpoint {
    fn start(&self, stream: &mut TcpStream) -> Result<()> {
        while !self.go_path.is_file() {
            if self.stop.load(Ordering::Acquire) || self.dir.join("cancel").is_file() {
                return err("stopped");
            }
            thread::sleep(Duration::from_millis(2));
        }
        let mut headers = String::new();
        if let Some(frame_report) = &self.frame_report {
            let mut frame_report = frame_report.lock().unwrap();
            if frame_report
                .started_at
                .get_or_insert_with(Instant::now)
                .elapsed()
                > FRAME_START_GRACE
                || self.dir.join("cancel").is_file()
            {
                return response(stream, "409 Conflict", "text/plain", b"start window closed");
            }
            frame_report.issued_at.get_or_insert_with(Instant::now);
            headers = format!("X-Benchmark-Run-Id: {}\r\nX-Benchmark-Frame-Token: {}\r\nX-Benchmark-Frame-Source: {}\r\nX-Benchmark-Frame-Times: 1\r\n", frame_report.run_id, frame_report.token, frame_report.source);
            // This wall-clock anchor is sampled beside QPC zero by the collector.
            // Targets use it once, then timestamp completions monotonically.
            if let Some(epoch) = fs::read_to_string(self.dir.join("timeline-origin-ms"))
                .ok()
                .and_then(|value| value.trim().parse::<u64>().ok())
            {
                headers.push_str(&format!("X-Benchmark-Timeline-Origin-Ms: {epoch}\r\n"));
            }
        }
        response_with_headers(
            stream,
            "200 OK",
            "text/plain",
            &headers,
            self.duration.to_string().as_bytes(),
        )
    }

    fn accept_frame_report(
        &self,
        frame_report: &Mutex<FrameReportSession>,
        body: &[u8],
    ) -> Result<&'static str> {
        let Ok(report) = serde_json::from_slice::<FrameReport>(body) else {
            return Ok("400 Bad Request");
        };
        let mut session = frame_report.lock().unwrap();
        if report.schema_version != 1
            || report.window_ms != self.duration
            || report
                .frame_times
                .is_some_and(|times| !times.valid(report.count, report.window_ms))
        {
            return Ok("400 Bad Request");
        }
        if report.run_id != session.run_id
            || report.token != session.token
            || report.source != session.source
        {
            return Ok("403 Forbidden");
        }
        let elapsed = session.started_at.map(|start| start.elapsed());
        let duration = Duration::from_millis(self.duration);
        if session
            .issued_at
            .is_none_or(|issued| issued.elapsed() < duration)
            || elapsed.is_none_or(|elapsed| elapsed > duration + FRAME_REPORT_GRACE)
            || self.dir.join("cancel").is_file()
        {
            return Ok("409 Conflict");
        }
        let measurement = FrameMeasurement {
            count: report.count,
            frame_times: report.frame_times,
        };
        if let Some(accepted) = session.measurement {
            return Ok(if accepted == measurement {
                "200 OK"
            } else {
                "409 Conflict"
            });
        }
        fs::write(self.dir.join("frame-report-ready"), b"")?;
        session.measurement = Some(measurement);
        Ok("200 OK")
    }

    fn accept_frame_progress(
        &self,
        state: &Mutex<FrameReportSession>,
        body: &[u8],
    ) -> &'static str {
        let Ok(batch) = serde_json::from_slice::<FrameProgress>(body) else {
            return "400 Bad Request";
        };
        let mut state = state.lock().unwrap();
        if batch.run_id != state.run_id
            || batch.token != state.token
            || batch.source != state.source
        {
            return "403 Forbidden";
        }
        let duration = self.duration;
        if batch.start_ms >= duration
            || batch.through_ms > duration
            || (batch.closed && batch.through_ms != duration)
            || batch.frame_ms.len() > FRAME_BATCH_SIZE
            || batch.offset.saturating_add(batch.frame_ms.len()) > MAX_FRAME_EVENTS
            || !batch.frame_ms.is_sorted()
            || batch
                .frame_ms
                .last()
                .is_some_and(|last| *last > batch.through_ms || *last >= duration)
        {
            return "400 Bad Request";
        }
        if state.issued_at.is_none()
            || state.started_at.is_none_or(|start| {
                let elapsed = start.elapsed();
                elapsed > Duration::from_millis(duration) + FRAME_REPORT_GRACE ||
                    // Anchor resolution and observation of the collector's go marker
                    // add a little clock uncertainty, particularly under GPU stress.
                    u128::from(batch.start_ms + batch.through_ms) > elapsed.as_millis() + 250
            })
            || self.dir.join("cancel").is_file()
        {
            return "409 Conflict";
        }
        if state.timeline.is_none() && batch.offset != 0 {
            return "409 Conflict";
        }
        let trace = state.timeline.get_or_insert_with(|| FrameTimeline {
            start_ms: batch.start_ms,
            through_ms: 0,
            closed: false,
            frames: Vec::new(),
        });
        if trace.start_ms != batch.start_ms {
            return "409 Conflict";
        }
        let end = batch.offset + batch.frame_ms.len();
        if batch.offset < trace.frames.len() || trace.closed || batch.through_ms < trace.through_ms
        {
            return if trace.frames.get(batch.offset..end) == Some(&batch.frame_ms[..])
                && batch.through_ms <= trace.through_ms
                && (!batch.closed || trace.closed)
            {
                "200 OK"
            } else {
                "409 Conflict"
            };
        }
        if batch.offset != trace.frames.len()
            || batch
                .frame_ms
                .first()
                .is_some_and(|ms| *ms < trace.through_ms)
        {
            return "409 Conflict";
        }
        trace.frames.extend(batch.frame_ms);
        trace.through_ms = batch.through_ms;
        trace.closed = batch.closed;
        "200 OK"
    }

    fn handle(&self, mut stream: TcpStream) -> Result<()> {
        // Winsock can inherit FIONBIO from the listening socket. A Java POST can
        // arrive as separate header and body packets; wait for both on this worker.
        stream.set_nonblocking(false)?;
        stream.set_read_timeout(Some(Duration::from_secs(3)))?;
        stream.set_write_timeout(Some(Duration::from_secs(5)))?;
        let mut input = BufReader::new(stream.try_clone()?);
        let mut lines = Vec::new();
        let mut n = 0;
        loop {
            let mut line = String::new();
            let k = input.by_ref().take(8193).read_line(&mut line)?;
            n += k;
            if k == 0 || n > 16384 || k > 8192 {
                return err("invalid HTTP header");
            }
            if line == "\r\n" {
                break;
            }
            lines.push(line);
        }
        let Some(request) = lines.first() else {
            return err("empty request");
        };
        let mut parts = request.split_ascii_whitespace();
        let method = parts.next().unwrap_or("");
        let uri = parts.next().unwrap_or("");
        let (path, query) = uri.split_once('?').unwrap_or((uri, ""));
        let headers: Vec<_> = lines
            .iter()
            .skip(1)
            .filter_map(|l| l.trim_end().split_once(':'))
            .collect();
        let header = |key: &str| {
            headers
                .iter()
                .find(|(n, _)| n.eq_ignore_ascii_case(key))
                .map(|(_, v)| v.trim())
        };
        if header("Host") != Some(&self.authority)
            || header("Origin").is_some_and(|o| o != format!("http://{}", self.authority))
            || header("Sec-Fetch-Site") == Some("cross-site")
        {
            return response(&mut stream, "403 Forbidden", "text/plain", b"origin");
        }
        if path == "/v1/viewport-ready" && method == "GET" && self.requested_viewport.is_some() {
            return if self.dir.join("viewport-ready").is_file() {
                response(&mut stream, "200 OK", "text/plain", b"ready")
            } else {
                response(
                    &mut stream,
                    "425 Too Early",
                    "text/plain",
                    b"waiting for window",
                )
            };
        }
        if self.bench && path == "/start" && method == "GET" {
            if self.requested_viewport.is_some() && !self.dir.join("viewport-ready").is_file() {
                return response(
                    &mut stream,
                    "425 Too Early",
                    "text/plain",
                    b"waiting for window",
                );
            }
            let dimension = |name: &str| {
                query
                    .split('&')
                    .filter_map(|p| p.split_once('='))
                    .find(|(k, _)| *k == name)
                    .and_then(|(_, v)| v.parse::<u32>().ok())
                    .filter(|v| *v > 0 && *v <= 32768)
            };
            let ready = self.dir.join("ready");
            {
                let mut viewport = self.viewport.lock().unwrap();
                if self.requested_viewport.is_none() || !ready.is_file() {
                    *viewport = dimension("width").zip(dimension("height"));
                    fs::write(ready, b"")?;
                }
            }
            return self.start(&mut stream);
        }
        if let Some(frame_report) = &self.frame_report {
            if method == "GET" && path == "/v1/frame-start" {
                return self.start(&mut stream);
            }
            if method == "POST" && matches!(path, "/v1/frame-report" | "/v1/frame-progress") {
                let progress = path == "/v1/frame-progress";
                let limit = if progress { 2048 } else { 512 };
                let len = header("Content-Length")
                    .and_then(|v| v.parse::<usize>().ok())
                    .unwrap_or(0);
                if !(1..=limit).contains(&len)
                    || header("Transfer-Encoding").is_some()
                    || header("Content-Type") != Some("application/json")
                {
                    return response(&mut stream, "400 Bad Request", "text/plain", b"request");
                }
                let mut body = [0; 2048];
                input.read_exact(&mut body[..len])?;
                let status = if progress {
                    self.accept_frame_progress(frame_report, &body[..len])
                } else {
                    self.accept_frame_report(frame_report, &body[..len])?
                };
                return response(
                    &mut stream,
                    status,
                    "text/plain",
                    if status == "200 OK" { b"ok" } else { b"report" },
                );
            }
        }
        if self.bench && method == "POST" && path == "/draw-report" {
            // Older targets send one final draw report. Acknowledge it without using it as a measurement.
            let len = header("Content-Length")
                .and_then(|v| v.parse::<usize>().ok())
                .unwrap_or(0);
            if !(3..=32).contains(&len) {
                return response(&mut stream, "400 Bad Request", "text/plain", b"length");
            }
            input.read_exact(&mut [0; 32][..len])?;
            return response(&mut stream, "200 OK", "text/plain", b"ok");
        }
        if self.bench
            && self.icons
            && path == "/round"
            && method == "POST"
            && self.go_path.is_file()
        {
            let len = header("Content-Length")
                .and_then(|s| s.parse::<usize>().ok())
                .unwrap_or(0);
            if len == 0 || len > 120 {
                return response(&mut stream, "400 Bad Request", "text/plain", b"length");
            }
            let mut body = vec![0; len];
            input.read_exact(&mut body)?;
            let fields: Vec<u64> = std::str::from_utf8(&body)?
                .trim()
                .split(',')
                .map(str::parse)
                .collect::<std::result::Result<_, _>>()?;
            if let [index, changed, elapsed_us, start_offset_ms] = fields.as_slice() {
                if *index < self.duration.div_ceil(1000)
                    && *changed <= 10000
                    && *start_offset_ms >= *index * 1000
                    && *start_offset_ms < self.duration
                    && *elapsed_us <= 600_000_000
                {
                    self.rounds.lock().unwrap().entry(*index).or_insert(Round {
                        index: *index,
                        changed: *changed,
                        elapsed_us: *elapsed_us,
                        start_offset_ms: *start_offset_ms,
                    });
                    return response(&mut stream, "200 OK", "text/plain", b"ok");
                }
            }
            return response(&mut stream, "400 Bad Request", "text/plain", b"round");
        }
        if method == "GET" {
            if let Some((_, bytes)) = self.scenario_file.as_ref().filter(|(uri, _)| uri == path) {
                return response(&mut stream, "200 OK", "application/json", bytes);
            }
            if let Some(rel) = path.strip_prefix("/examples/") {
                if rel.split('/').all(|p| {
                    !p.is_empty()
                        && p != "."
                        && p != ".."
                        && p.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
                }) {
                    let file = self.root.join(rel);
                    if let Some(mime) = asset_mime(&file) {
                        if let Ok(file) = file.canonicalize() {
                            if file.starts_with(&self.root) && file.is_file() {
                                let source = fs::File::open(file)?;
                                let size = source.metadata()?.len();
                                response_head(&mut stream, "200 OK", mime, "", size)?;
                                std::io::copy(&mut source.take(size), &mut stream)?;
                                return Ok(());
                            }
                        }
                    }
                }
            }
        }
        response(&mut stream, "404 Not Found", "text/plain", b"not found")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serves_offline_browser_assets_with_their_content_types() -> Result<()> {
        let root = std::env::temp_dir().join(format!("benchmark-assets-test-{}", crate::new_id()?));
        let vendor = root.join("examples/viewer/vendor");
        fs::create_dir_all(&vendor)?;
        {
            let session = Session::new(&root, &root, false, false, 0, None, Default::default())?;
            let host = &session.state.authority;
            for (name, mime) in [
                ("Viewer.js", "text/javascript; charset=utf-8"),
                ("texture.jpg", "image/jpeg"),
                ("NotoSans.woff2", "font/woff2"),
                ("decoder.wasm", "application/wasm"),
            ] {
                fs::write(vendor.join(name), b"asset")?;
                let mut client = TcpStream::connect(host)?;
                client.set_read_timeout(Some(Duration::from_secs(3)))?;
                write!(
                    client,
                    "GET /examples/viewer/vendor/{name} HTTP/1.1\r\nHost: {host}\r\n\r\n"
                )?;
                let mut reply = String::new();
                client.read_to_string(&mut reply)?;
                assert!(reply.starts_with("HTTP/1.1 200 OK\r\n"));
                assert!(reply.contains(&format!("Content-Type: {mime}\r\n")));
                assert!(reply.ends_with("\r\n\r\nasset"));
            }
        }
        fs::remove_dir_all(root)?;
        Ok(())
    }

    #[test]
    fn declared_viewport_waits_for_window_and_keeps_first_draw_dimensions() -> Result<()> {
        let root =
            std::env::temp_dir().join(format!("benchmark-viewport-test-{}", crate::new_id()?));
        fs::create_dir_all(root.join("examples"))?;
        fs::write(root.join("go"), [])?;
        {
            let protocol = SessionProtocol {
                viewport: Some((1920, 1080)),
                ..Default::default()
            };
            let session = Session::new(&root, &root, true, false, 1000, None, protocol)?;
            let host = &session.state.authority;
            let get = |path: &str| -> Result<String> {
                let mut client = TcpStream::connect(host)?;
                client.set_read_timeout(Some(Duration::from_secs(3)))?;
                write!(client, "GET {path} HTTP/1.1\r\nHost: {host}\r\n\r\n")?;
                let mut reply = String::new();
                client.read_to_string(&mut reply)?;
                Ok(reply)
            };
            assert!(get("/v1/viewport-ready")?.starts_with("HTTP/1.1 425"));
            assert!(get("/start?width=1920&height=1080")?.starts_with("HTTP/1.1 425"));
            assert!(!root.join("ready").exists());
            fs::write(root.join("viewport-ready"), [])?;
            assert!(get("/v1/viewport-ready")?.starts_with("HTTP/1.1 200"));
            assert!(get("/start?width=1600&height=900")?.starts_with("HTTP/1.1 200"));
            assert!(get("/start?width=1920&height=1080")?.starts_with("HTTP/1.1 200"));
            assert_eq!(session.viewport(), Some((1600, 900)));
        }
        fs::remove_dir_all(root)?;
        Ok(())
    }

    #[test]
    fn obsolete_draw_reports_are_acknowledged_without_saving_measurements() -> Result<()> {
        let root = std::env::temp_dir().join(format!("benchmark-draw-test-{}", crate::new_id()?));
        fs::create_dir_all(root.join("examples"))?;
        {
            let session = Session::new(&root, &root, true, false, 1000, None, Default::default())?;
            let post = |body: &str| -> Result<String> {
                let host = &session.state.authority;
                let mut client = TcpStream::connect(host)?;
                write!(client, "POST /draw-report HTTP/1.1\r\nHost: {host}\r\nContent-Length: {}\r\n\r\n{body}", body.len())?;
                let mut reply = String::new();
                client.read_to_string(&mut reply)?;
                Ok(reply)
            };
            assert!(post("7,1000")?.starts_with("HTTP/1.1 200"));
            assert!(post("0,1000")?.starts_with("HTTP/1.1 200"));
            assert!(!root.join("draw-report-received").exists());
        }
        fs::remove_dir_all(root)?;
        Ok(())
    }
    #[test]
    fn delayed_round_body_is_read_once() -> Result<()> {
        let root = std::env::temp_dir().join(format!("mapbench-http-test-{}", crate::new_id()?));
        fs::create_dir(&root)?;
        fs::create_dir(root.join("examples"))?;
        fs::write(root.join("go"), [])?;
        {
            let session = Session::new(&root, &root, true, true, 1000, None, Default::default())?;
            for _ in 0..2 {
                let host = &session.state.authority;
                let mut client = TcpStream::connect(host)?;
                client.set_read_timeout(Some(Duration::from_secs(3)))?;
                let body = "0,10000,120,5";
                write!(
                    client,
                    "POST /round HTTP/1.1\r\nHost: {host}\r\nContent-Length: {}\r\n\r\n",
                    body.len()
                )?;
                thread::sleep(Duration::from_millis(70));
                client.write_all(body.as_bytes())?;
                let mut reply = String::new();
                client.read_to_string(&mut reply)?;
                assert!(reply.starts_with("HTTP/1.1 200 OK"));
            }
            assert_eq!(session.rounds().len(), 1);
        }
        fs::remove_file(root.join("go"))?;
        fs::remove_dir(root.join("examples"))?;
        fs::remove_dir(root)?;
        Ok(())
    }

    #[test]
    fn custom_report_is_run_bound_timed_and_retryable() -> Result<()> {
        let id = crate::new_id()?.to_string();
        let root = std::env::temp_dir().join(format!("benchmark-frame-test-{id}"));
        fs::create_dir_all(root.join("examples"))?;
        fs::write(root.join("go"), [])?;
        {
            let source = "canvas2d_draw_complete";
            let session = Session::new(
                &root,
                &root,
                true,
                false,
                1000,
                None,
                SessionProtocol {
                    custom: Some((&id, source)),
                    ..Default::default()
                },
            )?;
            let host = &session.state.authority;
            let request = |request: &str| -> Result<String> {
                let mut client = TcpStream::connect(host)?;
                client.set_read_timeout(Some(Duration::from_secs(3)))?;
                client.write_all(request.as_bytes())?;
                let mut reply = String::new();
                client.read_to_string(&mut reply)?;
                Ok(reply)
            };
            let frame = session.state.frame_report.as_ref().unwrap();
            let token = frame.lock().unwrap().token.clone();
            let make_report = |token: &str, count: u32, duration: u64| {
                serde_json::json!({"schemaVersion":1,"runId":id,"token":token,"source":source,"count":count,"windowMs":duration}).to_string()
            };
            let post = |body: &str| {
                request(&format!("POST /v1/frame-report HTTP/1.1\r\nHost: {host}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}", body.len()))
            };
            assert!(post(&make_report(&token, 0, 1000))?.starts_with("HTTP/1.1 409"));
            let start = || {
                request(&format!(
                    "GET /v1/frame-start HTTP/1.1\r\nHost: {host}\r\n\r\n"
                ))
            };
            let started = start()?;
            assert!(started.starts_with("HTTP/1.1 200"));
            assert!(started.contains(&format!("X-Benchmark-Run-Id: {id}")));
            assert!(started.contains(&format!("X-Benchmark-Frame-Token: {token}")));
            assert!(started.contains("X-Benchmark-Frame-Times: 1"));
            assert!(!root.join("ready").is_file());
            assert!(post(&make_report(&token, 0, 1000))?.starts_with("HTTP/1.1 409"));
            {
                let elapsed = Instant::now() - Duration::from_millis(1000);
                let mut frame = frame.lock().unwrap();
                frame.started_at = Some(elapsed);
                frame.issued_at = Some(elapsed);
            }
            assert!(start()?.starts_with("HTTP/1.1 409"));
            assert!(post(&make_report("wrong", 0, 1000))?.starts_with("HTTP/1.1 403"));
            assert!(post(&make_report(&token, 0, 1001))?.starts_with("HTTP/1.1 400"));
            let mut mismatched: serde_json::Value =
                serde_json::from_str(&make_report(&token, 2, 1000))?;
            mismatched["frameTimes"] =
                serde_json::json!({"sampleCount": 0, "p50Ms": null, "p95Ms": null, "p99Ms": null});
            assert!(post(&mismatched.to_string())?.starts_with("HTTP/1.1 400"));
            assert_eq!(session.frame_report(), None);
            assert!(!root.join("frame-report-ready").is_file());
            fs::write(root.join("cancel"), [])?;
            assert!(post(&make_report(&token, 0, 1000))?.starts_with("HTTP/1.1 409"));
            fs::remove_file(root.join("cancel"))?;
            // The counter ran for a second, then delivery took another 4.1 seconds.
            {
                let mut state = frame.lock().unwrap();
                let start = Instant::now() - Duration::from_millis(5100);
                state.started_at = Some(start);
                state.issued_at = Some(start);
            }
            assert!(post(&make_report(&token, 0, 1000))?.starts_with("HTTP/1.1 200"));
            assert!(post(&make_report(&token, 0, 1000))?.starts_with("HTTP/1.1 200"));
            assert!(post(&make_report(&token, 1, 1000))?.starts_with("HTTP/1.1 409"));
            assert_eq!(
                session.frame_report(),
                Some(FrameMeasurement {
                    count: 0,
                    frame_times: None
                })
            );
            assert!(root.join("frame-report-ready").is_file());
            frame.lock().unwrap().started_at = Some(Instant::now() - Duration::from_millis(10100));
            assert!(post(&make_report(&token, 0, 1000))?.starts_with("HTTP/1.1 409"));
        }
        fs::remove_dir_all(root)?;
        Ok(())
    }

    #[test]
    fn frame_timeline_retains_only_contiguous_observations() -> Result<()> {
        let id = crate::new_id()?.to_string();
        let root = std::env::temp_dir().join(format!("benchmark-timeline-test-{id}"));
        fs::create_dir_all(root.join("examples"))?;
        {
            let source = "scene_draw_complete";
            let session = Session::new(
                &root,
                &root,
                true,
                false,
                1000,
                None,
                SessionProtocol {
                    custom: Some((&id, source)),
                    ..Default::default()
                },
            )?;
            let frame = session.state.frame_report.as_ref().unwrap();
            let token = frame.lock().unwrap().token.clone();
            let post = |offset: usize, frames: &[u64], through_ms: u64, closed: bool| {
                let message = serde_json::json!({"runId":id,"token":token,"source":source,
                    "startMs":12,"offset":offset,"frameMs":frames,"throughMs":through_ms,"closed":closed});
                session
                    .state
                    .accept_frame_progress(frame, message.to_string().as_bytes())
            };
            assert_eq!(session.frame_timeline(None), None);
            assert_eq!(post(0, &[], 0, false), "409 Conflict");
            {
                let mut state = frame.lock().unwrap();
                state.issued_at = Some(Instant::now());
                state.started_at = Some(Instant::now());
            }
            assert_eq!(post(0, &[], 900, false), "409 Conflict");
            frame.lock().unwrap().started_at = Some(Instant::now() - Duration::from_millis(1150));
            assert_eq!(post(1, &[1], 1, false), "409 Conflict");
            assert_eq!(post(0, &[], 0, false), "200 OK");
            assert_eq!(post(0, &[22, 22, 175], 250, false), "200 OK");
            assert_eq!(post(0, &[22, 22, 175], 250, false), "200 OK");
            assert_eq!(post(0, &[20], 250, false), "409 Conflict");
            assert_eq!(post(3, &[228], 300, false), "409 Conflict");
            assert_eq!(post(3, &[450, 350], 450, false), "400 Bad Request");
            let partial = session.frame_timeline(None).unwrap();
            assert_eq!(partial["frameMs"], serde_json::json!([34, 34, 187]));
            assert_eq!(partial["endMs"], 262);
            assert_eq!(partial["complete"], false);
            assert!(session.frame_report().is_none());
            assert_eq!(post(3, &[990], 1000, true), "200 OK");
            assert_eq!(post(3, &[990], 1000, true), "200 OK");
            assert!(session.frame_timeline(Some(3)).is_none());
            let final_trace = session.frame_timeline(Some(4)).unwrap();
            assert_eq!(final_trace["frameMs"], partial["frameMs"]);
            assert_eq!(final_trace["endMs"], 1000);
            assert_eq!(final_trace["complete"], true);
        }
        fs::remove_dir(root.join("examples"))?;
        fs::remove_dir(root)?;
        Ok(())
    }

    #[test]
    fn frame_times_use_consistent_counts_and_percentile_thresholds() {
        let mut times = FrameTimes {
            sample_count: 19,
            p50_ms: Some(1.0),
            p95_ms: None,
            p99_ms: None,
        };
        assert!(times.valid(20, 1000));
        times.p95_ms = Some(5.0);
        assert!(!times.valid(20, 1000));
        times.sample_count = 20;
        assert!(times.valid(21, 1000));
        times.sample_count = 99;
        assert!(times.valid(100, 1000));
        times.sample_count = 100;
        assert!(!times.valid(101, 1000));
        times.p99_ms = Some(15.0);
        assert!(times.valid(101, 1000));
        assert!(!times.valid(100, 1000));
        assert!(!times.valid(101, 15));
        times.p99_ms = Some(4.0);
        assert!(!times.valid(101, 1000));
    }
}
