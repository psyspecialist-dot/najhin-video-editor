/** Behaviors: in / during / out animations applied to the selected clip (evaluated by evaluateTransform). */
import { TICKS_PER_SECOND, type BehaviorKind } from '@najhin/shared-types';
import { useStore, useSelection, useDoc } from '../../hooks/useTimeline';

const IN: { kind: BehaviorKind; label: string; glyph: string }[] = [
  { kind: 'fadeIn', label: 'Fade in', glyph: '◔' }, { kind: 'popIn', label: 'Pop in', glyph: '✦' }, { kind: 'slideInLeft', label: 'Fly from left', glyph: '⇥' }, { kind: 'slideInRight', label: 'Fly from right', glyph: '⇤' },
];
const DURING: { kind: BehaviorKind; label: string; glyph: string }[] = [
  { kind: 'none', label: 'None', glyph: '—' }, { kind: 'pulse', label: 'Pulse', glyph: '♡' }, { kind: 'drift', label: 'Drift', glyph: '〰' }, { kind: 'spin', label: 'Spin', glyph: '↻' },
];

export function BehaviorsTab() {
  const store = useStore(); const sel = useSelection();
  const clips = useDoc(p => p.clips);
  const first = [...sel][0]; const clip = first ? clips[first] : undefined;
  const b = clip?.behavior ?? { in: 'none' as BehaviorKind, during: 'none' as BehaviorKind, out: 'none' as BehaviorKind, durationTicks: TICKS_PER_SECOND };
  const set = (patch: Partial<typeof b>) => { for (const id of sel) store.updateClip(id, { behavior: { ...b, ...patch } }, 'Behavior'); };

  return (
    <div className="tab-pane">
      <header className="pane-title">Behaviors</header>
      <div className="pane-scroll">
        {!sel.size && <p className="hint">Select a clip, then pick how it enters, moves and leaves.</p>}
        <section className="preset-group"><h4>In</h4><div className="preset-grid">
          {IN.map(i => <button key={i.kind} className={`preset-card ${b.in === i.kind ? 'on' : ''}`} disabled={!sel.size} onClick={() => set({ in: i.kind })}><span className="preset-glyph">{i.glyph}</span><span className="preset-label">{i.label}</span></button>)}
        </div></section>
        <section className="preset-group"><h4>During</h4><div className="preset-grid">
          {DURING.map(i => <button key={i.kind} className={`preset-card ${b.during === i.kind ? 'on' : ''}`} disabled={!sel.size} onClick={() => set({ during: i.kind })}><span className="preset-glyph">{i.glyph}</span><span className="preset-label">{i.label}</span></button>)}
        </div></section>
        <section className="preset-group"><h4>Out</h4><div className="preset-grid">
          {IN.map(i => <button key={i.kind} className={`preset-card ${b.out === i.kind ? 'on' : ''}`} disabled={!sel.size} onClick={() => set({ out: i.kind })}><span className="preset-glyph">{i.glyph}</span><span className="preset-label">{i.label.replace('in', 'out').replace('from', 'to')}</span></button>)}
        </div></section>
        <label className="field"><span>Duration (s)</span><input type="number" min={0.1} max={5} step={0.1} value={b.durationTicks / TICKS_PER_SECOND} disabled={!sel.size} onChange={e => set({ durationTicks: Math.round((+e.target.value || 1) * TICKS_PER_SECOND) })} /></label>
        {clip?.behavior && <button className="btn small" onClick={() => { for (const id of sel) store.updateClip(id, { behavior: undefined }, 'Remove behavior'); }}>Remove behavior</button>}
      </div>
    </div>
  );
}
