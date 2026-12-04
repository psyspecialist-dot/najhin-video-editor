/**
 * Audio sources: System audio (WASAPI loopback / ScreenCaptureKit) + Microphone (device picker) with live dB meters.
 * Before recording the mic meter is fed by a local WebAudio analyser (WebView2 / WKWebView expose the same device the
 * Rust side opens with cpal); while recording the meters come from `recording://event` stats.
 */
import { useEffect, useRef, useState } from 'react';
import type { AudioDevice } from '@najhin/shared-types';

export interface AudioChoice { systemAudio: boolean; microphone: boolean; micId: string }

export function Meter({ db, label, icon, muted }: { db: number; label: string; icon: string; muted?: boolean }) {
  const pct = muted ? 0 : Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
  const hot = db > -6;
  return (
    <div className={`rec-meter-row ${muted ? 'muted' : ''}`} title={`${label}: ${muted ? 'off' : `${db.toFixed(0)} dBFS`}`}>
      <span className="rec-meter-ico" aria-hidden>{icon}</span>
      <span className="rec-meter-bar" role="meter" aria-label={label} aria-valuemin={-60} aria-valuemax={0} aria-valuenow={Math.round(db)}><i style={{ width: `${pct}%` }} className={hot ? 'hot' : ''} /></span>
      <span className="rec-meter-db dim">{muted ? 'off' : `${Math.max(-60, db).toFixed(0)} dB`}</span>
    </div>
  );
}

export function AudioPanel({ devices, value, onChange, liveMic, liveSys, recording, systemLabel }: { devices: AudioDevice[]; value: AudioChoice; onChange: (v: AudioChoice) => void; liveMic?: number; liveSys?: number; recording: boolean; systemLabel: string }) {
  const mics = devices.filter(d => d.kind === 'input');
  const [localDb, setLocalDb] = useState(-96);
  const ctxRef = useRef<{ ctx: AudioContext; stream: MediaStream; raf: number } | null>(null);

  // Local preview meter (only while idle) so the user can check the mic BEFORE recording.
  useEffect(() => {
    if (recording || !value.microphone) { stop(); setLocalDb(-96); return; }
    let cancelled = false;
    (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: value.micId && !value.micId.startsWith('cpal:') ? { deviceId: { exact: value.micId } } : true });
        if (cancelled) { stream.getTracks().forEach(t => t.stop()); return; }
        const ctx = new AudioContext(); const an = ctx.createAnalyser(); an.fftSize = 1024; ctx.createMediaStreamSource(stream).connect(an);
        const buf = new Float32Array(an.fftSize);
        const tick = () => { an.getFloatTimeDomainData(buf); let s = 0; for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i]; setLocalDb(Math.max(-96, 20 * Math.log10(Math.sqrt(s / buf.length) || 1e-6))); if (ctxRef.current) ctxRef.current.raf = requestAnimationFrame(tick); };
        ctxRef.current = { ctx, stream, raf: requestAnimationFrame(tick) };
      } catch { setLocalDb(-96); }
    })();
    return () => { cancelled = true; stop(); };
    function stop() { const c = ctxRef.current; if (!c) return; cancelAnimationFrame(c.raf); c.stream.getTracks().forEach(t => t.stop()); c.ctx.close().catch(() => {}); ctxRef.current = null; }
  }, [recording, value.microphone, value.micId]);

  const micDb = recording ? (liveMic ?? -96) : localDb;
  return (
    <section className="rec-audio" id="rec-audio" aria-label="Audio sources">
      <label className="rec-audio-row">
        <input type="checkbox" checked={value.systemAudio} onChange={e => onChange({ ...value, systemAudio: e.target.checked })} disabled={recording} />
        <span className="rec-audio-name">🔊 System audio <span className="dim">· {systemLabel}</span></span>
      </label>
      <Meter db={recording ? (liveSys ?? -96) : -96} label="System audio" icon="🔊" muted={!value.systemAudio} />
      <label className="rec-audio-row">
        <input type="checkbox" checked={value.microphone} onChange={e => onChange({ ...value, microphone: e.target.checked })} disabled={recording} />
        <span className="rec-audio-name">🎙 Microphone</span>
        <select value={value.micId} onChange={e => onChange({ ...value, micId: e.target.value })} disabled={!value.microphone || recording} aria-label="Microphone device">
          {mics.length ? mics.map(d => <option key={d.id} value={d.id}>{d.isDefault ? '★ ' : ''}{d.name}</option>) : <option value="">Default microphone</option>}
        </select>
      </label>
      <Meter db={micDb} label="Microphone" icon="🎙" muted={!value.microphone} />
      {!recording && value.microphone && localDb <= -60 && <p className="hint" style={{ padding: '0 0 0 26px' }}>No signal yet — speak to test the mic. If the bar stays empty, check the OS microphone permission.</p>}
    </section>
  );
}
