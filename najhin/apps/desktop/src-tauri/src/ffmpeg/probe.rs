//! ffprobe wrapper → MediaAsset. Runs in the background on import; the UI
//! shows a placeholder clip immediately and patches metadata when ready.
use crate::model::{FrameRate, MediaAsset, TICKS_PER_SECOND};
use serde::Deserialize;
use tauri::AppHandle;
use tauri_plugin_shell::ShellExt;

#[derive(Deserialize)] struct Probe { streams: Vec<Stream>, format: Format }
#[derive(Deserialize)] struct Format { duration: Option<String> }
#[derive(Deserialize)] struct Stream {
    codec_type: String, codec_name: Option<String>, width: Option<u32>, height: Option<u32>,
    r_frame_rate: Option<String>, avg_frame_rate: Option<String>, sample_rate: Option<String>, channels: Option<u32>,
    duration: Option<String>, nb_frames: Option<String>,
}

fn parse_rate(s: &str) -> Option<FrameRate> {
    let (n, d) = s.split_once('/')?;
    let (n, d) = (n.parse::<i64>().ok()?, d.parse::<i64>().ok()?);
    if n == 0 || d == 0 { None } else { Some(FrameRate { num: n, den: d }) }
}

pub async fn probe(app: &AppHandle, path: &str) -> anyhow::Result<MediaAsset> {
    let out = app.shell().sidecar("ffprobe")?
        .args(["-v", "error", "-print_format", "json", "-show_format", "-show_streams", path])
        .output().await?;
    if !out.status.success() { anyhow::bail!("ffprobe failed: {}", String::from_utf8_lossy(&out.stderr)); }
    let p: Probe = serde_json::from_slice(&out.stdout)?;

    let video = p.streams.iter().find(|s| s.codec_type == "video" && s.nb_frames.as_deref() != Some("1"));
    let image = p.streams.iter().find(|s| s.codec_type == "video" && s.nb_frames.as_deref() == Some("1"));
    let audio = p.streams.iter().find(|s| s.codec_type == "audio");

    let dur_secs: f64 = p.format.duration.as_deref().and_then(|d| d.parse().ok())
        .or_else(|| video.and_then(|v| v.duration.as_deref()).and_then(|d| d.parse().ok()))
        .unwrap_or(if image.is_some() { 5.0 } else { 0.0 }); // images default to 5 s

    let kind = if video.is_some() { "video" } else if image.is_some() { "image" } else { "audio" };
    let name = std::path::Path::new(path).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let vs = video.or(image);

    Ok(MediaAsset {
        id: uuid::Uuid::new_v4().to_string(), path: path.to_string(), name, kind: kind.into(),
        duration_ticks: (dur_secs * TICKS_PER_SECOND as f64).round() as i64,
        width: vs.and_then(|v| v.width), height: vs.and_then(|v| v.height),
        // prefer avg_frame_rate (true rate for VFR files), fall back to r_frame_rate
        fps: video.and_then(|v| v.avg_frame_rate.as_deref().and_then(parse_rate).or_else(|| v.r_frame_rate.as_deref().and_then(parse_rate))),
        has_audio: audio.is_some(),
        audio_sample_rate: audio.and_then(|a| a.sample_rate.as_deref()).and_then(|s| s.parse().ok()),
        audio_channels: audio.and_then(|a| a.channels),
        codec: vs.and_then(|v| v.codec_name.clone()),
        proxy_path: None, waveform_path: None, thumbnail_sprite_path: None,
    })
}
