#![windows_subsystem = "windows"]

mod bridge;
mod preview;
use bridge::*;
use preview::References;
use serde_json::Value;
use std::{fs, path::PathBuf, sync::Mutex};
use tauri::{ipc::Channel, Manager, State};

enum Job {
    Benchmark(PathBuf),
    Upload,
}

#[derive(Default)]
struct Active(Mutex<Option<Job>>);

impl Active {
    fn begin(&self, job: Job) -> Result<(), String> {
        let mut running = self.0.lock().map_err(error)?;
        if running.is_some() {
            return Err("busy".into());
        }
        *running = Some(job);
        Ok(())
    }
}

struct PackageFps(Result<FpsPolicy, String>);

#[tauri::command]
async fn inventory(
    images: State<'_, References>,
    package: State<'_, PackageFps>,
) -> Result<Value, String> {
    let fps = package.0.clone()?;
    let data = tauri::async_runtime::spawn_blocking(move || catalog(&root()?, fps))
        .await
        .map_err(error)??;
    images.refresh(&data)?;
    Ok(data)
}

#[tauri::command]
async fn reference(
    id: String,
    target: String,
    images: State<'_, References>,
) -> Result<tauri::ipc::Response, String> {
    packaged_png(images.lookup(id, target)?, preview::REFERENCE_LIMIT).await
}

#[tauri::command]
async fn artwork(
    id: String,
    index: usize,
    images: State<'_, References>,
) -> Result<tauri::ipc::Response, String> {
    packaged_png(images.artwork(id, index)?, preview::ARTWORK_LIMIT).await
}

async fn packaged_png(name: String, limit: u64) -> Result<tauri::ipc::Response, String> {
    let bytes =
        tauri::async_runtime::spawn_blocking(move || preview::read_png(&root()?, &name, limit))
            .await
            .map_err(error)??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
async fn graphics() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(|| adapters(&root()?))
        .await
        .map_err(error)?
}

#[tauri::command]
async fn timing_history() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(|| timings(&root()?))
        .await
        .map_err(error)?
}

#[tauri::command]
async fn history() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(|| sessions(&root()?))
        .await
        .map_err(error)?
}

#[tauri::command]
async fn readings(suite: Option<String>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || analysis(&root()?, suite.as_deref()))
        .await
        .map_err(error)?
}

#[tauri::command]
async fn check_system(java: bool, web: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || check_installation(&root()?, java, web))
        .await
        .map_err(error)?
}

#[tauri::command]
async fn panel_connection(
    address: String,
    save: bool,
    active: State<'_, Active>,
) -> Result<String, String> {
    active.begin(Job::Upload)?;
    let outcome =
        tauri::async_runtime::spawn_blocking(move || verify_panel(&root()?, &address, save)).await;
    *active.0.lock().map_err(error)? = None;
    outcome.map_err(error)?
}

#[tauri::command]
async fn panel_state(reset: bool, active: State<'_, Active>) -> Result<Value, String> {
    active.begin(Job::Upload)?;
    let outcome =
        tauri::async_runtime::spawn_blocking(move || panel_settings(&root()?, reset)).await;
    *active.0.lock().map_err(error)? = None;
    outcome.map_err(error)?
}

#[tauri::command]
async fn refresh_publication(suite: String, destination: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || publication_status(&root()?, &suite, &destination))
        .await
        .map_err(error)?
}

#[tauri::command]
async fn upload_target() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(|| upload_destination(&root()?))
        .await
        .map_err(error)?
}

#[tauri::command]
async fn upload_suite(
    suite: String,
    destination: String,
    active: State<'_, Active>,
) -> Result<Value, String> {
    active.begin(Job::Upload)?;
    let result =
        tauri::async_runtime::spawn_blocking(move || submit_suite(&root()?, &suite, &destination))
            .await;
    *active.0.lock().map_err(error)? = None;
    result.map_err(error)?
}

#[tauri::command]
async fn start(
    request: Request,
    events: Channel<Value>,
    package: State<'_, PackageFps>,
    active: State<'_, Active>,
) -> Result<Value, String> {
    let fps = package.0.clone();
    let work = Scratch::new()?;
    let signal = work.0.join("cancel");
    fs::write(signal.with_extension("controls"), b"").map_err(error)?;
    active.begin(Job::Benchmark(signal.clone()))?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        let result = measure(&root()?, request, &fps, &signal, |e| {
            if events.send(e).is_err() {
                let _ = fs::write(&signal, b"");
            }
        });
        drop(work);
        result
    })
    .await;
    *active.0.lock().map_err(error)? = None;
    result.map_err(error)?
}

#[tauri::command]
fn pause(active: State<'_, Active>, paused: bool) -> Result<(), String> {
    let running = active.0.lock().map_err(error)?;
    let Some(Job::Benchmark(signal)) = running.as_ref() else {
        return Err("not_running".into());
    };
    let path = signal.with_extension("pause");
    if paused {
        fs::write(path, b"").map_err(error)?;
    } else if let Err(e) = fs::remove_file(path) {
        if e.kind() != std::io::ErrorKind::NotFound {
            return Err(error(e));
        }
    }
    Ok(())
}

#[tauri::command]
fn cancel(active: State<'_, Active>, discard: Option<bool>) -> Result<(), String> {
    if let Some(Job::Benchmark(signal)) = active.0.lock().map_err(error)?.as_ref() {
        let marker = signal.with_extension("discard");
        if discard == Some(true) {
            fs::write(&marker, b"").map_err(error)?;
        } else if marker.is_file() {
            fs::remove_file(&marker).map_err(error)?;
        }
        fs::write(signal, b"").map_err(error)?;
    }
    Ok(())
}

#[tauri::command]
async fn open_view(
    view: String,
    lang: String,
    suite: Option<String>,
    active: State<'_, Active>,
) -> Result<(), String> {
    if active.0.lock().map_err(error)?.is_some() {
        return Err("busy".into());
    }
    let dir = root()?;
    let mut command = match view.as_str() {
        "measurement" => {
            return tauri::async_runtime::spawn_blocking(move || {
                open_panel(&dir, &lang, suite.as_deref())
            })
            .await
            .map_err(error)?;
        }
        "dashboard" => {
            return tauri::async_runtime::spawn_blocking(move || open_dashboard(&dir, &lang))
                .await
                .map_err(error)?;
        }
        "report" => local_report(&dir, &lang)?,
        "results" => {
            let folder = tauri::async_runtime::spawn_blocking(move || {
                results_folder(&dir, suite.as_deref())
            })
            .await
            .map_err(error)??;
            if active.0.lock().map_err(error)?.is_some() {
                return Err("busy".into());
            }
            folder
        }
        _ => return Err("unknown_view".into()),
    };
    let mut child = command.spawn().map_err(error)?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .manage(Active::default())
        .manage(PackageFps(root().and_then(|dir| FpsPolicy::load(&dir))))
        .manage(References::default())
        .invoke_handler(tauri::generate_handler![
            inventory,
            reference,
            artwork,
            graphics,
            history,
            timing_history,
            readings,
            check_system,
            panel_connection,
            panel_state,
            refresh_publication,
            upload_target,
            upload_suite,
            start,
            pause,
            cancel,
            open_view
        ])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window
                    .state::<Active>()
                    .0
                    .lock()
                    .is_ok_and(|job| job.is_some())
                {
                    api.prevent_close();
                    if let Some(view) = window.get_webview_window("main") {
                        let _ = view.eval("window.dispatchEvent(new Event('studio-busy'))");
                    }
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("Benchmark Studio");
}
