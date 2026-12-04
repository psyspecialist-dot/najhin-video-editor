//! Tauri IPC surface. Thin layer: validate → delegate → serialize.
//! Long operations never block here: they spawn a task and stream events
//! (`export://event`, `recording://event`, `media://ready`).

use crate::ffmpeg::{self, capabilities::HwCapabilities, export::{ExportJob, ExportRegistry}};
use crate::model::{ExportPreset, MediaAsset, Project};
use crate::preview::{self, FrameCache};
use crate::recorder::{AudioDevice, CapturePermissions, CaptureSource, Recorder, RecorderStatus, RecordingConfig, RecordingResult};
use std::sync::Arc;
use tauri_plugin_shell::ShellExt;
use tauri::{AppHandle, Emitter, State};
use tokio::sync::RwLock;

pub struct AppState {
    pub caps: RwLock<Option<HwCapabilities>>,
    pub exports: Arc<ExportRegistry>,
    pub frames: FrameCache,
    pub recorder: Box<dyn Recorder>,
}

type R<T> = Result<T, String>;
fn err(e: impl std::fmt::Display) -> String { e.to_string() }

/* ---------- Capabilities ---------- */
#[tauri::command]
pub async fn get_hw_capabilities(app: AppHandle, state: State<'_, AppState>) -> R<HwCapabilities> {
    if let Some(c) = state.caps.read().await.clone() { return Ok(c); }
    let caps = ffmpeg::capabilities::detect(&app).await.map_err(err)?;
    *state.caps.write().await = Some(caps.clone());
    Ok(caps)
}

/* ---------- Media import ---------- */
/// Probe immediately (fast, ~50ms) and kick off waveform/sprite/proxy generation
/// in the background. The UI receives `media://ready` with the enriched asset.
#[tauri::command]
pub async fn import_media(app: AppHandle, state: State<'_, AppState>, path: String) -> R<MediaAsset> {
    let asset = ffmpeg::probe::probe(&app, &path).await.map_err(err)?;
    let caps = state.caps.read().await.clone().unwrap_or_default();
    let needs_proxy = asset.kind == "video" && (asset.width.unwrap_or(0) > 2560 || !is_webview_friendly(asset.codec.as_deref(), &path));
    let enc = match ffmpeg::capabilities::pick_auto(&caps) {
        ffmpeg::capabilities::HwEncoder::Nvenc => "h264_nvenc",
        ffmpeg::capabilities::HwEncoder::Qsv => "h264_qsv",
        ffmpeg::capabilities::HwEncoder::Amf => "h264_amf",
        ffmpeg::capabilities::HwEncoder::VideoToolbox => "h264_videotoolbox",
        _ => "libx264",
    };

    let a = asset.clone();
    let app2 = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut enriched = a.clone();
        let dur = a.duration_ticks as f64 / crate::model::TICKS_PER_SECOND as f64;
        if a.has_audio {
            if let Ok(p) = ffmpeg::waveform::generate(&app2, &a.id, &a.path).await { enriched.waveform_path = Some(p.to_string_lossy().into()); }
        }
        if a.kind == "video" {
            if let Ok((p, _)) = preview::generate_thumbnail_sprite(&app2, &a.id, &a.path, dur).await { enriched.thumbnail_sprite_path = Some(p); }
        }
        let _ = app2.emit("media://ready", &enriched); // partial update first (fast)
        if needs_proxy {
            if let Ok(p) = preview::generate_proxy(&app2, &a.id, &a.path, enc).await { enriched.proxy_path = Some(p); let _ = app2.emit("media://ready", &enriched); }
        }
    });
    Ok(asset)
}

fn is_webview_friendly(codec: Option<&str>, path: &str) -> bool {
    let ext_ok = matches!(std::path::Path::new(path).extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()).as_deref(), Some("mp4" | "m4v" | "mov" | "webm"));
    let codec_ok = matches!(codec, Some("h264" | "hevc" | "vp9" | "av1"));
    ext_ok && codec_ok
}

/* ---------- Preview ---------- */
#[tauri::command]
pub async fn extract_frame(app: AppHandle, state: State<'_, AppState>, path: String, ticks: i64, max_width: u32) -> R<tauri::ipc::Response> {
    let bytes = preview::extract_frame(&app, &state.frames, &path, ticks, max_width).await.map_err(err)?;
    Ok(tauri::ipc::Response::new(bytes)) // binary IPC: no base64 overhead
}

/* ---------- Export ---------- */
#[tauri::command]
pub async fn start_export(app: AppHandle, state: State<'_, AppState>, job_id: String, project: Project, preset: ExportPreset, output_path: String) -> R<()> {
    if state.exports.jobs.contains_key(&job_id) { return Err("job already running".into()); }
    // Validate destination before spawning ffmpeg: parent folder must exist and be writable.
    let out = std::path::Path::new(&output_path);
    let parent = out.parent().filter(|p| !p.as_os_str().is_empty()).ok_or("output path has no parent directory")?;
    if !parent.is_dir() { return Err(format!("Destination folder does not exist: {}", parent.display())); }
    let probe = parent.join(format!(".najhin-write-test-{}", std::process::id()));
    std::fs::write(&probe, b"").map_err(|e| format!("Destination folder is not writable: {e}"))?;
    let _ = std::fs::remove_file(&probe);
    if out.exists() { if let Ok(m) = std::fs::metadata(out) { if m.permissions().readonly() { return Err("Output file exists and is read-only".into()); } } }
    let caps = match state.caps.read().await.clone() { Some(c) => c, None => ffmpeg::capabilities::detect(&app).await.map_err(err)? };
    let registry = state.exports.clone();
    tauri::async_runtime::spawn(ffmpeg::export::run(app, registry, caps, ExportJob { job_id, project, preset, output_path }));
    Ok(())
}

#[tauri::command]
pub fn cancel_export(state: State<'_, AppState>, job_id: String) -> R<()> {
    match state.exports.jobs.get(&job_id) { Some(tx) => { let _ = tx.send(true); Ok(()) }, None => Err("no such job".into()) }
}

/* ---------- Recording (native desktop screen recorder) ---------- */
#[tauri::command] pub async fn list_capture_sources(state: State<'_, AppState>) -> R<Vec<CaptureSource>> { state.recorder.list_sources().await.map_err(err) }
#[tauri::command] pub async fn list_audio_devices(state: State<'_, AppState>) -> R<Vec<AudioDevice>> { state.recorder.list_audio_devices().await.map_err(err) }
#[tauri::command] pub async fn start_recording(app: AppHandle, state: State<'_, AppState>, config: RecordingConfig) -> R<String> {
    state.recorder.start(app, config).await.map(|p| p.to_string_lossy().into()).map_err(err)
}
#[tauri::command] pub async fn pause_recording(state: State<'_, AppState>) -> R<()> { state.recorder.pause().await.map_err(err) }
#[tauri::command] pub async fn resume_recording(state: State<'_, AppState>) -> R<()> { state.recorder.resume().await.map_err(err) }
#[tauri::command] pub async fn stop_recording(state: State<'_, AppState>) -> R<RecordingResult> { state.recorder.stop().await.map_err(err) }
#[tauri::command] pub fn recording_status(state: State<'_, AppState>) -> R<RecorderStatus> { Ok(state.recorder.status()) }
#[tauri::command] pub fn capture_permissions(state: State<'_, AppState>) -> R<CapturePermissions> { Ok(state.recorder.permissions()) }
#[tauri::command] pub async fn request_capture_permissions(state: State<'_, AppState>) -> R<CapturePermissions> { Ok(state.recorder.request_permissions().await) }
/// Cameras seen by the bundled ffmpeg (AVFoundation / DirectShow) — used by the native Camera mode (no getUserMedia).
#[tauri::command] pub async fn list_cameras(app: AppHandle) -> R<Vec<CaptureSource>> { crate::recorder::generic::list_cameras(&app).await.map_err(err) }
/// `~/Videos/Najhin/Recordings` (Windows) / `~/Movies/Najhin/Recordings` (macOS), created on demand.
#[tauri::command] pub fn default_recording_dir(app: AppHandle) -> R<String> {
    let p = crate::recorder::session::default_recording_dir(&app).map_err(err)?;
    std::fs::create_dir_all(&p).map_err(err)?;
    Ok(p.to_string_lossy().into())
}
/// Hide the editor while recording so it doesn't end up in its own capture; `set_window_hidden(false)` restores it.
#[tauri::command] pub fn set_window_hidden(window: tauri::Window, hidden: bool) -> R<()> {
    if hidden { window.minimize().map_err(err) } else { window.unminimize().map_err(err)?; window.set_focus().map_err(err) }
}

/* ---------- Shell helpers ---------- */
/// Reveal a finished export in Explorer (Windows) / Finder (macOS) with the file pre-selected.
#[tauri::command]
pub async fn reveal_in_folder(path: String) -> R<()> {
    #[cfg(target_os = "windows")]
    { std::process::Command::new("explorer").arg(format!("/select,{}", path)).spawn().map_err(err)?; }
    #[cfg(target_os = "macos")]
    { std::process::Command::new("open").args(["-R", &path]).spawn().map_err(err)?; }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    { let dir = std::path::Path::new(&path).parent().map(|p| p.to_path_buf()).unwrap_or_default(); std::process::Command::new("xdg-open").arg(dir).spawn().map_err(err)?; }
    Ok(())
}

/* ---------- Project persistence (atomic write) ---------- */
#[tauri::command]
pub async fn save_project(path: String, json: String) -> R<()> {
    let tmp = format!("{path}.tmp");
    tokio::fs::write(&tmp, json).await.map_err(err)?;
    tokio::fs::rename(&tmp, &path).await.map_err(err)?; // atomic on same volume → never a half-written .najhin file
    Ok(())
}
#[tauri::command]
pub async fn load_project(path: String) -> R<String> { tokio::fs::read_to_string(path).await.map_err(err) }


/* ---------- Runtime identity (shown in Export dialog / About; lets the UI pick the fastest engine) ---------- */
#[derive(serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeInfo {
    pub platform: &'static str,      // windows | macos | linux | android | ios
    pub native: bool,                // always true here (Tauri shell, not a browser tab)
    pub ffmpeg_sidecar: bool,        // desktop: sidecar bundled → Rust/FFmpeg export; mobile: false → WebCodecs in the native WebView
    pub arch: &'static str,
    pub app_version: String,
}

#[tauri::command]
pub async fn runtime_info(app: AppHandle) -> R<RuntimeInfo> {
    let platform = if cfg!(target_os = "windows") { "windows" } else if cfg!(target_os = "macos") { "macos" } else if cfg!(target_os = "android") { "android" } else if cfg!(target_os = "ios") { "ios" } else { "linux" };
    let ffmpeg_sidecar = cfg!(desktop) && app.shell().sidecar("ffmpeg").is_ok();
    Ok(RuntimeInfo { platform, native: true, ffmpeg_sidecar, arch: std::env::consts::ARCH, app_version: app.package_info().version.to_string() })
}
