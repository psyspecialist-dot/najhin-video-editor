/**
 * Animations (Zoom-n-Pan): keyframe the selected clip's transform.
 * Workflow = Camtasia: move playhead → set zoom/position → "Add keyframe".
 * Quick presets create a 2-keyframe animation from the current playhead.
 */
import { TICKS_PER_SECOND } from '@najhin/shared-types';
import { useStore, useSelection, useDoc, usePlayhead } from '../../hooks/useTimeline';

const PRESETS: { label: string; glyph: string; from: Partial<Record<'x' | 'y' | 'scale' | 'rotation' | 'opacity', number>>; to: typeof PRESETS[number]['from'] }[] = [
  { label: 'Zoom in 2×', glyph: '🔍', from: { scale: 1 }, to: { scale: 2 } },
  { label: 'Zoom out', glyph: '🔎', from: { scale: 2 }, to: { scale: 1 } },
  { label: 'Pan left→right', glyph: '⇄', from: { x: -0.3, scale: 1.4 }, to: { x: 0.3, scale: 1.4 } },
  { label: 'Ken Burns', glyph: '🎞', from: { scale: 1, x: -0.1, y: 0.05 }, to: { scale: 1.3, x: 0.1, y: -0.05 } },
  { label: 'Tilt', glyph: '↻', from: { rotation: -4 }, to: { rotation: 4 } },
  { label: 'Fade out', glyph: '◑', from: { opacity: 1 }, to: { opacity: 0 } },
];

export function AnimationsTab() {
  const store = useStore(); const sel = useSelection(); const playhead = usePlayhead();
  const clips = useDoc(p => p.clips);
  const id = [...sel][0]; const clip = id ? clips[id] : undefined;
  const keys = clip?.keyframes ?? {};
  const allTimes = [...new Set(Object.values(keys).flatMap(l => l.map(k => k.atTicks)))].sort((a, b) => a - b);

  const addAtPlayhead = () => {
    if (!clip) return;
    const t = store.transformAt(clip, playhead);
    store.beginBatch('Add keyframe');
    for (const p of ['x', 'y', 'scale', 'rotation', 'opacity'] as const) store.addKeyframe(clip.id, `transform.${p}`, playhead, t[p]);
    store.endBatch();
  };
  const applyPreset = (p: typeof PRESETS[number]) => {
    if (!clip) return;
    const start = Math.max(clip.startTicks, Math.min(playhead, clip.startTicks + clip.durationTicks - TICKS_PER_SECOND));
    const end = Math.min(clip.startTicks + clip.durationTicks, start + 2 * TICKS_PER_SECOND);
    store.beginBatch(`Animation: ${p.label}`);
    for (const [k, v] of Object.entries(p.from)) store.addKeyframe(clip.id, `transform.${k}`, start, v!);
    for (const [k, v] of Object.entries(p.to)) store.addKeyframe(clip.id, `transform.${k}`, end, v!);
    store.endBatch();
  };

  return (
    <div className="tab-pane">
      <header className="pane-title">Animations · Zoom-n-Pan</header>
      <div className="pane-scroll">
        {!clip ? <p className="hint">Select a video or image clip to animate.</p> : (<>
          <div className="pane-toolbar">
            <button className="btn primary small" onClick={addAtPlayhead}>◆ Add keyframe at playhead</button>
            <button className="btn small" disabled={!allTimes.length} onClick={() => store.clearKeyframes(clip.id)}>Clear</button>
          </div>
          <section className="preset-group"><h4>Quick animations (2 s from playhead)</h4><div className="preset-grid">
            {PRESETS.map(p => <button key={p.label} className="preset-card" onClick={() => applyPreset(p)}><span className="preset-glyph">{p.glyph}</span><span className="preset-label">{p.label}</span></button>)}
          </div></section>
          <section className="preset-group"><h4>Keyframes ({allTimes.length})</h4>
            {allTimes.length === 0 && <p className="hint">No keyframes yet. Move the playhead, adjust Scale/Position in the Inspector, then add a keyframe.</p>}
            <ul className="kf-list">
              {allTimes.map(t => (
                <li key={t} className={Math.abs(playhead - clip.startTicks - t) < 1 ? 'on' : ''}>
                  <button className="link" onClick={() => store.seek(clip.startTicks + t)}>◆ {(t / TICKS_PER_SECOND).toFixed(2)} s</button>
                  <span className="dim">scale {store.transformAt(clip, clip.startTicks + t).scale.toFixed(2)} · x {store.transformAt(clip, clip.startTicks + t).x.toFixed(2)}</span>
                  <button className="btn-icon" title="Remove keyframe" onClick={() => { store.beginBatch('Remove keyframe'); for (const p of Object.keys(keys)) store.removeKeyframe(clip.id, p, clip.startTicks + t); store.endBatch(); }}>✕</button>
                </li>
              ))}
            </ul>
          </section>
        </>)}
      </div>
    </div>
  );
}
