/**
 * Screen Recorder Spotlight — explains the desktop pipeline AND lets visitors try
 * a real browser recording (getDisplayMedia + getUserMedia → MediaRecorder) that
 * can be opened directly in the /app editor demo.
 */
import { useEffect, useRef, useState } from 'react';
import { Glass, Reveal, SectionTitle, Button, Icon, ICONS, cx } from '../components/ui';
import { WebScreenRecorder, isScreenCaptureSupported, handOffToEditor, fmtBytes, fmtClock, type RecorderPhase, type RecorderStats, type RecordingResult } from '@najhin/web-recorder';

const STEPS = [
  { icon: ICONS.monitor, t: 'Pick a display or window', d: 'Windows.Graphics.Capture on Windows, ScreenCaptureKit on macOS — the only APIs that deliver 60 fps at near-zero CPU cost.' },
  { icon: ICONS.speaker, t: 'System audio + mic, separately', d: 'WASAPI loopback / SCK audio and your microphone are written to their own tracks so you can mute, trim or fix each one later.' },
  { icon: ICONS.gpu, t: 'Encoded on the GPU as you record', d: 'Frames stream straight into a hardware H.264 encoder (NVENC, QuickSync, AMF, VideoToolbox). A bounded queue drops a frame rather than stalling your screen.' },
  { icon: ICONS.timeline, t: 'Instant timeline import', d: 'Press stop and the recording appears on three aligned tracks at the playhead — no transcoding, no waiting.' },
];

export function RecorderSpotlight() {
  return (
    <section id="recorder" className="relative py-24">
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10"><div className="absolute left-1/2 top-1/2 h-[40rem] w-[60rem] -translate-x-1/2 -translate-y-1/2 rounded-full bg-fuchsia-600/10 blur-[160px]" /></div>
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <Reveal><SectionTitle eyebrow="Built-in screen recorder" title={<>Record your screen with <span className="text-gradient">zero lag</span>, edit it one second later</>} sub="Najhin's recorder isn't a plugin — it's the same Rust core that powers the editor. Here's exactly how it works, and a live browser prototype you can try right now." /></Reveal>

        <div className="mt-14 grid min-w-0 gap-8 lg:grid-cols-2 lg:items-start">
          <Reveal>
            <ol className="relative space-y-6 border-l border-white/10 pl-8">
              {STEPS.map((s, i) => (
                <li key={s.t} className="relative">
                  <span className="absolute -left-[2.45rem] grid h-9 w-9 place-items-center rounded-full border border-indigo-400/40 bg-[#0b0b12] text-indigo-300 shadow-[0_0_20px_-4px_rgba(129,140,248,.8)]"><Icon d={s.icon} className="h-4 w-4" /></span>
                  <p className="text-xs font-semibold uppercase tracking-wider text-indigo-300">Step {i + 1}</p>
                  <h3 className="mt-1 text-lg font-bold text-white">{s.t}</h3>
                  <p className="mt-1 text-sm leading-relaxed text-zinc-400">{s.d}</p>
                </li>
              ))}
            </ol>
            <Glass glow={false} className="mt-8 overflow-hidden p-5">
              <p className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Desktop pipeline (Rust)</p>
              <pre className="mt-3 max-w-full overflow-x-auto font-mono text-[10px] leading-relaxed text-zinc-300 sm:text-[11.5px]"><code>{`WGC / ScreenCaptureKit ──BGRA frames──▶ FrameSink (bounded 8-frame queue)
                                         │  drop newest on back-pressure
                                         ▼
                              ffmpeg -f rawvideo -i pipe:0 -c:v h264_nvenc …
cpal (mic) ──────────────────▶ mic.wav     │
WASAPI loopback / SCK audio ─▶ system.wav  ▼
                                      screen.mp4  ──▶ import_media() ──▶ 3 aligned clips`}</code></pre>
            </Glass>
          </Reveal>

          <Reveal delay={120}><LiveRecorderDemo /></Reveal>
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Live browser prototype                                              */
/* ------------------------------------------------------------------ */
function LiveRecorderDemo() {
  const recRef = useRef<WebScreenRecorder | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [phase, setPhase] = useState<RecorderPhase>('idle');
  const [stats, setStats] = useState<RecorderStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<RecordingResult | null>(null);
  const [opts, setOpts] = useState({ systemAudio: true, microphone: true, fps: 30 as 30 | 60 });
  const supported = typeof window !== 'undefined' && isScreenCaptureSupported();

  useEffect(() => () => { recRef.current?.cancel(); }, []);

  const begin = async () => {
    setError(null); setResult(null);
    const rec = new WebScreenRecorder({ ...opts, displaySurface: 'monitor' });
    recRef.current = rec;
    rec.on((p, s, err) => { setPhase(p); setStats({ ...s }); if (err) setError(err); });
    try {
      await rec.prepare();
      if (videoRef.current && rec.previewStream) { videoRef.current.srcObject = rec.previewStream; videoRef.current.play().catch(() => {}); }
      await rec.start();
    } catch { /* error surfaced via listener */ }
  };
  const stop = async () => { try { const r = await recRef.current!.stop(); setResult(r); if (videoRef.current) { videoRef.current.srcObject = null; videoRef.current.src = r.url; videoRef.current.controls = true; } } catch (e: any) { setError(e?.message ?? String(e)); } };
  const openInEditor = async () => { if (!result) return; await handOffToEditor(result); window.location.href = '/app?import=recording'; };
  const recording = phase === 'recording' || phase === 'paused';

  return (
    <Glass className="overflow-hidden p-0 ring-1 ring-fuchsia-400/20">
      <div className="flex items-center justify-between border-b border-white/10 px-5 py-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-white"><span className={cx('h-2.5 w-2.5 rounded-full', recording ? 'animate-pulse bg-red-500 shadow-[0_0_10px_#ef4444]' : 'bg-zinc-600')} />Live web prototype</div>
        <span className="rounded-full border border-white/10 bg-black/30 px-2 py-0.5 font-mono text-[11px] text-zinc-300">{stats?.codec?.split(';')[0] || 'MediaRecorder'}</span>
      </div>

      <div className="relative aspect-video bg-black">
        <video ref={videoRef} className="h-full w-full object-contain" muted={recording} playsInline />
        {!recording && !result && (
          <div className="absolute inset-0 grid place-items-center bg-[radial-gradient(ellipse_at_center,rgba(99,102,241,.18),transparent_70%)] p-6 text-center">
            <div>
              <Icon d={ICONS.record} className="mx-auto h-12 w-12 text-fuchsia-300" />
              <p className="mt-3 text-sm text-zinc-300">{supported ? 'Your browser can record its screen. Click Start — the browser will ask which display, window or tab to share.' : 'This browser does not support screen capture (try Chrome, Edge or Safari 16+). The desktop app records natively.'}</p>
            </div>
          </div>
        )}
        {recording && stats && (
          <div className="absolute left-3 top-3 flex items-center gap-2 rounded-full border border-white/10 bg-black/60 px-3 py-1 font-mono text-xs text-white backdrop-blur">
            <span className="h-2 w-2 animate-pulse rounded-full bg-red-500" />{phase === 'paused' ? 'PAUSED' : 'REC'} {fmtClock(stats.elapsedMs)} · {stats.width}×{stats.height}@{stats.fps || opts.fps} · {fmtBytes(stats.bytes)}
          </div>
        )}
        {recording && stats && (
          <div className="absolute bottom-3 left-3 right-3 grid grid-cols-2 gap-2">
            <Meter label="Mic" db={stats.micDb} on={opts.microphone} />
            <Meter label="System" db={stats.systemDb} on={opts.systemAudio} />
          </div>
        )}
      </div>

      <div className="space-y-4 p-5">
        {error && <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-200">{error}</p>}
        {!recording && !result && (
          <div className="flex flex-wrap items-center gap-3 text-sm text-zinc-300">
            <label className="flex items-center gap-2"><input type="checkbox" className="accent-indigo-500" checked={opts.systemAudio} onChange={e => setOpts(o => ({ ...o, systemAudio: e.target.checked }))} /><Icon d={ICONS.speaker} className="h-4 w-4" />System audio</label>
            <label className="flex items-center gap-2"><input type="checkbox" className="accent-indigo-500" checked={opts.microphone} onChange={e => setOpts(o => ({ ...o, microphone: e.target.checked }))} /><Icon d={ICONS.mic} className="h-4 w-4" />Microphone</label>
            <label className="flex items-center gap-2">FPS<select className="rounded-md border border-white/10 bg-black/30 px-2 py-1" value={opts.fps} onChange={e => setOpts(o => ({ ...o, fps: +e.target.value as 30 | 60 }))}><option value={30}>30</option><option value={60}>60</option></select></label>
          </div>
        )}
        <div className="flex flex-wrap gap-3">
          {!recording && <Button onClick={begin} disabled={!supported || phase === 'requesting'} icon={<Icon d={ICONS.record} className="h-5 w-5" />} data-cta="rec-start">{phase === 'requesting' ? 'Waiting for permission…' : result ? 'Record again' : 'Start recording'}</Button>}
          {recording && <>
            <Button variant="secondary" onClick={() => (phase === 'paused' ? recRef.current?.resume() : recRef.current?.pause())}>{phase === 'paused' ? '▶ Resume' : '❚❚ Pause'}</Button>
            <Button onClick={stop} className="!from-red-500 !via-red-500 !to-rose-500" data-cta="rec-stop">■ Stop & save</Button>
          </>}
          {result && <>
            <Button onClick={openInEditor} icon={<Icon d={ICONS.timeline} className="h-5 w-5" />} data-cta="rec-open-editor">Open in editor →</Button>
            <Button variant="secondary" href={result.url} download={`najhin-recording.${result.mimeType.includes('mp4') ? 'mp4' : 'webm'}`} icon={<Icon d={ICONS.download} className="h-5 w-5" />}>Download {fmtBytes(result.bytes)}</Button>
          </>}
        </div>
        {result && <p className="text-xs text-zinc-400">{fmtClock(result.durationMs)} · {result.width}×{result.height} · {result.hasMic ? 'mic ✓' : 'no mic'} · {result.hasSystemAudio ? 'system audio ✓' : 'no system audio'} · {result.mimeType}</p>}
        <p className="text-[11px] leading-relaxed text-zinc-500">Browser prototype uses <code>getDisplayMedia</code> + <code>getUserMedia</code> mixed through WebAudio into <code>MediaRecorder</code>. The desktop app replaces this with native WGC / ScreenCaptureKit capture and GPU H.264 encoding — same UI, same timeline hand-off.</p>
      </div>
    </Glass>
  );
}

function Meter({ label, db, on }: { label: string; db: number; on: boolean }) {
  const pct = on ? Math.max(0, Math.min(100, ((db + 60) / 60) * 100)) : 0;
  return (
    <div className="rounded-lg border border-white/10 bg-black/60 px-3 py-1.5 backdrop-blur">
      <div className="flex justify-between font-mono text-[10px] text-zinc-300"><span>{label}</span><span>{on ? `${db.toFixed(0)} dB` : 'off'}</span></div>
      <div className="mt-1 h-1.5 overflow-hidden rounded bg-white/10"><div className={cx('h-full rounded transition-[width] duration-100', pct > 85 ? 'bg-red-400' : pct > 65 ? 'bg-amber-300' : 'bg-emerald-400')} style={{ width: `${pct}%` }} /></div>
    </div>
  );
}
