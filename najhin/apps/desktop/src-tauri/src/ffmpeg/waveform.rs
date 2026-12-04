//! Audio peak extraction for waveform rendering.
//!
//! We decode the audio ONCE to mono 8-bit PCM at a low rate and compute
//! min/max per bucket. Output: a tiny binary file (`.peaks`) of i8 pairs —
//! a 2-hour track at 100 buckets/s is only ~1.4 MB and is memory-mapped by the UI.
//! The front-end draws a Canvas from these peaks at any zoom level, which
//! means scrubbing never re-reads the source media.

use tauri::AppHandle;
use tauri_plugin_shell::ShellExt;
use std::path::PathBuf;

pub const PEAKS_PER_SECOND: u32 = 100;
const DECODE_RATE: u32 = 8000; // 8 kHz is plenty for a visual envelope

pub async fn generate(app: &AppHandle, asset_id: &str, media_path: &str) -> anyhow::Result<PathBuf> {
    let out_path = super::cache_dir(app).join(format!("{asset_id}.peaks"));
    if out_path.exists() { return Ok(out_path); }

    let out = app.shell().sidecar("ffmpeg")?
        .args(["-hide_banner", "-loglevel", "error", "-i", media_path, "-vn",
               "-ac", "1", "-ar", &DECODE_RATE.to_string(), "-f", "s8", "-"])
        .output().await?;
    if !out.status.success() { anyhow::bail!("waveform decode failed: {}", String::from_utf8_lossy(&out.stderr)); }

    let samples: &[i8] = unsafe { std::slice::from_raw_parts(out.stdout.as_ptr() as *const i8, out.stdout.len()) };
    let bucket = (DECODE_RATE / PEAKS_PER_SECOND) as usize;
    let mut peaks = Vec::with_capacity(samples.len() / bucket * 2 + 8);
    // header: magic + peaks/sec
    peaks.extend_from_slice(b"NJPK");
    peaks.extend_from_slice(&PEAKS_PER_SECOND.to_le_bytes());
    for chunk in samples.chunks(bucket) {
        let (mut lo, mut hi) = (i8::MAX, i8::MIN);
        for &s in chunk { lo = lo.min(s); hi = hi.max(s); }
        peaks.push(lo as u8); peaks.push(hi as u8);
    }
    tokio::fs::write(&out_path, &peaks).await?;
    Ok(out_path)
}
