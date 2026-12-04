/**
 * Capture target: Full screen (per display) · Window · Custom region (drag on a scaled map of the display,
 * aspect presets 16:9 / 9:16 / 4:3 / 1:1 / 21:9, numeric fields). Pure UI — region math in recorder/region.ts.
 */
import { useState } from 'react';
import type { CaptureAspect, CaptureRegion, CaptureSource } from '@najhin/shared-types';
import { fitAspect, fmtRegion, isFullRegion, outputSize } from '../../recorder/region';
import { CaptureFrame, ratioOf, type FramePreset } from './CaptureFrame';

export type TargetMode = 'screen' | 'window' | 'region';

export interface SourceSelection { mode: TargetMode; source: CaptureSource | null; region?: CaptureRegion; aspect: CaptureAspect; framePreset?: FramePreset; lockRatio?: number | null }

export function SourcePicker({ sources, value, onChange, onRefresh, loading }: { sources: CaptureSource[]; value: SourceSelection; onChange: (v: SourceSelection) => void; onRefresh: () => void; loading?: boolean }) {
  const displays = sources.filter(s => s.kind === 'display');
  const windows = sources.filter(s => s.kind === 'window');
  const [filter, setFilter] = useState('');
  const setMode = (mode: TargetMode) => {
    const src = mode === 'window' ? (value.source?.kind === 'window' ? value.source : windows[0] ?? null) : (value.source?.kind === 'display' ? value.source : displays.find(d => d.isPrimary) ?? displays[0] ?? null);
    onChange({ mode, source: src, aspect: value.aspect, region: mode === 'region' && src ? (value.region ?? fitAspect(src, '16:9', 0.8)) : undefined, framePreset: value.framePreset ?? '16:9' });
  };
  const pickDisplay = (d: CaptureSource) => onChange({ ...value, source: d, region: value.mode === 'region' ? fitAspect(d, value.aspect, 0.8) : undefined });
  const out = value.source ? outputSize(value.source, value.mode === 'region' ? value.region : undefined) : null;

  return (
    <section className="rec-target" id="rec-target">
      <div className="seg wide" role="tablist" aria-label="Capture target">
        <button role="tab" className={value.mode === 'screen' ? 'on' : ''} onClick={() => setMode('screen')}>🖥 Full screen</button>
        <button role="tab" className={value.mode === 'window' ? 'on' : ''} onClick={() => setMode('window')} disabled={!windows.length && !loading} title={windows.length ? '' : 'No capturable windows found'}>🪟 Window</button>
        <button role="tab" className={value.mode === 'region' ? 'on' : ''} onClick={() => setMode('region')} disabled={!displays.length}>⬚ Custom region</button>
        <button className="btn-icon" onClick={onRefresh} title="Refresh sources" aria-label="Refresh sources" style={{ marginLeft: 'auto' }}>{loading ? '…' : '⟳'}</button>
      </div>

      {value.mode !== 'window' && (
        <div className="rec-displays" role="radiogroup" aria-label="Display">
          {displays.map((d, i) => (
            <button key={d.id} role="radio" aria-checked={value.source?.id === d.id} className={`rec-display ${value.source?.id === d.id ? 'on' : ''}`} onClick={() => pickDisplay(d)} title={`${d.name} · ${d.width}×${d.height} logical · ×${d.scaleFactor}`}>
              <span className="rec-display-thumb" style={{ aspectRatio: `${d.width}/${d.height}` }}>{i + 1}</span>
              <span className="rec-display-name">{d.isPrimary ? '★ ' : ''}{d.name}</span>
              <span className="dim">{Math.round(d.width * d.scaleFactor)}×{Math.round(d.height * d.scaleFactor)}{d.scaleFactor !== 1 ? ` (×${d.scaleFactor})` : ''}</span>
            </button>
          ))}
          {!displays.length && <p className="hint">{loading ? 'Looking for displays…' : 'No display detected — on macOS grant Screen Recording permission, then refresh.'}</p>}
        </div>
      )}

      {value.mode === 'window' && (
        <div className="rec-windows">
          <input className="rec-filter" placeholder="Filter windows…" value={filter} onChange={e => setFilter(e.target.value)} aria-label="Filter windows" />
          <ul role="listbox" aria-label="Application window">
            {windows.filter(w => !filter || w.name.toLowerCase().includes(filter.toLowerCase())).map(w => (
              <li key={w.id} role="option" aria-selected={value.source?.id === w.id} className={value.source?.id === w.id ? 'on' : ''} onClick={() => onChange({ ...value, source: w, region: undefined })}>
                <span className="rec-win-name">{w.name}</span><span className="dim">{w.width}×{w.height}</span>
              </li>
            ))}
            {!windows.length && <li className="dim">{loading ? 'Enumerating windows…' : 'No windows with a title are open.'}</li>}
          </ul>
        </div>
      )}

      {value.mode === 'region' && value.source && (
        <div className="rec-region" id="rec-region">
          <div className="rec-region-map cf-host" style={{ aspectRatio: `${value.source.width}/${value.source.height}` }}>
            <CaptureFrame bounds={{ width: value.source.width, height: value.source.height }} region={value.region ?? fitAspect(value.source, '16:9', 0.8)}
              onChange={region => onChange({ ...value, region })}
              lockRatio={value.lockRatio === undefined ? ratioOf(value.framePreset ?? '16:9') : value.lockRatio} onLockChange={lockRatio => onChange({ ...value, lockRatio })}
              preset={value.framePreset ?? '16:9'} onPreset={framePreset => onChange({ ...value, framePreset, aspect: framePreset === 'free' || framePreset === 'full' ? 'free' : framePreset })}
              outputScale={value.source.scaleFactor || 1} showToolbar={false} />
          </div>
          <CaptureFrameToolbarBridge value={value} onChange={onChange} />
          <p className="hint" style={{ padding: 0 }}>Drag inside to move · 8 handles to resize · drag on empty space to draw a new frame · arrows nudge (Shift = 10 px). The badge shows the physical output size.</p>
        </div>
      )}

      {out && <p className="rec-outsize dim" id="rec-outsize">Output: <b>{out.width}×{out.height}</b>{value.mode === 'region' && value.region && !isFullRegion(value.region, value.source!) ? ` · region ${fmtRegion(value.region)}` : ''}{value.source?.kind === 'window' ? ' · follows the window while it is resized' : ''}</p>}
    </section>
  );
}

/** Toolbar rendered below the map (presets · W/H · lock) — shares state through SourceSelection. */
function CaptureFrameToolbarBridge({ value, onChange }: { value: SourceSelection; onChange: (v: SourceSelection) => void }) {
  const src = value.source!; const region = value.region ?? fitAspect(src, '16:9', 0.8);
  return (
    <CaptureFrame bounds={{ width: src.width, height: src.height }} region={region} onChange={region => onChange({ ...value, region })}
      lockRatio={value.lockRatio === undefined ? ratioOf(value.framePreset ?? '16:9') : value.lockRatio} onLockChange={lockRatio => onChange({ ...value, lockRatio })}
      preset={value.framePreset ?? '16:9'} onPreset={framePreset => onChange({ ...value, framePreset, aspect: framePreset === 'free' || framePreset === 'full' ? 'free' : framePreset })}
      outputScale={src.scaleFactor || 1} className="cf-toolbar-only" />
  );
}
