/** Shared Inspector field widgets: numeric, slider, keyframe toggle, colour, section. */
import type { ReactNode } from 'react';

export function Num({ label, value, onChange, step = 0.01, min, max, unit, kf }: { label: string; value: number; onChange: (v: number) => void; step?: number; min?: number; max?: number; unit?: string; kf?: ReactNode }) {
  return (
    <label className="field">
      <span>{kf}{label}</span>
      <span className="field-input">
        <input type="number" value={Number.isFinite(value) ? +value.toFixed(3) : 0} step={step} min={min} max={max} onChange={e => onChange(parseFloat(e.target.value) || 0)} onKeyDown={e => e.stopPropagation()} />
        {unit && <em>{unit}</em>}
      </span>
    </label>
  );
}
export function Slider({ label, value, onChange, min, max, step = 0.01, fmt, kf, onCommit }: { label: string; value: number; onChange: (v: number) => void; min: number; max: number; step?: number; fmt?: (v: number) => string; kf?: ReactNode; onCommit?: () => void }) {
  return (
    <label className="field slider">
      <span>{kf}{label}<b>{fmt ? fmt(value) : value.toFixed(2)}</b></span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={e => onChange(+e.target.value)} onPointerUp={onCommit} onKeyDown={e => e.stopPropagation()} onDoubleClick={() => onChange(min <= 0 && max >= 0 ? 0 : min <= 1 && max >= 1 ? 1 : (min + max) / 2)} />
    </label>
  );
}
export function Color({ label, value, onChange, allowNone, onNone }: { label: string; value: string; onChange: (hex: string) => void; allowNone?: boolean; onNone?: () => void }) {
  return <label className="field"><span>{label}</span><span className="field-input"><input type="color" value={toHex(value)} onChange={e => onChange(e.target.value)} /><code className="dim">{toHex(value)}</code>{allowNone && <button className="btn small" onClick={onNone}>None</button>}</span></label>;
}
export function Check({ label, checked, onChange, hint }: { label: string; checked: boolean; onChange: (v: boolean) => void; hint?: string }) {
  return <label className="field check" title={hint}><input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} /><span>{label}</span></label>;
}
export function Section({ title, children, right, collapsed, onToggle }: { title: ReactNode; children?: ReactNode; right?: ReactNode; collapsed?: boolean; onToggle?: () => void }) {
  return (
    <section className={`insp-section ${collapsed ? 'collapsed' : ''}`}>
      <h4 onClick={onToggle} style={onToggle ? { cursor: 'pointer' } : undefined}>{onToggle && <i className="caret">{collapsed ? '▸' : '▾'}</i>}{title}<span className="spacer" />{right}</h4>
      {!collapsed && children}
    </section>
  );
}
/** ◆ keyframe toggle: filled when a keyframe exists at the playhead, hollow otherwise, dimmed when the prop is unanimated. */
export function KfBtn({ has, animated, onClick }: { has: boolean; animated: boolean; onClick: () => void }) {
  return <button className={`kf-btn ${has ? 'has' : ''} ${animated ? 'anim' : ''}`} title={has ? 'Remove keyframe at playhead' : 'Add keyframe at playhead'} onClick={e => { e.preventDefault(); onClick(); }}>{has ? '◆' : '◇'}</button>;
}
export function toHex(c: string) { if (/^#[0-9a-f]{6}/i.test(c)) return c.slice(0, 7); const m = c.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/); if (m) return '#' + [m[1], m[2], m[3]].map(n => (+n).toString(16).padStart(2, '0')).join(''); return '#ffffff'; }
export function alphaOf(c: string) { return /^#[0-9a-f]{8}$/i.test(c) ? c.slice(7) : ''; }
