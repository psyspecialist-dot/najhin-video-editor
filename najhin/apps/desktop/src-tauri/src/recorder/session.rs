//! OS-independent recording session: owns the sink, audio recorders, pause clock, stats emitter,
//! hotkeys and finalisation. The per-OS recorders only plug a frame producer into it.
//!
//! Lifecycle
//!   Session::begin(app, cfg)            → session dir, ffmpeg sink, mic/loopback, stats task, hotkeys
//!   session.sink()                      → Arc<Mutex<Option<FrameSink>>> for the capture callback
//!   session.pause() / resume()          → flips the shared `paused` flag (sink pacer + audio writers honour it)
//!   session.finish(stop_capture).await  → stops the producer (closure), flushes video, finalises WAVs,
//!                                         muxes recording.mp4, writes session.json, emits Stopped

use super::{audio::MicRecorder, mux, sink::FrameSink, RecordingConfig, RecordingEvent, RecordingResult, RecorderStatus, EVENT};
use parking_lot::Mutex;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU32, Ordering};
use std::sync::Arc;
use std::time::Instant;
use tauri::{AppHandle, Emitter};

/// Monotonic "recorded time" clock that stops while paused (ms).
pub struct PauseClock { started: Instant, paused_accum_ms: AtomicU64, paused_at: Mutex<Option<Instant>> }
impl PauseClock {
    pub fn new() -> Self { Self { started: Instant::now(), paused_accum_ms: AtomicU64::new(0), paused_at: Mutex::new(None) } }
    pub fn pause(&self) { let mut p = self.paused_at.lock(); if p.is_none() { *p = Some(Instant::now()); } }
    pub fn resume(&self) { if let Some(t) = self.paused_at.lock().take() { self.paused_accum_ms.fetch_add(t.elapsed().as_millis() as u64, Ordering::Relaxed); } }
    pub fn elapsed_ms(&self) -> u64 { self.started.elapsed().as_millis() as u64 }
    pub fn recorded_ms(&self) -> u64 {
        let cur = self.paused_at.lock().map(|t| t.elapsed().as_millis() as u64).unwrap_or(0);
        self.elapsed_ms().saturating_sub(self.paused_accum_ms.load(Ordering::Relaxed) + cur)
    }
}

pub struct Session {
    pub dir: PathBuf,
    pub cfg: RecordingConfig,
    pub width: u32, pub height: u32,
    pub app: AppHandle,
    pub paused: Arc<AtomicBool>,
    pub clock: Arc<PauseClock>,
    sink: Arc<Mutex<Option<FrameSink>>>,
    mic: Option<MicRecorder>,
    #[cfg(target_os = "windows")] loopback: Option<super::audio::LoopbackRecorder>,
    /// macOS: system audio arrives through the SCK stream; the writer is owned by the OS module, which hands
    /// us its level meter + a finaliser closure.
    sys_level: Option<Arc<AtomicU32>>,
    sys_finalize: Option<Box<dyn FnOnce() -> anyhow::Result<Option<PathBuf>> + Send>>,
    stats_task: Option<tauri::async_runtime::JoinHandle<()>>,
    hotkeys: Option<super::hotkeys::Registration>,
    encoder: String,
    has_video: bool,
}

impl Session {
    /// Creates the session folder, the ffmpeg video sink (`w`×`h` physical, even), audio recorders and stats loop.
    /// `encoder` is the ffmpeg encoder name chosen by the OS module (e.g. h264_videotoolbox / h264_nvenc / libx264).
    #[allow(dead_code)] // used by windows.rs
    pub async fn begin(app: AppHandle, cfg: RecordingConfig, width: u32, height: u32, encoder: &str, sys_level: Option<Arc<AtomicU32>>) -> anyhow::Result<Session> {
        Self::begin_with(app, cfg, width, height, encoder, sys_level, true).await
    }
    /// `has_video = false` → audio-only session (voice-over): no ffmpeg video sink, `recorded_ms` comes from the clock.
    pub async fn begin_with(app: AppHandle, cfg: RecordingConfig, width: u32, height: u32, encoder: &str, sys_level: Option<Arc<AtomicU32>>, has_video: bool) -> anyhow::Result<Session> {
        let out_root = resolve_output_dir(&app, &cfg.output_dir)?;
        let dir = out_root.join(format!("najhin-rec-{}", stamp()));
        std::fs::create_dir_all(&dir).map_err(|e| anyhow::anyhow!("cannot create recording folder {}: {e}", dir.display()))?;
        let ffmpeg = if has_video { crate::ffmpeg::sidecar_path(&app)? } else { PathBuf::new() };
        let paused = Arc::new(AtomicBool::new(false));
        let fps = cfg.fps();

        let sink = Arc::new(Mutex::new(if has_video { Some(FrameSink::spawn(&ffmpeg, &dir.join("screen.mp4").to_string_lossy(), width, height, fps, encoder, paused.clone()).await?) } else { None }));

        // Microphone (cpal) — any device id that is not a loopback pseudo-device
        let mic = match &cfg.microphone {
            Some(d) if d.kind == "input" && !d.id.starts_with("wasapi:") && !d.id.starts_with("sck:") => {
                match MicRecorder::start(&d.id, dir.join("mic.wav"), paused.clone()) {
                    Ok(m) => Some(m),
                    Err(e) => { let _ = app.emit(EVENT, RecordingEvent::Error { message: format!("Microphone unavailable ({e}) — recording without it") }); None }
                }
            }
            _ => None,
        };
        #[cfg(target_os = "windows")]
        let loopback = if cfg.system_audio { match super::audio::LoopbackRecorder::start(dir.join("system.wav"), paused.clone()) { Ok(l) => Some(l), Err(e) => { let _ = app.emit(EVENT, RecordingEvent::Error { message: format!("System audio unavailable ({e})") }); None } } } else { None };

        let clock = Arc::new(PauseClock::new());
        let hotkeys = if cfg.hotkeys() { super::hotkeys::register(&app).ok() } else { None };

        // Stats → UI every 250 ms (meters animate smoothly; cheap)
        let (s2, c2, app2, mic_lvl, sys_lvl2, screen_path) = (sink.clone(), clock.clone(), app.clone(), mic.as_ref().map(|m| m.level.clone()),
            {
                #[cfg(target_os = "windows")] { loopback.as_ref().map(|l| l.level.clone()).or_else(|| sys_level.clone()) }
                #[cfg(not(target_os = "windows"))] { sys_level.clone() }
            }, dir.join("screen.mp4"));
        let stats_task = tauri::async_runtime::spawn(async move {
            let lvl = |a: &Option<Arc<AtomicU32>>| a.as_ref().map(|l| f32::from_bits(l.load(Ordering::Relaxed))).unwrap_or(-96.0);
            loop {
                tokio::time::sleep(std::time::Duration::from_millis(250)).await;
                let (frames, dup, drop) = match s2.lock().as_ref().map(|s| (s.counters.frames.load(Ordering::Relaxed), s.counters.duplicated.load(Ordering::Relaxed), s.counters.dropped.load(Ordering::Relaxed))) { Some(v) => v, None if !has_video => (0, 0, 0), None => break };
                let bytes = std::fs::metadata(&screen_path).map(|m| m.len()).unwrap_or(0);
                let _ = app2.emit(EVENT, RecordingEvent::Stats { elapsed_ms: c2.elapsed_ms(), recorded_ms: c2.recorded_ms(), frames, duplicated: dup, dropped: drop, mic_level_db: lvl(&mic_lvl), sys_level_db: lvl(&sys_lvl2), bytes });
            }
        });

        let _ = app.emit(EVENT, RecordingEvent::Started { session_dir: dir.to_string_lossy().into(), width, height, fps, encoder: encoder.into() });
        Ok(Session { dir, cfg, width, height, app, paused, clock, sink, mic, #[cfg(target_os = "windows")] loopback, sys_level, sys_finalize: None, stats_task: Some(stats_task), hotkeys, encoder: encoder.into(), has_video })
    }

    pub fn sink(&self) -> Arc<Mutex<Option<FrameSink>>> { self.sink.clone() }
    #[allow(dead_code)] // used by macos.rs
    pub fn set_system_audio_finalizer(&mut self, f: Box<dyn FnOnce() -> anyhow::Result<Option<PathBuf>> + Send>) { self.sys_finalize = Some(f); }

    pub fn pause(&self) {
        if !self.paused.swap(true, Ordering::Relaxed) { self.clock.pause(); let _ = self.app.emit(EVENT, RecordingEvent::Paused { recorded_ms: self.clock.recorded_ms() }); }
    }
    pub fn resume(&self) {
        if self.paused.swap(false, Ordering::Relaxed) { self.clock.resume(); let _ = self.app.emit(EVENT, RecordingEvent::Resumed { recorded_ms: self.clock.recorded_ms() }); }
    }
    pub fn status(&self, finalizing: bool) -> RecorderStatus {
        RecorderStatus { phase: if finalizing { "finalizing" } else if self.paused.load(Ordering::Relaxed) { "paused" } else { "recording" }, session_dir: Some(self.dir.to_string_lossy().into()), elapsed_ms: self.clock.elapsed_ms(), recorded_ms: self.clock.recorded_ms() }
    }

    /// `stop_capture` must return only when the OS producer will push no more frames.
    pub async fn finish(mut self, stop_capture: impl FnOnce() -> anyhow::Result<()>) -> anyhow::Result<RecordingResult> {
        let _ = self.app.emit(EVENT, RecordingEvent::Finalizing { stage: "flush" });
        if let Some(h) = self.hotkeys.take() { h.unregister(); }
        if let Err(e) = stop_capture() { log::warn!("stop_capture: {e}"); }
        if let Some(t) = self.stats_task.take() { t.abort(); }
        let duration_ms = self.clock.elapsed_ms();
        let recorded_ms_clock = self.clock.recorded_ms();

        let sink = self.sink.lock().take();
        let (frames, duplicated, dropped) = match sink {
            Some(s) => { let dup = s.counters.duplicated.load(Ordering::Relaxed); let dr = s.counters.dropped.load(Ordering::Relaxed); let f = s.finish().await?; (f, dup, dr) }
            None => (0, 0, 0),
        };
        let mic_path = self.mic.take().map(|m| m.finish()).transpose()?.map(|p| p.to_string_lossy().to_string());
        #[cfg(target_os = "windows")]
        let sys_path = self.loopback.take().map(|l| l.finish()).transpose()?.map(|p| p.to_string_lossy().to_string());
        #[cfg(not(target_os = "windows"))]
        let sys_path: Option<String> = match self.sys_finalize.take() { Some(f) => f()?.map(|p| p.to_string_lossy().to_string()), None => None };
        let _ = &self.sys_level;

        let fps = self.cfg.fps();
        let recorded_ms = if frames > 0 { frames * 1000 / fps as u64 } else { recorded_ms_clock };
        let screen = self.dir.join("screen.mp4");
        if self.has_video && (frames == 0 || !screen.exists()) { anyhow::bail!("No frames were captured. On macOS grant Screen Recording in System Settings → Privacy & Security; on Windows make sure the window/display is still visible."); }
        if !self.has_video && mic_path.is_none() && sys_path.is_none() { anyhow::bail!("No audio was captured — check the microphone permission and device."); }

        let muxed = if self.cfg.mux() && self.has_video {
            let _ = self.app.emit(EVENT, RecordingEvent::Finalizing { stage: "mux" });
            match mux::mux_session(&self.app, &screen, mic_path.as_deref(), sys_path.as_deref(), &self.dir.join("recording.mp4")).await {
                Ok(p) => Some(p.to_string_lossy().to_string()),
                Err(e) => { log::warn!("mux failed: {e}"); None }
            }
        } else { None };

        let result = RecordingResult {
            session_dir: self.dir.to_string_lossy().into(), screen_path: if self.has_video { screen.to_string_lossy().into() } else { String::new() },
            kind: if !self.has_video { "audio" } else if self.cfg.source.kind == "camera" { "camera" } else { "screen" }.into(),
            mic_path, system_audio_path: sys_path, muxed_path: muxed,
            duration_ms, recorded_ms, width: self.width, height: self.height, fps, frames, duplicated, dropped, encoder: self.encoder.clone(),
        };
        let manifest = serde_json::json!({ "app": "najhin", "version": 1, "config": self.cfg, "result": result, "createdAt": stamp() });
        let _ = std::fs::write(self.dir.join("session.json"), serde_json::to_vec_pretty(&manifest).unwrap_or_default());
        let _ = self.app.emit(EVENT, RecordingEvent::Stopped { result: result.clone() });
        Ok(result)
    }
}

/// `~/Videos/Najhin/Recordings` style defaults from the UI arrive with `~`; absolute paths are used as-is.
pub fn resolve_output_dir(app: &AppHandle, raw: &str) -> anyhow::Result<PathBuf> {
    use tauri::Manager;
    let raw = raw.trim();
    let p = if raw.is_empty() { default_recording_dir(app)? }
        else if let Some(rest) = raw.strip_prefix("~/").or_else(|| raw.strip_prefix("~\\")) { app.path().home_dir()?.join(rest) }
        else if raw == "~" { app.path().home_dir()? }
        else { PathBuf::from(raw) };
    Ok(p)
}

pub fn default_recording_dir(app: &AppHandle) -> anyhow::Result<PathBuf> {
    use tauri::Manager;
    let base = app.path().video_dir().or_else(|_| app.path().home_dir().map(|h| h.join(if cfg!(target_os = "macos") { "Movies" } else { "Videos" })))?;
    Ok(base.join("Najhin").join("Recordings"))
}

pub fn stamp() -> String {
    let d = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    // yyyymmdd-hhmmss in UTC without pulling chrono
    let (days, secs) = (d / 86_400, d % 86_400);
    let (h, m, s) = (secs / 3600, (secs % 3600) / 60, secs % 60);
    let (y, mo, da) = civil_from_days(days as i64);
    format!("{y:04}{mo:02}{da:02}-{h:02}{m:02}{s:02}")
}
fn civil_from_days(z: i64) -> (i64, u32, u32) { // Howard Hinnant's algorithm
    let z = z + 719_468; let era = z.div_euclid(146_097); let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365; let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32; let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn stamp_is_sortable() { let s = stamp(); assert_eq!(s.len(), 15); assert_eq!(&s[8..9], "-"); }
    #[test] fn civil() { assert_eq!(civil_from_days(0), (1970, 1, 1)); assert_eq!(civil_from_days(19_723), (2024, 1, 1)); }
    #[test] fn pause_clock_holds() {
        let c = PauseClock::new(); c.pause(); std::thread::sleep(std::time::Duration::from_millis(30)); let r = c.recorded_ms(); assert!(r < 10, "{r}"); c.resume();
        std::thread::sleep(std::time::Duration::from_millis(20)); assert!(c.recorded_ms() >= 15); assert!(c.elapsed_ms() >= 45);
    }
}
