/**
 * Export ("Produce and share") dialog.
 *
 * Phase 1 — settings: preset · container/codec · resolution · frame rate · quality (CRF) or target bitrate · audio ·
 *           hardware encoder · range (whole / In-Out) · burn captions · fast-start · **destination path + Browse…**
 *           (Browse opens the OS "Save File As" sheet via tauri-plugin-dialog; in the browser the File System Access API or a prompt).
 *           Live estimate of output size & duration.
 * Phase 2 — rendering: progress bar 0–100 %, fps, speed, ETA, elapsed, live ffmpeg log, **Cancel export**.
 * Phase 3 — done / failed / cancelled with "Reveal in folder" / share.
 */
import { useEffect, useMemo, useState } from 'react';
import type { ExportPreset, HwCapabilities, HwEncoder, FrameRate } from '@najhin/shared-types';
import { TICKS_PER_SECOND } from '@najhin/shared-types';
import { FPS_PRESETS, formatTimecode, exportSpan, type ExportScope } from '@najhin/timeline-engine';
import { native } from '../bridge/native';
import { isNativeDesktop, isNativeMobile } from '../runtime';
import { useStore, useSettings, useTransient } from '../hooks/useTimeline';
import { useExport, PRESETS } from '../hooks/useExport';
import { getPrefs } from '../state/prefs';
import { Modal } from './Dialogs/Modal';

const HW_LABEL: Record<HwEncoder, string> = { auto: 'Auto (best available)', software: 'Software (libx264 / x265)', nvenc: 'NVIDIA NVENC', qsv: 'Intel QuickSync', amf: 'AMD AMF', videotoolbox: 'Apple VideoToolbox' };
const sanitize = (s: string) => s.replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, '_');
const RES: { id: string; label: string; w?: number; h?: number }[] = [
  { id: 'source', label: 'Project size' }, { id: '2160', label: '3840×2160 (4K UHD)', w: 3840, h: 2160 }, { id: '1440', label: '2560×1440 (QHD)', w: 2560, h: 1440 },
  { id: '1080', label: '1920×1080 (Full HD)', w: 1920, h: 1080 }, { id: '720', label: '1280×720 (HD)', w: 1280, h: 720 }, { id: '480', label: '854×480 (SD)', w: 854, h: 480 }, { id: 'custom', label: 'Custom…' },
];
const QUALITY = [{ crf: 28, label: 'Smaller file' }, { crf: 23, label: 'Good' }, { crf: 18, label: 'High (recommended)' }, { crf: 14, label: 'Very high' }, { crf: 10, label: 'Near-lossless' }];

export function ExportDialog({ onClose }: { onClose: () => void }) {
  const store = useStore(); const settings = useSettings(); const range = useTransient(t => t.range); const selIds = useTransient(t => t.selection.clipIds);
  const { state, start, cancel, reset } = useExport();
  const [caps, setCaps] = useState<HwCapabilities | null>(null);
  const [presetName, setPresetName] = useState(Object.keys(PRESETS)[0]);
  const [hw, setHw] = useState<HwEncoder>(getPrefs().hwEncoder);
  const [resId, setResId] = useState('source'); const [cw, setCw] = useState(settings.width); const [ch, setCh] = useState(settings.height);
  const [fps, setFps] = useState<FrameRate | 'project'>('project');
  const [rateMode, setRateMode] = useState<'crf' | 'bitrate'>('crf'); const [crf, setCrf] = useState(18); const [kbps, setKbps] = useState(8000); const [twoPass, setTwoPass] = useState(false);
  const [audioKbps, setAudioKbps] = useState(192); const [noAudio, setNoAudio] = useState(false);
  const [scope, setScope] = useState<ExportScope>(range ? 'range' : selIds.size > 0 && selIds.size < Object.keys(store.getDocument().clips).length ? 'selection' : 'timeline'); const [trimGaps, setTrimGaps] = useState(true);
  const [burnCaptions, setBurnCaptions] = useState(true); const [fastStart, setFastStart] = useState(true);
  const [encodeSpeed, setEncodeSpeed] = useState<'fast' | 'balanced' | 'quality'>(native.isWeb ? 'balanced' : 'fast');
  const [rt, setRt] = useState<Awaited<ReturnType<typeof native.runtimeInfo>> | null>(null);
  const [outDir, setOutDir] = useState(getPrefs().defaultExportDir);
  const [outPath, setOutPath] = useState(''); const [pathTouched, setPathTouched] = useState(false);
  const [showLog, setShowLog] = useState(false); const [confirmCancel, setConfirmCancel] = useState(false); const [advanced, setAdvanced] = useState(false);

  const preset = PRESETS[presetName]; const ext = preset.container;
  const captionsCount = store.getDocument().captions?.length ?? 0;
  const effFps = fps === 'project' ? settings.fps : fps;
  const [w, h] = resId === 'source' ? [settings.width, settings.height] : resId === 'custom' ? [cw, ch] : [RES.find(r => r.id === resId)!.w!, RES.find(r => r.id === resId)!.h!];
  // Exact render bounds — the SAME span object is handed to the exporter as `rangeTicks`, so the duration shown here
  // is the duration that gets encoded (a 2-min trim out of a 1-h source → 2 min, never the source length).
  const span = useMemo(() => exportSpan(store.getDocument(), { scope, range, selection: selIds, trimGaps, fps: effFps }), [store, scope, range, selIds, trimGaps, effFps, settings]); // eslint-disable-line react-hooks/exhaustive-deps
  const durTicks = span.totalTicks; const durSec = durTicks / TICKS_PER_SECOND;
  const useRange = scope === 'range' && !!range;

  useEffect(() => {
    native.getHwCapabilities().then(setCaps).catch(() => setCaps({ encoders: ['software'], decoders: [], ffmpegVersion: 'unknown' }));
    native.runtimeInfo().then(setRt).catch(() => setRt(null));
    native.defaultExportDir().then(d => { if (!getPrefs().defaultExportDir || getPrefs().defaultExportDir.startsWith('~')) setOutDir(d); }).catch(() => {});
  }, []);
  // preset switch resets the rate control to the preset's defaults
  useEffect(() => { const rc = preset.rateControl; setRateMode(rc.mode); if (rc.mode === 'crf') setCrf(rc.crf); else { setKbps(rc.kbps); setTwoPass(!!rc.twoPass); } setAudioKbps(preset.audioKbps || 192); setNoAudio(preset.audioCodec === 'none'); }, [presetName]); // eslint-disable-line react-hooks/exhaustive-deps
  // Default file name follows the project + preset until the user edits the path manually
  useEffect(() => {
    if (pathTouched) { setOutPath(p => p.replace(/\.[a-z0-9]+$/i, `.${ext}`)); return; }
    const sep = outDir.includes('\\') ? '\\' : '/';
    setOutPath(`${outDir.replace(/[\\/]$/, '')}${sep}${sanitize(settings.name)}${useRange && range ? '_range' : ''}.${ext}`);
  }, [outDir, ext, settings.name, pathTouched, useRange, range]);

  const browse = async () => {
    const current = outPath.split(/[\\/]/).pop() || `${sanitize(settings.name)}.${ext}`;
    const picked = await native.pickSavePath({ defaultName: current, extension: ext, title: 'Export video as…' });
    if (picked) { setOutPath(picked); setPathTouched(true); }
  };
  const browseFolder = async () => { const f = await native.pickFolder('Export folder'); if (f) { setOutDir(f); setPathTouched(false); } };

  const pathError = useMemo(() => {
    if (!outPath.trim()) return 'Choose a destination file.';
    if (!/\.[a-z0-9]{2,5}$/i.test(outPath)) return 'File name needs an extension.';
    if (!outPath.toLowerCase().endsWith(`.${ext}`)) return `Extension must be .${ext} for this preset.`;
    if (/[*?"<>|]/.test(outPath.split(/[\\/]/).pop() ?? '')) return 'File name contains invalid characters.';
    return null;
  }, [outPath, ext]);

  // rough size estimate (CRF → typical bitrate curve scaled by pixels & fps)
  const estKbps = rateMode === 'bitrate' ? kbps : Math.round(Math.max(800, (38 - crf) * 420) * ((w * h) / (1920 * 1080)) * Math.sqrt((effFps.num / effFps.den) / 30));
  const estMB = ((estKbps + (noAudio ? 0 : audioKbps)) * durSec) / 8 / 1024;

  const run = () => {
    if (pathError) return;
    const full: ExportPreset = {
      ...preset, hw, width: w - (w % 2), height: h - (h % 2), fps: effFps,
      rateControl: rateMode === 'crf' ? { mode: 'crf', crf } : { mode: 'bitrate', kbps, twoPass },
      audioCodec: noAudio ? 'none' : preset.audioCodec, audioKbps: noAudio ? 0 : audioKbps,
      // ALWAYS explicit: both runtimes render exactly [start,end) — never "the whole source" or an unbounded project end.
      rangeTicks: { start: span.start, end: span.end }, burnCaptions: burnCaptions && captionsCount > 0, fastStart: fastStart && ext === 'mp4', encodeSpeed,
    };
    start(store.getDocument(), full, outPath);
  };

  const running = state.status === 'running';
  const settingsPhase = state.status === 'idle';
  const title = settingsPhase ? 'Produce and share' : running ? 'Rendering…' : state.status === 'done' ? 'Export complete' : state.status === 'cancelled' ? 'Export cancelled' : 'Export failed';

  return (
    <Modal title={title} onClose={onClose} locked={running} width={640} className="export-modal">
      {settingsPhase && (<>
        <div className="grid2 wide">
          <label className="field col"><span>Preset</span>
            <select value={presetName} onChange={e => setPresetName(e.target.value)}>{Object.keys(PRESETS).map(k => <option key={k}>{k}</option>)}</select></label>
          <label className="field col"><span>Resolution</span>
            <select value={resId} onChange={e => setResId(e.target.value)}>{RES.map(r => <option key={r.id} value={r.id}>{r.id === 'source' ? `Project (${settings.width}×${settings.height})` : r.label}</option>)}</select></label>
        </div>
        {resId === 'custom' && <div className="grid2 wide"><label className="field col"><span>Width</span><input type="number" min={16} step={2} value={cw} onChange={e => setCw(+e.target.value)} /></label><label className="field col"><span>Height</span><input type="number" min={16} step={2} value={ch} onChange={e => setCh(+e.target.value)} /></label></div>}
        <div className="grid2 wide">
          <label className="field col"><span>Frame rate</span>
            <select value={fps === 'project' ? 'project' : FPS_PRESETS.find(p => p.fps.num === fps.num && p.fps.den === fps.den)?.label} onChange={e => setFps(e.target.value === 'project' ? 'project' : FPS_PRESETS.find(p => p.label === e.target.value)!.fps)}>
              <option value="project">Project ({(settings.fps.num / settings.fps.den).toFixed(2)} fps)</option>{FPS_PRESETS.map(p => <option key={p.label} value={p.label}>{p.label} fps</option>)}</select></label>
          <label className="field col"><span>Hardware encoder</span>
            <select value={hw} onChange={e => setHw(e.target.value as HwEncoder)}><option value="auto">{HW_LABEL.auto}</option>{(caps?.encoders ?? ['software']).map(e => <option key={e} value={e}>{HW_LABEL[e]}</option>)}</select></label>
        </div>
        <fieldset className="rate-box">
          <legend><span className="seg"><button className={rateMode === 'crf' ? 'on' : ''} onClick={() => setRateMode('crf')}>Quality</button><button className={rateMode === 'bitrate' ? 'on' : ''} onClick={() => setRateMode('bitrate')}>Target bitrate</button></span></legend>
          {rateMode === 'crf' ? (<>
            <div className="seg wide">{QUALITY.map(q => <button key={q.crf} className={crf === q.crf ? 'on' : ''} onClick={() => setCrf(q.crf)}>{q.label}</button>)}</div>
            <label className="field slider"><span>CRF<b>{crf} {crf <= 14 ? '(very high)' : crf <= 20 ? '(high)' : crf <= 26 ? '(good)' : '(small)'}</b></span><input type="range" min={0} max={40} value={crf} onChange={e => setCrf(+e.target.value)} /></label>
          </>) : (<>
            <label className="field slider"><span>Video bitrate<b>{kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mbps` : `${kbps} kbps`}</b></span><input type="range" min={500} max={80000} step={250} value={kbps} onChange={e => setKbps(+e.target.value)} /></label>
            <div className="seg wide">{[2500, 5000, 8000, 16000, 35000].map(k => <button key={k} className={kbps === k ? 'on' : ''} onClick={() => setKbps(k)}>{k / 1000} Mbps</button>)}</div>
            <label className="field check"><input type="checkbox" checked={twoPass} onChange={e => setTwoPass(e.target.checked)} /><span>Two-pass (better quality at the same size, ~2× slower, desktop only)</span></label>
          </>)}
        </fieldset>
        <label className="field"><span>Encoding speed</span><div className="seg">{(['fast', 'balanced', 'quality'] as const).map(v => <button key={v} className={encodeSpeed === v ? 'on' : ''} onClick={() => setEncodeSpeed(v)} title={v === 'fast' ? 'ultrafast / NVENC p2 — screen recordings, drafts' : v === 'quality' ? 'medium / NVENC p6 — final masters' : 'veryfast / p4 — default'}>{v === 'fast' ? '⚡ Fast' : v === 'balanced' ? 'Balanced' : '💎 Quality'}</button>)}</div></label>
        <button className="link" onClick={() => setAdvanced(v => !v)}>{advanced ? '▾' : '▸'} Audio, range & options</button>
        {advanced && (<div className="adv-box">
          <div className="grid2 wide">
            <label className="field col"><span>Audio</span><select value={noAudio ? 'none' : audioKbps} onChange={e => { if (e.target.value === 'none') setNoAudio(true); else { setNoAudio(false); setAudioKbps(+e.target.value); } }}>
              <option value={96}>96 kbps</option><option value={128}>128 kbps</option><option value={192}>192 kbps (recommended)</option><option value={256}>256 kbps</option><option value={320}>320 kbps</option><option value="none">No audio</option></select></label>
            <label className="field col"><span>Range</span><select id="export-scope" value={scope} onChange={e => setScope(e.target.value as ExportScope)}>
              <option value="timeline">Whole timeline ({formatTimecode(store.durationTicks(), settings.fps)})</option>
              {range && <option value="range">In → Out ({formatTimecode(range.start, settings.fps)} → {formatTimecode(range.end, settings.fps)})</option>}
              {selIds.size > 0 && <option value="selection">Selected clip{selIds.size > 1 ? 's' : ''} ({selIds.size})</option>}</select></label>
          </div>
          <label className="field check"><input type="checkbox" checked={trimGaps} onChange={e => setTrimGaps(e.target.checked)} /><span>Trim empty space before the first and after the last clip (recommended)</span></label>
          <label className="field check"><input type="checkbox" checked={burnCaptions} disabled={!captionsCount} onChange={e => setBurnCaptions(e.target.checked)} /><span>Burn captions into the video ({captionsCount} cue{captionsCount === 1 ? '' : 's'})</span></label>
          {ext === 'mp4' && <label className="field check"><input type="checkbox" checked={fastStart} onChange={e => setFastStart(e.target.checked)} /><span>Web-optimized (fast start — moov atom first)</span></label>}
        </div>)}

        <label className="field col path-field"><span>Save to</span>
          <div className="path-row">
            <input id="export-path" type="text" value={outPath} spellCheck={false} placeholder={`~/Videos/${sanitize(settings.name)}.${ext}`} onChange={e => { setOutPath(e.target.value); setPathTouched(true); }} onKeyDown={e => e.stopPropagation()} />
            <button className="btn" onClick={browseFolder} title="Choose a folder">📁</button>
            <button id="export-browse" className="btn" onClick={browse} title="Choose destination (native Save As dialog)">Browse…</button>
          </div>
          {pathError ? <em className="path-err">{pathError}</em> : <em className="path-ok">{outPath.split(/[\\/]/).slice(0, -1).join('/') || '.'} · <b>{outPath.split(/[\\/]/).pop()}</b></em>}
        </label>

        {span.warnings.length > 0 && <div id="export-warnings" className="caps warn-box">{span.warnings.map((w, i) => <div key={i} className="warn">⚠ {w}</div>)}
          {span.strayClips.length > 0 && <button className="link" onClick={() => { store.removeClips(span.strayClips.map(c => c.id)); }}>Delete the stray clip{span.strayClips.length > 1 ? 's' : ''}</button>}</div>}
        <div className="export-summary" id="export-summary">
          <span><b>{w - (w % 2)}×{h - (h % 2)}</b> · {(effFps.num / effFps.den).toFixed(2)} fps · {preset.videoCodec.toUpperCase()}{noAudio ? '' : ` + ${preset.audioCodec.toUpperCase()}`}</span>
          <span>Duration <b data-ticks={durTicks}>{formatTimecode(durTicks, settings.fps)}</b> · {span.totalFrames.toLocaleString()} frames{span.scope !== 'timeline' ? ` · ${span.scope === 'range' ? 'In→Out' : 'selection'}` : ''}{span.start > 0 ? ` · from ${formatTimecode(span.start, settings.fps)}` : ''}</span>
          <span>Estimated size <b>≈ {estMB < 1 ? `${Math.round(estMB * 1024)} KB` : estMB > 1024 ? `${(estMB / 1024).toFixed(2)} GB` : `${estMB.toFixed(0)} MB`}</b></span>
        </div>
        <div className="caps">
          {caps ? <><div><b>Engine:</b> {caps.ffmpegVersion}</div>{caps.gpuName && <div><b>GPU:</b> {caps.gpuName}</div>}<div><b>Usable encoders:</b> {caps.encoders.join(', ')}</div></> : 'Detecting hardware…'}
          <div><b>Runtime:</b> {native.runtimeLabel}{rt ? ` · ${rt.platform}${rt.arch ? `/${rt.arch}` : ''}${rt.native ? ' · standalone app' : ''}${rt.ffmpegSidecar ? ' · FFmpeg sidecar (hardware encode, no browser limits)' : rt.native ? ' · in-app WebCodecs engine' : ''}` : ''}</div>
          {isNativeDesktop && <div className="ok">Native pipeline: FFmpeg sidecar reads your files from disk, encodes with {caps?.encoders.filter(e => e !== 'software').join(' / ') || 'the CPU'} and writes straight to the chosen path.</div>}
          {isNativeMobile && <div className="ok">Native mobile pipeline: files are read from the device, encoded by the system hardware encoder (MediaCodec / VideoToolbox) and saved to the chosen folder — no browser limits.</div>}
          {rt && !rt.native && <div className="hint">Running in a browser tab. The native app (Windows / macOS / Android) exports through FFmpeg with your GPU encoder and is not subject to browser memory and codec limits — <a href="/#download" target="_blank" rel="noreferrer">get it from the Download Center</a>.</div>}
          {native.isWeb && caps?.engine === 'mediarecorder' && <div className="warn">This browser has no WebCodecs — export falls back to MediaRecorder at real time (≈ {Math.ceil(durSec)} s). Chrome/Edge/Safari 16.4+ encode several times faster.</div>}
        </div>
        <footer className="modal-foot">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button id="export-start" className="btn primary" onClick={run} disabled={durTicks === 0 || !!pathError}>🚀 Start export</button>
        </footer>
      </>)}

      {!settingsPhase && (<>
        <div className="export-dest"><span className="dim">Output</span><code title={state.outputPath ?? outPath}>{state.outputPath ?? outPath}</code></div>
        <div className={`progress ${state.status === 'failed' ? 'fail' : state.status === 'cancelled' ? 'cancel' : state.status === 'done' ? 'ok' : ''}`}><div className="bar" style={{ width: `${state.percent}%` }} /></div>
        <div className="progress-meta">
          <strong className="pct">{state.percent.toFixed(1)}%</strong>
          <span>{state.frame.toLocaleString()} / {state.totalFrames.toLocaleString()} frames</span>
          <span>{state.fps.toFixed(0)} fps</span>
          <span>{state.speed.toFixed(2)}× realtime</span>
          <span>{state.encoder ? `encoder: ${state.encoder}` : ''}</span>
        </div>
        <div className="progress-meta">
          <span>Elapsed <b>{fmtDuration(state.elapsedSeconds)}</b></span>
          {running && <span>Remaining <b>{state.etaSeconds === undefined ? 'estimating…' : fmtDuration(state.etaSeconds)}</b></span>}
          {state.status === 'done' && <span className="ok">✔ Finished in {fmtDuration(state.elapsedSeconds)}</span>}
        </div>
        {state.status === 'failed' && <pre className="error">{state.error}</pre>}
        {state.status === 'cancelled' && <p className="hint">Export cancelled — the partial file was removed.</p>}
        <button className="link" onClick={() => setShowLog(v => !v)}>{showLog ? 'Hide' : 'Show'} encoder log ({state.log.length})</button>
        {showLog && <pre className="log">{state.log.join('\n') || '…'}</pre>}
        <footer className="modal-foot">
          {running ? (
            confirmCancel ? (<>
              <span className="dim" style={{ alignSelf: 'center' }}>Stop rendering and delete the partial file?</span>
              <button className="btn" onClick={() => setConfirmCancel(false)}>Keep rendering</button>
              <button id="export-cancel-confirm" className="btn danger" onClick={() => { cancel(); setConfirmCancel(false); }}>Yes, cancel export</button>
            </>) : <button id="export-cancel" className="btn danger" onClick={() => setConfirmCancel(true)}>■ Cancel export</button>
          ) : (<>
            {state.status === 'done' && state.outputPath && <button className="btn" onClick={() => native.revealInFolder(state.outputPath!)}>{native.isWeb ? '⬇ Save again' : '📂 Reveal in folder'}</button>}
            {state.status === 'done' && typeof navigator.share === 'function' && native.isWeb && <button className="btn" onClick={() => import('../bridge/native').then(m => m.lastExport && import('@najhin/web-media/export').then(x => x.shareBlob(m.lastExport!.blob, m.lastExport!.name)))}>📤 Share</button>}
            {state.status !== 'done' && <button className="btn" onClick={reset}>← Back to settings</button>}
            {state.status === 'done' && <button className="btn" onClick={reset}>Export another</button>}
            <button className="btn primary" onClick={onClose}>Close</button>
          </>)}
        </footer>
      </>)}
    </Modal>
  );
}

function fmtDuration(s: number | undefined) {
  if (s === undefined || !Number.isFinite(s)) return '—';
  s = Math.max(0, Math.round(s));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}h ${String(m).padStart(2, '0')}m ${String(sec).padStart(2, '0')}s` : m ? `${m}m ${String(sec).padStart(2, '0')}s` : `${sec}s`;
}
