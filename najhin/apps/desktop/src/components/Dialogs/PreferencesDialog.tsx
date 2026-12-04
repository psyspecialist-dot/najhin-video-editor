/**
 * Settings / Preferences (Camtasia: Edit → Preferences). Tabs:
 *  General · Project · Editing · Playback · Hardware · Recorder · Shortcuts · Advanced
 * All values live in the prefs store (state/prefs.ts) and apply immediately (theme, accent…).
 */
import { useEffect, useMemo, useState } from 'react';
import type { HwCapabilities, HwEncoder } from '@najhin/shared-types';
import { native } from '../../bridge/native';
import { usePrefs, setPrefs, resetPrefs, type Prefs, DEFAULT_PREFS } from '../../state/prefs';
import { COMMANDS, keyFor, prettyKey, comboFromEvent } from '../../state/shortcuts';
import { Modal } from './Modal';

type Tab = 'general' | 'project' | 'editing' | 'playback' | 'hardware' | 'recorder' | 'shortcuts' | 'advanced';
const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: 'general', label: 'General', icon: '🎨' }, { id: 'project', label: 'Project', icon: '📁' }, { id: 'editing', label: 'Editing', icon: '✂' }, { id: 'playback', label: 'Playback', icon: '▶' },
  { id: 'hardware', label: 'Hardware', icon: '⚡' }, { id: 'recorder', label: 'Recorder', icon: '⏺' }, { id: 'shortcuts', label: 'Shortcuts', icon: '⌨' }, { id: 'advanced', label: 'Advanced', icon: '🧰' },
];
const HW_LABEL: Record<HwEncoder, string> = { auto: 'Auto (best available)', software: 'Software (libx264 / x265)', nvenc: 'NVIDIA NVENC', qsv: 'Intel QuickSync', amf: 'AMD AMF', videotoolbox: 'Apple VideoToolbox' };

export function PreferencesDialog({ onClose, initialTab = 'general' }: { onClose: () => void; initialTab?: Tab }) {
  const p = usePrefs();
  const [tab, setTab] = useState<Tab>(initialTab);
  const set = <K extends keyof Prefs>(k: K, v: Prefs[K]) => setPrefs({ [k]: v } as Pick<Prefs, K>);
  return (
    <Modal title="Preferences" onClose={onClose} width={760} className="prefs-modal" footer={<>
      <button className="btn" onClick={() => { if (confirm('Reset all preferences to defaults?')) resetPrefs(); }}>Reset to defaults</button>
      <span className="spacer" />
      <button className="btn primary" onClick={onClose}>Done</button>
    </>}>
      <div className="prefs-layout">
        <nav className="prefs-nav">{TABS.map(t => <button key={t.id} className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)}><span>{t.icon}</span>{t.label}</button>)}</nav>
        <div className="prefs-body">
          {tab === 'general' && <General p={p} set={set} />}
          {tab === 'project' && <ProjectTab p={p} set={set} />}
          {tab === 'editing' && <Editing p={p} set={set} />}
          {tab === 'playback' && <Playback p={p} set={set} />}
          {tab === 'hardware' && <Hardware p={p} set={set} />}
          {tab === 'recorder' && <Recorder p={p} set={set} />}
          {tab === 'shortcuts' && <Shortcuts p={p} />}
          {tab === 'advanced' && <Advanced p={p} set={set} />}
        </div>
      </div>
    </Modal>
  );
}

type P = { p: Prefs; set: <K extends keyof Prefs>(k: K, v: Prefs[K]) => void };
const Row = ({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) => <label className="pref-row"><span className="pref-label">{label}{hint && <small>{hint}</small>}</span><span className="pref-ctl">{children}</span></label>;
const Check = ({ label, v, on, hint }: { label: string; v: boolean; on: (b: boolean) => void; hint?: string }) => <label className="pref-row check"><input type="checkbox" checked={v} onChange={e => on(e.target.checked)} /><span className="pref-label">{label}{hint && <small>{hint}</small>}</span></label>;

function General({ p, set }: P) {
  return (<>
    <h4>Appearance</h4>
    <Row label="Theme"><div className="seg">{(['dark', 'light', 'system'] as const).map(t => <button key={t} className={p.theme === t ? 'on' : ''} onClick={() => set('theme', t)}>{t === 'dark' ? '🌙 Dark' : t === 'light' ? '☀ Light' : '🖥 System'}</button>)}</div></Row>
    <Row label="Accent colour"><span className="swatches">{['#4f8cf0', '#2563eb', '#8b5cf6', '#ec4899', '#ef4444', '#f59e0b', '#22c55e', '#14b8a6'].map(c => <button key={c} className={`swatch ${p.accent === c ? 'on' : ''}`} style={{ background: c }} onClick={() => set('accent', c)} aria-label={c} />)}<input type="color" value={p.accent} onChange={e => set('accent', e.target.value)} /></span></Row>
    <Row label="Language"><select value={p.language} onChange={e => set('language', e.target.value as Prefs['language'])}><option value="en">English</option><option value="fr">Français</option><option value="ar">العربية</option></select></Row>
    <Check label="Show welcome screen on launch" v={p.showWelcome} on={v => set('showWelcome', v)} />
  </>);
}

function ProjectTab({ p, set }: P) {
  const Folder = ({ k, label }: { k: 'defaultProjectDir' | 'defaultExportDir' | 'defaultRecordingDir'; label: string }) => (
    <Row label={label}><span className="path-row"><input value={p[k]} onChange={e => set(k, e.target.value)} spellCheck={false} /><button className="btn small" onClick={async () => { const f = await native.pickFolder(label); if (f) set(k, f); }}>Browse…</button></span></Row>
  );
  return (<>
    <h4>Auto-save</h4>
    <Check label="Auto-save projects" v={p.autoSave} on={v => set('autoSave', v)} hint="Saves silently in the background when the project has unsaved changes." />
    <Row label="Interval"><select value={p.autoSaveIntervalSec} disabled={!p.autoSave} onChange={e => set('autoSaveIntervalSec', +e.target.value)}>{[30, 60, 120, 300, 600].map(s => <option key={s} value={s}>{s < 60 ? `${s} s` : `${s / 60} min`}</option>)}</select></Row>
    <Row label="Keep versions"><input type="number" min={1} max={20} value={p.autoSaveVersions} disabled={!p.autoSave} onChange={e => set('autoSaveVersions', +e.target.value || 1)} /></Row>
    <h4>Default folders</h4>
    <Folder k="defaultProjectDir" label="Projects" /><Folder k="defaultExportDir" label="Exports" /><Folder k="defaultRecordingDir" label="Recordings" />
    <h4>New project defaults</h4>
    <Row label="Canvas"><select value={`${p.defaultCanvas.width}x${p.defaultCanvas.height}`} onChange={e => { const [w, h] = e.target.value.split('x').map(Number); set('defaultCanvas', { width: w, height: h }); }}>
      {[[3840, 2160, '4K UHD'], [1920, 1080, '1080p'], [1280, 720, '720p'], [1080, 1920, 'Vertical 9:16'], [1080, 1080, 'Square']].map(([w, h, l]) => <option key={l as string} value={`${w}x${h}`}>{l} ({w}×{h})</option>)}</select></Row>
    <Row label="Frame rate"><select value={p.defaultFps} onChange={e => set('defaultFps', +e.target.value)}>{[23.976, 24, 25, 29.97, 30, 50, 59.94, 60].map(f => <option key={f} value={f}>{f} fps</option>)}</select></Row>
  </>);
}

function Editing({ p, set }: P) {
  return (<>
    <h4>Default durations</h4>
    <Row label="Annotations / callouts"><span className="unit"><input type="number" min={0.5} max={60} step={0.5} value={p.defaultAnnotationSec} onChange={e => set('defaultAnnotationSec', +e.target.value || 4)} /> s</span></Row>
    <Row label="Transitions"><span className="unit"><input type="number" min={0.1} max={10} step={0.1} value={p.defaultTransitionSec} onChange={e => set('defaultTransitionSec', +e.target.value || 1)} /> s</span></Row>
    <Row label="Still images"><span className="unit"><input type="number" min={0.5} max={60} step={0.5} value={p.defaultImageSec} onChange={e => set('defaultImageSec', +e.target.value || 5)} /> s</span></Row>
    <h4>Timeline</h4>
    <Check label="Snapping on by default" v={p.snapByDefault} on={v => set('snapByDefault', v)} />
    <Check label="Ripple edit on by default" v={p.rippleByDefault} on={v => set('rippleByDefault', v)} />
    <Check label="Show thumbnails on video clips" v={p.thumbnailsOnClips} on={v => set('thumbnailsOnClips', v)} />
    <Check label="Show waveforms on clips" v={p.waveformsOnClips} on={v => set('waveformsOnClips', v)} />
    <Check label="Confirm before deleting a track" v={p.confirmDeleteTrack} on={v => set('confirmDeleteTrack', v)} />
  </>);
}

function Playback({ p, set }: P) {
  return (<>
    <h4>Preview</h4>
    <Row label="Preview quality" hint="Lower = smoother scrubbing on 4K timelines"><div className="seg">{(['full', 'half', 'quarter'] as const).map(q => <button key={q} className={p.previewQuality === q ? 'on' : ''} onClick={() => set('previewQuality', q)}>{q === 'full' ? 'Full' : q === 'half' ? '½' : '¼'}</button>)}</div></Row>
    <Check label="Loop playback inside the range" v={p.loopPlayback} on={v => set('loopPlayback', v)} />
    <Check label="Pause playback when editing" v={p.pauseOnEdit} on={v => set('pauseOnEdit', v)} />
  </>);
}

function Hardware({ p, set }: P) {
  const [caps, setCaps] = useState<HwCapabilities | null>(null);
  useEffect(() => { native.getHwCapabilities().then(setCaps).catch(() => setCaps({ encoders: ['software'], decoders: [], ffmpegVersion: 'n/a' })); }, []);
  return (<>
    <h4>Acceleration</h4>
    <Check label="Hardware-accelerated decoding" v={p.hwDecode} on={v => set('hwDecode', v)} hint="NVDEC / QuickSync / VideoToolbox for H.264 & HEVC sources" />
    <Check label="GPU-accelerated preview" v={p.gpuPreview} on={v => set('gpuPreview', v)} />
    <Check label="Generate proxies for 4K+ media" v={p.proxy4k} on={v => set('proxy4k', v)} hint="Smooth scrubbing; export always uses the original" />
    <Row label="Preferred encoder"><select value={p.hwEncoder} onChange={e => set('hwEncoder', e.target.value as HwEncoder)}><option value="auto">{HW_LABEL.auto}</option>{(caps?.encoders ?? ['software']).map(e => <option key={e} value={e}>{HW_LABEL[e]}</option>)}</select></Row>
    <div className="caps">{caps ? <><div><b>FFmpeg:</b> {caps.ffmpegVersion}</div>{caps.gpuName && <div><b>GPU:</b> {caps.gpuName}</div>}<div><b>Encoders:</b> {caps.encoders.join(', ')}</div><div><b>HW decoders:</b> {caps.decoders.join(', ') || '—'}</div></> : 'Detecting hardware…'}</div>
  </>);
}

function Recorder({ p, set }: P) {
  return (<>
    <h4>Defaults for new recordings</h4>
    <Row label="Countdown"><div className="seg">{([0, 3, 5, 10] as const).map(c => <button key={c} className={p.recCountdown === c ? 'on' : ''} onClick={() => set('recCountdown', c)}>{c ? `${c} s` : 'Off'}</button>)}</div></Row>
    <Row label="Frame rate"><div className="seg">{([30, 60] as const).map(f => <button key={f} className={p.recFps === f ? 'on' : ''} onClick={() => set('recFps', f)}>{f} fps</button>)}</div></Row>
    <Check label="Record system audio" v={p.recSystemAudio} on={v => set('recSystemAudio', v)} />
    <Check label="Record microphone" v={p.recMic} on={v => set('recMic', v)} />
    <Check label="Capture the cursor" v={p.recCursor} on={v => set('recCursor', v)} />
    <Check label="Record cursor telemetry for Cursor Effects" v={p.recCursorTelemetry} on={v => set('recCursorTelemetry', v)} hint="Positions & clicks are saved alongside the video so you can add highlights / click rings later." />
    <Check label="Minimize Najhin when recording starts" v={p.recMinimizeOnStart} on={v => set('recMinimizeOnStart', v)} />
  </>);
}

function Shortcuts({ p }: { p: Prefs }) {
  const [filter, setFilter] = useState('');
  const [listening, setListening] = useState<string | null>(null);
  const groups = useMemo(() => { const g = new Map<string, typeof COMMANDS>(); for (const c of COMMANDS) { if (filter && !`${c.label} ${c.id}`.toLowerCase().includes(filter.toLowerCase())) continue; g.set(c.group, [...(g.get(c.group) ?? []), c]); } return [...g.entries()]; }, [filter]);
  useEffect(() => {
    if (!listening) return;
    const h = (e: KeyboardEvent) => {
      e.preventDefault(); e.stopPropagation();
      if (e.key === 'Escape') { setListening(null); return; }
      const combo = comboFromEvent(e); if (!combo) return;
      const clash = COMMANDS.find(c => c.id !== listening && keyFor(c.id) === combo);
      if (clash && !confirm(`"${prettyKey(combo)}" is already used by "${clash.label}". Reassign?`)) { setListening(null); return; }
      const next = { ...p.shortcuts, [listening]: combo }; if (clash) next[clash.id] = '';
      setPrefs({ shortcuts: next }); setListening(null);
    };
    window.addEventListener('keydown', h, true); return () => window.removeEventListener('keydown', h, true);
  }, [listening, p.shortcuts]);
  return (<>
    <div className="pane-toolbar"><input placeholder="Search commands…" value={filter} onChange={e => setFilter(e.target.value)} /><button className="btn small" onClick={() => setPrefs({ shortcuts: {} })}>Restore defaults</button></div>
    <div className="shortcut-list">
      {groups.map(([g, cmds]) => (<section key={g}><h4>{g}</h4>
        {cmds.map(c => { const k = keyFor(c.id); const custom = c.id in p.shortcuts; return (
          <div key={c.id} className={`shortcut-row ${listening === c.id ? 'listening' : ''}`}>
            <span className="sc-label">{c.icon && <i>{c.icon}</i>}{c.label}</span>
            <button className={`kbd ${custom ? 'custom' : ''}`} onClick={() => setListening(c.id)} title="Click, then press the new shortcut">{listening === c.id ? 'Press keys…' : k ? prettyKey(k) : '—'}</button>
            {custom && <button className="btn-icon" title="Reset" onClick={() => { const n = { ...p.shortcuts }; delete n[c.id]; setPrefs({ shortcuts: n }); }}>↺</button>}
          </div>); })}
      </section>))}
    </div>
  </>);
}

function Advanced({ p, set }: P) {
  const size = useMemo(() => { try { return Math.round(JSON.stringify(localStorage).length / 1024); } catch { return 0; } }, []);
  return (<>
    <h4>Storage</h4>
    <Row label="Local data"><span>{size} KB in browser storage</span></Row>
    <Row label="Media cache"><button className="btn small" onClick={async () => { await caches.delete('najhin-media'); alert('Media cache cleared. Re-import files that no longer load.'); }}>Clear cached media files</button></Row>
    <Row label="Recent projects"><button className="btn small" onClick={() => set('recentProjects', [])} disabled={!p.recentProjects.length}>Clear list ({p.recentProjects.length})</button></Row>
    <h4>Diagnostics</h4>
    <Row label="Export preferences"><button className="btn small" onClick={() => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(p, null, 2)], { type: 'application/json' })); a.download = 'najhin-prefs.json'; a.click(); }}>Download JSON</button></Row>
    <Row label="Defaults"><code className="dim">{Object.keys(DEFAULT_PREFS).length} settings</code></Row>
  </>);
}
