/**
 * Recorder dialog — ONE UI, two engines chosen by the runtime gate:
 *
 *   native desktop (Windows / macOS) → DesktopScreenRecorder → Rust (WGC / ScreenCaptureKit → FFmpeg HW H.264)
 *       targets: Full screen · Window · Custom region (aspect presets) · audio: System + Mic with live meters
 *       controls: Record · Pause/Resume (F9) · Stop (F10) · countdown · 30/60 fps · cursor · real output folder
 *       hand-off: screen.mp4 / mic.wav / system.wav → Media Bin + aligned tracks at the playhead (+ recording.mp4 muxed)
 *   browser / mobile shell → WebScreenRecorder / CameraRecorder (getDisplayMedia / getUserMedia → MediaRecorder)
 *
 * Sub-components: Recorder/SourcePicker (targets + region editor), Recorder/AudioPanel (sources + meters).
 * Engine drivers: recorder/desktopRecorder.ts, Recorder/webEngine.ts. Insert logic: recorder/insert.ts.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { TICKS_PER_SECOND, type AudioDevice, type CapturePermissions, type CaptureSource, type CursorSample, type RecordingConfig } from '@najhin/shared-types';
import { fmtBytes, fmtClock, type RecorderPhase, type RecorderStats } from '@najhin/web-recorder';
import { native, isMobileUA } from '../bridge/native';
import { isNativeDesktop } from '../runtime';
import { useStore } from '../hooks/useTimeline';
import { usePrefs, setPrefs } from '../state/prefs';
import { flash } from './LeftPanel/MediaBin';
import { Modal } from './Dialogs/Modal';
import { SourcePicker, type SourceSelection } from './Recorder/SourcePicker';
import { AudioPanel, Meter, type AudioChoice } from './Recorder/AudioPanel';
import { CameraRecorder, WebScreenRecorder, isScreenCaptureSupported } from './Recorder/webEngine';
import { DesktopScreenRecorder, type NativeRecorderStats } from '../recorder/desktopRecorder';
import { insertBlobRecording, insertNativeRecording } from '../recorder/insert';
import { fitAspect, isFullRegion } from '../recorder/region';
import { CaptureFrame, ratioOf, type FramePreset } from './Recorder/CaptureFrame';
import type { CaptureRegion } from '@najhin/shared-types';

type Mode = 'screen' | 'camera' | 'mic';
type Surface = 'monitor' | 'window' | 'browser';
type Device = { id: string; label: string };

export function RecorderDialog({ onClose }: { onClose: () => void }) {
  const store = useStore(); const prefs = usePrefs();
  const mobile = isMobileUA();
  const nativeRec = native.hasNativeRecorder && isNativeDesktop;
  const screenOk = nativeRec || (isScreenCaptureSupported() && !mobile);
  const [mode, setMode] = useState<Mode>(() => { const m = (window as any).__najhinRecMode as Mode | undefined; (window as any).__najhinRecMode = undefined; return m && (m !== 'screen' || screenOk) ? m : screenOk ? 'screen' : 'camera'; });
  const [surface, setSurface] = useState<Surface>('monitor');
  const [devices, setDevices] = useState<{ cameras: Device[]; microphones: Device[] }>({ cameras: [], microphones: [] });
  const [micId, setMicId] = useState(''); const [camId, setCamId] = useState(''); const [facing, setFacing] = useState<'user' | 'environment'>('user');
  const [opts, setOpts] = useState({ systemAudio: prefs.recSystemAudio, microphone: prefs.recMic, fps: prefs.recFps, cursor: prefs.recCursor, telemetry: prefs.recCursorTelemetry, countdown: prefs.recCountdown, quality: 'high' as 'medium' | 'high' | 'max', webcamPip: false, pip: 'br' as 'tl' | 'tr' | 'bl' | 'br', minimize: prefs.recMinimizeOnStart, mux: true });
  const [phase, setPhase] = useState<RecorderPhase>('idle');
  const [stats, setStats] = useState<(RecorderStats & Partial<NativeRecorderStats>) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [countdown, setCountdown] = useState<number | null>(null);
  const recRef = useRef<WebScreenRecorder | CameraRecorder | DesktopScreenRecorder | null>(null);
  const camRef = useRef<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null); const pipRef = useRef<HTMLVideoElement>(null);
  const telemetry = useRef<CursorSample[]>([]); const t0 = useRef(0);

  /* ---- native: sources, audio devices, permissions, output folder ---- */
  const [sources, setSources] = useState<CaptureSource[]>([]); const [audioDevs, setAudioDevs] = useState<AudioDevice[]>([]);
  const [cameras, setCameras] = useState<CaptureSource[]>([]); const [cameraId, setCameraId] = useState('');
  const [loadingSrc, setLoadingSrc] = useState(false);
  const [sel, setSel] = useState<SourceSelection>({ mode: 'screen', source: null, aspect: '16:9' });
  const [audio, setAudio] = useState<AudioChoice>({ systemAudio: prefs.recSystemAudio, microphone: prefs.recMic, micId: '' });
  const [perms, setPerms] = useState<CapturePermissions | null>(null);
  const [outDir, setOutDir] = useState<string>(prefs.defaultRecordingDir);
  /* ---- browser runtime: pre-recording visual frame over the live preview ---- */
  const [webFrame, setWebFrame] = useState<{ bounds: { width: number; height: number }; region: CaptureRegion; preset: FramePreset; lock: number | null; enabled: boolean } | null>(null);
  const webReady = phase === 'ready' && !!webFrame;
  const refreshSources = useCallback(async () => {
    if (!nativeRec) return; setLoadingSrc(true);
    try {
      const [s, a, cams] = await Promise.all([native.listCaptureSources(), native.listAudioDevices(), native.listCameras().catch(() => [] as CaptureSource[])]);
      setSources(s.filter(x => x.kind === 'display' || x.kind === 'window')); setAudioDevs(a); setCameras(cams);
      setCameraId(id => id && cams.some(c => c.id === id) ? id : cams[0]?.id ?? '');
      setSel(v => v.source && s.some(x => x.id === v.source!.id) ? v : { ...v, source: s.find(x => x.kind === 'display' && x.isPrimary) ?? s.find(x => x.kind === 'display') ?? null });
      setAudio(v => v.micId && a.some(d => d.id === v.micId) ? v : { ...v, micId: a.find(d => d.kind === 'input' && d.isDefault)?.id ?? a.find(d => d.kind === 'input')?.id ?? '' });
    } catch (e: any) { setError(e?.message ?? String(e)); } finally { setLoadingSrc(false); }
  }, [nativeRec]);
  useEffect(() => {
    if (!nativeRec) native.listMediaDevices().then(d => { setDevices(d); if (!micId && d.microphones[0]) setMicId(d.microphones[0].id); if (!camId && d.cameras[0]) setCamId(d.cameras[0].id); }).catch(() => {});
    if (nativeRec) { void refreshSources(); native.capturePermissions().then(setPerms).catch(() => {}); native.defaultRecordingDir().then(d => { if (!prefs.defaultRecordingDir || prefs.defaultRecordingDir.startsWith('~')) setOutDir(d); }).catch(() => {}); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { void recRef.current?.cancel(); camRef.current?.getTracks().forEach(t => t.stop()); }, []);
  // cursor telemetry (pointer over the app while recording — screen mode)
  useEffect(() => {
    if (phase !== 'recording' || !opts.telemetry || mode !== 'screen') return;
    const at = () => Math.round(((performance.now() - t0.current) / 1000) * TICKS_PER_SECOND);
    const onMove = (e: PointerEvent) => telemetry.current.push({ atTicks: at(), x: e.clientX / innerWidth, y: e.clientY / innerHeight });
    const onDown = (e: PointerEvent) => telemetry.current.push({ atTicks: at(), x: e.clientX / innerWidth, y: e.clientY / innerHeight, click: e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left', pressed: true });
    addEventListener('pointermove', onMove, { passive: true }); addEventListener('pointerdown', onDown, { passive: true });
    return () => { removeEventListener('pointermove', onMove); removeEventListener('pointerdown', onDown); };
  }, [phase, opts.telemetry, mode]);

  const kbps = opts.quality === 'max' ? 20000 : opts.quality === 'high' ? 8000 : 4000;
  const persistDefaults = () => setPrefs({ recSystemAudio: nativeRec ? audio.systemAudio : opts.systemAudio, recMic: nativeRec ? audio.microphone : opts.microphone, recFps: opts.fps, recCursor: opts.cursor, recCursorTelemetry: opts.telemetry, recCountdown: opts.countdown, recMinimizeOnStart: opts.minimize, ...(nativeRec && outDir ? { defaultRecordingDir: outDir } : {}) });
  const runCountdown = () => new Promise<void>(res => { if (!opts.countdown) return res(); let n = opts.countdown; setCountdown(n); const id = setInterval(() => { n -= 1; if (n <= 0) { clearInterval(id); setCountdown(null); res(); } else setCountdown(n); }, 1000); });
  const onUpdate = (p: RecorderPhase, s: RecorderStats | NativeRecorderStats, err?: string) => { setPhase(p); setStats({ ...(s as any) }); if (err) { if (p === 'error') setError(err); else setWarning(err); } };

  /* ---- start ---- */
  const begin = async () => {
    setError(null); setWarning(null); persistDefaults();
    try {
      if (mode === 'screen' && nativeRec) {
        if (!sel.source) throw new Error('Pick a display or window first.');
        if (perms && perms.screen === 'denied') throw new Error(perms.hint ?? 'Screen Recording permission denied.');
        const mic = audio.microphone ? audioDevs.find(d => d.id === audio.micId) ?? audioDevs.find(d => d.kind === 'input') : undefined;
        const region = sel.mode === 'region' && sel.region && !isFullRegion(sel.region, sel.source) ? sel.region : undefined;
        const config: RecordingConfig = { source: sel.source, fps: opts.fps, captureCursor: opts.cursor, cursorTelemetry: opts.telemetry, microphone: mic, systemAudio: audio.systemAudio, outputDir: outDir, countdownSeconds: opts.countdown, region, muxOutput: opts.mux, hotkeys: true };
        const r = new DesktopScreenRecorder(config); recRef.current = r; r.on(onUpdate);
        await runCountdown(); telemetry.current = []; t0.current = performance.now();
        if (opts.minimize && sel.source.kind === 'display') await native.setWindowHidden(true).catch(() => {});
        try { await r.start(); } catch (e) { await native.setWindowHidden(false).catch(() => {}); throw e; }
      } else if (mode === 'screen') {
        if (webReady && recRef.current instanceof WebScreenRecorder) {
          // Step 2 — frame confirmed: apply the crop and start
          const r = recRef.current;
          r.setCrop(webFrame!.enabled && !isFullRegion(webFrame!.region, webFrame!.bounds) ? webFrame!.region : undefined);
          await runCountdown(); telemetry.current = []; t0.current = performance.now();
          await r.start(); return;
        }
        // Step 1 — browser picker → live preview with the capture frame (nothing is recorded yet)
        const r = new WebScreenRecorder({ systemAudio: opts.systemAudio, microphone: opts.microphone ? (micId ? { deviceId: micId } : true) : false, fps: opts.fps, displaySurface: surface, cursor: opts.cursor ? 'always' : 'never', videoBitsPerSecond: kbps * 1000 }); recRef.current = r; r.on(onUpdate);
        await r.prepare();
        if (videoRef.current && r.previewStream) { videoRef.current.srcObject = r.previewStream; videoRef.current.play().catch(() => {}); }
        if (opts.webcamPip && camId) { try { camRef.current = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: camId }, width: 640, height: 360 } }); if (pipRef.current) { pipRef.current.srcObject = camRef.current; pipRef.current.play().catch(() => {}); } } catch { flash('Webcam unavailable — recording screen only'); } }
        const size = r.sourceSize; const bounds = size.width ? size : { width: 1920, height: 1080 };
        setWebFrame(f => ({ bounds, region: f?.enabled && f.preset !== 'full' ? fitAspect(bounds, f.preset === 'free' ? 'free' : f.preset, 0.8) : { x: 0, y: 0, width: bounds.width, height: bounds.height }, preset: f?.preset ?? 'full', lock: f?.lock ?? null, enabled: true }));
        setPhase('ready');
      } else if (nativeRec) {
        // Native camera / voice-over: ffmpeg AVFoundation / DirectShow + cpal — no getUserMedia, no MediaRecorder
        const mic = audio.microphone || mode === 'mic' ? audioDevs.find(d => d.id === audio.micId) ?? audioDevs.find(d => d.kind === 'input') : undefined;
        const cam = cameras.find(c => c.id === cameraId);
        if (mode === 'camera' && !cam) throw new Error('No camera detected by the native capture layer.');
        const source: CaptureSource = mode === 'camera' ? { ...cam!, width: 1280, height: 720 } : { id: 'audio:mic', kind: 'audio', name: 'Voice-over', width: 0, height: 0, scaleFactor: 1 };
        const config: RecordingConfig = { source, fps: 30, captureCursor: false, microphone: mic, systemAudio: mode === 'mic' ? audio.systemAudio : false, outputDir: outDir, countdownSeconds: opts.countdown, muxOutput: mode === 'camera', hotkeys: true };
        const r = new DesktopScreenRecorder(config); recRef.current = r; r.on(onUpdate);
        await runCountdown(); await r.start();
      } else {
        const r = new CameraRecorder(mode === 'camera' ? { deviceId: camId || undefined, facing } : false, micId || undefined, kbps, onUpdate); recRef.current = r;
        await runCountdown(); await r.start();
        if (videoRef.current && r.previewStream) { videoRef.current.srcObject = r.previewStream; videoRef.current.muted = true; videoRef.current.play().catch(() => {}); }
      }
    } catch (e: any) { setCountdown(null); setPhase('idle'); setError(e?.message ?? String(e)); }
  };

  /* ---- stop → Media Bin + timeline ---- */
  const stop = async () => {
    const r = recRef.current; if (!r) return;
    try {
      const cursorData = mode === 'screen' && telemetry.current.length > 5 ? telemetry.current : undefined;
      let label: string; let extra = '';
      if (r instanceof DesktopScreenRecorder) {
        const res = await r.stop(); await native.setWindowHidden(false).catch(() => {});
        const out = await insertNativeRecording(store, res, { cursorData });
        label = out.label; extra = res.kind === 'audio' ? ` · ${(res.recordedMs / 1000).toFixed(1)} s → ${res.sessionDir}` : ` · ${res.width}×${res.height}@${res.fps} · ${res.frames} frames${res.micPath ? ' · mic' : ''}${res.systemAudioPath ? ' · system audio' : ''} → ${res.sessionDir}`;
      } else {
        const res = await r.stop(); camRef.current?.getTracks().forEach(t => t.stop());
        const out = await insertBlobRecording(store, res.blob, { mimeType: res.mimeType, durationMs: res.durationMs, mode }, cursorData);
        label = out.label;
      }
      window.dispatchEvent(new CustomEvent('najhin:open-tab', { detail: { tab: 'media' } }));
      flash(`“${label}” added to the timeline${cursorData ? ` · ${cursorData.length} cursor samples` : ''}${extra}`, 4500); onClose();
    } catch (e: any) { await native.setWindowHidden(false).catch(() => {}); setError(e?.message ?? String(e)); setPhase('error'); }
  };
  const discard = async () => { const r = recRef.current; await r?.cancel(); setWebFrame(null); camRef.current?.getTracks().forEach(t => t.stop()); await native.setWindowHidden(false).catch(() => {}); setPhase('idle'); setStats(null); };
  const pauseResume = () => { const r = recRef.current; if (!r) return; if (phase === 'paused') void r.resume(); else void r.pause(); };

  const recording = phase === 'recording' || phase === 'paused';
  const framing = webReady && mode === 'screen' && !nativeRec;
  const busy = recording || countdown !== null || phase === 'requesting' || phase === 'stopping' || framing;
  const sysLabel = perms?.platform === 'macos' ? 'ScreenCaptureKit' : perms?.platform === 'windows' ? 'WASAPI loopback' : 'tab / screen share';
  const engineLabel = nativeRec ? (mode === 'mic' ? 'WAV via CoreAudio/WASAPI · no browser' : `MP4 · H.264 ${stats?.encoder ? `(${stats.encoder})` : '(FFmpeg HW)'} · separate audio tracks · no browser`) : native.isWeb ? 'WebM/MP4 via MediaRecorder' : 'MP4 via MediaRecorder';

  return (
    <Modal title={<span>⏺ Record {nativeRec && <span className="dim" style={{ fontWeight: 400, fontSize: 12 }}>· native desktop recorder</span>}</span>} onClose={onClose} locked={busy} width={680} className="rec-modal">
      {!busy && (
        <div className="seg wide" id="rec-modes">
          <button className={mode === 'screen' ? 'on' : ''} disabled={!screenOk} onClick={() => setMode('screen')} title={screenOk ? 'Display / window / region' : 'Screen capture is not available in mobile browsers — use the desktop app'}>🖥 Screen</button>
          <button className={mode === 'camera' ? 'on' : ''} onClick={() => setMode('camera')}>📷 Camera</button>
          <button className={mode === 'mic' ? 'on' : ''} onClick={() => setMode('mic')}>🎙 Voice-over</button>
        </div>
      )}
      {mobile && mode === 'screen' && <p className="hint">Mobile browsers don't expose screen capture to web apps. Use <b>Camera</b> / <b>Voice-over</b> here, record your screen with the system recorder, then <b>Import media…</b> the file.</p>}

      {/* Permission banner (native) */}
      {nativeRec && mode === 'screen' && perms && (perms.screen === 'denied' || perms.screen === 'prompt' || !perms.apiAvailable) && !busy && (
        <div className={`rec-perm ${perms.screen === 'denied' || !perms.apiAvailable ? 'bad' : ''}`} id="rec-perm">
          {!perms.apiAvailable ? <span>⚠ Screen capture API unavailable on this OS version ({perms.platform === 'macos' ? 'needs macOS 12.3+' : 'needs Windows 10 1903+'}).</span>
            : perms.screen === 'denied' ? <span>⚠ Screen Recording permission denied. {perms.hint}</span>
            : <span>🔐 {perms.platform === 'macos' ? 'macOS will ask for Screen Recording permission on first use.' : 'Microphone access may prompt once.'}</span>}
          <button className="btn small" onClick={() => native.requestCapturePermissions().then(p => { setPerms(p); void refreshSources(); })}>Request access</button>
        </div>
      )}

      {/* Preview / HUD */}
      <div className={`rec-preview ${nativeRec && mode === 'screen' ? 'native' : ''}`}>
        {nativeRec && mode !== 'screen' && !recording && countdown === null && <div className="rec-native-idle"><span className="rec-native-ico">{mode === 'camera' ? '📷' : '🎙'}</span><b>{mode === 'camera' ? (cameras.find(c => c.id === cameraId)?.name ?? 'No camera') : 'Voice-over'}</b><span className="dim">{mode === 'camera' ? 'Native camera · 1280×720 @ 30 fps' : 'Microphone → WAV'}{audio.microphone || mode === 'mic' ? ' · mic' : ''}</span><span className="dim">Saves to <code>{outDir}</code></span></div>}
        {!nativeRec && <video ref={videoRef} playsInline muted={mode !== 'mic' || recording} style={{ display: mode === 'mic' && !recording ? 'none' : 'block' }} />}
        {framing && webFrame && (
          <CaptureFrame bounds={webFrame.bounds} region={webFrame.region} onChange={region => setWebFrame(f => f && { ...f, region, preset: f.preset === 'full' && !isFullRegion(region, f.bounds) ? 'free' : f.preset })}
            lockRatio={webFrame.lock} onLockChange={lock => setWebFrame(f => f && { ...f, lock })}
            preset={webFrame.preset} onPreset={preset => setWebFrame(f => f && { ...f, preset })} showToolbar={false} className="cf-over-video" />
        )}
        {recording && stats && webFrame?.enabled && !isFullRegion(webFrame.region, webFrame.bounds) && <span className="cf-rec-chip">⬚ cropped {Math.round(webFrame.region.width) & ~1}×{Math.round(webFrame.region.height) & ~1}</span>}
        {nativeRec && mode === 'screen' && !recording && countdown === null && (
          <div className="rec-native-idle">
            <span className="rec-native-ico">{sel.mode === 'window' ? '🪟' : sel.mode === 'region' ? '⬚' : '🖥'}</span>
            <b>{sel.source ? sel.source.name : 'No source selected'}</b>
            <span className="dim">{sel.mode === 'region' && sel.region ? `Region ${Math.round(sel.region.width)}×${Math.round(sel.region.height)}` : sel.mode === 'window' ? 'Window capture (follows resizes)' : 'Entire display'} · {opts.fps} fps{opts.cursor ? ' · cursor' : ''}{audio.systemAudio ? ' · system audio' : ''}{audio.microphone ? ' · mic' : ''}</span>
            <span className="dim">Saves to <code>{outDir}</code></span>
          </div>
        )}
        {opts.webcamPip && mode === 'screen' && !nativeRec && <video ref={pipRef} className={`rec-pip ${opts.pip}`} playsInline muted />}
        {mode === 'mic' && !nativeRec && <div className="rec-mic">🎙{stats && recording && <div className="rec-meter"><div style={{ width: `${Math.max(0, Math.min(100, ((stats.micDb + 60) / 60) * 100))}%` }} /></div>}</div>}
        {recording && stats && (
          <div className="rec-hud" id="rec-hud" style={nativeRec && mode === 'mic' ? { position: 'relative', minHeight: 120 } : undefined}>
            <div className="rec-badge"><span className={`rec-dot ${phase === 'paused' ? 'paused' : ''}`} />{phase === 'paused' ? 'PAUSED' : 'REC'} <b>{fmtClock(stats.recordedMs ?? stats.elapsedMs)}</b>{stats.recordedMs !== undefined && stats.recordedMs !== stats.elapsedMs ? <span className="dim"> (wall {fmtClock(stats.elapsedMs)})</span> : null}</div>
            <div className="rec-hud-stats dim">{stats.bytes ? fmtBytes(stats.bytes) : ''}{stats.width ? ` · ${stats.width}×${stats.height}` : ''}{stats.fps ? ` · ${stats.fps} fps` : ''}{stats.frames !== undefined ? ` · ${stats.frames} frames` : ''}{stats.duplicated ? ` · ${stats.duplicated} dup` : ''}{stats.encoder ? ` · ${stats.encoder}` : ''}</div>
            {(mode !== 'mic' || nativeRec) && <div className="rec-hud-meters">
              {(mode === 'mic' || (nativeRec ? audio.microphone : opts.microphone)) && <Meter db={stats.micDb} label="Microphone" icon="🎙" />}
              {mode === 'screen' && (nativeRec ? audio.systemAudio : opts.systemAudio) && <Meter db={stats.systemDb} label="System audio" icon="🔊" />}
            </div>}
            {nativeRec && <div className="rec-hud-keys dim">F9 pause/resume · F10 stop — works while other apps have focus</div>}
          </div>
        )}
        {phase === 'stopping' && <div className="rec-countdown small">Finalising…</div>}
        {countdown !== null && <div className="rec-countdown">{countdown}</div>}
      </div>

      {/* ---- Browser runtime: frame toolbar (step 2 of 2) ---- */}
      {framing && webFrame && (
        <section className="cf-framing" id="cf-framing" aria-label="Set the capture frame">
          <div className="cf-framing-head"><b>Step 2 · Set the recording frame</b><span className="dim">Source {webFrame.bounds.width}×{webFrame.bounds.height} · only the bright area will be recorded</span></div>
          <CaptureFrame bounds={webFrame.bounds} region={webFrame.region} onChange={region => setWebFrame(f => f && { ...f, region, preset: f.preset === 'full' && !isFullRegion(region, f.bounds) ? 'free' : f.preset })}
            lockRatio={webFrame.lock} onLockChange={lock => setWebFrame(f => f && { ...f, lock })}
            preset={webFrame.preset} onPreset={preset => setWebFrame(f => f && { ...f, preset, lock: preset === 'free' ? null : ratioOf(preset) })} className="cf-toolbar-only" />
          <p className="hint" style={{ padding: 0 }}>Drag inside the frame to move it · 8 handles resize · drag on the dimmed area to draw a new frame · ↑↓←→ nudge. Recording starts only when you press <b>Start recording</b>; the video is cropped live through a Canvas so the file contains exactly this area.</p>
        </section>
      )}

      {/* ---- Native screen options ---- */}
      {!busy && mode === 'screen' && nativeRec && (<>
        <SourcePicker sources={sources} value={sel} onChange={setSel} onRefresh={refreshSources} loading={loadingSrc} />
        <AudioPanel devices={audioDevs} value={audio} onChange={setAudio} recording={false} systemLabel={sysLabel} />
        <div className="rec-opts grid" id="rec-native-opts">
          <label>Frame rate <span className="seg"><button className={opts.fps === 30 ? 'on' : ''} onClick={() => setOpts(o => ({ ...o, fps: 30 }))}>30 fps</button><button className={opts.fps === 60 ? 'on' : ''} onClick={() => setOpts(o => ({ ...o, fps: 60 }))}>60 fps</button></span></label>
          <label>Countdown <select value={opts.countdown} onChange={e => setOpts(o => ({ ...o, countdown: +e.target.value as any }))}><option value={0}>Off</option><option value={3}>3 s</option><option value={5}>5 s</option><option value={10}>10 s</option></select></label>
          <label><input type="checkbox" checked={opts.cursor} onChange={e => setOpts(o => ({ ...o, cursor: e.target.checked }))} /> Capture cursor</label>
          <label title="Record pointer positions & clicks for Cursor Effects"><input type="checkbox" checked={opts.telemetry} onChange={e => setOpts(o => ({ ...o, telemetry: e.target.checked }))} /> Cursor telemetry</label>
          <label title="Hide Najhin while recording a full display so it is not part of the capture"><input type="checkbox" checked={opts.minimize} onChange={e => setOpts(o => ({ ...o, minimize: e.target.checked }))} /> Minimise editor on start</label>
          <label title="Also write recording.mp4 (screen + mixed audio) next to the layer files"><input type="checkbox" checked={opts.mux} onChange={e => setOpts(o => ({ ...o, mux: e.target.checked }))} /> Share-ready MP4 (muxed)</label>
          <label className="span2 rec-outdir">Save to <input value={outDir} onChange={e => setOutDir(e.target.value)} aria-label="Recording folder" spellCheck={false} /><button className="btn small" onClick={() => native.pickFolder('Recording folder').then(p => { if (p) setOutDir(p); })}>Browse…</button></label>
        </div>
      </>)}

      {/* ---- Browser screen options ---- */}
      {!busy && mode === 'screen' && !nativeRec && (<div className="rec-opts grid">
        <label>Capture <select value={surface} onChange={e => setSurface(e.target.value as Surface)}><option value="monitor">Entire screen</option><option value="window">Application window</option><option value="browser">Browser tab</option></select></label>
        <label>FPS <select value={opts.fps} onChange={e => setOpts(o => ({ ...o, fps: +e.target.value as 30 | 60 }))}><option value={30}>30</option><option value={60}>60</option></select></label>
        <label>Quality <select value={opts.quality} onChange={e => setOpts(o => ({ ...o, quality: e.target.value as any }))}><option value="medium">Medium (4 Mbps)</option><option value="high">High (8 Mbps)</option><option value="max">Max (20 Mbps)</option></select></label>
        <label>Countdown <select value={opts.countdown} onChange={e => setOpts(o => ({ ...o, countdown: +e.target.value as any }))}><option value={0}>Off</option><option value={3}>3 s</option><option value={5}>5 s</option><option value={10}>10 s</option></select></label>
        <label><input type="checkbox" checked={opts.systemAudio} onChange={e => setOpts(o => ({ ...o, systemAudio: e.target.checked }))} /> System / tab audio</label>
        <label><input type="checkbox" checked={opts.microphone} onChange={e => setOpts(o => ({ ...o, microphone: e.target.checked }))} /> Microphone</label>
        {opts.microphone && <label className="span2">Mic device <select value={micId} onChange={e => setMicId(e.target.value)}>{devices.microphones.length ? devices.microphones.map(d => <option key={d.id} value={d.id}>{d.label}</option>) : <option value="">Default microphone</option>}</select></label>}
        <label><input type="checkbox" checked={opts.cursor} onChange={e => setOpts(o => ({ ...o, cursor: e.target.checked }))} /> Capture cursor</label>
        <label title="Record pointer positions & clicks for Cursor Effects"><input type="checkbox" checked={opts.telemetry} onChange={e => setOpts(o => ({ ...o, telemetry: e.target.checked }))} /> Cursor telemetry</label>
        <label><input type="checkbox" checked={opts.webcamPip} disabled={!devices.cameras.length} onChange={e => setOpts(o => ({ ...o, webcamPip: e.target.checked }))} /> Webcam overlay (PiP)</label>
        {opts.webcamPip && <label>Corner <select value={opts.pip} onChange={e => setOpts(o => ({ ...o, pip: e.target.value as any }))}><option value="tl">Top-left</option><option value="tr">Top-right</option><option value="bl">Bottom-left</option><option value="br">Bottom-right</option></select></label>}
        {opts.webcamPip && <label className="span2">Camera <select value={camId} onChange={e => setCamId(e.target.value)}>{devices.cameras.map(d => <option key={d.id} value={d.id}>{d.label}</option>)}</select></label>}
        <p className="hint span2" style={{ padding: 0 }}>Browser runtime: the browser's own picker chooses the source. The <b>desktop app</b> adds display/window lists, custom regions, system-audio loopback and HW encoding.</p>
      </div>)}
      {!busy && nativeRec && mode === 'camera' && (<>
        <div className="rec-opts grid" id="rec-native-camera">
          <label className="span2">Camera <select value={cameraId} onChange={e => setCameraId(e.target.value)}>{cameras.length ? cameras.map(c => <option key={c.id} value={c.id}>{c.name}</option>) : <option value="">No camera detected</option>}</select><button className="btn small" onClick={refreshSources} title="Rescan devices">⟳</button></label>
          <label>Countdown <select value={opts.countdown} onChange={e => setOpts(o => ({ ...o, countdown: +e.target.value as any }))}><option value={0}>Off</option><option value={3}>3 s</option><option value={5}>5 s</option><option value={10}>10 s</option></select></label>
          <label className="span2 rec-outdir">Save to <input value={outDir} onChange={e => setOutDir(e.target.value)} spellCheck={false} /><button className="btn small" onClick={() => native.pickFolder('Recording folder').then(p => { if (p) setOutDir(p); })}>Browse…</button></label>
        </div>
        <AudioPanel devices={audioDevs} value={{ ...audio, systemAudio: false }} onChange={v => setAudio(a => ({ ...a, microphone: v.microphone, micId: v.micId }))} recording={false} systemLabel="n/a for camera" />
        <p className="hint" style={{ padding: 0 }}>Native camera capture: {perms?.platform === 'macos' ? 'AVFoundation' : 'DirectShow'} → FFmpeg H.264 (1280×720 @ 30) + microphone WAV, written to disk and inserted on a “Camera” track.</p>
      </>)}
      {!busy && nativeRec && mode === 'mic' && (<>
        <AudioPanel devices={audioDevs} value={audio} onChange={setAudio} recording={false} systemLabel={sysLabel} />
        <div className="rec-opts grid">
          <label>Countdown <select value={opts.countdown} onChange={e => setOpts(o => ({ ...o, countdown: +e.target.value as any }))}><option value={0}>Off</option><option value={3}>3 s</option><option value={5}>5 s</option></select></label>
          <label className="span2 rec-outdir">Save to <input value={outDir} onChange={e => setOutDir(e.target.value)} spellCheck={false} /><button className="btn small" onClick={() => native.pickFolder('Recording folder').then(p => { if (p) setOutDir(p); })}>Browse…</button></label>
        </div>
        <p className="hint" style={{ padding: 0 }}>Voice-over is captured natively (CoreAudio / WASAPI via cpal) to a 32-bit float WAV — no browser microphone prompt.</p>
      </>)}
      {!busy && !nativeRec && mode === 'camera' && (<div className="rec-opts grid">
        {devices.cameras.length > 1 || !mobile ? <label className="span2">Camera <select value={camId} onChange={e => setCamId(e.target.value)}>{devices.cameras.length ? devices.cameras.map(d => <option key={d.id} value={d.id}>{d.label}</option>) : <option value="">Default camera</option>}</select></label>
          : <label>Camera <select value={facing} onChange={e => setFacing(e.target.value as any)}><option value="user">Front</option><option value="environment">Back</option></select></label>}
        <label className="span2">Microphone <select value={micId} onChange={e => setMicId(e.target.value)}>{devices.microphones.length ? devices.microphones.map(d => <option key={d.id} value={d.id}>{d.label}</option>) : <option value="">Default microphone</option>}</select></label>
        <label>Quality <select value={opts.quality} onChange={e => setOpts(o => ({ ...o, quality: e.target.value as any }))}><option value="medium">Medium</option><option value="high">High</option><option value="max">Max</option></select></label>
        <label>Countdown <select value={opts.countdown} onChange={e => setOpts(o => ({ ...o, countdown: +e.target.value as any }))}><option value={0}>Off</option><option value={3}>3 s</option><option value={5}>5 s</option><option value={10}>10 s</option></select></label>
      </div>)}
      {!busy && !nativeRec && mode === 'mic' && (<div className="rec-opts grid">
        <label className="span2">Microphone <select value={micId} onChange={e => setMicId(e.target.value)}>{devices.microphones.length ? devices.microphones.map(d => <option key={d.id} value={d.id}>{d.label}</option>) : <option value="">Default microphone</option>}</select></label>
        <label>Countdown <select value={opts.countdown} onChange={e => setOpts(o => ({ ...o, countdown: +e.target.value as any }))}><option value={0}>Off</option><option value={3}>3 s</option><option value={5}>5 s</option></select></label>
      </div>)}

      {warning && <p className="hint" style={{ color: 'var(--warn)', padding: 0 }}>⚠ {warning}</p>}
      {error && <p className="error" id="rec-error">{error}</p>}
      <footer className="modal-foot">
        {!busy && <span className="dim" style={{ alignSelf: 'center', marginRight: 'auto', fontSize: 11.5 }}>Inserted at playhead · {engineLabel}</span>}
        {framing && <span className="dim" style={{ alignSelf: 'center', marginRight: 'auto', fontSize: 11.5 }}>Frame: <b id="cf-summary">{isFullRegion(webFrame!.region, webFrame!.bounds) ? 'full source' : `${Math.round(webFrame!.region.width) & ~1}×${Math.round(webFrame!.region.height) & ~1} px`}</b>{webFrame!.lock ? ' · locked' : ''}</span>}
        {framing && <button className="btn" onClick={discard}>← Change source</button>}
        {!recording && countdown === null && phase !== 'stopping' && <button id="rec-start" className="btn primary" onClick={begin} disabled={phase === 'requesting' || (nativeRec && mode === 'screen' && !sel.source)}>{phase === 'requesting' ? 'Starting…' : framing ? '● Start recording' : mode === 'screen' && !nativeRec ? '▶ Choose source & set frame' : '● Start recording'}</button>}
        {countdown !== null && <button className="btn" onClick={() => { setCountdown(null); void recRef.current?.cancel(); setPhase('idle'); }}>Cancel countdown</button>}
        {recording && <>
          <button id="rec-pause" className="btn" onClick={pauseResume}>{phase === 'paused' ? '▶ Resume' : '❚❚ Pause'}{nativeRec ? <span className="dim"> F9</span> : null}</button>
          <button className="btn danger" onClick={discard}>Discard</button>
          <button id="rec-stop" className="btn primary" onClick={stop}>■ Stop & add to timeline{nativeRec ? <span className="dim" style={{ color: '#fff9' }}> F10</span> : null}</button>
        </>}
      </footer>
    </Modal>
  );
}
