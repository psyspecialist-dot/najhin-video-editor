//! Cross-platform microphone capture (cpal) + Windows WASAPI loopback.
//! Both write 32-bit float WAV at the device's native rate; the timeline
//! resamples on import (`aresample=48000`). RMS level (dBFS) is published
//! through an AtomicU32 (f32 bits) for the UI meters — lock-free.

use super::AudioDevice;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use parking_lot::Mutex;
use std::path::PathBuf;
use std::sync::{atomic::{AtomicBool, AtomicU32, Ordering}, Arc};

type Wav = hound::WavWriter<std::io::BufWriter<std::fs::File>>;

pub fn list_input_devices() -> anyhow::Result<Vec<AudioDevice>> {
    let host = cpal::default_host();
    let default = host.default_input_device().and_then(|d| d.name().ok());
    Ok(host.input_devices()?.filter_map(|d| {
        let name = d.name().ok()?;
        Some(AudioDevice { id: format!("cpal:{name}"), is_default: Some(&name) == default.as_ref(), name, kind: "input".into() })
    }).collect())
}

pub fn rms_db(samples: &[f32]) -> f32 {
    if samples.is_empty() { return -96.0; }
    let s: f32 = samples.iter().map(|x| x * x).sum::<f32>() / samples.len() as f32;
    (20.0 * s.sqrt().max(1e-5).log10()).max(-96.0)
}

/// Microphone recorder.
///
/// `cpal::Stream` is `!Send` (it wraps ALSA / CoreAudio / WASAPI handles), but the recorder lives inside the
/// `Session` that crosses `.await` points and sits behind a `Mutex` in the Tauri state. So the stream is owned by a
/// dedicated thread (`najhin-mic`) and this handle only talks to it through channels — the handle itself is `Send`.
pub struct MicRecorder {
    stop_tx: Option<std::sync::mpsc::Sender<()>>,
    done_rx: std::sync::mpsc::Receiver<anyhow::Result<()>>,
    thread: Option<std::thread::JoinHandle<()>>,
    path: PathBuf,
    pub level: Arc<AtomicU32>,
}

impl MicRecorder {
    pub fn start(device_id: &str, path: PathBuf, paused: Arc<AtomicBool>) -> anyhow::Result<Self> {
        let level = Arc::new(AtomicU32::new((-96.0f32).to_bits()));
        let (ready_tx, ready_rx) = std::sync::mpsc::channel::<anyhow::Result<()>>();
        let (stop_tx, stop_rx) = std::sync::mpsc::channel::<()>();
        let (done_tx, done_rx) = std::sync::mpsc::channel::<anyhow::Result<()>>();
        let (dev, out, lvl) = (device_id.to_string(), path.clone(), level.clone());

        let thread = std::thread::Builder::new().name("najhin-mic".into()).spawn(move || {
            // Everything that is !Send stays inside this closure.
            let built = (|| -> anyhow::Result<(cpal::Stream, Arc<Mutex<Option<Wav>>>)> {
                let host = cpal::default_host();
                let name = dev.trim_start_matches("cpal:");
                let device = host.input_devices()?.find(|d| d.name().map(|n| n == name).unwrap_or(false))
                    .or_else(|| host.default_input_device()).ok_or_else(|| anyhow::anyhow!("no input device"))?;
                let cfg = device.default_input_config()?;
                let spec = hound::WavSpec { channels: cfg.channels(), sample_rate: cfg.sample_rate().0, bits_per_sample: 32, sample_format: hound::SampleFormat::Float };
                let writer = Arc::new(Mutex::new(Some(hound::WavWriter::create(&out, spec)?)));
                let (w2, l2) = (writer.clone(), lvl.clone());
                let err_fn = |e| log::error!("mic stream error: {e}");
                // Build for the device's native sample format; convert to f32 in the callback.
                let stream = match cfg.sample_format() {
                    cpal::SampleFormat::F32 => device.build_input_stream(&cfg.into(), move |data: &[f32], _| write_block(&w2, &l2, &paused, data), err_fn, None)?,
                    cpal::SampleFormat::I16 => device.build_input_stream(&cfg.into(), move |data: &[i16], _| { let f: Vec<f32> = data.iter().map(|&s| s as f32 / 32768.0).collect(); write_block(&w2, &l2, &paused, &f) }, err_fn, None)?,
                    cpal::SampleFormat::U16 => device.build_input_stream(&cfg.into(), move |data: &[u16], _| { let f: Vec<f32> = data.iter().map(|&s| (s as f32 - 32768.0) / 32768.0).collect(); write_block(&w2, &l2, &paused, &f) }, err_fn, None)?,
                    other => anyhow::bail!("unsupported sample format {other:?}"),
                };
                stream.play()?;
                Ok((stream, writer))
            })();
            let (stream, writer) = match built { Ok(v) => { let _ = ready_tx.send(Ok(())); v } Err(e) => { let _ = ready_tx.send(Err(e)); return; } };
            let _ = stop_rx.recv(); // block until finish() (or the handle is dropped)
            drop(stream);           // stops the callback before we finalize the WAV header
            let res = writer.lock().take().map(|w| w.finalize().map_err(anyhow::Error::from)).unwrap_or(Ok(()));
            let _ = done_tx.send(res);
        })?;

        match ready_rx.recv_timeout(std::time::Duration::from_secs(10)) {
            Ok(Ok(())) => Ok(Self { stop_tx: Some(stop_tx), done_rx, thread: Some(thread), path, level }),
            Ok(Err(e)) => { let _ = thread.join(); Err(e) }
            Err(_) => Err(anyhow::anyhow!("microphone did not start within 10 s")),
        }
    }

    /// Stop the stream, finalize the WAV and return its path.
    pub fn finish(mut self) -> anyhow::Result<PathBuf> {
        self.stop_tx.take(); // dropping the sender unblocks the thread
        let res = self.done_rx.recv_timeout(std::time::Duration::from_secs(10)).unwrap_or_else(|_| Err(anyhow::anyhow!("microphone thread did not finish")));
        if let Some(t) = self.thread.take() { let _ = t.join(); }
        res.map(|_| self.path.clone())
    }
}

impl Drop for MicRecorder {
    fn drop(&mut self) { self.stop_tx.take(); if let Some(t) = self.thread.take() { let _ = t.join(); } }
}

#[inline]
fn write_block(writer: &Arc<Mutex<Option<Wav>>>, level: &AtomicU32, paused: &AtomicBool, data: &[f32]) {
    level.store(rms_db(data).to_bits(), Ordering::Relaxed);
    if paused.load(Ordering::Relaxed) { return; }
    // try_lock: NEVER block inside a real-time audio callback
    if let Some(mut g) = writer.try_lock() { if let Some(w) = g.as_mut() { for &s in data { let _ = w.write_sample(s); } } }
}

/* ---------------- Windows system-audio loopback ---------------- */
#[cfg(target_os = "windows")]
pub struct LoopbackRecorder { stop: Arc<AtomicBool>, thread: Option<std::thread::JoinHandle<anyhow::Result<()>>>, path: PathBuf, pub level: Arc<AtomicU32> }

#[cfg(target_os = "windows")]
impl LoopbackRecorder {
    pub fn start(path: PathBuf, paused: Arc<AtomicBool>) -> anyhow::Result<Self> {
        let stop = Arc::new(AtomicBool::new(false));
        let level = Arc::new(AtomicU32::new((-96.0f32).to_bits()));
        let (s2, l2, p2) = (stop.clone(), level.clone(), path.clone());
        let thread = std::thread::Builder::new().name("najhin-loopback".into()).spawn(move || -> anyhow::Result<()> {
            use wasapi::*;
            initialize_mta().ok();
            let device = get_default_device(&Direction::Render)?;
            let mut client = device.get_iaudioclient()?;
            let fmt = WaveFormat::new(32, 32, &SampleType::Float, 48000, 2, None);
            let (_def, min) = client.get_periods()?;
            client.initialize_client(&fmt, min, &Direction::Capture, &ShareMode::Shared, true /* loopback */)?;
            let h = client.set_get_eventhandle()?;
            let capture = client.get_audiocaptureclient()?;
            let mut wav = hound::WavWriter::create(&p2, hound::WavSpec { channels: 2, sample_rate: 48000, bits_per_sample: 32, sample_format: hound::SampleFormat::Float })?;
            client.start_stream()?;
            let mut buf = std::collections::VecDeque::<u8>::new();
            while !s2.load(Ordering::Relaxed) {
                capture.read_from_device_to_deque(&mut buf)?;
                let bytes: Vec<u8> = buf.drain(..).collect();
                let samples: Vec<f32> = bytes.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
                l2.store(rms_db(&samples).to_bits(), Ordering::Relaxed);
                if !paused.load(Ordering::Relaxed) { for s in samples { wav.write_sample(s)?; } }
                h.wait_for_event(100).ok();
            }
            client.stop_stream()?;
            wav.finalize()?;
            Ok(())
        })?;
        Ok(Self { stop, thread: Some(thread), path, level })
    }
    pub fn finish(mut self) -> anyhow::Result<PathBuf> {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(t) = self.thread.take() { t.join().map_err(|_| anyhow::anyhow!("loopback thread panicked"))??; }
        Ok(self.path)
    }
}
