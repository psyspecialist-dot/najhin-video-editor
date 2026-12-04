//! Capture permissions — asked BEFORE the user presses Record so a denial shows a fix-it hint instead of
//! an empty black recording.
//!
//!   macOS   : Screen Recording (TCC, `CGPreflightScreenCaptureAccess` / `CGRequestScreenCaptureAccess`,
//!             10.15+) + Microphone (AVCaptureDevice authorization via `cpal` opening a stream).
//!             A denied Screen Recording permission can only be fixed in System Settings → Privacy & Security
//!             → Screen Recording (the app must be relaunched afterwards — macOS caches the grant).
//!   Windows : WGC needs no TCC-style grant; the microphone is governed by Settings → Privacy → Microphone
//!             ("Let desktop apps access your microphone"). We report `prompt` and let cpal surface a denial.

use super::CapturePermissions;

pub fn platform() -> &'static str { if cfg!(target_os = "windows") { "windows" } else if cfg!(target_os = "macos") { "macos" } else { "linux" } }

pub fn current() -> CapturePermissions {
    #[cfg(target_os = "macos")]
    {
        let screen = if unsafe { CGPreflightScreenCaptureAccess() } { "granted" } else { "prompt" };
        CapturePermissions { screen, microphone: mic_state(), api_available: macos_sck_available(), platform: "macos",
            hint: Some("macOS: System Settings → Privacy & Security → Screen Recording / Microphone → enable Najhin, then relaunch the app.".into()) }
    }
    #[cfg(target_os = "windows")]
    {
        CapturePermissions { screen: "not-required", microphone: mic_state(), api_available: windows_wgc_available(), platform: "windows",
            hint: Some("Windows: Settings → Privacy & security → Microphone → allow desktop apps. Screen capture needs Windows 10 version 1903 or newer.".into()) }
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    { CapturePermissions { screen: "denied", microphone: "unknown", api_available: false, platform: platform(), hint: Some("Screen recording is available in the Windows and macOS builds.".into()) } }
}

/// Triggers the OS prompts (macOS TCC sheet) and returns the resulting state.
pub async fn request() -> CapturePermissions {
    #[cfg(target_os = "macos")]
    { let _ = tokio::task::spawn_blocking(|| unsafe { CGRequestScreenCaptureAccess() }).await; }
    // Opening (and immediately closing) an input stream makes macOS/Windows show the microphone prompt.
    let _ = tokio::task::spawn_blocking(|| {
        use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
        let host = cpal::default_host();
        if let Some(dev) = host.default_input_device() {
            if let Ok(cfg) = dev.default_input_config() {
                if let Ok(s) = dev.build_input_stream(&cfg.into(), |_: &[f32], _| {}, |_| {}, None) { let _ = s.play(); std::thread::sleep(std::time::Duration::from_millis(150)); drop(s); }
            }
        }
    }).await;
    current()
}

#[allow(dead_code)] // only reachable on Windows / macOS
fn mic_state() -> &'static str {
    use cpal::traits::HostTrait;
    match cpal::default_host().default_input_device() { Some(_) => "prompt", None => "denied" }
}

#[cfg(target_os = "macos")]
extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
}
#[cfg(target_os = "macos")]
fn macos_sck_available() -> bool {
    // ScreenCaptureKit shipped in 12.3; `tauri.conf.json` sets minimumSystemVersion 12.3 so this is a sanity check only.
    let v = std::process::Command::new("sw_vers").arg("-productVersion").output().ok().and_then(|o| String::from_utf8(o.stdout).ok()).unwrap_or_default();
    let mut it = v.trim().split('.').filter_map(|p| p.parse::<u32>().ok());
    match (it.next(), it.next()) { (Some(maj), Some(min)) => maj > 12 || (maj == 12 && min >= 3), (Some(maj), None) => maj >= 13, _ => true }
}
#[cfg(target_os = "windows")]
fn windows_wgc_available() -> bool {
    // Windows.Graphics.Capture: build 18362 (1903). `windows-capture` returns an error otherwise; we pre-check the build number.
    let out = std::process::Command::new("cmd").args(["/C", "ver"]).output().ok().and_then(|o| String::from_utf8(o.stdout).ok()).unwrap_or_default();
    out.split(|c: char| !c.is_ascii_digit()).filter_map(|p| p.parse::<u32>().ok()).any(|n| n >= 18362) || out.is_empty()
}
