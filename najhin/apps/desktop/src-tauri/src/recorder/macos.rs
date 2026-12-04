//! macOS recorder — ScreenCaptureKit (12.3+), works on every Mac incl. iMac / Apple-silicon / Intel.
//!
//! SCK delivers BGRA IOSurface-backed CMSampleBuffers for the display or window AND system audio as PCM
//! from one SCStream — no virtual audio driver (BlackHole/Soundflower) needed. Frames are copied once into
//! an `Arc<[u8]>` (region crop = row memcpy) and handed to the paced `FrameSink` (ffmpeg → h264_videotoolbox).
//!
//! Permissions: Screen Recording (TCC) — see permissions.rs; `NSMicrophoneUsageDescription` /
//! `NSScreenCaptureUsageDescription` live in Info.plist and `com.apple.security.device.audio-input` in
//! entitlements.plist. Mic via cpal (CoreAudio).

use super::{session::Session, sink::FrameSink, AudioDevice, CaptureRegion, CaptureSource, Recorder, RecordingConfig, RecordingResult, RecorderStatus};
use parking_lot::Mutex;
use std::path::PathBuf;
use std::sync::{atomic::{AtomicBool, AtomicU32, Ordering}, Arc};
use tauri::AppHandle;

type Wav = hound::WavWriter<std::io::BufWriter<std::fs::File>>;

#[derive(Default)]
pub struct MacRecorder { state: Mutex<Option<Active>>, finalizing: AtomicBool }

struct Active { session: Session, stream: Arc<Mutex<Option<SendStream>>> }

/// `SCStream` wraps Objective-C objects and is `!Send`; `Recorder` must be `Send + Sync` (it lives in Tauri state and
/// crosses `.await`). ScreenCaptureKit documents `startCapture`/`stopCapture` as thread-safe, so marking the wrapper
/// `Send` is sound as long as all other access stays on the SCK output queue (it does: see `Output`).
struct SendStream(screencapturekit::stream::SCStream);
unsafe impl Send for SendStream {}
impl SendStream { fn stop(self) -> anyhow::Result<()> { self.0.stop_capture().map_err(|e| anyhow::anyhow!("{e}")) } }

/// Shared with the SCK output queue.
struct Output {
    sink: Arc<Mutex<Option<FrameSink>>>,
    wav: Arc<Mutex<Option<Wav>>>,
    paused: Arc<AtomicBool>,
    sys_level: Arc<AtomicU32>,
    /// (x, y, w, h) in physical px inside the delivered frame; `full` = stream already sized to the target
    crop: (u32, u32, u32, u32), full: bool,
}

impl screencapturekit::stream::output_trait::SCStreamOutputTrait for Output {
    fn did_output_sample_buffer(&self, sample: screencapturekit::cm::CMSampleBuffer, of_type: screencapturekit::stream::output_type::SCStreamOutputType) {
        use screencapturekit::stream::output_type::SCStreamOutputType;
        match of_type {
            SCStreamOutputType::Screen => {
                if self.paused.load(Ordering::Relaxed) { return; }
                let Ok(buf) = sample.get_image_buffer() else { return };
                let (fw, fh) = (buf.get_width() as u32, buf.get_height() as u32);
                let Ok(bytes) = buf.lock_and_copy_bgra() else { return }; // strips row padding → fw*fh*4
                let (x, y, w, h) = self.crop;
                let frame: Arc<[u8]> = if self.full || (x == 0 && y == 0 && w == fw && h == fh) { Arc::from(bytes) } else {
                    if x + w > fw || y + h > fh { return; }
                    let mut out = Vec::with_capacity((w * h * 4) as usize);
                    for row in y..y + h { let s = ((row * fw + x) * 4) as usize; out.extend_from_slice(&bytes[s..s + (w * 4) as usize]); }
                    Arc::from(out)
                };
                if let Some(s) = self.sink.lock().as_ref() { s.push(frame); }
            }
            SCStreamOutputType::Audio => {
                let Ok(pcm) = sample.get_audio_buffer_list_f32_interleaved() else { return };
                self.sys_level.store(super::audio::rms_db(&pcm).to_bits(), Ordering::Relaxed);
                if self.paused.load(Ordering::Relaxed) { return; }
                // try_lock: never block the SCK audio queue
                if let Some(mut g) = self.wav.try_lock() { if let Some(wav) = g.as_mut() { for s in pcm { let _ = wav.write_sample(s); } } }
            }
        }
    }
}

#[async_trait::async_trait]
impl Recorder for MacRecorder {
    async fn list_sources(&self) -> anyhow::Result<Vec<CaptureSource>> {
        use screencapturekit::shareable_content::SCShareableContent;
        let content = SCShareableContent::get()?;
        let mut out = vec![];
        let main_id = unsafe { CGMainDisplayID() };
        for d in content.displays() {
            let id = d.display_id();
            let f = d.frame();
            let scale = backing_scale(id);
            out.push(CaptureSource { id: format!("display:{id}"), kind: "display".into(),
                name: if id == main_id { "Built-in / main display".into() } else { format!("Display {id}") },
                width: d.width() as u32, height: d.height() as u32, scale_factor: scale,
                x: Some(f.origin.x as i32), y: Some(f.origin.y as i32), is_primary: Some(id == main_id) });
        }
        for w in content.windows().into_iter().filter(|w| w.is_on_screen() && w.title().map(|t| !t.is_empty()).unwrap_or(false)) {
            let f = w.frame();
            if f.size.width < 32.0 || f.size.height < 32.0 { continue; }
            out.push(CaptureSource { id: format!("window:{}", w.window_id()), kind: "window".into(),
                name: format!("{} — {}", w.owning_application().and_then(|a| a.application_name()).unwrap_or_default(), w.title().unwrap_or_default()),
                width: f.size.width as u32, height: f.size.height as u32, scale_factor: backing_scale(main_id), x: None, y: None, is_primary: None });
        }
        Ok(out)
    }

    async fn list_audio_devices(&self) -> anyhow::Result<Vec<AudioDevice>> {
        let mut v = super::audio::list_input_devices()?;
        v.push(AudioDevice { id: "sck:system".into(), name: "System audio (ScreenCaptureKit)".into(), kind: "loopback".into(), is_default: true });
        Ok(v)
    }

    async fn start(&self, app: AppHandle, cfg: RecordingConfig) -> anyhow::Result<PathBuf> {
        use screencapturekit::{shareable_content::SCShareableContent, stream::{configuration::SCStreamConfiguration, content_filter::SCContentFilter, output_type::SCStreamOutputType, SCStream}};
        if self.state.lock().is_some() { anyhow::bail!("already recording"); }
        if !unsafe { CGPreflightScreenCaptureAccess() } { unsafe { CGRequestScreenCaptureAccess(); } anyhow::bail!("Screen Recording permission is required: System Settings → Privacy & Security → Screen Recording → enable Najhin, then relaunch."); }

        let content = SCShareableContent::get()?;
        let scale = if cfg.source.scale_factor > 0.0 { cfg.source.scale_factor } else { 2.0 };
        // Resolve the content filter + physical frame size delivered by SCK
        let (filter, fw, fh) = if let Some(id) = cfg.source.id.strip_prefix("display:") {
            let d = content.displays().into_iter().find(|d| d.display_id().to_string() == id).ok_or_else(|| anyhow::anyhow!("display is no longer connected"))?;
            let (w, h) = ((d.width() as f64 * scale) as u32 & !1, (d.height() as f64 * scale) as u32 & !1);
            (SCContentFilter::new().with_display_excluding_windows(&d, &[]), w, h)
        } else {
            let id = cfg.source.id.trim_start_matches("window:");
            let win = content.windows().into_iter().find(|w| w.window_id().to_string() == id).ok_or_else(|| anyhow::anyhow!("window was closed"))?;
            let f = win.frame();
            (SCContentFilter::new().with_desktop_independent_window(&win), (f.size.width * scale) as u32 & !1, (f.size.height * scale) as u32 & !1)
        };
        let (cx, cy, cw, ch) = match (&cfg.region, cfg.source.kind.as_str()) {
            (Some(r), "display") => r.to_physical(scale, fw, fh),
            _ => (0, 0, fw.max(2), fh.max(2)),
        };
        let full = cx == 0 && cy == 0 && cw == fw && ch == fh;

        let config = SCStreamConfiguration::new()
            .set_width(fw)?.set_height(fh)?
            .set_captures_audio(cfg.system_audio)?
            .set_excludes_current_process_audio(true)?
            .set_shows_cursor(cfg.capture_cursor)?
            .set_minimum_frame_interval(&screencapturekit::cm::CMTime { value: 1, timescale: cfg.fps() as i32, ..Default::default() })?
            .set_pixel_format(screencapturekit::stream::configuration::PixelFormat::BGRA)?
            .set_queue_depth(6)?;

        let sys_level = Arc::new(AtomicU32::new((-96.0f32).to_bits()));
        let mut session = Session::begin(app.clone(), cfg.clone(), cw, ch, "h264_videotoolbox", Some(sys_level.clone())).await?;
        let wav: Arc<Mutex<Option<Wav>>> = Arc::new(Mutex::new(if cfg.system_audio {
            Some(hound::WavWriter::create(session.dir.join("system.wav"), hound::WavSpec { channels: 2, sample_rate: 48000, bits_per_sample: 32, sample_format: hound::SampleFormat::Float })?)
        } else { None }));
        { let wav2 = wav.clone(); let path = session.dir.join("system.wav"); let enabled = cfg.system_audio;
          session.set_system_audio_finalizer(Box::new(move || { if let Some(w) = wav2.lock().take() { w.finalize()?; } Ok(if enabled && path.exists() { Some(path) } else { None }) })); }

        let output = || Output { sink: session.sink(), wav: wav.clone(), paused: session.paused.clone(), sys_level: sys_level.clone(), crop: (cx, cy, cw, ch), full };
        let mut stream = SCStream::new(&filter, &config);
        stream.add_output_handler(output(), SCStreamOutputType::Screen);
        if cfg.system_audio { stream.add_output_handler(output(), SCStreamOutputType::Audio); }
        stream.start_capture().map_err(|e| anyhow::anyhow!("ScreenCaptureKit refused to start: {e}"))?;

        let dir = session.dir.clone();
        *self.state.lock() = Some(Active { session, stream: Arc::new(Mutex::new(Some(SendStream(stream)))) });
        Ok(dir)
    }

    async fn pause(&self) -> anyhow::Result<()> { if let Some(a) = self.state.lock().as_ref() { a.session.pause(); Ok(()) } else { anyhow::bail!("not recording") } }
    async fn resume(&self) -> anyhow::Result<()> { if let Some(a) = self.state.lock().as_ref() { a.session.resume(); Ok(()) } else { anyhow::bail!("not recording") } }

    async fn stop(&self) -> anyhow::Result<RecordingResult> {
        let Some(a) = self.state.lock().take() else { anyhow::bail!("not recording") };
        self.finalizing.store(true, Ordering::Relaxed);
        let stream = a.stream.clone();
        let stream_to_stop = stream.lock().take(); // take BEFORE the await (no guard across await)
        let res = a.session.finish(move || { if let Some(s) = stream_to_stop { s.stop()?; } Ok(()) }).await;
        self.finalizing.store(false, Ordering::Relaxed);
        res
    }

    fn status(&self) -> RecorderStatus { self.state.lock().as_ref().map(|a| a.session.status(self.finalizing.load(Ordering::Relaxed))).unwrap_or_else(super::idle_status) }
}

/// Backing scale of a display (2.0 on Retina, 1.0 on external 1080p panels) — pixel width / point width.
fn backing_scale(display_id: u32) -> f64 {
    unsafe {
        let mode = CGDisplayCopyDisplayMode(display_id);
        if mode.is_null() { return 2.0; }
        let (pw, w) = (CGDisplayModeGetPixelWidth(mode) as f64, CGDisplayModeGetWidth(mode) as f64);
        CFRelease(mode as *const _);
        if w > 0.0 { (pw / w * 100.0).round() / 100.0 } else { 2.0 }
    }
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGMainDisplayID() -> u32;
    fn CGDisplayCopyDisplayMode(display: u32) -> *mut std::ffi::c_void;
    fn CGDisplayModeGetPixelWidth(mode: *mut std::ffi::c_void) -> usize;
    fn CGDisplayModeGetWidth(mode: *mut std::ffi::c_void) -> usize;
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
}
#[link(name = "CoreFoundation", kind = "framework")]
extern "C" { fn CFRelease(cf: *const std::ffi::c_void); }
