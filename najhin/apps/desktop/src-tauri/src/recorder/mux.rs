//! Post-stop mux: `screen.mp4` (+ `mic.wav` + `system.wav`) → `recording.mp4`.
//! Video is stream-copied (no re-encode, ~1 s for a 10-min recording); audio layers are mixed to one AAC
//! track (`amix` with `normalize=0` so levels are not halved). Separate layer files are kept for the timeline.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use tauri::AppHandle;

pub fn mux_args(screen: &Path, mic: Option<&str>, sys: Option<&str>, out: &Path) -> Vec<String> {
    let mut a: Vec<String> = vec!["-hide_banner".into(), "-loglevel".into(), "error".into(), "-nostdin".into(), "-y".into(), "-i".into(), screen.to_string_lossy().into()];
    let mut audio_inputs = 0;
    for p in [mic, sys].into_iter().flatten() { a.extend(["-i".into(), p.to_string()]); audio_inputs += 1; }
    a.extend(["-map".into(), "0:v:0".into()]);
    match audio_inputs {
        0 => {}
        1 => a.extend(["-map".into(), "1:a:0".into()]),
        _ => a.extend(["-filter_complex".into(), "[1:a][2:a]amix=inputs=2:duration=longest:normalize=0[a]".into(), "-map".into(), "[a]".into()]),
    }
    a.extend(["-c:v".into(), "copy".into()]);
    if audio_inputs > 0 { a.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "192k".into(), "-ar".into(), "48000".into(), "-ac".into(), "2".into()]); }
    a.extend(["-shortest".into(), "-movflags".into(), "+faststart".into(), out.to_string_lossy().into()]);
    a
}

pub async fn mux_session(app: &AppHandle, screen: &Path, mic: Option<&str>, sys: Option<&str>, out: &Path) -> anyhow::Result<PathBuf> {
    let ffmpeg = crate::ffmpeg::sidecar_path(app)?;
    let args = mux_args(screen, mic, sys, out);
    let mut cmd = tokio::process::Command::new(&ffmpeg);
    cmd.args(&args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped()).kill_on_drop(true);
    #[cfg(windows)] { use std::os::windows::process::CommandExt; cmd.creation_flags(0x0800_0000); }
    let outp = tokio::time::timeout(std::time::Duration::from_secs(120), cmd.output()).await.map_err(|_| anyhow::anyhow!("mux timed out"))??;
    if !outp.status.success() { anyhow::bail!("ffmpeg mux failed: {}", String::from_utf8_lossy(&outp.stderr).lines().last().unwrap_or("")); }
    Ok(out.to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mixes_two_layers_and_copies_video() {
        let a = mux_args(Path::new("s.mp4"), Some("m.wav"), Some("y.wav"), Path::new("r.mp4")).join(" ");
        assert!(a.contains("amix=inputs=2")); assert!(a.contains("-c:v copy")); assert!(a.contains("-c:a aac"));
        let b = mux_args(Path::new("s.mp4"), None, None, Path::new("r.mp4")).join(" ");
        assert!(!b.contains("-c:a")); assert!(b.contains("-map 0:v:0"));
        let c = mux_args(Path::new("s.mp4"), None, Some("y.wav"), Path::new("r.mp4")).join(" ");
        assert!(c.contains("-map 1:a:0"));
    }
}
