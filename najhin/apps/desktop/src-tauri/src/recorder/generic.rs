//! Camera + voice-over recorders that work the same on Windows and macOS, and the `Router` that dispatches
//! `start()` to the right engine from `CaptureSource.kind`:
//!
//!   display | window  → OS screen recorder (windows.rs / macos.rs)
//!   camera            → `GenericRecorder`: ffmpeg capture (`avfoundation` on macOS, `dshow` on Windows)
//!                       → rawvideo BGRA over stdout → the same paced `FrameSink` → camera.mp4 (H.264 HW)
//!   audio             → `GenericRecorder`: Session with no video sink; mic (cpal) → mic.wav, optional system audio
//!
//! Why ffmpeg for the camera instead of the WebView's getUserMedia? The whole desktop recorder is browser-free:
//! no MediaRecorder, no WebM, no permission prompt owned by the WebView. ffmpeg is already bundled, and
//! AVFoundation / DirectShow give us the real device list and formats.

use super::{session::Session, sink::FrameSink, AudioDevice, CaptureSource, Recorder, RecorderStatus, RecordingConfig, RecordingResult};
use parking_lot::Mutex;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::{atomic::{AtomicBool, Ordering}, Arc};
use tauri::AppHandle;
use tokio::io::AsyncReadExt;

/* ------------------------------------------------------------------ */
/* Router                                                               */
/* ------------------------------------------------------------------ */
pub struct Router { screen: Box<dyn Recorder>, generic: GenericRecorder, active: Mutex<Option<Which>> }
#[derive(Clone, Copy)] enum Which { Screen, Generic }

impl Router { pub fn new(screen: Box<dyn Recorder>) -> Self { Self { screen, generic: GenericRecorder::default(), active: Mutex::new(None) } } }

#[async_trait::async_trait]
impl Recorder for Router {
    async fn list_sources(&self) -> anyhow::Result<Vec<CaptureSource>> {
        let mut v = self.screen.list_sources().await.unwrap_or_default();
        v.extend(self.generic.list_sources().await.unwrap_or_default());
        Ok(v)
    }
    async fn list_audio_devices(&self) -> anyhow::Result<Vec<AudioDevice>> { self.screen.list_audio_devices().await }
    async fn start(&self, app: AppHandle, cfg: RecordingConfig) -> anyhow::Result<PathBuf> {
        if self.active.lock().is_some() { anyhow::bail!("already recording"); }
        let which = match cfg.source.kind.as_str() { "camera" | "audio" => Which::Generic, _ => Which::Screen };
        let dir = match which { Which::Screen => self.screen.start(app, cfg).await?, Which::Generic => self.generic.start(app, cfg).await? };
        *self.active.lock() = Some(which);
        Ok(dir)
    }
    // NB: copy the enum out of the mutex BEFORE awaiting — a parking_lot guard held across `.await` makes the future !Send.
    async fn pause(&self) -> anyhow::Result<()> { let which = *self.active.lock(); match which { Some(Which::Screen) => self.screen.pause().await, Some(Which::Generic) => self.generic.pause().await, None => anyhow::bail!("not recording") } }
    async fn resume(&self) -> anyhow::Result<()> { let which = *self.active.lock(); match which { Some(Which::Screen) => self.screen.resume().await, Some(Which::Generic) => self.generic.resume().await, None => anyhow::bail!("not recording") } }
    async fn stop(&self) -> anyhow::Result<RecordingResult> {
        let which = self.active.lock().take();
        match which { Some(Which::Screen) => self.screen.stop().await, Some(Which::Generic) => self.generic.stop().await, None => anyhow::bail!("not recording") }
    }
    fn status(&self) -> RecorderStatus { let which = *self.active.lock(); match which { Some(Which::Screen) => self.screen.status(), Some(Which::Generic) => self.generic.status(), None => super::idle_status() } }
    fn permissions(&self) -> super::CapturePermissions { self.screen.permissions() }
    async fn request_permissions(&self) -> super::CapturePermissions { self.screen.request_permissions().await }
}

/* ------------------------------------------------------------------ */
/* Camera + voice-over                                                  */
/* ------------------------------------------------------------------ */
#[derive(Default)]
pub struct GenericRecorder { state: Mutex<Option<Active>>, finalizing: AtomicBool }
struct Active { session: Session, stop: Arc<AtomicBool>, child: Option<tokio::process::Child>, pump: Option<tokio::task::JoinHandle<()>> }

/// Camera devices as reported by ffmpeg (`-list_devices true`). Ids are `camera:<index>` (macOS) or `camera:<name>` (Windows).
pub async fn list_cameras(app: &AppHandle) -> anyhow::Result<Vec<CaptureSource>> {
    let ffmpeg = crate::ffmpeg::sidecar_path(app)?;
    let args: &[&str] = if cfg!(target_os = "macos") { &["-hide_banner", "-f", "avfoundation", "-list_devices", "true", "-i", ""] } else { &["-hide_banner", "-f", "dshow", "-list_devices", "true", "-i", "dummy"] };
    let out = tokio::process::Command::new(&ffmpeg).args(args).stdin(Stdio::null()).output().await?;
    let text = String::from_utf8_lossy(&out.stderr).to_string(); // ffmpeg prints the list on stderr
    Ok(parse_camera_list(&text))
}

pub fn parse_camera_list(text: &str) -> Vec<CaptureSource> {
    let mut v = vec![];
    if cfg!(target_os = "macos") {
        // [AVFoundation indev @ …] AVFoundation video devices:
        // [AVFoundation indev @ …] [0] FaceTime HD Camera
        // [AVFoundation indev @ …] AVFoundation audio devices:
        let mut in_video = false;
        for l in text.lines() {
            if l.contains("video devices:") { in_video = true; continue; }
            if l.contains("audio devices:") { in_video = false; continue; }
            if !in_video { continue; }
            if let Some(i) = l.find('[') { if let Some(j) = l[i + 1..].find(']') {
                // skip the "[AVFoundation indev @ 0x…]" prefix: take the LAST "[n] name" pair
                let tail = &l[i + 1 + j + 1..]; let tail = tail.trim();
                if let Some(k) = tail.find('[') { if let Some(m) = tail[k + 1..].find(']') { let idx = &tail[k + 1..k + 1 + m]; let name = tail[k + 1 + m + 1..].trim(); if idx.chars().all(|c| c.is_ascii_digit()) && !name.is_empty() && !name.contains("Capture screen") { v.push(cam(format!("camera:{idx}"), name)); } } }
            } }
        }
    } else {
        // [dshow @ …] "Integrated Camera" (video)
        for l in text.lines() { if l.contains("(video)") { if let (Some(a), Some(b)) = (l.find('"'), l.rfind('"')) { if b > a { let name = &l[a + 1..b]; v.push(cam(format!("camera:{name}"), name)); } } } }
    }
    v
}
fn cam(id: String, name: &str) -> CaptureSource { CaptureSource { id, kind: "camera".into(), name: name.into(), width: 1280, height: 720, scale_factor: 1.0, x: None, y: None, is_primary: None } }

/// ffmpeg input args that produce BGRA rawvideo on stdout for a camera id.
pub fn camera_input_args(id: &str, fps: u32, w: u32, h: u32) -> Vec<String> {
    let dev = id.trim_start_matches("camera:");
    let mut a: Vec<String> = vec!["-hide_banner".into(), "-loglevel".into(), "error".into(), "-nostdin".into()];
    if cfg!(target_os = "macos") { a.extend(["-f".into(), "avfoundation".into(), "-framerate".into(), fps.to_string(), "-video_size".into(), format!("{w}x{h}"), "-pixel_format".into(), "uyvy422".into(), "-i".into(), format!("{dev}:none")]); }
    else { a.extend(["-f".into(), "dshow".into(), "-framerate".into(), fps.to_string(), "-video_size".into(), format!("{w}x{h}"), "-i".into(), format!("video={dev}")]); }
    a.extend(["-an".into(), "-vf".into(), format!("scale={w}:{h}:flags=bilinear,format=bgra"), "-f".into(), "rawvideo".into(), "-pix_fmt".into(), "bgra".into(), "pipe:1".into()]);
    a
}

#[async_trait::async_trait]
impl Recorder for GenericRecorder {
    async fn list_sources(&self) -> anyhow::Result<Vec<CaptureSource>> { Ok(vec![]) } // cameras are listed by the `list_cameras` command (needs AppHandle)
    async fn list_audio_devices(&self) -> anyhow::Result<Vec<AudioDevice>> { super::audio::list_input_devices() }

    async fn start(&self, app: AppHandle, cfg: RecordingConfig) -> anyhow::Result<PathBuf> {
        if self.state.lock().is_some() { anyhow::bail!("already recording"); }
        let is_camera = cfg.source.kind == "camera";
        let (w, h) = if is_camera { ((cfg.source.width.max(320)) & !1, (cfg.source.height.max(240)) & !1) } else { (0, 0) };
        let encoder = if is_camera { crate::ffmpeg::capabilities::best_h264_encoder_name(&app).await } else { "none" };
        let mut session = Session::begin_with(app.clone(), cfg.clone(), w, h, encoder, None, is_camera).await?;
        let stop = Arc::new(AtomicBool::new(false));
        let (child, pump) = if is_camera {
            // camera.mp4 is written by the Session's FrameSink under the name screen.mp4; rename at finish via result.kind
            let ffmpeg = crate::ffmpeg::sidecar_path(&app)?;
            let mut cmd = tokio::process::Command::new(&ffmpeg);
            cmd.args(camera_input_args(&cfg.source.id, cfg.fps(), w, h)).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
            #[cfg(windows)] { use std::os::windows::process::CommandExt; cmd.creation_flags(0x0800_0000); }
            let mut child = cmd.spawn().map_err(|e| anyhow::anyhow!("cannot start camera capture: {e}"))?;
            let mut stdout = child.stdout.take().expect("piped");
            let stderr = child.stderr.take().expect("piped");
            tokio::spawn(async move { use tokio::io::{AsyncBufReadExt, BufReader}; let mut l = BufReader::new(stderr).lines(); while let Ok(Some(x)) = l.next_line().await { log::warn!("ffmpeg(cam): {x}"); } });
            let sink: Arc<Mutex<Option<FrameSink>>> = session.sink(); let frame_bytes = (w * h * 4) as usize; let s2 = stop.clone();
            let pump = tokio::spawn(async move {
                let mut buf = vec![0u8; frame_bytes];
                while !s2.load(Ordering::Relaxed) {
                    if stdout.read_exact(&mut buf).await.is_err() { break; }
                    if let Some(s) = sink.lock().as_ref() { s.push(Arc::from(buf.as_slice())); }
                }
            });
            (Some(child), Some(pump))
        } else { (None, None) };
        let _ = &mut session;
        let dir = session.dir.clone();
        *self.state.lock() = Some(Active { session, stop, child, pump });
        Ok(dir)
    }
    async fn pause(&self) -> anyhow::Result<()> { if let Some(a) = self.state.lock().as_ref() { a.session.pause(); Ok(()) } else { anyhow::bail!("not recording") } }
    async fn resume(&self) -> anyhow::Result<()> { if let Some(a) = self.state.lock().as_ref() { a.session.resume(); Ok(()) } else { anyhow::bail!("not recording") } }
    async fn stop(&self) -> anyhow::Result<RecordingResult> {
        let Some(mut a) = self.state.lock().take() else { anyhow::bail!("not recording") };
        self.finalizing.store(true, Ordering::Relaxed);
        let stop = a.stop.clone(); let child = a.child.take(); let pump = a.pump.take();
        let res = a.session.finish(move || {
            stop.store(true, Ordering::Relaxed);
            if let Some(mut c) = child { let _ = c.start_kill(); }
            if let Some(p) = pump { p.abort(); }
            Ok(())
        }).await;
        self.finalizing.store(false, Ordering::Relaxed);
        res
    }
    fn status(&self) -> RecorderStatus { self.state.lock().as_ref().map(|a| a.session.status(self.finalizing.load(Ordering::Relaxed))).unwrap_or_else(super::idle_status) }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parses_avfoundation_and_dshow_lists() {
        let mac = "[AVFoundation indev @ 0x1] AVFoundation video devices:\n[AVFoundation indev @ 0x1] [0] FaceTime HD Camera\n[AVFoundation indev @ 0x1] [1] Capture screen 0\n[AVFoundation indev @ 0x1] AVFoundation audio devices:\n[AVFoundation indev @ 0x1] [0] MacBook Pro Microphone\n";
        let win = "[dshow @ 0x1] \"Integrated Camera\" (video)\n[dshow @ 0x1]   Alternative name \"@device_pnp…\"\n[dshow @ 0x1] \"Microphone (Realtek)\" (audio)\n";
        let v = parse_camera_list(if cfg!(target_os = "macos") { mac } else { win });
        assert_eq!(v.len(), 1); assert_eq!(v[0].kind, "camera");
        if cfg!(target_os = "macos") { assert_eq!(v[0].id, "camera:0"); } else { assert_eq!(v[0].id, "camera:Integrated Camera"); }
    }
    #[test]
    fn camera_args_output_bgra_rawvideo() {
        let a = camera_input_args("camera:0", 30, 1280, 720).join(" ");
        assert!(a.contains("-f rawvideo -pix_fmt bgra pipe:1")); assert!(a.contains("format=bgra")); assert!(a.contains("-video_size 1280x720"));
    }
}
