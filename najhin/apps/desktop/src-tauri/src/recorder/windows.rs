//! Windows recorder — Windows.Graphics.Capture via the `windows-capture` crate.
//!
//! WGC hands us D3D11 textures on a dedicated thread at up to display refresh. `windows-capture` maps them
//! to CPU BGRA buffers; `buffer_crop` gives us the region (or the even-aligned full frame) tightly packed,
//! which we push into the paced `FrameSink` (ffmpeg → h264_nvenc / qsv / amf / libx264).
//! System audio: WASAPI loopback on the default render endpoint (audio.rs). Mic: cpal.
//! Requires Windows 10 1903+. The yellow capture border is disabled (`DrawBorderSettings::WithoutBorder`).

use super::{session::Session, sink::FrameSink, AudioDevice, CaptureRegion, CaptureSource, Recorder, RecordingConfig, RecordingResult, RecorderStatus};
use parking_lot::Mutex;
use std::path::PathBuf;
use std::sync::{atomic::{AtomicBool, Ordering}, Arc};
use tauri::AppHandle;
use windows_capture::{
    capture::{Context, GraphicsCaptureApiHandler},
    frame::Frame,
    graphics_capture_api::InternalCaptureControl,
    monitor::Monitor,
    settings::{ColorFormat, CursorCaptureSettings, DrawBorderSettings, Settings},
    window::Window,
};

#[derive(Default)]
pub struct WinRecorder { state: Mutex<Option<Active>>, finalizing: AtomicBool }

struct Active { session: Session, stop_flag: Arc<AtomicBool>, capture_thread: Option<std::thread::JoinHandle<()>> }

/// Shared with the WGC callback thread.
struct Shared { sink: Arc<Mutex<Option<FrameSink>>>, stop: Arc<AtomicBool>, crop: (u32, u32, u32, u32) }

struct Handler { shared: Arc<Shared> }

impl GraphicsCaptureApiHandler for Handler {
    type Flags = Arc<Shared>;
    type Error = anyhow::Error;
    fn new(ctx: Context<Self::Flags>) -> Result<Self, Self::Error> { Ok(Self { shared: ctx.flags }) }
    fn on_frame_arrived(&mut self, frame: &mut Frame, control: InternalCaptureControl) -> Result<(), Self::Error> {
        if self.shared.stop.load(Ordering::Relaxed) { control.stop(); return Ok(()); }
        let (x, y, w, h) = self.shared.crop;
        // Crop to the region / even-sized target (WGC may report odd sizes on scaled displays)
        let mut buf = frame.buffer_crop(x, y, x + w, y + h)?;
        let bytes = buf.as_nopadding_buffer()?; // tightly packed BGRA
        if let Some(s) = self.shared.sink.lock().as_ref() { s.push(Arc::from(bytes)); }
        Ok(())
    }
    fn on_closed(&mut self) -> Result<(), Self::Error> { Ok(()) } // window closed → capture ends gracefully; stop() finalises what we have
}

fn physical_rect(cfg: &RecordingConfig) -> (u32, u32, u32, u32) {
    let scale = if cfg.source.scale_factor > 0.0 { cfg.source.scale_factor } else { 1.0 };
    let (sw, sh) = ((cfg.source.width as f64 * scale) as u32, (cfg.source.height as f64 * scale) as u32);
    match (&cfg.region, cfg.source.kind.as_str()) {
        (Some(r), "display") => r.to_physical(scale, sw, sh),
        _ => CaptureRegion { x: 0.0, y: 0.0, width: cfg.source.width as f64, height: cfg.source.height as f64 }.to_physical(scale, sw, sh),
    }
}

#[async_trait::async_trait]
impl Recorder for WinRecorder {
    async fn list_sources(&self) -> anyhow::Result<Vec<CaptureSource>> {
        let mut out = vec![];
        let primary = Monitor::primary().ok().and_then(|m| m.index().ok());
        for (i, m) in Monitor::enumerate()?.into_iter().enumerate() {
            let idx = m.index()?; let scale = m.scale_factor().unwrap_or(1.0) as f64;
            let (pw, ph) = (m.width()?, m.height()?);
            out.push(CaptureSource { id: format!("display:{idx}"), kind: "display".into(),
                name: m.name().ok().filter(|n| !n.is_empty()).unwrap_or_else(|| format!("Display {}", i + 1)),
                width: (pw as f64 / scale).round() as u32, height: (ph as f64 / scale).round() as u32, scale_factor: scale,
                x: Some(0), y: Some(0), is_primary: Some(primary == Some(idx)) });
        }
        for w in Window::enumerate()?.into_iter().filter(|w| w.is_valid() && w.title().map(|t| !t.is_empty()).unwrap_or(false)) {
            let r = w.rect().unwrap_or_default();
            let (ww, wh) = ((r.right - r.left).max(0) as u32, (r.bottom - r.top).max(0) as u32);
            if ww < 32 || wh < 32 { continue; }
            out.push(CaptureSource { id: format!("window:{}", w.as_raw_hwnd() as isize), kind: "window".into(), name: w.title()?, width: ww, height: wh, scale_factor: 1.0, x: None, y: None, is_primary: None });
        }
        Ok(out)
    }

    async fn list_audio_devices(&self) -> anyhow::Result<Vec<AudioDevice>> {
        let mut v = super::audio::list_input_devices()?;
        v.push(AudioDevice { id: "wasapi:loopback".into(), name: "System audio (what you hear)".into(), kind: "loopback".into(), is_default: true });
        Ok(v)
    }

    async fn start(&self, app: AppHandle, cfg: RecordingConfig) -> anyhow::Result<PathBuf> {
        if self.state.lock().is_some() { anyhow::bail!("already recording"); }
        let (x, y, w, h) = physical_rect(&cfg);
        let encoder = crate::ffmpeg::capabilities::best_h264_encoder_name(&app).await;
        let session = Session::begin(app.clone(), cfg.clone(), w, h, encoder, None).await?;
        let stop = Arc::new(AtomicBool::new(false));
        let shared = Arc::new(Shared { sink: session.sink(), stop: stop.clone(), crop: (x, y, w, h) });

        let cursor = if cfg.capture_cursor { CursorCaptureSettings::WithCursor } else { CursorCaptureSettings::WithoutCursor };
        let src_id = cfg.source.id.clone();
        // WGC must run on its own thread with a message pump → windows-capture handles it in `start`
        let capture_thread = std::thread::Builder::new().name("najhin-wgc".into()).spawn(move || {
            let res = if let Some(idx) = src_id.strip_prefix("display:") {
                match Monitor::from_index(idx.parse().unwrap_or(1)) {
                    Ok(m) => Handler::start(Settings::new(m, cursor, DrawBorderSettings::WithoutBorder, ColorFormat::Bgra8, shared)).map_err(|e| anyhow::anyhow!("{e}")),
                    Err(e) => Err(anyhow::anyhow!("monitor {idx} not found: {e}")),
                }
            } else {
                let hwnd = src_id.trim_start_matches("window:").parse::<isize>().unwrap_or(0);
                let win = Window::from_raw_hwnd(hwnd as *mut _);
                Handler::start(Settings::new(win, cursor, DrawBorderSettings::WithoutBorder, ColorFormat::Bgra8, shared)).map_err(|e| anyhow::anyhow!("{e}"))
            };
            if let Err(e) = res { log::error!("WGC capture ended with error: {e}"); }
        })?;

        let dir = session.dir.clone();
        *self.state.lock() = Some(Active { session, stop_flag: stop, capture_thread: Some(capture_thread) });
        Ok(dir)
    }

    async fn pause(&self) -> anyhow::Result<()> { if let Some(a) = self.state.lock().as_ref() { a.session.pause(); Ok(()) } else { anyhow::bail!("not recording") } }
    async fn resume(&self) -> anyhow::Result<()> { if let Some(a) = self.state.lock().as_ref() { a.session.resume(); Ok(()) } else { anyhow::bail!("not recording") } }

    async fn stop(&self) -> anyhow::Result<RecordingResult> {
        let Some(mut a) = self.state.lock().take() else { anyhow::bail!("not recording") };
        self.finalizing.store(true, Ordering::Relaxed);
        let stop_flag = a.stop_flag.clone(); let thread = a.capture_thread.take();
        let res = a.session.finish(move || {
            stop_flag.store(true, Ordering::Relaxed);
            if let Some(t) = thread { let _ = t.join(); } // WGC thread exits after control.stop()
            Ok(())
        }).await;
        self.finalizing.store(false, Ordering::Relaxed);
        res
    }

    fn status(&self) -> RecorderStatus { self.state.lock().as_ref().map(|a| a.session.status(self.finalizing.load(Ordering::Relaxed))).unwrap_or_else(super::idle_status) }
}
