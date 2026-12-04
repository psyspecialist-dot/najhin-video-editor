/**
 * Annotations: Callouts · Arrows & Lines · Shapes · Blur & Highlight · Sketch motion.
 * Click a preset → added on the overlay track at the playhead (4 s). Drag → drop anywhere on the timeline.
 */
import { useEffect } from 'react';
import { TICKS_PER_SECOND, type Annotation, type AnnotationKind } from '@najhin/shared-types';
import { useStore } from '../../hooks/useTimeline';
import { getPrefs } from '../../state/prefs';

export interface AnnotationPreset { id: string; label: string; glyph: string; build: () => Annotation }
const base = { x: 0.3, y: 0.3, w: 0.4, h: 0.25, fill: '#2a9df4', stroke: '#ffffff', strokeWidth: 4 };

export const ANNOTATION_GROUPS: { title: string; items: AnnotationPreset[] }[] = [
  { title: 'Callouts', items: [
    { id: 'callout-blue', label: 'Speech bubble', glyph: '💬', build: () => ({ ...base, kind: 'callout', text: 'Your text here', fontSize: 32, textColor: '#fff', cornerRadius: 14, tailX: 0.36, tailY: 0.68 }) },
    { id: 'callout-dark', label: 'Dark callout', glyph: '🗨', build: () => ({ ...base, kind: 'callout', fill: '#18181bdd', stroke: '#fbbf24', text: 'Note', fontSize: 30, textColor: '#fbbf24', tailX: 0.6, tailY: 0.7 }) },
    { id: 'text-box', label: 'Text box', glyph: 'T', build: () => ({ ...base, kind: 'rectangle', fill: '#00000099', stroke: '#00000000', strokeWidth: 0, text: 'Title', fontSize: 40, textColor: '#fff', cornerRadius: 8 }) },
  ] },
  { title: 'Arrows & Lines', items: [
    { id: 'arrow-green', label: 'Arrow', glyph: '➜', build: () => ({ ...base, kind: 'arrow', x: 0.2, y: 0.6, w: 0.3, h: -0.25, fill: '#22c55e', stroke: '#22c55e', strokeWidth: 10 }) },
    { id: 'arrow-red', label: 'Arrow (red)', glyph: '➡', build: () => ({ ...base, kind: 'arrow', x: 0.2, y: 0.3, w: 0.35, h: 0.2, fill: '#ef4444', stroke: '#ef4444', strokeWidth: 10 }) },
    { id: 'line', label: 'Line', glyph: '／', build: () => ({ ...base, kind: 'line', x: 0.2, y: 0.5, w: 0.5, h: -0.3, stroke: '#22c55e', strokeWidth: 6 }) },
  ] },
  { title: 'Shapes', items: [
    { id: 'rect', label: 'Rectangle', glyph: '▭', build: () => ({ ...base, kind: 'rectangle', fill: '#ffffff00', stroke: '#ef4444', strokeWidth: 6, cornerRadius: 4 }) },
    { id: 'rect-fill', label: 'Filled box', glyph: '▬', build: () => ({ ...base, kind: 'rectangle', fill: '#3b82f6cc', stroke: '#ffffff', strokeWidth: 2, cornerRadius: 10 }) },
    { id: 'ellipse', label: 'Ellipse', glyph: '◯', build: () => ({ ...base, kind: 'ellipse', fill: '#ffffff00', stroke: '#fbbf24', strokeWidth: 6 }) },
  ] },
  { title: 'Blur & Highlight', items: [
    { id: 'blur', label: 'Blur region', glyph: '▒', build: () => ({ ...base, kind: 'blur', fill: '#00000000', stroke: '#00000000', strokeWidth: 0, blurRadius: 14 }) },
    { id: 'pixelate', label: 'Pixelate', glyph: '▦', build: () => ({ ...base, kind: 'pixelate', fill: '#00000000', stroke: '#00000000', strokeWidth: 0, blurRadius: 18 }) },
    { id: 'highlight', label: 'Highlight', glyph: '🟨', build: () => ({ ...base, kind: 'highlight', fill: '#fde047', stroke: '#00000000', strokeWidth: 0 }) },
    { id: 'spotlight', label: 'Spotlight', glyph: '🔦', build: () => ({ ...base, kind: 'spotlight', fill: '#000000aa', stroke: '#00000000', strokeWidth: 0 }) },
  ] },
  { title: 'Sketch motion', items: [
    { id: 'sketch-rect', label: 'Draw rectangle', glyph: '✏▭', build: () => ({ ...base, kind: 'sketch', sketchShape: 'rectangle', fill: '#00000000', stroke: '#ef4444', strokeWidth: 6, sketchDurationTicks: TICKS_PER_SECOND }) },
    { id: 'sketch-ellipse', label: 'Draw circle', glyph: '✏◯', build: () => ({ ...base, kind: 'sketch', sketchShape: 'ellipse', fill: '#00000000', stroke: '#22c55e', strokeWidth: 6, sketchDurationTicks: TICKS_PER_SECOND }) },
    { id: 'sketch-arrow', label: 'Draw arrow', glyph: '✏➜', build: () => ({ ...base, kind: 'sketch', sketchShape: 'arrow', x: 0.2, y: 0.6, w: 0.3, h: -0.25, fill: '#f59e0b', stroke: '#f59e0b', strokeWidth: 8, sketchDurationTicks: TICKS_PER_SECOND * 0.8 }) },
    { id: 'sketch-underline', label: 'Underline', glyph: '✏▁', build: () => ({ ...base, kind: 'sketch', sketchShape: 'underline', h: 0.02, fill: '#00000000', stroke: '#fde047', strokeWidth: 8, sketchDurationTicks: TICKS_PER_SECOND * 0.6 }) },
    { id: 'sketch-check', label: 'Check mark', glyph: '✏✓', build: () => ({ ...base, kind: 'sketch', sketchShape: 'check', w: 0.15, h: 0.15, fill: '#00000000', stroke: '#22c55e', strokeWidth: 10, sketchDurationTicks: TICKS_PER_SECOND * 0.5 }) },
  ] },
  { title: 'Keystroke callouts', items: [
    { id: 'key-ctrl-s', label: 'Ctrl+S', glyph: '⌨', build: () => ({ ...base, kind: 'keystroke', x: 0.35, y: 0.78, w: 0.3, h: 0.12, keys: 'Ctrl+S', fill: '#1f2937', stroke: '#9ca3af', strokeWidth: 2, textColor: '#ffffff', fontSize: 30 }) },
    { id: 'key-cmd', label: '⌘+Shift+4', glyph: '⌨', build: () => ({ ...base, kind: 'keystroke', x: 0.3, y: 0.78, w: 0.4, h: 0.12, keys: '⌘+Shift+4', fill: '#f3f4f6', stroke: '#9ca3af', strokeWidth: 2, textColor: '#111827', fontSize: 30 }) },
    { id: 'key-custom', label: 'Custom keys…', glyph: '⌨', build: () => ({ ...base, kind: 'keystroke', x: 0.35, y: 0.78, w: 0.3, h: 0.12, keys: prompt('Keys (use + between keys)', 'Ctrl+Alt+Del') || 'Ctrl+C', fill: '#1f2937', stroke: '#9ca3af', strokeWidth: 2, textColor: '#ffffff', fontSize: 30 }) },
  ] },
];

export function AnnotationsTab() {
  const store = useStore();

  const add = (preset: AnnotationPreset, atTicks?: number, trackId?: string) => {
    const doc = store.getDocument();
    const tid = trackId ?? doc.trackOrder.map(id => doc.tracks[id]).find(t => t.kind === 'overlay' && !t.locked)?.id ?? store.addTrack('overlay', 'Annotations');
    const id = store.addClip({ trackId: tid, startTicks: atTicks ?? store.getTransient().playheadTicks, durationTicks: Math.round(getPrefs().defaultAnnotationSec * TICKS_PER_SECOND), sourceInTicks: 0, speed: 1,
      transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }, volume: 1, muted: false,
      fadeInTicks: TICKS_PER_SECOND / 2, fadeOutTicks: TICKS_PER_SECOND / 2, annotation: preset.build(), label: preset.label });
    store.select([id]);
  };

  // drops from the timeline canvas dispatch a window event with the preset id
  useEffect(() => {
    const h = (e: Event) => { const { preset, atTicks, trackId } = (e as CustomEvent).detail; const p = ANNOTATION_GROUPS.flatMap(g => g.items).find(i => i.id === preset); if (p) add(p, atTicks, trackId); };
    window.addEventListener('najhin:add-annotation', h); return () => window.removeEventListener('najhin:add-annotation', h);
  });

  return (
    <div className="tab-pane">
      <header className="pane-title">Annotations</header>
      <div className="pane-scroll">
        {ANNOTATION_GROUPS.map(g => (
          <section key={g.title} className="preset-group">
            <h4>{g.title}</h4>
            <div className="preset-grid">
              {g.items.map(p => (
                <button key={p.id} className="preset-card" draggable onDragStart={e => { e.dataTransfer.setData('najhin/annotation', p.id); e.dataTransfer.effectAllowed = 'copy'; }}
                  onClick={() => add(p)} title={`${p.label} — click to add at playhead, or drag to timeline`}>
                  <span className="preset-glyph">{p.glyph}</span><span className="preset-label">{p.label}</span>
                </button>
              ))}
            </div>
          </section>
        ))}
        <p className="hint">Added annotations appear on the overlay track. Use the <b>Edit</b> tool to drag them on the canvas, and the Inspector to change text, colours and size.</p>
      </div>
    </div>
  );
}

export const KIND_LABEL: Record<AnnotationKind, string> = { callout: 'Callout', arrow: 'Arrow', rectangle: 'Rectangle', ellipse: 'Ellipse', line: 'Line', blur: 'Blur', pixelate: 'Pixelate', highlight: 'Highlight', spotlight: 'Spotlight', sketch: 'Sketch motion', keystroke: 'Keystroke' };
