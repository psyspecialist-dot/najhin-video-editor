/**
 * Cursor Effects (Camtasia tab): Highlight · Magnify · Spotlight · Click rings/ripple/burst · click sounds · cursor size/smoothing/hide.
 * Needs cursor telemetry (`clip.cursorData`) — recorded by the desktop recorder (cursorTelemetry) or by the in-browser
 * screen recorder when the pointer is over the shared tab. Clips without telemetry can be given a synthetic path for demos.
 */
import type { CursorFx, Clip, CursorSample } from '@najhin/shared-types';
import { TICKS_PER_SECOND } from '@najhin/shared-types';
import { useStore, useSelection, useDoc } from '../../hooks/useTimeline';
import { flash } from './MediaBin';

export const CURSOR_DEFAULT: CursorFx = { size: 1, smoothing: 0.2, hidden: false };
type Card = { id: string; glyph: string; label: string; hint: string; apply: (fx: CursorFx) => CursorFx };
const GROUPS: { title: string; items: Card[] }[] = [
  { title: 'Cursor', items: [
    { id: 'highlight', glyph: '🟡', label: 'Highlight', hint: 'Soft circle under the cursor', apply: fx => ({ ...fx, highlight: { color: '#fde047', size: 1.6, opacity: 0.45, ...fx.highlight, enabled: true } }) },
    { id: 'magnify', glyph: '🔍', label: 'Magnify', hint: 'Loupe that follows the cursor', apply: fx => ({ ...fx, magnify: { scale: 1.8, size: 1.5, ...fx.magnify, enabled: true } }) },
    { id: 'spotlight', glyph: '🔦', label: 'Spotlight', hint: 'Dim everything except the cursor area', apply: fx => ({ ...fx, spotlight: { dim: 0.55, size: 2, ...fx.spotlight, enabled: true } }) },
    { id: 'big', glyph: '🖱', label: 'Large cursor', hint: '2× cursor size', apply: fx => ({ ...fx, size: 2 }) },
    { id: 'hide', glyph: '🚫', label: 'Hide cursor', hint: 'Remove the cursor overlay', apply: fx => ({ ...fx, hidden: !fx.hidden }) },
    { id: 'smooth', glyph: '〰', label: 'Smooth path', hint: 'Removes pointer jitter', apply: fx => ({ ...fx, smoothing: 0.6 }) },
  ] },
  { title: 'Clicks', items: [
    { id: 'ring', glyph: '◎', label: 'Click ring', hint: 'Expanding ring on each click', apply: fx => ({ ...fx, clickEffect: { kind: 'ring', color: '#ef4444', size: 1.4, leftOnly: false } }) },
    { id: 'ripple', glyph: '◉', label: 'Ripple', hint: 'Double ring', apply: fx => ({ ...fx, clickEffect: { kind: 'ripple', color: '#3b82f6', size: 1.6, leftOnly: false } }) },
    { id: 'burst', glyph: '✺', label: 'Burst', hint: 'Radial lines', apply: fx => ({ ...fx, clickEffect: { kind: 'burst', color: '#f59e0b', size: 1.8, leftOnly: true } }) },
    { id: 'sound', glyph: '🔊', label: 'Click sound', hint: 'Mechanical click on export (desktop)', apply: fx => ({ ...fx, clickSound: { enabled: !(fx.clickSound?.enabled), volume: 0.6 } }) },
  ] },
];

export function CursorFxTab() {
  const store = useStore(); const sel = useSelection(); const clips = useDoc(p => p.clips); const tracks = useDoc(p => p.tracks);
  const targets = [...sel].map(id => clips[id]).filter((c): c is Clip => !!c && !!c.assetId && tracks[c.trackId]?.kind !== 'audio');
  const first = targets[0]; const dis = !first;
  const hasData = !!first?.cursorData?.length;
  const apply = (card: Card) => {
    if (dis) return flash('Select a screen recording first');
    store.beginBatch(`Cursor: ${card.label}`);
    for (const c of targets) store.updateClip(c.id, { cursorFx: card.apply({ ...CURSOR_DEFAULT, ...c.cursorFx }) }, card.label);
    store.endBatch();
    window.dispatchEvent(new CustomEvent('najhin:show-properties', { detail: { clipId: targets[0].id, tab: 'cursor' } }));
  };
  const synth = () => { // demo path so the effects can be previewed on any clip
    for (const c of targets) store.updateClip(c.id, { cursorData: synthPath(c) }, 'Cursor path (synthetic)');
    flash('Synthetic cursor path added — real recordings carry their own telemetry');
  };
  return (
    <div className="tab-pane">
      <header className="pane-title">Cursor Effects</header>
      <div className="pane-toolbar"><span className="dim">{dis ? 'Select a recording' : hasData ? `${first!.cursorData!.length} cursor samples` : 'No cursor data on this clip'}</span><span className="spacer" />
        {!dis && !hasData && <button className="btn small" onClick={synth}>Add demo path</button>}
        <button className="btn small" disabled={dis || !first?.cursorFx} onClick={() => { for (const c of targets) store.updateClip(c.id, { cursorFx: undefined }, 'Remove cursor fx'); }}>Remove</button></div>
      <div className="pane-scroll">
        {GROUPS.map(g => (
          <section key={g.title} className="preset-group"><h4>{g.title}</h4>
            <div className="preset-grid">{g.items.map(c => <button key={c.id} className="preset-card" disabled={dis} title={c.hint} onClick={() => apply(c)}><span className="preset-glyph">{c.glyph}</span><span className="preset-label">{c.label}</span></button>)}</div>
          </section>
        ))}
        <p className="hint">Cursor effects use the pointer positions & clicks recorded with the screen (<b>Preferences → Recorder → Cursor telemetry</b>). The desktop recorder (WGC / ScreenCaptureKit) records them system-wide; the browser recorder records them for the shared tab.</p>
      </div>
    </div>
  );
}

function synthPath(c: Clip): CursorSample[] {
  const out: CursorSample[] = []; const n = Math.max(20, Math.floor((c.durationTicks * c.speed) / (TICKS_PER_SECOND / 10)));
  for (let i = 0; i <= n; i++) { const p = i / n; const t = c.sourceInTicks + Math.round(p * c.durationTicks * c.speed); out.push({ atTicks: t, x: 0.2 + 0.6 * (0.5 + 0.5 * Math.sin(p * Math.PI * 2.5)), y: 0.25 + 0.5 * (0.5 + 0.5 * Math.cos(p * Math.PI * 1.7)), click: i % 15 === 7 ? 'left' : undefined }); }
  return out;
}
