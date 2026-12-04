//! FFmpeg integration layer.
//!
//! Strategy: **sidecar binaries** (ffmpeg / ffprobe shipped next to the app) rather
//! than linking libav* (ffmpeg-next). Rationale:
//!   * LGPL/GPL isolation — the GPL build with NVENC/x264 stays a separate process.
//!   * Crash isolation — a decoder crash on a corrupt file kills the child, not Najhin.
//!   * Zero C toolchain pain on Windows CI; trivial to swap builds (e.g. BtbN gyan.dev).
//!   * Hardware encoders are already compiled in the official static builds.
//!
//! Cost: process spawn (~30 ms) and stdout/stderr parsing — negligible for export.
//! For *preview* we use a long-lived ffmpeg process streaming raw frames over a pipe
//! (see `preview` module), not one process per frame.

pub mod capabilities;
pub mod export;
pub mod filtergraph;
pub mod probe;
pub mod waveform;

use std::path::PathBuf;
use tauri::AppHandle;
use tauri_plugin_shell::ShellExt;

/// Resolve the ffmpeg sidecar. Tauri renames `binaries/ffmpeg-<target-triple>` to
/// plain `ffmpeg` inside the bundle; `app.shell().sidecar("ffmpeg")` handles both dev & prod.
#[allow(dead_code)]
pub fn sidecar(app: &AppHandle, name: &str) -> Result<tauri_plugin_shell::process::Command, tauri_plugin_shell::Error> {
    app.shell().sidecar(name)
}

/// Absolute path of the ffmpeg sidecar, for code that needs `tokio::process` directly
/// (the recorder's FrameSink streams raw frames over stdin and needs an owned handle).
pub fn sidecar_path(app: &AppHandle) -> anyhow::Result<PathBuf> {
    let exe = std::env::current_exe()?;
    let dir = exe.parent().ok_or_else(|| anyhow::anyhow!("no exe dir"))?;
    let ext = if cfg!(windows) { ".exe" } else { "" };
    let triple = tauri::utils::platform::target_triple().unwrap_or_default();
    let candidates = [
        dir.join(format!("ffmpeg{ext}")),                       // bundled (prod)
        dir.join(format!("../Resources/ffmpeg{ext}")),          // macOS .app
        dir.join(format!("ffmpeg-{triple}{ext}")),               // dev: target/debug/ffmpeg-<triple>
        PathBuf::from(format!("src-tauri/binaries/ffmpeg-{triple}{ext}")),
    ];
    for c in candidates { if c.exists() { return Ok(c); } }
    let _ = app;
    anyhow::bail!("ffmpeg sidecar not found — run scripts/fetch-ffmpeg.sh")
}

/// Where we keep proxies, waveforms, thumbnails (per-project cache, user-clearable).
pub fn cache_dir(app: &AppHandle) -> PathBuf {
    let dir = tauri::Manager::path(app)
        .app_cache_dir()
        .expect("cache dir")
        .join("media-cache");
    std::fs::create_dir_all(&dir).ok();
    dir
}
