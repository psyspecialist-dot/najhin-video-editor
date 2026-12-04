/**
 * Project Settings (Camtasia: File → Project Settings): name, canvas dimensions / aspect presets,
 * frame rate, background colour, audio sample rate. Changing FPS re-snaps every clip to the new grid.
 */
import { useState } from 'react';
import type { FrameRate } from '@najhin/shared-types';
import { CANVAS_PRESETS, FPS_PRESETS, aspectLabel } from '@najhin/timeline-engine';
import { useStore, useSettings } from '../../hooks/useTimeline';
import { Modal } from './Modal';

export function ProjectSettingsDialog({ onClose }: { onClose: () => void }) {
  const store = useStore(); const settings = useSettings();
  const [name, setName] = useState(settings.name);
  const [w, setW] = useState(settings.width); const [h, setH] = useState(settings.height);
  const [fps, setFps] = useState<FrameRate>(settings.fps);
  const [bg, setBg] = useState(settings.backgroundColor);
  const [sr, setSr] = useState<48000 | 44100>(settings.audioSampleRate);
  const [desc, setDesc] = useState(settings.description ?? '');
  const [lockAspect, setLockAspect] = useState(true);
  const aspect = aspectLabel(w, h);
  const presetKey = CANVAS_PRESETS.find(p => p.width === w && p.height === h) ? `${w}x${h}` : 'custom';
  const fpsKey = FPS_PRESETS.find(p => p.fps.num === fps.num && p.fps.den === fps.den)?.label ?? 'custom';
  const fpsChanged = fps.num !== settings.fps.num || fps.den !== settings.fps.den;
  const clipCount = Object.keys(store.getDocument().clips).length;

  const setWidth = (v: number) => { v = clamp(v); if (lockAspect && w) setH(clamp(Math.round((v * h) / w / 2) * 2)); setW(v); };
  const setHeight = (v: number) => { v = clamp(v); if (lockAspect && h) setW(clamp(Math.round((v * w) / h / 2) * 2)); setH(v); };

  const apply = () => {
    store.updateSettings({ name: name.trim() || settings.name, width: w, height: h, fps, backgroundColor: bg, audioSampleRate: sr, aspect, description: desc || undefined });
    onClose();
  };

  return (
    <Modal title="Project settings" onClose={onClose} width={620} footer={<>
      <button className="btn" onClick={onClose}>Cancel</button>
      <button id="project-settings-apply" className="btn primary" onClick={apply}>Apply</button>
    </>}>
      <label className="field col"><span>Project name</span><input value={name} onChange={e => setName(e.target.value)} autoFocus /></label>
      <section className="insp-section">
        <h4>Canvas</h4>
        <label className="field col"><span>Preset</span>
          <select value={presetKey} onChange={e => { const p = CANVAS_PRESETS.find(x => `${x.width}x${x.height}` === e.target.value); if (p) { setW(p.width); setH(p.height); } }}>
            {CANVAS_PRESETS.map(p => <option key={p.label} value={`${p.width}x${p.height}`}>{p.label}</option>)}
            <option value="custom">Custom…</option>
          </select></label>
        <div className="grid3">
          <label className="field col"><span>Width</span><input type="number" min={16} max={7680} step={2} value={w} onChange={e => setWidth(+e.target.value)} /></label>
          <label className="field col"><span>Height</span><input type="number" min={16} max={4320} step={2} value={h} onChange={e => setHeight(+e.target.value)} /></label>
          <label className="field col"><span>Aspect</span><div className="aspect-badge"><AspectIcon w={w} h={h} />{aspect}</div></label>
        </div>
        <label className="field check"><input type="checkbox" checked={lockAspect} onChange={e => setLockAspect(e.target.checked)} /><span>Lock aspect ratio</span></label>
        <div className="seg wide aspect-seg">
          {[['16:9', 1920, 1080], ['9:16', 1080, 1920], ['1:1', 1080, 1080], ['4:3', 1440, 1080], ['21:9', 2560, 1080], ['4:5', 1080, 1350]].map(([l, pw, ph]) => (
            <button key={l as string} className={aspect === l ? 'on' : ''} onClick={() => { setW(pw as number); setH(ph as number); }}>{l}</button>
          ))}
        </div>
      </section>
      <section className="insp-section">
        <h4>Timing & audio</h4>
        <div className="grid2">
          <label className="field col"><span>Frame rate</span>
            <select value={fpsKey} onChange={e => { const p = FPS_PRESETS.find(x => x.label === e.target.value); if (p) setFps(p.fps); }}>
              {FPS_PRESETS.map(p => <option key={p.label} value={p.label}>{p.label} fps{p.fps.den === 1001 ? ' (NTSC)' : ''}</option>)}
              {fpsKey === 'custom' && <option value="custom">{(fps.num / fps.den).toFixed(3)} (custom)</option>}
            </select></label>
          <label className="field col"><span>Audio sample rate</span>
            <select value={sr} onChange={e => setSr(+e.target.value as 48000 | 44100)}><option value={48000}>48 000 Hz (video standard)</option><option value={44100}>44 100 Hz (CD / music)</option></select></label>
        </div>
        {fpsChanged && clipCount > 0 && <p className="hint warn">Changing the frame rate re-snaps {clipCount} clip(s) and the playhead to the new frame grid. Export presets inherit this rate unless overridden.</p>}
        <label className="field"><span>Background colour</span><span className="field-input"><input type="color" value={bg.slice(0, 7)} onChange={e => setBg(e.target.value)} /><code>{bg}</code>
          <button className="btn small" onClick={() => setBg('#000000')}>Black</button><button className="btn small" onClick={() => setBg('#ffffff')}>White</button><button className="btn small" onClick={() => setBg('#00ff00')}>Green</button></span></label>
      </section>
      <label className="field col"><span>Description / notes</span><textarea rows={2} value={desc} onChange={e => setDesc(e.target.value)} placeholder="Optional" /></label>
    </Modal>
  );
}

const clamp = (v: number) => Math.max(16, Math.min(7680, Math.round(v) || 16));
function AspectIcon({ w, h }: { w: number; h: number }) { const r = w / h; const bw = r >= 1 ? 28 : 28 * r, bh = r >= 1 ? 28 / r : 28; return <span className="aspect-ico"><i style={{ width: bw, height: bh }} /></span>; }
