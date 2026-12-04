//! Preview / scrubbing pipeline.
//!
//! Two complementary paths, selected automatically by the frontend:
//!
//! 1. **Playback & light scrubbing** — the WebView decodes media natively.
//!    Each visible clip gets a `<video>` element (hardware-decoded by the OS
//!    media stack: Media Foundation on Windows, AVFoundation on macOS) drawn
//!    into a single WebGL canvas via the compositor shader. This is zero-copy
//!    enough for 1080p and 4K H.264/HEVC playback; no Rust round-trip at all.
//!    Sources the WebView can't decode (ProRes on Windows, MKV, 10-bit…) get a
//!    **proxy** (`generate_proxy`: 720p H.264 all-intra, fast to seek).
//!
//! 2. **Frame-exact seek** — when the user stops scrubbing (debounced 80 ms),
//!    the exact frame at the playhead is extracted via a persistent ffmpeg
//!    process and pushed as a JPEG/RGBA buffer to the canvas. This is what
//!    guarantees that what you see is what gets exported (same filtergraph).
//!
//! Memory rule: at most ONE frame-extractor process per source, and a small
//! LRU (32 frames) of decoded frames per asset to make back-and-forth scrubbing
//! instant without exploding RAM (32 × 1080p RGBA ≈ 265 MB worst-case; 4K uses JPEG).

use crate::model::TICKS_PER_SECOND;
use lru::LruCache;
use std::num::NonZeroUsize;
use std::sync::Mutex;
use tauri::AppHandle;
use tauri_plugin_shell::ShellExt;

pub struct FrameCache { inner: Mutex<LruCache<(String, i64), Vec<u8>>> }
impl Default for FrameCache {
    fn default() -> Self { Self { inner: Mutex::new(LruCache::new(NonZeroUsize::new(32).unwrap())) } }
}

/// Extract a single frame as JPEG (quality ~90) at `ticks` in the source.
/// Uses input seeking (`-ss` before `-i`) → keyframe jump + decode to the exact PTS.
pub async fn extract_frame(app: &AppHandle, cache: &FrameCache, path: &str, ticks: i64, max_width: u32) -> anyhow::Result<Vec<u8>> {
    let key = (path.to_string(), ticks);
    if let Some(v) = cache.inner.lock().unwrap().get(&key) { return Ok(v.clone()); }

    let secs = ticks as f64 / TICKS_PER_SECOND as f64;
    let out = app.shell().sidecar("ffmpeg")?
        .args(["-hide_banner", "-loglevel", "error", "-accurate_seek", "-ss", &format!("{secs:.6}"), "-i", path,
               "-frames:v", "1", "-vf", &format!("scale='min({max_width},iw)':-2"), "-f", "image2", "-c:v", "mjpeg", "-q:v", "3", "pipe:1"])
        .output().await?;
    if !out.status.success() { anyhow::bail!("frame extract failed: {}", String::from_utf8_lossy(&out.stderr)); }
    cache.inner.lock().unwrap().put(key, out.stdout.clone());
    Ok(out.stdout)
}

/// 720p all-intra H.264 proxy: every frame is a keyframe → instant seeks in the WebView.
/// Runs in background; the asset is usable (with the original) while it renders.
pub async fn generate_proxy(app: &AppHandle, asset_id: &str, path: &str, hw_encoder: &str) -> anyhow::Result<String> {
    let out_path = super::ffmpeg::cache_dir(app).join(format!("{asset_id}.proxy.mp4"));
    if out_path.exists() { return Ok(out_path.to_string_lossy().into()); }
    let out_s = out_path.to_string_lossy().to_string();
    let mut args = vec!["-hide_banner", "-loglevel", "error", "-y", "-i", path,
        "-vf", "scale=-2:720", "-c:v", hw_encoder, "-g", "1", "-bf", "0"];
    if hw_encoder == "libx264" { args.extend(["-preset", "ultrafast", "-crf", "23"]); }
    args.extend(["-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", &out_s]);
    let st = app.shell().sidecar("ffmpeg")?.args(args).status().await?;
    if !st.success() { anyhow::bail!("proxy generation failed"); }
    Ok(out_s)
}

/// Thumbnail sprite sheet for the clip filmstrip (one 160px-wide thumb every N seconds, tiled 10 per row).
pub async fn generate_thumbnail_sprite(app: &AppHandle, asset_id: &str, path: &str, duration_secs: f64) -> anyhow::Result<(String, u32)> {
    let out_path = super::ffmpeg::cache_dir(app).join(format!("{asset_id}.sprite.jpg"));
    // target ~100 thumbnails max regardless of length
    let interval = (duration_secs / 100.0).max(1.0);
    let count = (duration_secs / interval).ceil() as u32;
    let rows = (count + 9) / 10;
    let out_s = out_path.to_string_lossy().to_string();
    let st = app.shell().sidecar("ffmpeg")?
        .args(["-hide_banner", "-loglevel", "error", "-y", "-skip_frame", "nokey", "-i", path,
               "-vf", &format!("fps=1/{interval:.3},scale=160:-2,tile=10x{rows}"), "-frames:v", "1", "-q:v", "5", &out_s])
        .status().await?;
    if !st.success() { anyhow::bail!("sprite generation failed"); }
    Ok((out_s, count))
}
