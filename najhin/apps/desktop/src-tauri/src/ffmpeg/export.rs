//! Export job runner: builds the ffmpeg command, streams `-progress` to the UI,
//! supports cancellation, and falls back to software encoding if the HW encoder
//! fails at startup (driver mismatch, unsupported resolution, etc.).

use super::capabilities::{codec_names, pick_auto, HwCapabilities, HwEncoder};
use super::filtergraph::{compile, CompiledGraph};
use crate::model::{ExportPreset, Project, RateControl, TICKS_PER_SECOND};
use dashmap::DashMap;
use serde::Serialize;
use std::sync::Arc;
use std::time::Instant;
use tauri::{AppHandle, Emitter};
use tauri_plugin_shell::{process::CommandEvent, ShellExt};
use tokio::sync::watch;

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ExportEvent {
    Started { job_id: String, total_frames: u64, encoder: String },
    Progress { job_id: String, frame: u64, fps: f64, speed: f64, out_time_ticks: i64, percent: f64 },
    Log { job_id: String, line: String },
    Completed { job_id: String, output_path: String, elapsed_ms: u128 },
    Failed { job_id: String, error: String, stderr_tail: String },
    Cancelled { job_id: String },
}

/// Global registry of running jobs → cancellation senders.
#[derive(Default)]
pub struct ExportRegistry { pub jobs: DashMap<String, watch::Sender<bool>> }

pub struct ExportJob {
    pub job_id: String,
    pub project: Project,
    pub preset: ExportPreset,
    pub output_path: String,
}

/// Build the complete argv for one render pass.
fn build_args(graph: &CompiledGraph, preset: &ExportPreset, hw: &HwEncoder, output: &str, threads: usize) -> anyhow::Result<Vec<String>> {
    let mut a: Vec<String> = vec![
        "-hide_banner".into(), "-y".into(), "-nostdin".into(),
        "-loglevel".into(), "error".into(), "-stats_period".into(), "0.25".into(),
        "-progress".into(), "pipe:1".into(),           // machine-readable progress on stdout
        "-threads".into(), threads.to_string(),
        "-filter_threads".into(), threads.to_string(),
        "-filter_complex_threads".into(), threads.to_string(),
    ];

    // HW decode for the inputs when the encoder vendor matches (keeps frames on GPU where possible)
    let hwaccel: Option<&str> = match hw {
        HwEncoder::Nvenc => Some("cuda"),
        HwEncoder::Qsv => Some("qsv"),
        HwEncoder::VideoToolbox => Some("videotoolbox"),
        HwEncoder::Amf => Some("d3d11va"),
        _ => None,
    };
    for input in &graph.inputs {
        // NOTE: we deliberately do NOT force -hwaccel_output_format: the filtergraph
        // (overlay/drawtext) runs on CPU, so frames must be downloaded anyway; hwaccel
        // still offloads the decode which is the biggest cost for 4K sources.
        if let Some(h) = hwaccel { a.extend(["-hwaccel".into(), h.into()]); }
        a.extend(input.iter().cloned());
    }

    a.extend(["-filter_complex".into(), graph.filter_complex.clone()]);
    a.extend(["-map".into(), graph.video_out.clone()]);
    if let Some(ao) = &graph.audio_out { a.extend(["-map".into(), ao.clone()]); }
    // Output-level hard stop: the muxer never writes past the exact span duration, whatever the inputs do.
    a.extend(["-t".into(), format!("{:.6}", graph.duration_secs)]);
    // Constant frame rate output so frame count == duration × fps (VFR sources otherwise inflate or drift)
    a.extend(["-vsync".into(), "cfr".into()]);

    // ---- Video encoder ----
    let enc = codec_names(hw, &preset.video_codec).ok_or_else(|| anyhow::anyhow!("codec {} not available on {:?}", preset.video_codec, hw))?;
    a.extend(["-c:v".into(), enc.into()]);
    a.extend(["-r".into(), format!("{}/{}", preset.fps.num, preset.fps.den)]);
    a.extend(["-pix_fmt".into(), "yuv420p".into()]);
    // GOP ~2s for seekability
    let gop = (preset.fps.num as f64 / preset.fps.den as f64 * 2.0).round() as i64;
    a.extend(["-g".into(), gop.to_string()]);

    // Encoder speed family: fast = screen-recording turnaround, balanced = default, quality = final masters.
    let (x264_preset, nv_preset, qsv_preset) = match preset.encode_speed.as_str() { "fast" => ("ultrafast", "p2", "veryfast"), "quality" => ("medium", "p6", "slower"), _ => ("veryfast", "p4", "medium") };
    // Clamp rate control to sane bounds (UI slider is 0..40; CRF 0 = lossless → gigabytes/minute).
    let rc = match &preset.rate_control {
        RateControl::Crf { crf } => RateControl::Crf { crf: (*crf).clamp(10, 40) },
        RateControl::Bitrate { kbps, two_pass } => RateControl::Bitrate { kbps: (*kbps).clamp(300, 120_000), two_pass: *two_pass },
    };
    match (hw, &rc) {
        (HwEncoder::Software, RateControl::Crf { crf }) => a.extend(["-crf".into(), crf.to_string(), "-preset".into(), x264_preset.into(), "-tune".into(), "fastdecode".into()]),
        (HwEncoder::Software, RateControl::Bitrate { kbps, .. }) => a.extend(["-b:v".into(), format!("{kbps}k"), "-maxrate".into(), format!("{}k", kbps * 12 / 10), "-bufsize".into(), format!("{}k", kbps * 2), "-preset".into(), x264_preset.into()]),
        (HwEncoder::Nvenc, RateControl::Crf { crf }) => a.extend(["-preset".into(), nv_preset.into(), "-tune".into(), "hq".into(), "-rc".into(), "vbr".into(), "-cq".into(), crf.to_string(), "-b:v".into(), "0".into(), "-spatial_aq".into(), "1".into(), "-temporal_aq".into(), "1".into()]),
        (HwEncoder::Nvenc, RateControl::Bitrate { kbps, .. }) => a.extend(["-preset".into(), nv_preset.into(), "-rc".into(), "vbr".into(), "-b:v".into(), format!("{kbps}k"), "-maxrate".into(), format!("{}k", kbps * 12 / 10)]),
        (HwEncoder::Qsv, RateControl::Crf { crf }) => a.extend(["-global_quality".into(), crf.to_string(), "-look_ahead".into(), "1".into(), "-preset".into(), qsv_preset.into()]),
        (HwEncoder::Qsv, RateControl::Bitrate { kbps, .. }) => a.extend(["-b:v".into(), format!("{kbps}k"), "-preset".into(), qsv_preset.into()]),
        (HwEncoder::Amf, RateControl::Crf { crf }) => a.extend(["-rc".into(), "cqp".into(), "-qp_i".into(), crf.to_string(), "-qp_p".into(), crf.to_string(), "-quality".into(), "quality".into()]),
        (HwEncoder::Amf, RateControl::Bitrate { kbps, .. }) => a.extend(["-rc".into(), "vbr_peak".into(), "-b:v".into(), format!("{kbps}k"), "-quality".into(), "quality".into()]),
        // VideoToolbox has no CRF; -q:v 1..100 is the closest (higher = better)
        (HwEncoder::VideoToolbox, RateControl::Crf { crf }) => a.extend(["-q:v".into(), ((100 - (*crf as i64).clamp(0, 51) * 100 / 51).max(30)).to_string(), "-allow_sw".into(), "0".into(), "-realtime".into(), "0".into()]),
        (HwEncoder::VideoToolbox, RateControl::Bitrate { kbps, .. }) => a.extend(["-b:v".into(), format!("{kbps}k"), "-allow_sw".into(), "0".into()]),
        (HwEncoder::Auto, _) => unreachable!("Auto must be resolved before build_args"),
    }
    if preset.video_codec == "hevc" && preset.container == "mp4" { a.extend(["-tag:v".into(), "hvc1".into()]); } // Apple compatibility

    // ---- Audio ----
    if graph.audio_out.is_some() && preset.audio_codec != "none" {
        let ac = match preset.audio_codec.as_str() { "aac" => "aac", "opus" => "libopus", "pcm" => "pcm_s16le", other => other };
        a.extend(["-c:a".into(), ac.into(), "-b:a".into(), format!("{}k", preset.audio_kbps), "-ar".into(), "48000".into(), "-ac".into(), "2".into()]);
    } else { a.push("-an".into()); }

    if (preset.container == "mp4" || preset.container == "mov") && preset.fast_start { a.extend(["-movflags".into(), "+faststart".into()]); }
    a.push(output.to_string());
    Ok(a)
}

/// Runs the job; on HW encoder failure during the first second, retries once with software.
pub async fn run(app: AppHandle, registry: Arc<ExportRegistry>, caps: HwCapabilities, job: ExportJob) {
    let job_id = job.job_id.clone();
    let (cancel_tx, cancel_rx) = watch::channel(false);
    registry.jobs.insert(job_id.clone(), cancel_tx);
    let started = Instant::now();

    let emit = |e: ExportEvent| { let _ = app.emit("export://event", &e); };

    let range = job.preset.range_ticks.map(|r| (r.start, r.end));
    let graph = match compile(&job.project, range) {
        Ok(g) => g,
        Err(e) => { emit(ExportEvent::Failed { job_id: job_id.clone(), error: e.to_string(), stderr_tail: String::new() }); registry.jobs.remove(&job_id); return; }
    };

    let mut hw = if job.preset.hw == HwEncoder::Auto { pick_auto(&caps) } else { job.preset.hw.clone() };
    let fps = job.preset.fps.num as f64 / job.preset.fps.den as f64;
    // Same formula as the UI / web exporter: round(duration × fps). Progress hits exactly 100 % at the last frame.
    let total_frames = ((graph.duration_secs * fps).round() as u64).max(1);
    emit(ExportEvent::Log { job_id: job_id.clone(), line: format!("span: {:.3} s → {} frames @ {:.3} fps · {} inputs", graph.duration_secs, total_frames, fps, graph.inputs.len()) });
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).min(16);

    for attempt in 0..2 {
        emit(ExportEvent::Started { job_id: job_id.clone(), total_frames, encoder: format!("{hw:?}") });
        let args = match build_args(&graph, &job.preset, &hw, &job.output_path, threads) {
            Ok(a) => a, Err(e) => { emit(ExportEvent::Failed { job_id: job_id.clone(), error: e.to_string(), stderr_tail: String::new() }); break; }
        };

        match run_once(&app, &args, &job_id, total_frames, cancel_rx.clone(), &emit).await {
            RunOutcome::Ok => { emit(ExportEvent::Completed { job_id: job_id.clone(), output_path: job.output_path.clone(), elapsed_ms: started.elapsed().as_millis() }); break; }
            RunOutcome::Cancelled => { let _ = std::fs::remove_file(&job.output_path); emit(ExportEvent::Cancelled { job_id: job_id.clone() }); break; }
            RunOutcome::Failed { stderr, early } => {
                // Fallback: HW encoder died before producing output → retry with software
                if attempt == 0 && early && hw != HwEncoder::Software {
                    emit(ExportEvent::Log { job_id: job_id.clone(), line: format!("{hw:?} encoder failed to initialize — falling back to software encoding") });
                    hw = HwEncoder::Software;
                    continue;
                }
                let tail: String = stderr.lines().rev().take(15).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join("\n");
                emit(ExportEvent::Failed { job_id: job_id.clone(), error: "ffmpeg exited with error".into(), stderr_tail: tail });
                break;
            }
        }
    }
    registry.jobs.remove(&job_id);
}

enum RunOutcome { Ok, Cancelled, Failed { stderr: String, early: bool } }

async fn run_once(app: &AppHandle, args: &[String], job_id: &str, total_frames: u64, mut cancel_rx: watch::Receiver<bool>, emit: &impl Fn(ExportEvent)) -> RunOutcome {
    let cmd = match app.shell().sidecar("ffmpeg") { Ok(c) => c.args(args), Err(e) => return RunOutcome::Failed { stderr: e.to_string(), early: true } };
    let (mut rx, child) = match cmd.spawn() { Ok(x) => x, Err(e) => return RunOutcome::Failed { stderr: e.to_string(), early: true } };

    let mut stderr_buf = String::new();
    let mut last_frame = 0u64;
    let mut cur = ProgressBlock::default();

    loop {
        tokio::select! {
            _ = cancel_rx.changed() => {
                if *cancel_rx.borrow() {
                    let _ = child.kill();
                    return RunOutcome::Cancelled;
                }
            }
            ev = rx.recv() => {
                let Some(ev) = ev else { break };
                match ev {
                    CommandEvent::Stdout(bytes) => {
                        for line in String::from_utf8_lossy(&bytes).lines() {
                            // -progress emits key=value blocks terminated by "progress=continue|end"
                            if let Some((k, v)) = line.split_once('=') {
                                match k.trim() {
                                    "frame" => cur.frame = v.trim().parse().unwrap_or(cur.frame),
                                    "fps" => cur.fps = v.trim().parse().unwrap_or(0.0),
                                    "speed" => cur.speed = v.trim().trim_end_matches('x').parse().unwrap_or(0.0),
                                    "out_time_us" => cur.out_time_us = v.trim().parse().unwrap_or(0),
                                    "progress" => {
                                        last_frame = cur.frame;
                                        let percent = if total_frames > 0 { (cur.frame as f64 / total_frames as f64 * 100.0).min(100.0) } else { 0.0 };
                                        emit(ExportEvent::Progress { job_id: job_id.into(), frame: cur.frame, fps: cur.fps, speed: cur.speed,
                                            out_time_ticks: cur.out_time_us * (TICKS_PER_SECOND / 1_000_000), percent });
                                    }
                                    _ => {}
                                }
                            }
                        }
                    }
                    CommandEvent::Stderr(bytes) => {
                        let s = String::from_utf8_lossy(&bytes);
                        stderr_buf.push_str(&s);
                        if stderr_buf.len() > 64 * 1024 { stderr_buf.drain(..32 * 1024); } // bounded memory
                        for l in s.lines() { emit(ExportEvent::Log { job_id: job_id.into(), line: l.to_string() }); }
                    }
                    CommandEvent::Terminated(p) => {
                        return if p.code == Some(0) { RunOutcome::Ok } else { RunOutcome::Failed { stderr: stderr_buf, early: last_frame < 2 } };
                    }
                    _ => {}
                }
            }
        }
    }
    RunOutcome::Failed { stderr: stderr_buf, early: last_frame < 2 }
}

#[derive(Default)]
struct ProgressBlock { frame: u64, fps: f64, speed: f64, out_time_us: i64 }
