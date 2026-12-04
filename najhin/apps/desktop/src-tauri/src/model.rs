//! Rust mirror of `@najhin/shared-types`. Field names are camelCase on the wire.
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

pub const TICKS_PER_SECOND: i64 = 705_600_000;

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct FrameRate { pub num: i64, pub den: i64 }

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TrackKind { Video, Audio, Overlay, Recording }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaAsset {
    pub id: String, pub path: String, pub name: String, pub kind: String,
    pub duration_ticks: i64, pub width: Option<u32>, pub height: Option<u32>,
    pub fps: Option<FrameRate>, pub has_audio: bool,
    pub audio_sample_rate: Option<u32>, pub audio_channels: Option<u32>,
    pub codec: Option<String>, pub proxy_path: Option<String>,
    pub waveform_path: Option<String>, pub thumbnail_sprite_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Transform {
    pub x: f64, pub y: f64, pub scale: f64, pub rotation: f64, pub opacity: f64,
    #[serde(default)] pub flip_h: bool,
    #[serde(default)] pub flip_v: bool,
}

/* ---- Visual FX (subset rendered by FFmpeg; the rest is CPU-composited by the preview) ---- */
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RemoveColor { pub enabled: bool, pub color: String, pub tolerance: f64, pub softness: f64, #[serde(default)] pub defringe: bool }
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ReplaceColor { pub enabled: bool, pub from: String, pub to: String, pub tolerance: f64, pub smoothness: f64 }
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ColorAdjust { #[serde(default)] pub brightness: f64, #[serde(default)] pub contrast: f64, #[serde(default)] pub saturation: f64, #[serde(default)] pub temperature: f64, #[serde(default)] pub hue: f64 }
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct VisualFx {
    #[serde(default)] pub remove_color: Option<RemoveColor>,
    #[serde(default)] pub replace_color: Option<ReplaceColor>,
    #[serde(default)] pub color_adjust: Option<ColorAdjust>,
    /// everything else (lut, border, shadow, glow, mask, deviceFrame) is accepted and ignored by the FFmpeg path
    #[serde(flatten)] pub other: HashMap<String, serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextPayload {
    pub content: String, pub font_family: String,
    #[serde(default = "default_font")] pub font_path: String,
    pub font_size: u32, pub color: String, pub background: Option<String>, pub align: String,
}
fn default_font() -> String {
    #[cfg(target_os = "windows")] { "C:/Windows/Fonts/arial.ttf".into() }
    #[cfg(target_os = "macos")] { "/System/Library/Fonts/Helvetica.ttc".into() }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))] { "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf".into() }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Clip {
    pub id: String, pub track_id: String, pub asset_id: Option<String>,
    pub start_ticks: i64, pub duration_ticks: i64, pub source_in_ticks: i64,
    pub speed: f64, pub transform: Transform, pub volume: f64, pub muted: bool,
    pub fade_in_ticks: i64, pub fade_out_ticks: i64, pub text: Option<TextPayload>,
    #[serde(default = "default_true")] pub preserve_pitch: bool,
    #[serde(default)] pub visual_fx: Option<VisualFx>,
    /// unknown UI-only fields (annotation, keyframes, cursorFx, captions …) are preserved round-trip
    #[serde(flatten)] pub extra: HashMap<String, serde_json::Value>,
}
fn default_true() -> bool { true }

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Track {
    pub id: String, pub kind: TrackKind, pub name: String, pub index: u32,
    pub locked: bool, pub muted: bool, pub hidden: bool, pub solo: bool, pub height: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSettings {
    pub name: String, pub width: u32, pub height: u32, pub fps: FrameRate,
    pub audio_sample_rate: u32, pub background_color: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub version: u32, pub id: String, pub settings: ProjectSettings,
    pub assets: HashMap<String, MediaAsset>, pub tracks: HashMap<String, Track>,
    pub clips: HashMap<String, Clip>, pub track_order: Vec<String>,
    #[serde(default)] pub markers: Vec<serde_json::Value>,
}
impl Project {
    pub fn duration_ticks(&self) -> i64 { self.clips.values().map(|c| c.start_ticks + c.duration_ticks).max().unwrap_or(0) }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "lowercase")]
pub enum RateControl { Crf { crf: u32 }, Bitrate { kbps: u64, #[serde(default)] two_pass: bool } }

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct TickRange { pub start: i64, pub end: i64 }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportPreset {
    pub container: String, pub video_codec: String, pub width: u32, pub height: u32,
    pub fps: FrameRate, pub rate_control: RateControl, pub audio_codec: String,
    pub audio_kbps: u32, pub hw: super::ffmpeg::capabilities::HwEncoder,
    pub range_ticks: Option<TickRange>,
    #[serde(default)] pub burn_captions: bool,
    #[serde(default)] pub two_pass: bool,
    #[serde(default = "default_true")] pub fast_start: bool,
    /// fast | balanced | quality → encoder preset family (see export.rs)
    #[serde(default = "default_speed")] pub encode_speed: String,
}
fn default_speed() -> String { "balanced".into() }
