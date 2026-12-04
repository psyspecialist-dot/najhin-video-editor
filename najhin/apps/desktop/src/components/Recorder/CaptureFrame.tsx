/**
 * CaptureFrame — the pre-recording visual frame.
 *
 * Renders over ANY surface that shows the capture source (the live <video> preview in the browser runtime,
 * the scaled display map in the native runtime):
 *   • bright dashed frame + dimmed outside area (what is NOT recorded)
 *   • 8 handles (4 corners + 4 edge midpoints), move by dragging the inside, draw a new frame on empty space
 *   • live dimension badge attached to the frame (e.g. "1280 × 720 px"), updated on every pointer move
 *   • toolbar: Full · 16:9 · 9:16 · 1:1 · Free presets, W / H fields, aspect-lock toggle
 *
 * Coordinates: `bounds` = source size (px); `region` in source px; the component maps to the on-screen box
 * via a ResizeObserver so it is DPR/zoom-independent. Pure math in recorder/region.ts (unit-tested).
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CaptureRegion } from '@najhin/shared-types';
import { HANDLES, applyHandle, clampRegion, presetFrame, setDimension, type FrameHandle } from '../../recorder/region';

export type FramePreset = 'full' | '16:9' | '9:16' | '1:1' | 'free';
export interface CaptureFrameProps {
  bounds: { width: number; height: number };
  region: CaptureRegion;
  onChange: (r: CaptureRegion) => void;
  /** aspect lock state (null = free) */
  lockRatio: number | null;
  onLockChange: (ratio: number | null) => void;
  /** which preset is highlighted */
  preset: FramePreset;
  onPreset: (p: FramePreset) => void;
  /** px → display label scale, e.g. 2 on Retina so the badge shows the physical output size */
  outputScale?: number;
  disabled?: boolean;
  /** class name of the overlay root (positioned absolute, fills its relative parent) */
  className?: string;
  showToolbar?: boolean;
}

const CURSORS: Record<FrameHandle, string> = { n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', ne: 'nesw-resize', sw: 'nesw-resize', nw: 'nwse-resize', se: 'nwse-resize', move: 'move' };
export const PRESETS: { id: FramePreset; label: string; hint: string }[] = [
  { id: 'full', label: 'Full screen', hint: 'Whole source' },
  { id: '16:9', label: '16:9', hint: 'YouTube landscape' },
  { id: '9:16', label: '9:16', hint: 'Shorts / Reels / TikTok' },
  { id: '1:1', label: '1:1', hint: 'Square' },
  { id: 'free', label: 'Free', hint: 'Custom — drag any handle' },
];
export const ratioOf = (p: FramePreset): number | null => p === '16:9' ? 16 / 9 : p === '9:16' ? 9 / 16 : p === '1:1' ? 1 : null;

export function CaptureFrame({ bounds, region, onChange, lockRatio, onLockChange, preset, onPreset, outputScale = 1, disabled, className = '', showToolbar = true }: CaptureFrameProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 1, h: 1 });
  const [drag, setDrag] = useState<null | { handle: FrameHandle | 'draw'; sx: number; sy: number; start: CaptureRegion }>(null);
  const regionRef = useRef(region); regionRef.current = region;

  // on-screen size of the surface (letterboxed inside the root)
  useLayoutEffect(() => {
    const el = rootRef.current; if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth || 1, h: el.clientHeight || 1 })); ro.observe(el);
    setBox({ w: el.clientWidth || 1, h: el.clientHeight || 1 });
    return () => ro.disconnect();
  }, []);
  const scale = Math.min(box.w / bounds.width, box.h / bounds.height) || 1;        // source px → screen px
  const offX = (box.w - bounds.width * scale) / 2, offY = (box.h - bounds.height * scale) / 2;
  const toSrc = (e: { clientX: number; clientY: number }) => { const r = rootRef.current!.getBoundingClientRect(); return { x: (e.clientX - r.left - offX) / scale, y: (e.clientY - r.top - offY) / scale }; };
  const px = (v: number) => `${v * scale}px`;

  useEffect(() => {
    if (!drag) return;
    const move = (e: PointerEvent) => {
      const p = toSrc(e); const dx = p.x - drag.sx, dy = p.y - drag.sy;
      if (drag.handle === 'draw') {
        const x = Math.min(drag.sx, p.x), y = Math.min(drag.sy, p.y); let w = Math.abs(dx), h = Math.abs(dy);
        if (lockRatio) { if (w / Math.max(1, h) > lockRatio) h = w / lockRatio; else w = h * lockRatio; }
        onChange(clampRegion({ x: dx < 0 ? drag.sx - w : x, y: dy < 0 ? drag.sy - h : y, width: w, height: h }, bounds));
      } else onChange(applyHandle(drag.start, drag.handle, dx, dy, bounds, lockRatio));
    };
    const up = () => setDrag(null);
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up, { once: true }); window.addEventListener('pointercancel', up, { once: true });
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); };
  }, [drag, lockRatio, bounds.width, bounds.height]); // eslint-disable-line react-hooks/exhaustive-deps

  // keyboard nudge (arrows = 1 px, Shift = 10 px) when the frame has focus
  const onKey = (e: React.KeyboardEvent) => {
    if (disabled) return; const step = e.shiftKey ? 10 : 1; let d: [number, number] | null = null;
    if (e.key === 'ArrowLeft') d = [-step, 0]; else if (e.key === 'ArrowRight') d = [step, 0]; else if (e.key === 'ArrowUp') d = [0, -step]; else if (e.key === 'ArrowDown') d = [0, step];
    if (d) { e.preventDefault(); onChange(applyHandle(regionRef.current, 'move', d[0], d[1], bounds)); }
  };
  const startDrag = (handle: FrameHandle | 'draw') => (e: React.PointerEvent) => { if (disabled) return; e.preventDefault(); e.stopPropagation(); const p = toSrc(e); setDrag({ handle, sx: p.x, sy: p.y, start: regionRef.current }); };
  const applyPreset = (p: FramePreset) => { onPreset(p); if (p === 'free') { onLockChange(null); return; } onLockChange(ratioOf(p)); onChange(p === 'full' ? presetFrame(bounds, 'full') : presetFrame(bounds, p, 0.8)); };
  const dim = (k: 'width' | 'height') => (e: React.ChangeEvent<HTMLInputElement>) => { const v = Number(e.target.value); if (Number.isFinite(v) && v > 0) { onChange(setDimension(regionRef.current, k, v, bounds, lockRatio)); if (preset === 'full') onPreset('free'); } };

  const outW = Math.round(region.width * outputScale) & ~1, outH = Math.round(region.height * outputScale) & ~1;
  const isFull = region.x === 0 && region.y === 0 && region.width === bounds.width && region.height === bounds.height;
  const badgeBelow = region.y * scale < 26; // flip the badge inside when the frame touches the top
  const r = { left: offX + region.x * scale, top: offY + region.y * scale, width: region.width * scale, height: region.height * scale };

  return (
    <>
      <div ref={rootRef} className={`cf-root ${className} ${disabled ? 'disabled' : ''} ${drag ? 'dragging' : ''}`} onPointerDown={startDrag('draw')} role="application" aria-label="Capture frame — drag to draw, use the handles to resize" style={{ cursor: disabled ? 'default' : 'crosshair' }}>
        {/* dim outside (4 panels so the inside stays untouched / fully bright) */}
        <div className="cf-dim" style={{ left: 0, top: 0, right: 0, height: r.top }} />
        <div className="cf-dim" style={{ left: 0, top: r.top + r.height, right: 0, bottom: 0 }} />
        <div className="cf-dim" style={{ left: 0, top: r.top, width: r.left, height: r.height }} />
        <div className="cf-dim" style={{ left: r.left + r.width, top: r.top, right: 0, height: r.height }} />
        <div className={`cf-frame ${isFull ? 'full' : ''}`} style={{ left: r.left, top: r.top, width: r.width, height: r.height, cursor: disabled ? 'default' : 'move' }} tabIndex={0} onKeyDown={onKey} onPointerDown={startDrag('move')} aria-label={`Capture frame ${outW} by ${outH} pixels`}>
          <span className="cf-grid" aria-hidden />
          <span className={`cf-badge ${badgeBelow ? 'inside' : ''}`} id="cf-badge" aria-live="polite">{outW} × {outH} px{outputScale !== 1 ? <i className="dim"> · {Math.round(region.width)}×{Math.round(region.height)} pt</i> : null}{lockRatio ? <i title="Aspect locked"> 🔒</i> : null}</span>
          {!disabled && HANDLES.map(h => <i key={h} className={`cf-handle ${h}`} style={{ cursor: CURSORS[h] }} onPointerDown={startDrag(h)} aria-hidden />)}
          {!disabled && (r.width < 90 || r.height < 60) && <span className="cf-tiny" aria-hidden>↔</span>}
        </div>
        <span className="cf-size-hint dim" aria-hidden>{px(0) && `${Math.round(bounds.width * outputScale)}×${Math.round(bounds.height * outputScale)} source`}</span>
      </div>
      {showToolbar && (
        <div className="cf-toolbar" id="cf-toolbar">
          <span className="seg cf-presets" role="radiogroup" aria-label="Frame preset">
            {PRESETS.map(p => <button key={p.id} role="radio" aria-checked={preset === p.id} className={preset === p.id ? 'on' : ''} onClick={() => applyPreset(p.id)} title={p.hint} disabled={disabled}>{p.id === 'full' ? '⛶ ' : p.id === 'free' ? '✥ ' : ''}{p.label}</button>)}
          </span>
          <label className="cf-field">W <input type="number" min={64} max={bounds.width} value={outW} onChange={e => dim('width')({ target: { value: String(Number(e.target.value) / outputScale) } } as any)} disabled={disabled} aria-label="Width in pixels" /></label>
          <button className={`cf-lock ${lockRatio ? 'on' : ''}`} onClick={() => { if (lockRatio) { onLockChange(null); onPreset('free'); } else onLockChange(region.width / Math.max(1, region.height)); }} title={lockRatio ? 'Aspect ratio locked — click to unlock' : 'Lock aspect ratio'} aria-pressed={!!lockRatio} disabled={disabled}>{lockRatio ? '🔒' : '🔓'}</button>
          <label className="cf-field">H <input type="number" min={64} max={bounds.height} value={outH} onChange={e => dim('height')({ target: { value: String(Number(e.target.value) / outputScale) } } as any)} disabled={disabled} aria-label="Height in pixels" /></label>
          <span className="dim cf-pos">@ {Math.round(region.x * outputScale)},{Math.round(region.y * outputScale)}</span>
        </div>
      )}
    </>
  );
}
