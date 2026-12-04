/** Transitions: click to apply to selected clip(s) — in or out edge; mirrored by FFmpeg `xfade` kinds on export. */
import { useState } from 'react';
import { TICKS_PER_SECOND, type TransitionKind } from '@najhin/shared-types';
import { useStore, useSelection } from '../../hooks/useTimeline';

const ITEMS: { kind: TransitionKind; label: string; glyph: string }[] = [
  { kind: 'fade', label: 'Fade', glyph: '◐' }, { kind: 'dissolve', label: 'Dissolve', glyph: '▦' }, { kind: 'fadeblack', label: 'Fade to black', glyph: '⬛' },
  { kind: 'fadewhite', label: 'Fade to white', glyph: '⬜' }, { kind: 'wipeleft', label: 'Wipe left', glyph: '◧' }, { kind: 'wiperight', label: 'Wipe right', glyph: '◨' },
  { kind: 'slideup', label: 'Slide up', glyph: '⬆' }, { kind: 'slidedown', label: 'Slide down', glyph: '⬇' }, { kind: 'circleopen', label: 'Circle open', glyph: '◎' }, { kind: 'pixelize', label: 'Pixelize', glyph: '▩' },
];

export function TransitionsTab() {
  const store = useStore(); const sel = useSelection();
  const [edge, setEdge] = useState<'in' | 'out' | 'both'>('both');
  const [dur, setDur] = useState(1);
  const apply = (kind: TransitionKind) => {
    if (!sel.size) return alert('Select one or more clips on the timeline first.');
    const tr = { kind, durationTicks: Math.round(dur * TICKS_PER_SECOND) };
    store.beginBatch('Apply transition');
    for (const id of sel) {
      const patch: any = {};
      if (edge !== 'out') patch.transitionIn = tr; if (edge !== 'in') patch.transitionOut = tr;
      store.updateClip(id, patch, 'Transition');
    }
    store.endBatch();
  };
  const clear = () => { for (const id of sel) store.updateClip(id, { transitionIn: undefined, transitionOut: undefined }, 'Remove transitions'); };
  return (
    <div className="tab-pane">
      <header className="pane-title">Transitions</header>
      <div className="pane-toolbar">
        <label>Apply to
          <select value={edge} onChange={e => setEdge(e.target.value as any)}><option value="both">Both ends</option><option value="in">Start</option><option value="out">End</option></select></label>
        <label>Duration <input type="number" min={0.1} max={5} step={0.1} value={dur} onChange={e => setDur(+e.target.value || 1)} /> s</label>
        <button className="btn small" onClick={clear} disabled={!sel.size}>Remove</button>
      </div>
      <div className="pane-scroll">
        <div className="preset-grid">
          {ITEMS.map(i => <button key={i.kind} className="preset-card" onClick={() => apply(i.kind)} title={`Apply ${i.label}`}><span className="preset-glyph">{i.glyph}</span><span className="preset-label">{i.label}</span></button>)}
        </div>
        <p className="hint">{sel.size ? `Applies to ${sel.size} selected clip(s).` : 'Select clip(s) on the timeline, then click a transition.'}</p>
      </div>
    </div>
  );
}
