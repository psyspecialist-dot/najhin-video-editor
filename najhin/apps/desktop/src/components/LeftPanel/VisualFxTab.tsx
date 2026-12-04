/**
 * Visual Effects (Camtasia tab): Remove a Color (chroma key) · Color adjustment · Color LUT / looks ·
 * Border · Drop shadow · Glow · Mask · Device frame. Click a card → applied to selected clip(s); fine-tune in the Inspector → Effects.
 * Rendered live by compositor.ts (canvas filters + offscreen chroma key) and by FFmpeg on desktop export.
 */
import type { VisualFx, Clip } from '@najhin/shared-types';
import { useStore, useSelection, useDoc } from '../../hooks/useTimeline';
import { LUT_PRESETS } from '../Preview/compositor';
import { flash } from './MediaBin';

export const FX_DEFAULTS = {
  removeColor: { enabled: true, color: '#00ff00', tolerance: 0.35, softness: 0.2, defringe: true },
  replaceColor: { enabled: true, from: '#0000ff', to: '#22c55e', tolerance: 0.35, smoothness: 0.3 },
  colorAdjust: { brightness: 0, contrast: 0, saturation: 0, temperature: 0, hue: 0 },
  border: { enabled: true, width: 8, color: '#ffffff', radius: 12 },
  dropShadow: { enabled: true, blur: 24, offsetX: 8, offsetY: 12, color: '#000000', opacity: 0.6 },
  glow: { enabled: true, color: '#4f8cf0', strength: 0.5 },
  mask: { shape: 'roundrect' as const, inset: 0.04, feather: 0, invert: false },
} satisfies Required<Omit<VisualFx, 'lut' | 'deviceFrame'>>;

type Card = { id: string; glyph: string; label: string; hint: string; apply: (fx: VisualFx) => VisualFx };
const GROUPS: { title: string; items: Card[] }[] = [
  { title: 'Keying & colour', items: [
    { id: 'removeColor', glyph: '🟩', label: 'Remove a color', hint: 'Chroma key — green screen', apply: fx => ({ ...fx, removeColor: { ...FX_DEFAULTS.removeColor, ...fx.removeColor, enabled: true } }) },
    { id: 'removeBlue', glyph: '🟦', label: 'Remove blue', hint: 'Blue-screen key', apply: fx => ({ ...fx, removeColor: { ...FX_DEFAULTS.removeColor, color: '#0000ff', enabled: true } }) },
    { id: 'replaceColor', glyph: '🎨', label: 'Replace a color', hint: 'Colour swap — e.g. blue → green, shading preserved', apply: fx => ({ ...fx, replaceColor: { ...FX_DEFAULTS.replaceColor, ...fx.replaceColor, enabled: true } }) },
    { id: 'colorAdjust', glyph: '🎚', label: 'Color adjustment', hint: 'Brightness · contrast · saturation · temperature · hue', apply: fx => ({ ...fx, colorAdjust: { ...FX_DEFAULTS.colorAdjust, ...fx.colorAdjust, contrast: 0.08, saturation: 0.1 } }) },
  ] },
  { title: 'Looks (LUT)', items: LUT_PRESETS.filter(l => l.id !== 'none').map(l => ({ id: `lut-${l.id}`, glyph: '🎞', label: l.label, hint: 'Colour grade', apply: (fx: VisualFx) => ({ ...fx, lut: { id: l.id, intensity: 1 } }) })) },
  { title: 'Orientation', items: [
    { id: 'flipH', glyph: '⇋', label: 'Flip horizontal', hint: 'Mirror left ↔ right (hflip)', apply: fx => fx },
    { id: 'flipV', glyph: '⇅', label: 'Flip vertical', hint: 'Mirror top ↔ bottom (vflip)', apply: fx => fx },
  ] },
  { title: 'Frame & depth', items: [
    { id: 'border', glyph: '▢', label: 'Border', hint: 'Outline around the clip', apply: fx => ({ ...fx, border: { ...FX_DEFAULTS.border, ...fx.border, enabled: true } }) },
    { id: 'shadow', glyph: '◪', label: 'Drop shadow', hint: 'Soft shadow behind the clip', apply: fx => ({ ...fx, dropShadow: { ...FX_DEFAULTS.dropShadow, ...fx.dropShadow, enabled: true } }) },
    { id: 'glow', glyph: '✦', label: 'Glow', hint: 'Coloured halo', apply: fx => ({ ...fx, glow: { ...FX_DEFAULTS.glow, ...fx.glow, enabled: true } }) },
    { id: 'rounded', glyph: '▢', label: 'Rounded corners', hint: 'Round-rect mask', apply: fx => ({ ...fx, mask: { ...FX_DEFAULTS.mask, shape: 'roundrect' } }) },
    { id: 'circle', glyph: '◯', label: 'Circle mask', hint: 'Webcam bubble', apply: fx => ({ ...fx, mask: { shape: 'ellipse', inset: 0, feather: 0, invert: false } }) },
    { id: 'vignette', glyph: '◙', label: 'Inverted mask', hint: 'Cut a hole in the clip', apply: fx => ({ ...fx, mask: { shape: 'ellipse', inset: 0.2, feather: 0, invert: true } }) },
  ] },
  { title: 'Device frames', items: [
    { id: 'browser', glyph: '🌐', label: 'Browser window', hint: 'Mac-style window chrome', apply: fx => ({ ...fx, deviceFrame: 'browser' }) },
    { id: 'laptop', glyph: '💻', label: 'Laptop', hint: 'Bezel + base', apply: fx => ({ ...fx, deviceFrame: 'laptop' }) },
    { id: 'phone', glyph: '📱', label: 'Phone', hint: 'Rounded phone bezel', apply: fx => ({ ...fx, deviceFrame: 'phone' }) },
  ] },
];

export function VisualFxTab() {
  const store = useStore(); const sel = useSelection(); const clips = useDoc(p => p.clips);
  const targets = [...sel].map(id => clips[id]).filter((c): c is Clip => !!c && !c.annotation && !c.text);
  const dis = !targets.length;
  const apply = (card: Card) => {
    if (dis) return flash('Select a video or image clip first');
    if (card.id === 'flipH' || card.id === 'flipV') { store.toggleFlip(targets.map(c => c.id), card.id === 'flipH' ? 'h' : 'v'); return; }
    store.beginBatch(`Effect: ${card.label}`);
    for (const c of targets) store.updateClip(c.id, { visualFx: card.apply(c.visualFx ?? {}) }, card.label);
    store.endBatch(); flash(`${card.label} applied — tune it in Properties → Effects`);
    window.dispatchEvent(new CustomEvent('najhin:show-properties', { detail: { clipId: targets[0].id, tab: 'effects' } }));
  };
  const active = targets[0]?.visualFx;
  const isOn = (c: Card) => c.id === 'flipH' ? !!targets[0]?.transform.flipH : c.id === 'flipV' ? !!targets[0]?.transform.flipV : c.id === 'replaceColor' ? !!active?.replaceColor?.enabled : !!active && ((c.id === 'removeColor' || c.id === 'removeBlue') ? !!active.removeColor?.enabled : c.id === 'colorAdjust' ? !!active.colorAdjust : c.id.startsWith('lut-') ? active.lut?.id === c.id.slice(4) : c.id === 'border' ? !!active.border?.enabled : c.id === 'shadow' ? !!active.dropShadow?.enabled : c.id === 'glow' ? !!active.glow?.enabled : c.id === 'rounded' ? active.mask?.shape === 'roundrect' : c.id === 'circle' ? active.mask?.shape === 'ellipse' && !active.mask.invert : c.id === 'vignette' ? !!active.mask?.invert : active.deviceFrame === c.id);
  return (
    <div className="tab-pane">
      <header className="pane-title">Visual Effects</header>
      <div className="pane-toolbar">
        <span className="dim">{dis ? 'Select a clip' : `${targets.length} clip(s)`}</span><span className="spacer" />
        <button className="btn small" disabled={dis || !active} onClick={() => { for (const c of targets) store.updateClip(c.id, { visualFx: undefined }, 'Remove effects'); }}>Remove all</button>
      </div>
      <div className="pane-scroll">
        {GROUPS.map(g => (
          <section key={g.title} className="preset-group"><h4>{g.title}</h4>
            <div className="preset-grid">{g.items.map(c => <button key={c.id} className={`preset-card ${isOn(c) ? 'on' : ''}`} disabled={dis} title={c.hint} onClick={() => apply(c)}><span className="preset-glyph">{c.glyph}</span><span className="preset-label">{c.label}</span></button>)}</div>
          </section>
        ))}
        <p className="hint">Effects stack: key → colour → mask → border/shadow. Keyframe-able opacity & transform live in <b>Animations</b>. On desktop, FFmpeg renders them with <code>chromakey</code>, <code>eq</code>, <code>lut3d</code>, <code>drawbox</code>, <code>alphamerge</code>.</p>
      </div>
    </div>
  );
}
