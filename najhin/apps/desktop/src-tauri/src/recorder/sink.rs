//! `FrameSink` — paced, constant-frame-rate bridge between the OS capture callback and ffmpeg.
//!
//! Why pacing instead of forwarding every captured frame?
//!   * WGC / ScreenCaptureKit deliver frames at the *display* refresh (60/120/144 Hz) and only when
//!     something changed. Feeding that straight into `-f rawvideo -r 30` produces drift and speed-ups.
//!   * Pause must produce a file with NO gap: the output clock simply stops advancing.
//!   * The timeline needs an exact `recordedMs = frames / fps` (the clip length), not wall-clock.
//!
//! Design
//!   capture thread ──push()──► latest-frame slot (Mutex<Option<Arc<[u8]>>>)   ← overwrite = "dropped"
//!   pacer task (tokio, 1/fps ticks, skipped while paused) ── takes the latest frame (or repeats the previous
//!                one = "duplicated") ──► bounded channel ──► writer task ──► ffmpeg stdin (`-f rawvideo`)
//!
//! Back-pressure: if the encoder falls behind, the pacer skips the tick (counted as duplicated at the
//! next tick) instead of blocking — blocking inside a WGC/SCK callback stalls the compositor.
//! We use `tokio::process` directly (not tauri-plugin-shell) because we need an owned async stdin to
//! stream hundreds of MB/s without copies.

use parking_lot::Mutex;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::process::{Child, Command};
use tokio::sync::mpsc;

const QUEUE: usize = 6;

#[derive(Default)]
pub struct SinkCounters {
    /// frames written to ffmpeg (== output frames; recordedMs = frames / fps)
    pub frames: AtomicU64,
    /// output ticks with no fresh capture frame → previous frame repeated
    pub duplicated: AtomicU64,
    /// captured frames overwritten before being consumed (capture faster than fps)
    pub dropped: AtomicU64,
    /// bytes written to ffmpeg stdin (raw) — the UI shows the encoded file size separately
    pub raw_bytes: AtomicU64,
}

pub struct FrameSink {
    latest: Arc<Mutex<Option<Arc<[u8]>>>>,
    pub counters: Arc<SinkCounters>,
    paused: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
    child: Child,
    pacer: Option<tokio::task::JoinHandle<()>>,
    writer: Option<tokio::task::JoinHandle<()>>,
    pub frame_bytes: usize,
    #[allow(dead_code)] pub encoder: String,
    #[allow(dead_code)] pub out_path: String,
}

/// Low-latency, high-quality, *recording* settings per encoder (differs from export: speed > size).
pub fn encoder_args(encoder: &str) -> Vec<String> {
    let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
    match encoder {
        "h264_nvenc" => s(&["-preset", "p4", "-tune", "hq", "-rc", "vbr", "-cq", "19", "-b:v", "0", "-bf", "0"]),
        "h264_qsv" => s(&["-global_quality", "20", "-preset", "veryfast", "-bf", "0"]),
        "h264_amf" => s(&["-rc", "cqp", "-qp_i", "20", "-qp_p", "20", "-quality", "speed", "-bf", "0"]),
        "h264_videotoolbox" => s(&["-q:v", "65", "-realtime", "1", "-allow_sw", "1", "-bf", "0"]),
        _ => s(&["-preset", "veryfast", "-crf", "18", "-tune", "zerolatency", "-bf", "0"]),
    }
}

pub fn ffmpeg_args(width: u32, height: u32, fps: u32, encoder: &str, out_path: &str) -> Vec<String> {
    let mut args: Vec<String> = [
        "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
        "-f", "rawvideo", "-pix_fmt", "bgra", "-video_size", &format!("{width}x{height}"), "-framerate", &fps.to_string(),
        "-thread_queue_size", "128", "-i", "pipe:0",
        "-an", "-vf", "format=yuv420p", "-c:v", encoder,
    ].iter().map(|x| x.to_string()).collect();
    args.extend(encoder_args(encoder));
    // GOP = 2 s, CFR, fragmented-friendly flags: the file stays playable up to the last fragment even if we crash.
    args.extend(["-g", &(fps * 2).to_string(), "-r", &fps.to_string(), "-vsync", "cfr",
        "-movflags", "+faststart+frag_keyframe+empty_moov+default_base_moof", out_path].iter().map(|x| x.to_string()));
    args
}

impl FrameSink {
    pub async fn spawn(ffmpeg_path: &std::path::Path, out_path: &str, width: u32, height: u32, fps: u32, encoder: &str, paused: Arc<AtomicBool>) -> anyhow::Result<Self> {
        let args = ffmpeg_args(width, height, fps, encoder, out_path);
        let mut cmd = Command::new(ffmpeg_path);
        cmd.args(&args).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::piped()).kill_on_drop(true);
        #[cfg(windows)] { use std::os::windows::process::CommandExt; cmd.creation_flags(0x0800_0000); } // CREATE_NO_WINDOW

        let mut child = cmd.spawn().map_err(|e| anyhow::anyhow!("cannot start ffmpeg sidecar ({}): {e}", ffmpeg_path.display()))?;
        let mut stdin = child.stdin.take().expect("piped stdin");
        let stderr = child.stderr.take().expect("piped stderr");
        tokio::spawn(async move { // drain stderr so the pipe never fills and blocks ffmpeg
            use tokio::io::{AsyncBufReadExt, BufReader};
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(l)) = lines.next_line().await { log::warn!("ffmpeg(rec): {l}"); }
        });

        let counters = Arc::new(SinkCounters::default());
        let latest: Arc<Mutex<Option<Arc<[u8]>>>> = Arc::new(Mutex::new(None));
        let stop = Arc::new(AtomicBool::new(false));
        let frame_bytes = (width as usize) * (height as usize) * 4;

        // Writer: the only task touching ffmpeg stdin. Channel closed → stdin dropped → ffmpeg flushes + writes moov.
        let (tx, mut rx) = mpsc::channel::<Arc<[u8]>>(QUEUE);
        let c_w = counters.clone();
        let writer = tokio::spawn(async move {
            while let Some(frame) = rx.recv().await {
                if stdin.write_all(&frame).await.is_err() { break; }
                c_w.frames.fetch_add(1, Ordering::Relaxed);
                c_w.raw_bytes.fetch_add(frame.len() as u64, Ordering::Relaxed);
            }
            let _ = stdin.shutdown().await;
        });

        // Pacer: emits exactly one frame per output tick while not paused. Uses an absolute deadline so
        // jitter never accumulates; while paused the deadline is re-based (no catch-up burst on resume).
        let (c_p, l_p, p_p, s_p) = (counters.clone(), latest.clone(), paused.clone(), stop.clone());
        let pacer = tokio::spawn(async move {
            let period = Duration::from_nanos(1_000_000_000u64 / fps as u64);
            let mut next = tokio::time::Instant::now() + period;
            let mut last: Option<Arc<[u8]>> = None;
            loop {
                tokio::time::sleep_until(next).await;
                if s_p.load(Ordering::Relaxed) { break; }
                if p_p.load(Ordering::Relaxed) {
                    // paused: drop whatever was captured meanwhile, hold the output clock
                    l_p.lock().take();
                    next = tokio::time::Instant::now() + period;
                    continue;
                }
                next += period;
                if tokio::time::Instant::now() > next + period * 4 { next = tokio::time::Instant::now() + period; } // we were descheduled for a long time: re-base
                let fresh = l_p.lock().take();
                let frame = match fresh {
                    Some(f) => { last = Some(f.clone()); f }
                    None => match &last { Some(f) => { c_p.duplicated.fetch_add(1, Ordering::Relaxed); f.clone() } None => continue /* nothing captured yet */ },
                };
                if tx.try_send(frame).is_err() { c_p.duplicated.fetch_add(1, Ordering::Relaxed); /* encoder behind: skip tick */ }
            }
            // tx dropped here → writer finishes → ffmpeg EOF
        });

        Ok(Self { latest, counters, paused, stop, child, pacer: Some(pacer), writer: Some(writer), frame_bytes, encoder: encoder.into(), out_path: out_path.into() })
    }

    /// Called from the OS capture callback. Never blocks; a frame that arrives before the previous one was
    /// consumed replaces it (counted as `dropped` — expected on 60 Hz displays recorded at 30 fps).
    #[inline]
    pub fn push(&self, frame: Arc<[u8]>) {
        if self.paused.load(Ordering::Relaxed) || self.stop.load(Ordering::Relaxed) { return; }
        if frame.len() != self.frame_bytes { log::warn!("frame size {} != expected {}", frame.len(), self.frame_bytes); return; }
        if self.latest.lock().replace(frame).is_some() { self.counters.dropped.fetch_add(1, Ordering::Relaxed); }
    }

    pub fn frames(&self) -> u64 { self.counters.frames.load(Ordering::Relaxed) }

    /// Stop pacing, close stdin, wait for ffmpeg to finalise the file (moov). Kills it after 15 s as a last resort.
    pub async fn finish(mut self) -> anyhow::Result<u64> {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(p) = self.pacer.take() { let _ = p.await; }
        if let Some(w) = self.writer.take() { let _ = w.await; }
        match tokio::time::timeout(Duration::from_secs(15), self.child.wait()).await {
            Ok(Ok(status)) if status.success() => Ok(self.frames()),
            Ok(Ok(status)) => anyhow::bail!("ffmpeg recorder exited with {status}"),
            Ok(Err(e)) => Err(e.into()),
            Err(_) => { let _ = self.child.kill().await; anyhow::bail!("ffmpeg recorder did not finalize in time") }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn args_are_cfr_and_fragmented() {
        let a = ffmpeg_args(1920, 1080, 30, "libx264", "/tmp/x.mp4").join(" ");
        assert!(a.contains("-f rawvideo -pix_fmt bgra -video_size 1920x1080 -framerate 30"));
        assert!(a.contains("-vsync cfr")); assert!(a.contains("-g 60")); assert!(a.contains("frag_keyframe"));
        assert!(a.contains("-c:v libx264 -preset veryfast -crf 18"));
        assert!(ffmpeg_args(1280, 720, 60, "h264_nvenc", "o.mp4").join(" ").contains("-cq 19"));
    }
}
