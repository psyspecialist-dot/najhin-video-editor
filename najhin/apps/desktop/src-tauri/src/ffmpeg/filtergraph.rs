//! Project → FFmpeg filter_complex compiler.
//!
//! The whole timeline is rendered in ONE ffmpeg invocation: each clip becomes an
//! input (-ss/-t trimmed at demux level for speed), video layers are composited
//! with `overlay`, audio is mixed with `amix`. Gaps are filled by a black `color`
//! source so the base layer always spans the full duration.
//!
//! For very large projects (>~200 inputs) FFmpeg's command line and memory grow
//! quickly; `export.rs` falls back to segment-based rendering (render N-second
//! chunks, then concat with `-c copy`) above `MAX_INPUTS_SINGLE_PASS`.

use crate::model::{Clip, Project, Track, TrackKind, TICKS_PER_SECOND};
use std::fmt::Write as _;

pub const MAX_INPUTS_SINGLE_PASS: usize = 120;

pub struct CompiledGraph {
    /// `-ss X -t Y -i path` groups, in input index order
    pub inputs: Vec<Vec<String>>,
    pub filter_complex: String,
    pub video_out: String, // label e.g. "[vout]"
    pub audio_out: Option<String>,
    pub duration_secs: f64,
}

fn secs(ticks: i64) -> f64 { ticks as f64 / TICKS_PER_SECOND as f64 }

fn esc(s: &str) -> String {
    // escape for drawtext: \ : ' %
    s.replace('\\', "\\\\").replace(':', "\\:").replace('\'', "\\'").replace('%', "\\%")
}

pub fn compile(project: &Project, range: Option<(i64, i64)>) -> anyhow::Result<CompiledGraph> {
    let proj_end = project.duration_ticks();
    let (range_start, range_end) = match range {
        Some((s, e)) => (s.max(0), e.min(proj_end.max(s + 1))),
        None => (0, proj_end),
    };
    let total = range_end - range_start;
    if total <= 0 { anyhow::bail!("Nothing to export: the selected range is empty"); }
    if secs(total) > 24.0 * 3600.0 { anyhow::bail!("Refusing to export {:.1} h of timeline — check for stray clips far from your content", secs(total) / 3600.0); }
    let w = project.settings.width;
    let h = project.settings.height;
    let fps = format!("{}/{}", project.settings.fps.num, project.settings.fps.den);
    let sr = project.settings.audio_sample_rate;

    let mut inputs: Vec<Vec<String>> = Vec::new();
    let mut fc = String::new();

    // Base canvas (black, full duration) → [base]
    writeln!(fc, "color=c={}:s={}x{}:r={}:d={:.6}[base];",
        project.settings.background_color.trim_start_matches('#').to_string().pipe(|c| format!("0x{c}")),
        w, h, fps, secs(total))?;
    // Silent base for audio
    writeln!(fc, "anullsrc=r={}:cl=stereo:d={:.6}[abase];", sr, secs(total))?;

    let mut video_chain = "[base]".to_string();
    let mut audio_labels: Vec<String> = vec!["[abase]".into()];
    let mut idx = 0usize;

    // Tracks bottom → top
    let mut tracks: Vec<&Track> = project.track_order.iter().filter_map(|id| project.tracks.get(id)).collect();
    tracks.sort_by_key(|t| t.index);
    let any_solo = tracks.iter().any(|t| t.solo);

    for track in tracks {
        if track.hidden || (any_solo && !track.solo) { continue; }
        let mut clips: Vec<&Clip> = project.clips.values().filter(|c| c.track_id == track.id).collect();
        clips.sort_by_key(|c| c.start_ticks);

        for clip in clips {
            // skip clips entirely outside the export range
            let c_end = clip.start_ticks + clip.duration_ticks;
            if c_end <= range_start || clip.start_ticks >= range_end { continue; }
            let tl_start = secs(clip.start_ticks - range_start).max(0.0);

            match track.kind {
                TrackKind::Overlay => {
                    if let Some(text) = &clip.text {
                        let end = secs(c_end - range_start).min(secs(total));
                        let alpha = clip.transform.opacity;
                        let x = format!("(w-text_w)/2+{:.0}", clip.transform.x * w as f64 / 2.0);
                        let y = format!("(h-text_h)/2+{:.0}", -clip.transform.y * h as f64 / 2.0);
                        let next = format!("[v{idx}]");
                        writeln!(fc,
                            "{video_chain}drawtext=text='{}':fontfile='{}':fontsize={}:fontcolor={}@{:.3}:x={x}:y={y}:enable='between(t,{:.6},{:.6})'{};",
                            esc(&text.content), esc(&text.font_path), text.font_size, text.color, alpha, tl_start, end, next)?;
                        video_chain = next;
                        idx += 1;
                    }
                }
                TrackKind::Video | TrackKind::Recording | TrackKind::Audio => {
                    let Some(asset) = clip.asset_id.as_ref().and_then(|a| project.assets.get(a)) else { continue };
                    let in_idx = inputs.len();
                    // Only the part of the clip that lies inside the export range is decoded:
                    //   visible timeline window  = [max(clip.start, range_start), min(clip.end, range_end))
                    //   source window            = source_in + (window_start - clip.start) × speed, length = window × speed
                    // A 2-minute trim cut out of a 1-hour file therefore reads 2 minutes of the file, never the whole hour.
                    let vis_start = clip.start_ticks.max(range_start);
                    let vis_end = c_end.min(range_end);
                    let vis_dur_ticks = (vis_end - vis_start).max(0);
                    if vis_dur_ticks <= 0 { continue; }
                    let speed = if clip.speed.is_finite() && clip.speed > 0.0 { clip.speed } else { 1.0 };
                    let src_in = secs(clip.source_in_ticks) + secs(vis_start - clip.start_ticks) * speed;
                    let src_dur = secs(vis_dur_ticks) * speed;
                    // Input-level seek: fast (keyframe) seek then accurate decode — `-ss` before `-i`
                    // plus `-accurate_seek` gives frame-accurate trimming without decoding the whole file.
                    let mut args = vec!["-accurate_seek".into(), "-ss".into(), format!("{src_in:.6}"), "-t".into(), format!("{src_dur:.6}")];
                    if asset.kind == "image" { args.extend(["-loop".into(), "1".into()]); }
                    args.extend(["-i".into(), asset.path.clone()]);
                    inputs.push(args);
                    // timeline position of the *visible* window (clip may start before the range)
                    let tl_start = secs(vis_start - range_start);
                    let fade_in_off = secs(vis_start - clip.start_ticks); // how much of the clip head was cut by the range

                    // ---- Video branch ----
                    if track.kind != TrackKind::Audio && asset.kind != "audio" {
                        let t = &clip.transform;
                        let sw = (w as f64 * t.scale).round() as i64;
                        let sh = (h as f64 * t.scale).round() as i64;
                        let ox = ((w as f64 - sw as f64) / 2.0 + t.x * w as f64 / 2.0).round() as i64;
                        let oy = ((h as f64 - sh as f64) / 2.0 - t.y * h as f64 / 2.0).round() as i64;
                        let mut vf = format!("[{in_idx}:v]");
                        if (speed - 1.0).abs() > 1e-6 { write!(vf, "setpts=PTS/{:.6},", speed)?; }
                        // hard bound on the decoded stream (belt and braces with -t): never emit more than the visible window
                        write!(vf, "trim=duration={:.6},", secs(vis_dur_ticks))?;
                        write!(vf, "fps={fps},scale={sw}:{sh}:force_original_aspect_ratio=decrease,pad={sw}:{sh}:(ow-iw)/2:(oh-ih)/2:color=black@0,format=rgba")?;
                        // ---- Visual FX (same semantics as compositor.ts) ----
                        if let Some(fx) = &clip.visual_fx {
                            if let Some(rp) = fx.replace_color.as_ref().filter(|r| r.enabled) {
                                // Colour swap: hue-rotate only the pixels near `from` → mask with colorkey on an inverted copy, blend.
                                // hue=h shifts the whole frame; we restrict it with a key mask so other colours stay untouched.
                                let (fh, fs, _fl) = hex_to_hsl(&rp.from); let (th, ts, _tl) = hex_to_hsl(&rp.to);
                                let dh = ((th - fh + 540.0) % 360.0) - 180.0;
                                let ds = if fs > 0.01 { (ts / fs).clamp(0.2, 3.0) } else { 1.0 };
                                let sim = 0.08 + rp.tolerance * 0.35; let blend = 0.02 + rp.smoothness * 0.4;
                                write!(vf, ",split[rc_src{idx}][rc_key{idx}];[rc_src{idx}]hue=h={dh:.3}:s={ds:.3}[rc_shift{idx}];[rc_key{idx}]colorkey=0x{}:{sim:.3}:{blend:.3}[rc_hole{idx}];[rc_shift{idx}][rc_hole{idx}]overlay=format=auto", rp.from.trim_start_matches('#'))?;
                            }
                            if let Some(rc) = fx.remove_color.as_ref().filter(|r| r.enabled) {
                                let sim = 0.05 + rc.tolerance * 0.45; let blend = 0.0 + rc.softness * 0.35;
                                write!(vf, ",chromakey=0x{}:{sim:.3}:{blend:.3}", rc.color.trim_start_matches('#'))?;
                                if rc.defringe { write!(vf, ",despill=type=green:mix=0.5:expand=0.3")?; }
                            }
                            if let Some(ca) = &fx.color_adjust {
                                write!(vf, ",eq=brightness={:.3}:contrast={:.3}:saturation={:.3}", ca.brightness * 0.5, 1.0 + ca.contrast, (1.0 + ca.saturation).max(0.0))?;
                                if ca.hue.abs() > 0.01 || ca.temperature.abs() > 0.01 { write!(vf, ",hue=h={:.3}", ca.hue + ca.temperature * -20.0)?; }
                            }
                        }
                        if t.flip_h { vf.push_str(",hflip"); }
                        if t.flip_v { vf.push_str(",vflip"); }
                        if t.rotation.abs() > 1e-6 { write!(vf, ",rotate={:.6}:c=black@0:ow=rotw(iw):oh=roth(ih)", t.rotation.to_radians())?; }
                        if t.opacity < 1.0 { write!(vf, ",colorchannelmixer=aa={:.3}", t.opacity)?; }
                        if clip.fade_in_ticks > 0 { write!(vf, ",fade=t=in:st={:.6}:d={:.6}:alpha=1", -fade_in_off, secs(clip.fade_in_ticks))?; }
                        if clip.fade_out_ticks > 0 {
                            write!(vf, ",fade=t=out:st={:.6}:d={:.6}:alpha=1", secs(clip.duration_ticks - clip.fade_out_ticks) - fade_in_off, secs(clip.fade_out_ticks))?;
                        }
                        // shift PTS to timeline position
                        write!(vf, ",setpts=PTS-STARTPTS+{tl_start:.6}/TB[c{idx}];")?;
                        fc.push_str(&vf); fc.push('\n');
                        let next = format!("[v{idx}]");
                        let end = secs(vis_end - range_start).min(secs(total));
                        writeln!(fc, "{video_chain}[c{idx}]overlay={ox}:{oy}:eof_action=pass:enable='between(t,{tl_start:.6},{end:.6})'{next};")?;
                        video_chain = next;
                    }

                    // ---- Audio branch ----
                    if asset.has_audio && !clip.muted && !track.muted {
                        let mut af = format!("[{in_idx}:a]aresample={sr},aformat=channel_layouts=stereo");
                        if (speed - 1.0).abs() > 1e-6 {
                            if clip.preserve_pitch { write!(af, ",{}", atempo_chain(speed))?; }
                            else { write!(af, ",asetrate={}*{:.6},aresample={}", sr, speed, sr)?; } // chipmunk/slow-mo pitch
                        }
                        write!(af, ",atrim=duration={:.6}", secs(vis_dur_ticks))?;
                        write!(af, ",volume={:.4}", clip.volume)?;
                        if clip.fade_in_ticks > 0 { write!(af, ",afade=t=in:st={:.6}:d={:.6}", -fade_in_off, secs(clip.fade_in_ticks))?; }
                        if clip.fade_out_ticks > 0 {
                            write!(af, ",afade=t=out:st={:.6}:d={:.6}", secs(clip.duration_ticks - clip.fade_out_ticks) - fade_in_off, secs(clip.fade_out_ticks))?;
                        }
                        write!(af, ",adelay={}|{}:all=1[a{idx}];", (tl_start * 1000.0) as i64, (tl_start * 1000.0) as i64)?;
                        fc.push_str(&af); fc.push('\n');
                        audio_labels.push(format!("[a{idx}]"));
                    }
                    idx += 1;
                }
            }
        }
    }

    // Final video: strip alpha, enforce fps and yuv420p (hardware encoders need it); `trim` caps the output at the
    // exact span (the base `color` source already has d=total, but overlays with eof_action=pass could otherwise extend it).
    writeln!(fc, "{video_chain}format=yuv420p,fps={fps},trim=duration={:.6}[vout]", secs(total))?;

    let audio_out = if audio_labels.len() > 1 {
        writeln!(fc, ";{}amix=inputs={}:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.98,atrim=duration={:.6}[aout]",
            audio_labels.join(""), audio_labels.len(), secs(total))?;
        Some("[aout]".to_string())
    } else { None };

    if inputs.len() > MAX_INPUTS_SINGLE_PASS {
        anyhow::bail!("TooManyInputs:{}", inputs.len());
    }

    Ok(CompiledGraph { inputs, filter_complex: fc, video_out: "[vout]".into(), audio_out, duration_secs: secs(total) })
}

fn hex_to_hsl(hex: &str) -> (f64, f64, f64) {
    let h = hex.trim_start_matches('#');
    let p = |i: usize| u8::from_str_radix(h.get(i..i + 2).unwrap_or("00"), 16).unwrap_or(0) as f64 / 255.0;
    let (r, g, b) = (p(0), p(2), p(4));
    let (mx, mn) = (r.max(g).max(b), r.min(g).min(b)); let l = (mx + mn) / 2.0;
    if (mx - mn).abs() < 1e-9 { return (0.0, 0.0, l); }
    let d = mx - mn; let s = if l > 0.5 { d / (2.0 - mx - mn) } else { d / (mx + mn) };
    let hue = if mx == r { ((g - b) / d + if g < b { 6.0 } else { 0.0 }) * 60.0 } else if mx == g { ((b - r) / d + 2.0) * 60.0 } else { ((r - g) / d + 4.0) * 60.0 };
    (hue, s, l)
}

/// atempo only accepts 0.5..=100 per instance (≥2.0 chained for older builds); chain for safety.
fn atempo_chain(speed: f64) -> String {
    let mut s = speed; let mut parts = vec![];
    while s > 2.0 { parts.push("atempo=2.0".to_string()); s /= 2.0; }
    while s < 0.5 { parts.push("atempo=0.5".to_string()); s /= 0.5; }
    parts.push(format!("atempo={s:.6}"));
    parts.join(",")
}

trait Pipe: Sized { fn pipe<R>(self, f: impl FnOnce(Self) -> R) -> R { f(self) } }
impl<T> Pipe for T {}
