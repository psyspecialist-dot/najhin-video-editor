//! Hardware acceleration discovery.
//!
//! `ffmpeg -encoders` only tells us the encoder was *compiled in*, not that the
//! GPU/driver is present. So we do a 2-stage probe:
//!   1. list compiled encoders,
//!   2. for each HW candidate, encode 1 black frame to null — if it exits 0 the
//!      encoder is actually usable on this machine. Results are cached in memory.

use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use tauri_plugin_shell::ShellExt;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum HwEncoder { Auto, Software, Nvenc, Qsv, Amf, VideoToolbox }

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HwCapabilities {
    pub encoders: Vec<HwEncoder>,
    pub decoders: Vec<String>,
    pub ffmpeg_version: String,
    pub gpu_name: Option<String>,
}

/// (encoder name for h264, hevc, hwaccel decode flag) per vendor
pub fn codec_names(hw: &HwEncoder, codec: &str) -> Option<&'static str> {
    Some(match (hw, codec) {
        (HwEncoder::Nvenc, "h264") => "h264_nvenc",
        (HwEncoder::Nvenc, "hevc") => "hevc_nvenc",
        (HwEncoder::Nvenc, "av1") => "av1_nvenc",
        (HwEncoder::Qsv, "h264") => "h264_qsv",
        (HwEncoder::Qsv, "hevc") => "hevc_qsv",
        (HwEncoder::Qsv, "av1") => "av1_qsv",
        (HwEncoder::Amf, "h264") => "h264_amf",
        (HwEncoder::Amf, "hevc") => "hevc_amf",
        (HwEncoder::VideoToolbox, "h264") => "h264_videotoolbox",
        (HwEncoder::VideoToolbox, "hevc") => "hevc_videotoolbox",
        (HwEncoder::VideoToolbox, "prores") => "prores_videotoolbox",
        (HwEncoder::Software, "h264") => "libx264",
        (HwEncoder::Software, "hevc") => "libx265",
        (HwEncoder::Software, "av1") => "libsvtav1",
        (HwEncoder::Software, "vp9") => "libvpx-vp9",
        (HwEncoder::Software, "prores") => "prores_ks",
        _ => return None,
    })
}

pub async fn detect(app: &AppHandle) -> anyhow::Result<HwCapabilities> {
    let shell = app.shell();

    // Stage 0: version
    let out = shell.sidecar("ffmpeg")?.args(["-hide_banner", "-version"]).output().await?;
    let version = String::from_utf8_lossy(&out.stdout).lines().next().unwrap_or("").to_string();

    // Stage 1: compiled-in encoders
    let out = shell.sidecar("ffmpeg")?.args(["-hide_banner", "-encoders"]).output().await?;
    let compiled = String::from_utf8_lossy(&out.stdout).to_string();

    let candidates: Vec<(HwEncoder, &str)> = vec![
        (HwEncoder::Nvenc, "h264_nvenc"),
        (HwEncoder::Qsv, "h264_qsv"),
        (HwEncoder::Amf, "h264_amf"),
        (HwEncoder::VideoToolbox, "h264_videotoolbox"),
    ];

    let mut encoders = vec![HwEncoder::Software];
    for (hw, name) in candidates {
        if !compiled.contains(name) { continue; }
        // Stage 2: real smoke test — 1 frame, 64x64, to /dev/null
        let test = shell.sidecar("ffmpeg")?
            .args(["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=black:s=64x64:d=0.1",
                   "-frames:v", "1", "-c:v", name, "-f", "null", "-"])
            .output().await?;
        if test.status.success() { encoders.push(hw); }
    }

    // Decoders (hwaccel) — reported for the preview pipeline
    let out = shell.sidecar("ffmpeg")?.args(["-hide_banner", "-hwaccels"]).output().await?;
    let decoders = String::from_utf8_lossy(&out.stdout)
        .lines().skip(1).map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect();

    Ok(HwCapabilities { encoders, decoders, ffmpeg_version: version, gpu_name: gpu_name() })
}

/// Best available encoder for `Auto`. Order reflects real-world speed/quality on each OS.
pub fn pick_auto(caps: &HwCapabilities) -> HwEncoder {
    for pref in [HwEncoder::Nvenc, HwEncoder::VideoToolbox, HwEncoder::Qsv, HwEncoder::Amf] {
        if caps.encoders.contains(&pref) { return pref; }
    }
    HwEncoder::Software
}

#[cfg(target_os = "windows")]
fn gpu_name() -> Option<String> {
    std::process::Command::new("wmic").args(["path", "win32_VideoController", "get", "name"])
        .output().ok().and_then(|o| String::from_utf8_lossy(&o.stdout).lines().nth(1).map(|s| s.trim().to_string()))
}
#[cfg(target_os = "macos")]
fn gpu_name() -> Option<String> {
    std::process::Command::new("system_profiler").arg("SPDisplaysDataType").output().ok()
        .and_then(|o| String::from_utf8_lossy(&o.stdout).lines().find(|l| l.contains("Chipset Model"))
        .map(|l| l.split(':').nth(1).unwrap_or("").trim().to_string()))
}
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn gpu_name() -> Option<String> { None }

/// Encoder name to use for live screen recording (needs low latency, so AMF/QSV/NVENC/VT all qualify).
pub async fn best_h264_encoder_name(app: &AppHandle) -> &'static str {
    let caps = detect(app).await.unwrap_or_default();
    match pick_auto(&caps) {
        HwEncoder::Nvenc => "h264_nvenc",
        HwEncoder::Qsv => "h264_qsv",
        HwEncoder::Amf => "h264_amf",
        HwEncoder::VideoToolbox => "h264_videotoolbox",
        _ => "libx264",
    }
}
