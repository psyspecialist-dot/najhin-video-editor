/** Library: reusable assets (titles, lower-thirds, intro/outro templates). Click → adds to timeline at playhead. */
import { TICKS_PER_SECOND } from '@najhin/shared-types';
import { useStore } from '../../hooks/useTimeline';

const ITEMS = [
  { id: 'title-main', glyph: '🅰', label: 'Main title', build: () => ({ text: { content: 'Najhin', fontFamily: 'Inter', fontSize: 120, color: '#ffffff', background: 'rgba(0,0,0,0.5)', align: 'center' as const }, transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }, dur: 4 }) },
  { id: 'lower-third', glyph: '▁', label: 'Lower third', build: () => ({ text: { content: 'Speaker Name · Title', fontFamily: 'Inter', fontSize: 40, color: '#ffffff', background: 'rgba(37,99,235,0.85)', align: 'left' as const }, transform: { x: -0.35, y: -0.65, scale: 1, rotation: 0, opacity: 1 }, dur: 5 }) },
  { id: 'subtitle', glyph: '▂', label: 'Subtitle', build: () => ({ text: { content: 'Subtitle text goes here', fontFamily: 'Inter', fontSize: 36, color: '#ffffff', background: 'rgba(0,0,0,0.7)', align: 'center' as const }, transform: { x: 0, y: -0.78, scale: 1, rotation: 0, opacity: 1 }, dur: 3 }) },
  { id: 'intro-fade', glyph: '🎬', label: 'Intro (fade+pop)', build: () => ({ text: { content: 'INTRODUCING', fontFamily: 'Inter', fontSize: 72, color: '#fbbf24', background: undefined, align: 'center' as const }, transform: { x: 0, y: 0.1, scale: 1, rotation: 0, opacity: 1 }, dur: 3, behavior: { in: 'popIn' as const, during: 'pulse' as const, out: 'fadeIn' as const, durationTicks: TICKS_PER_SECOND } }) },
  { id: 'outro', glyph: '🏁', label: 'Outro / CTA', build: () => ({ text: { content: 'Thanks for watching — Subscribe', fontFamily: 'Inter', fontSize: 56, color: '#ffffff', background: 'rgba(239,68,68,0.85)', align: 'center' as const }, transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }, dur: 5 }) },
];

export function LibraryTab() {
  const store = useStore();
  const add = (item: typeof ITEMS[number]) => {
    const b = item.build(); const doc = store.getDocument();
    const trackId = doc.trackOrder.map(id => doc.tracks[id]).find(t => t.kind === 'overlay' && !t.locked)?.id ?? store.addTrack('overlay', 'Text');
    const id = store.addClip({ trackId, startTicks: store.getTransient().playheadTicks, durationTicks: b.dur * TICKS_PER_SECOND, sourceInTicks: 0, speed: 1, transform: b.transform, volume: 1, muted: false,
      fadeInTicks: TICKS_PER_SECOND / 3, fadeOutTicks: TICKS_PER_SECOND / 3, text: b.text, behavior: (b as any).behavior, label: item.label });
    store.select([id]);
  };
  return (
    <div className="tab-pane">
      <header className="pane-title">Library</header>
      <div className="pane-scroll">
        <section className="preset-group"><h4>Titles & templates</h4><div className="preset-grid">
          {ITEMS.map(i => <button key={i.id} className="preset-card" onClick={() => add(i)} title={i.label}><span className="preset-glyph">{i.glyph}</span><span className="preset-label">{i.label}</span></button>)}
        </div></section>
        <p className="hint">Library items are text overlays with preset style/behavior. Edit text, size and colour in the Inspector.</p>
      </div>
    </div>
  );
}
