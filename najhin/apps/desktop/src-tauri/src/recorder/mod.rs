//! Native desktop screen recorder (Windows + macOS).
//!
//! Architecture
//! ------------
//!   OS capture API ──► `FrameSink` (paced, constant-frame-rate) ──► ffmpeg sidecar (HW H.264) ──► screen.mp4
//!   cpal microphone ─────────────────────────────────────────────► mic.wav
//!   WASAPI loopback / ScreenCaptureKit audio ────────────────────► system.wav
//!   on stop: ffmpeg mux (video stream-copy + mixed AAC) ─────────► recording.mp4  (+ session.json manifest)
//!
//! One `Session` (session.rs) owns everything that is OS-independent: audio recorders, pacing, pause/resume,
//! stats events, global hotkeys, finalisation and muxing. The per-OS modules only know how to turn a
//! `CaptureSource` (+ optional region) into BGRA frames:
//!   * **Windows** — `windows-capture` (Windows.Graphics.Capture, Win10 1903+): D3D11 textures → CPU BGRA,
//!     60 fps capable, cursor flag, region via `buffer_crop`. System audio via WASAPI loopback.
//!   * **macOS**   — `screencapturekit` (ScreenCaptureKit, 12.3+): display/window frames AND system audio
//!     from one SCStream, no virtual audio driver. Region cropped in software (row memcpy).
//!
//! Artifacts are kept as separate files so each layer (screen / mic / system) lands on its own timeline
//! track and can be muted, trimmed or replaced independently. `recording.mp4` is the "share it now" file.
//!
//! The TypeScript mirror of every struct below lives in `packages/shared-types/src/index.ts`
//! (serde `camelCase`). `scripts/check-recorder-contract.mjs` diffs the two.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::AppHandle;

#[cfg(target_os = "windows")] pub mod windows;
#[cfg(target_os = "macos")] pub mod macos;
pub mod generic;
pub mod audio;
pub mod sink;
pub mod session;
pub mod permissions;
pub mod mux;
pub mod hotkeys;

pub const EVENT: &str = "recording://event";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureSource {
    pub id: String, pub kind: String, pub name: String, pub width: u32, pub height: u32, pub scale_factor: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub x: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub y: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub is_primary: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioDevice { pub id: String, pub name: String, pub kind: String, pub is_default: bool }

/// Sub-rectangle of a display in LOGICAL pixels (the UI never sees physical pixels).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CaptureRegion { pub x: f64, pub y: f64, pub width: f64, pub height: f64 }

impl CaptureRegion {
    #[allow(dead_code)] // used by the Windows / macOS capture modules
    /// Logical → physical, clamped to the source and aligned to even sizes (yuv420p needs even dimensions).
    pub fn to_physical(&self, scale: f64, src_w: u32, src_h: u32) -> (u32, u32, u32, u32) {
        let px = |v: f64| (v * scale).round().max(0.0) as u32;
        let x = px(self.x).min(src_w.saturating_sub(2)) & !1;
        let y = px(self.y).min(src_h.saturating_sub(2)) & !1;
        let w = (px(self.width).min(src_w - x) & !1).max(2);
        let h = (px(self.height).min(src_h - y) & !1).max(2);
        (x, y, w, h)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingConfig {
    pub source: CaptureSource,
    pub fps: u32,
    pub capture_cursor: bool,
    #[serde(default)] pub cursor_telemetry: Option<bool>,
    #[serde(default)] pub microphone: Option<AudioDevice>,
    pub system_audio: bool,
    #[serde(default)] pub webcam: Option<serde_json::Value>,
    pub output_dir: String,
    #[serde(default)] pub countdown_seconds: Option<u32>,
    #[serde(default)] pub region: Option<CaptureRegion>,
    #[serde(default)] pub mux_output: Option<bool>,
    #[serde(default)] pub hotkeys: Option<bool>,
}

impl RecordingConfig {
    pub fn fps(&self) -> u32 { if self.fps == 60 { 60 } else { 30 } }
    pub fn mux(&self) -> bool { self.mux_output.unwrap_or(true) }
    pub fn hotkeys(&self) -> bool { self.hotkeys.unwrap_or(true) }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingResult {
    pub session_dir: String,
    /// "screen" | "camera" | "audio" — which tracks the editor should create
    pub kind: String,
    /// empty for audio-only sessions
    pub screen_path: String,
    pub mic_path: Option<String>,
    pub system_audio_path: Option<String>,
    pub muxed_path: Option<String>,
    pub duration_ms: u64,
    pub recorded_ms: u64,
    pub width: u32, pub height: u32, pub fps: u32,
    pub frames: u64, pub duplicated: u64, pub dropped: u64,
    pub encoder: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum RecordingEvent {
    Started { session_dir: String, width: u32, height: u32, fps: u32, encoder: String },
    Stats { elapsed_ms: u64, recorded_ms: u64, frames: u64, duplicated: u64, dropped: u64, mic_level_db: f32, sys_level_db: f32, bytes: u64 },
    Paused { recorded_ms: u64 },
    Resumed { recorded_ms: u64 },
    Finalizing { stage: &'static str },
    Stopped { result: RecordingResult },
    Error { message: String },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecorderStatus { pub phase: &'static str, pub session_dir: Option<String>, pub elapsed_ms: u64, pub recorded_ms: u64 }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CapturePermissions {
    pub screen: &'static str, pub microphone: &'static str, pub api_available: bool, pub platform: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")] pub hint: Option<String>,
}

/// Per-OS frame source. `start` must return quickly (capture runs on its own thread/queue) and push
/// BGRA frames of exactly `w*h*4` bytes into the sink. `stop` must block until no more frames are pushed.
#[async_trait::async_trait]
pub trait Recorder: Send + Sync {
    async fn list_sources(&self) -> anyhow::Result<Vec<CaptureSource>>;
    async fn list_audio_devices(&self) -> anyhow::Result<Vec<AudioDevice>>;
    async fn start(&self, app: AppHandle, cfg: RecordingConfig) -> anyhow::Result<PathBuf>;
    async fn pause(&self) -> anyhow::Result<()>;
    async fn resume(&self) -> anyhow::Result<()>;
    async fn stop(&self) -> anyhow::Result<RecordingResult>;
    fn status(&self) -> RecorderStatus;
    fn permissions(&self) -> CapturePermissions { permissions::current() }
    async fn request_permissions(&self) -> CapturePermissions { permissions::request().await }
}

/// Screen recorder for this OS (WGC / ScreenCaptureKit). Camera + voice-over are handled by `generic::GenericRecorder`
/// (ffmpeg avfoundation / dshow) and dispatched by `Router` based on `CaptureSource.kind`.
fn screen_recorder() -> Box<dyn Recorder> {
    #[cfg(target_os = "windows")] { Box::new(windows::WinRecorder::default()) }
    #[cfg(target_os = "macos")] { Box::new(macos::MacRecorder::default()) }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))] { Box::new(Unsupported) }
}
pub fn platform_recorder() -> Box<dyn Recorder> { Box::new(generic::Router::new(screen_recorder())) }

pub fn idle_status() -> RecorderStatus { RecorderStatus { phase: "idle", session_dir: None, elapsed_ms: 0, recorded_ms: 0 } }

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
struct Unsupported;
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
#[async_trait::async_trait]
impl Recorder for Unsupported {
    async fn list_sources(&self) -> anyhow::Result<Vec<CaptureSource>> { Ok(vec![]) }
    async fn list_audio_devices(&self) -> anyhow::Result<Vec<AudioDevice>> { audio::list_input_devices() }
    async fn start(&self, _: AppHandle, _: RecordingConfig) -> anyhow::Result<PathBuf> { anyhow::bail!("Screen recording is only available in the Windows and macOS builds") }
    async fn pause(&self) -> anyhow::Result<()> { Ok(()) }
    async fn resume(&self) -> anyhow::Result<()> { Ok(()) }
    async fn stop(&self) -> anyhow::Result<RecordingResult> { anyhow::bail!("not recording") }
    fn status(&self) -> RecorderStatus { idle_status() }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn region_maps_logical_to_even_physical() {
        let r = CaptureRegion { x: 10.5, y: 7.0, width: 301.0, height: 199.0 };
        let (x, y, w, h) = r.to_physical(2.0, 3840, 2160);
        assert_eq!((x, y, w, h), (20, 14, 602, 398));
        // clamps to the display
        let r = CaptureRegion { x: 1900.0, y: 1070.0, width: 500.0, height: 500.0 };
        let (x, y, w, h) = r.to_physical(1.0, 1920, 1080);
        assert_eq!((x, y), (1900, 1070)); assert_eq!((w, h), (20, 10));
    }
}
