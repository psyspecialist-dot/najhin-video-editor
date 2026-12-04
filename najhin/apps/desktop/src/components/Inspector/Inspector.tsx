/**
 * Properties panel (right). Context-sensitive tabs:
 *  Visual  — Position X/Y, Scale, Rotation, Opacity (each with a ◆ keyframe toggle), Crop, Speed, Timing, Reset
 *  Audio   — Volume, Gain, Fade in/out, Noise removal, Normalize, Compressor, Pitch
 *  Text / Annotation — content, font, colours, stroke, shape, blur/pixelate size, sketch, keystrokes
 *  Effects — Visual FX stack (remove color, color adjust, LUT, border, shadow, glow, mask, device frame)
 *  Cursor  — cursor effects on recordings
 *  Track   — when a track is focused / nothing selected: track flags + project overview
 */
import { useEffect, useState } from 'react';
import { TICKS_PER_SECOND, type Clip, type VisualFx, type CursorFx } from '@najhin/shared-types';
import { useStore, useDoc, useSelection, useTracks, usePlayhead, useTransient } from '../../hooks/useTimeline';
import { KIND_LABEL } from '../LeftPanel/AnnotationsTab';
import { LUT_PRESETS } from '../Preview/compositor';
import { FX_DEFAULTS } from '../LeftPanel/VisualFxTab';
import { CURSOR_DEFAULT } from '../LeftPanel/CursorFxTab';
import { runCommand } from '../../state/shortcuts';
import { Num, Slider, Color, Check, Section, KfBtn, toHex, alphaOf } from './fields';
import { formatTimecode } from '@najhin/timeline-engine';
import { useSettings } from '../../hooks/useTimeline';
import { flash } from '../LeftPanel/MediaBin';

/** Eyedropper: arms the canvas; next click resolves with the composited pixel colour. */
export function pickFromCanvas(): Promise<string> { flash('Click a colour on the canvas (Esc to cancel)'); return new Promise(res => { (window as any).__najhinEyedropper = res; const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { (window as any).__najhinEyedropper = undefined; window.removeEventListener('keydown', esc, true); } }; window.addEventListener('keydown', esc, true); }); }
const EyeBtn = ({ onPick }: { onPick: (hex: string) => void }) => <button className="btn small" title="Eyedropper — pick from the canvas" onClick={() => pickFromCanvas().then(onPick)}>🧪</button>;

type Tab = 'visual' | 'audio' | 'text' | 'effects' | 'cursor';
const TAB_LABEL: Record<Tab, string> = { visual: '▣ Visual', audio: '🔊 Audio', text: 'T Text', effects: '🪄 Effects', cursor: '🖱 Cursor' };

export function Inspector() {
  const store = useStore();
  const sel = useSelection();
  const clips = useDoc(p => p.clips);
  const tracks = useTracks();
  const assets = useDoc(p => p.assets);
  const id = [...sel][0]; const clip = id ? clips[id] : undefined;
  const [tab, setTab] = useState<Tab>('visual');
  const [pulse, setPulse] = useState(false);

  // "Properties" from a context menu / effect card → select that clip, jump to a tab, bring the panel to attention
  useEffect(() => {
    const h = (e: Event) => { const { clipId, tab: t } = (e as CustomEvent).detail ?? {}; if (clipId) store.select([clipId]); setTab(t ?? 'visual'); setPulse(true); setTimeout(() => setPulse(false), 900); document.getElementById('inspector')?.scrollIntoView({ block: 'nearest' }); };
    window.addEventListener('najhin:show-properties', h); return () => window.removeEventListener('najhin:show-properties', h);
  }, [store]);

  if (!clip) return <TrackProps />;
  const asset = clip.assetId ? assets[clip.assetId] : undefined;
  const track = tracks.find(t => t.id === clip.trackId);
  const isAudioOnly = track?.kind === 'audio' || asset?.kind === 'audio';
  const hasText = !!(clip.text || clip.annotation);
  const isRaster = !!clip.assetId && !isAudioOnly;
  const available: Tab[] = [...(!isAudioOnly ? ['visual' as const] : []), ...((asset?.hasAudio || isAudioOnly) ? ['audio' as const] : []), ...(hasText ? ['text' as const] : []), ...(isRaster ? ['effects' as const, 'cursor' as const] : [])];
  const active = available.includes(tab) ? tab : available[0];
  const multi = sel.size > 1;

  return (
    <aside id="inspector" className={`inspector ${pulse ? 'pulse' : ''}`}>
      <header className="pane-title">Properties {multi && <span className="dim">· {sel.size} clips</span>}</header>
      <nav className="insp-tabs">
        {available.map(t => <button key={t} className={`insp-tab ${active === t ? 'on' : ''} ${t === 'effects' && clip.visualFx ? 'dot' : ''} ${t === 'cursor' && clip.cursorFx ? 'dot' : ''}`} onClick={() => setTab(t)}>{t === 'text' && clip.annotation ? '💬 Annotation' : TAB_LABEL[t]}</button>)}
      </nav>
      <div className="pane-scroll insp-body">
        <ClipInfo clip={clip} name={asset?.name} />
        {active === 'visual' && <VisualProps clip={clip} />}
        {active === 'audio' && <AudioProps clip={clip} />}
        {active === 'text' && <TextProps clip={clip} />}
        {active === 'effects' && <EffectsProps clip={clip} />}
        {active === 'cursor' && <CursorProps clip={clip} />}
        <div className="bin-actions" style={{ marginTop: 12 }}>
          <button className="btn" onClick={() => store.splitSelectionAt(store.getTransient().playheadTicks)}>✂ Split</button>
          <button className="btn" onClick={() => store.duplicate()}>⎘ Duplicate</button>
          <button className="btn danger" onClick={() => store.removeClips([...sel])}>Delete</button>
        </div>
      </div>
    </aside>
  );
}

function ClipInfo({ clip, name }: { clip: Clip; name?: string }) {
  const store = useStore(); const sel = useSelection();
  const [editing, setEditing] = useState(false);
  const label = clip.label ?? name ?? clip.text?.content ?? (clip.annotation && KIND_LABEL[clip.annotation.kind]) ?? '—';
  return (
    <section className="insp-section info">
      <div className="kv"><span>Clip</span>{editing ? <input autoFocus defaultValue={label} onBlur={e => { for (const id of sel) store.updateClip(id, { label: e.target.value.trim() || undefined }, 'Rename clip'); setEditing(false); }} onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setEditing(false); }} /> : <b onDoubleClick={() => setEditing(true)} title="Double-click to rename">{label}{clip.color && <i className="color-tag" style={{ background: clip.color }} />}</b>}</div>
      <div className="kv"><span>Start</span><b>{(clip.startTicks / TICKS_PER_SECOND).toFixed(2)} s</b></div>
      <div className="kv"><span>Duration</span><b>{(clip.durationTicks / TICKS_PER_SECOND).toFixed(2)} s</b></div>
      {clip.assetId && <div className="kv"><span>Source in</span><b>{(clip.sourceInTicks / TICKS_PER_SECOND).toFixed(2)} s</b></div>}
    </section>
  );
}

/* ---------- Visual ---------- */
function VisualProps({ clip }: { clip: Clip }) {
  const store = useStore(); const sel = useSelection(); const ph = usePlayhead();
  const upd = (patch: Partial<Clip>, label = 'Edit clip') => { for (const id of sel) store.updateClip(id, patch, label); };
  type NumProp = 'x' | 'y' | 'scale' | 'rotation' | 'opacity';
  const live = store.transformAt(clip, ph); // value at the playhead (keyframes applied)
  const animated = (p: string) => !!clip.keyframes?.[`transform.${p}`]?.length;
  const tf = (p: NumProp, v: number) => {
    // When the property is animated, editing writes a keyframe at the playhead (Camtasia behaviour); otherwise it edits the base value.
    if (animated(p)) { for (const id of sel) store.addKeyframe(id, `transform.${p}`, ph, v); }
    else upd({ transform: { ...clip.transform, [p]: v } }, 'Transform');
  };
  const kf = (p: NumProp) => <KfBtn has={store.hasKeyframeAt(clip, `transform.${p}`, ph)} animated={animated(p)} onClick={() => { for (const id of sel) store.toggleKeyframe(id, `transform.${p}`, ph, live[p]); }} />;
  const crop = { left: 0, top: 0, right: 0, bottom: 0, ...clip.crop };
  const hasKf = !!clip.keyframes && Object.keys(clip.keyframes).length > 0;
  const val = (p: NumProp): number => (animated(p) ? live[p] : clip.transform[p]);
  return (<>
    <Section title={<>Position & Size {hasKf && <span className="badge">animated</span>}</>} right={<button className="btn small" onClick={() => window.dispatchEvent(new CustomEvent('najhin:open-tab', { detail: { tab: 'animations' } }))}>◆ Animations</button>}>
      <div className="grid2">
        <Num label="X" kf={kf('x')} value={val('x') * 100} onChange={v => tf('x', v / 100)} step={1} min={-150} max={150} unit="%" />
        <Num label="Y" kf={kf('y')} value={val('y') * 100} onChange={v => tf('y', v / 100)} step={1} min={-150} max={150} unit="%" />
      </div>
      <Slider label="Scale" kf={kf('scale')} value={val('scale')} min={0.05} max={4} step={0.01} onChange={v => tf('scale', v)} fmt={v => `${Math.round(v * 100)}%`} />
      <Slider label="Rotation" kf={kf('rotation')} value={val('rotation')} min={-180} max={180} step={1} onChange={v => tf('rotation', v)} fmt={v => `${v.toFixed(0)}°`} />
      <Slider label="Opacity" kf={kf('opacity')} value={val('opacity')} min={0} max={1} onChange={v => tf('opacity', v)} fmt={v => `${Math.round(v * 100)}%`} />
      <div className="bin-actions">
        <button className="btn small" onClick={() => upd({ transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 } }, 'Reset transform')}>Reset</button>
        <button className="btn small" onClick={() => upd({ transform: { ...clip.transform, x: 0, y: 0 } }, 'Center')}>Center</button>
        <button className="btn small" title="Scale to fill the canvas" onClick={() => upd({ transform: { ...clip.transform, scale: 1 } }, 'Fit')}>Fit</button>
        <button className="btn small" onClick={() => upd({ transform: { ...clip.transform, rotation: 0 } }, 'Reset rotation')}>0°</button>
      </div>
      <div className="bin-actions">
        <button className={`btn small ${clip.transform.flipH ? 'on' : ''}`} title="Flip horizontal (mirror left ↔ right)" onClick={() => store.toggleFlip([...sel], 'h')}>⇋ Flip H</button>
        <button className={`btn small ${clip.transform.flipV ? 'on' : ''}`} title="Flip vertical (top ↔ bottom)" onClick={() => store.toggleFlip([...sel], 'v')}>⇅ Flip V</button>
        {hasKf && <button className="btn small danger" onClick={() => { for (const id of sel) store.clearKeyframes(id); }}>Remove animation</button>}
      </div>
    </Section>
    {clip.assetId && (
      <Section title="Crop" right={<button className="btn small" onClick={() => store.setTool('crop')}>⌗ On canvas</button>}>
        <div className="grid2">
          <Num label="Left" value={crop.left * 100} onChange={v => upd({ crop: { ...crop, left: Math.max(0, Math.min(90, v)) / 100 } }, 'Crop')} step={1} min={0} max={90} unit="%" />
          <Num label="Right" value={crop.right * 100} onChange={v => upd({ crop: { ...crop, right: Math.max(0, Math.min(90, v)) / 100 } }, 'Crop')} step={1} min={0} max={90} unit="%" />
          <Num label="Top" value={crop.top * 100} onChange={v => upd({ crop: { ...crop, top: Math.max(0, Math.min(90, v)) / 100 } }, 'Crop')} step={1} min={0} max={90} unit="%" />
          <Num label="Bottom" value={crop.bottom * 100} onChange={v => upd({ crop: { ...crop, bottom: Math.max(0, Math.min(90, v)) / 100 } }, 'Crop')} step={1} min={0} max={90} unit="%" />
        </div>
        <div className="bin-actions"><button className="btn small" onClick={() => upd({ crop: undefined }, 'Reset crop')}>Reset crop</button></div>
      </Section>
    )}
    {clip.assetId && <SpeedProps clip={clip} />}
    <Section title="Timing">
      <div className="grid2">
        <Num label="Fade in" value={clip.fadeInTicks / TICKS_PER_SECOND} onChange={v => upd({ fadeInTicks: Math.round(Math.max(0, v) * TICKS_PER_SECOND) }, 'Fade')} step={0.1} min={0} unit="s" />
        <Num label="Fade out" value={clip.fadeOutTicks / TICKS_PER_SECOND} onChange={v => upd({ fadeOutTicks: Math.round(Math.max(0, v) * TICKS_PER_SECOND) }, 'Fade')} step={0.1} min={0} unit="s" />
      </div>
      <div className="kv"><span>Transitions</span><b>{clip.transitionIn?.kind ?? '—'} / {clip.transitionOut?.kind ?? '—'} <button className="link" onClick={() => window.dispatchEvent(new CustomEvent('najhin:open-tab', { detail: { tab: 'transitions' } }))}>edit</button></b></div>
      <div className="kv"><span>Behavior</span><b>{clip.behavior ? `${clip.behavior.in} · ${clip.behavior.during} · ${clip.behavior.out}` : '—'} <button className="link" onClick={() => window.dispatchEvent(new CustomEvent('najhin:open-tab', { detail: { tab: 'behaviors' } }))}>edit</button></b></div>
    </Section>
  </>);
}

/* ---------- Clip Speed (Camtasia "Clip Speed") ---------- */
const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 8];
function SpeedProps({ clip }: { clip: Clip }) {
  const store = useStore(); const sel = useSelection(); const settings = useSettings();
  const [ripple, setRipple] = useState(true);
  const [custom, setCustom] = useState<string>('');
  const srcLenTicks = clip.durationTicks * clip.speed; // source material used
  const apply = (speed: number) => { if (!Number.isFinite(speed) || speed <= 0) return; store.beginBatch('Clip speed'); for (const id of sel) store.setClipSpeed(id, speed, { ripple }); store.endBatch(); };
  const applyDuration = (sec: number) => { if (!Number.isFinite(sec) || sec <= 0) return; store.beginBatch('Clip duration'); for (const id of sel) store.setClipDuration(id, Math.round(sec * TICKS_PER_SECOND), { ripple }); store.endBatch(); };
  const tc = (t: number) => formatTimecode(t, settings.fps);
  return (
    <Section title={<>Clip speed {Math.abs(clip.speed - 1) > 0.001 && <span className="badge">{clip.speed.toFixed(2)}×</span>}</>}>
      <Slider label="Speed" value={Math.log2(clip.speed)} min={-3} max={3} step={0.01} onChange={v => apply(Math.pow(2, v))} fmt={v => `${Math.pow(2, v).toFixed(2)}×`} />
      <div className="seg wrap">{SPEEDS.map(sp => <button key={sp} className={Math.abs(clip.speed - sp) < 0.005 ? 'on' : ''} onClick={() => apply(sp)}>{sp}×</button>)}</div>
      <div className="grid2">
        <label className="field col"><span>Custom multiplier</span><span className="field-input"><input type="number" min={0.05} max={16} step={0.05} placeholder={clip.speed.toFixed(2)} value={custom} onChange={e => setCustom(e.target.value)} onBlur={() => { if (custom) { apply(parseFloat(custom)); setCustom(''); } }} onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter') { apply(parseFloat(custom)); setCustom(''); } }} /><em>×</em></span></label>
        <label className="field col"><span>Target duration</span><span className="field-input"><input type="number" min={0.1} step={0.1} key={clip.durationTicks} defaultValue={(clip.durationTicks / TICKS_PER_SECOND).toFixed(2)} onBlur={e => { const v = parseFloat(e.target.value); if (Math.abs(v - clip.durationTicks / TICKS_PER_SECOND) > 0.005) applyDuration(v); }} onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} /><em>s</em></span></label>
      </div>
      <div className="kv"><span>Source material</span><b>{tc(srcLenTicks)} → on timeline {tc(clip.durationTicks)}</b></div>
      <Check label="Ripple following clips" checked={ripple} onChange={setRipple} hint="Shift later clips on the track so the change never overlaps or leaves a gap" />
      <Check label="Preserve audio pitch" checked={clip.preservePitch !== false} onChange={v => { for (const id of sel) store.updateClip(id, { preservePitch: v }, 'Pitch'); }} hint="On: tempo change only (atempo / preservesPitch). Off: classic chipmunk / slow-mo pitch shift" />
      <div className="bin-actions"><button className="btn small" disabled={Math.abs(clip.speed - 1) < 0.001} onClick={() => apply(1)}>Reset to 1×</button><button className="btn small" onClick={() => apply(clip.speed * 2)}>×2</button><button className="btn small" onClick={() => apply(clip.speed / 2)}>÷2</button></div>
    </Section>
  );
}

/* ---------- Audio ---------- */
function AudioProps({ clip }: { clip: Clip }) {
  const store = useStore(); const sel = useSelection();
  const fx = { gainDb: 0, noiseRemoval: false, noiseRemovalStrength: 0.5, normalize: false, compressor: false, pitchSemitones: 0, ...clip.audioFx };
  const upd = (patch: Partial<Clip>, label = 'Audio') => { for (const id of sel) store.updateClip(id, patch, label); };
  const setFx = (p: Partial<typeof fx>) => upd({ audioFx: { ...fx, ...p } }, 'Audio FX');
  return (<>
    <Section title="Level">
      <Slider label="Volume" value={clip.volume} min={0} max={2} step={0.01} onChange={v => upd({ volume: v }, 'Volume')} fmt={v => `${Math.round(v * 100)}%`} />
      <Slider label="Gain" value={fx.gainDb} min={-30} max={20} step={1} onChange={v => setFx({ gainDb: v })} fmt={v => `${v > 0 ? '+' : ''}${v} dB`} />
      <Check label="Mute clip" checked={clip.muted} onChange={v => upd({ muted: v }, 'Mute')} />
    </Section>
    <Section title="Fades">
      <div className="grid2">
        <Num label="Fade in" value={clip.fadeInTicks / TICKS_PER_SECOND} onChange={v => upd({ fadeInTicks: Math.round(Math.max(0, v) * TICKS_PER_SECOND) }, 'Fade')} step={0.1} min={0} unit="s" />
        <Num label="Fade out" value={clip.fadeOutTicks / TICKS_PER_SECOND} onChange={v => upd({ fadeOutTicks: Math.round(Math.max(0, v) * TICKS_PER_SECOND) }, 'Fade')} step={0.1} min={0} unit="s" />
      </div>
      <div className="seg">{[0, 0.5, 1, 2].map(s => <button key={s} onClick={() => upd({ fadeInTicks: s * TICKS_PER_SECOND, fadeOutTicks: s * TICKS_PER_SECOND }, 'Fade')}>{s ? `${s}s` : 'None'}</button>)}</div>
    </Section>
    <Section title="Enhancement">
      <Check label="Noise removal" checked={fx.noiseRemoval} onChange={v => setFx({ noiseRemoval: v })} hint="FFmpeg afftdn on export" />
      {fx.noiseRemoval && <Slider label="Strength" value={fx.noiseRemovalStrength} min={0} max={1} onChange={v => setFx({ noiseRemovalStrength: v })} fmt={v => `${Math.round(v * 100)}%`} />}
      <Check label="Normalize loudness (−16 LUFS)" checked={fx.normalize} onChange={v => setFx({ normalize: v })} />
      <Check label="Compressor" checked={fx.compressor} onChange={v => setFx({ compressor: v })} />
      <Slider label="Pitch" value={fx.pitchSemitones} min={-12} max={12} step={1} onChange={v => setFx({ pitchSemitones: v })} fmt={v => `${v > 0 ? '+' : ''}${v} st`} />
      <div className="bin-actions"><button className="btn small" onClick={() => upd({ audioFx: undefined, volume: 1, muted: false }, 'Reset audio')}>Reset audio</button></div>
    </Section>
  </>);
}

/* ---------- Text / Annotation ---------- */
function TextProps({ clip }: { clip: Clip }) {
  const store = useStore(); const sel = useSelection();
  const upd = (patch: Partial<Clip>, label = 'Edit') => { for (const id of sel) store.updateClip(id, patch, label); };
  if (clip.annotation) {
    const a = clip.annotation; const set = (p: Partial<typeof a>) => upd({ annotation: { ...a, ...p } }, 'Annotation');
    const hasText = !['line', 'arrow', 'blur', 'pixelate', 'sketch', 'keystroke'].includes(a.kind);
    const hasFill = !['blur', 'pixelate', 'sketch', 'line', 'arrow'].includes(a.kind);
    const hasStroke = !['blur', 'pixelate', 'highlight', 'spotlight'].includes(a.kind);
    return (<>
      <Section title={KIND_LABEL[a.kind]}>
        {a.kind === 'keystroke' && <label className="field col"><span>Keys (separate with +)</span><input value={a.keys ?? ''} onChange={e => set({ keys: e.target.value })} onKeyDown={e => e.stopPropagation()} placeholder="Ctrl+Shift+S" /></label>}
        {hasText && <label className="field col"><span>Text</span><textarea rows={2} value={a.text ?? ''} onChange={e => set({ text: e.target.value })} onKeyDown={e => e.stopPropagation()} placeholder="Text…" /></label>}
        {(hasText || a.kind === 'keystroke') && <Slider label="Font size" value={a.fontSize ?? 28} min={10} max={160} step={1} onChange={v => set({ fontSize: v })} fmt={v => `${v}`} />}
        {(hasText || a.kind === 'keystroke') && <Color label="Text colour" value={a.textColor ?? '#ffffff'} onChange={v => set({ textColor: v })} />}
        {a.kind === 'sketch' && <>
          <label className="field"><span>Shape</span><select value={a.sketchShape ?? 'rectangle'} onChange={e => set({ sketchShape: e.target.value as any })}>{['rectangle', 'ellipse', 'arrow', 'underline', 'check'].map(s => <option key={s}>{s}</option>)}</select></label>
          <Slider label="Draw time" value={(a.sketchDurationTicks ?? TICKS_PER_SECOND) / TICKS_PER_SECOND} min={0.2} max={5} step={0.1} onChange={v => set({ sketchDurationTicks: Math.round(v * TICKS_PER_SECOND) })} fmt={v => `${v.toFixed(1)} s`} />
        </>}
      </Section>
      <Section title="Shape">
        <div className="grid2">
          <Num label="X" value={a.x * 100} onChange={v => set({ x: v / 100 })} step={1} unit="%" />
          <Num label="Y" value={a.y * 100} onChange={v => set({ y: v / 100 })} step={1} unit="%" />
          <Num label="Width" value={a.w * 100} onChange={v => set({ w: v / 100 })} step={1} unit="%" />
          <Num label="Height" value={a.h * 100} onChange={v => set({ h: v / 100 })} step={1} unit="%" />
        </div>
        {hasFill && <Color label="Fill" value={a.fill} onChange={v => set({ fill: v + alphaOf(a.fill) })} allowNone onNone={() => set({ fill: '#00000000' })} />}
        {hasFill && <Slider label="Fill opacity" value={parseInt(alphaOf(a.fill) || 'ff', 16) / 255} min={0} max={1} onChange={v => set({ fill: toHex(a.fill) + Math.round(v * 255).toString(16).padStart(2, '0') })} fmt={v => `${Math.round(v * 100)}%`} />}
        {hasStroke && <>
          <Color label="Border" value={a.stroke} onChange={v => set({ stroke: v })} />
          <Slider label="Border width" value={a.strokeWidth} min={0} max={24} step={1} onChange={v => set({ strokeWidth: v })} fmt={v => `${v}px`} />
        </>}
        {(a.kind === 'rectangle' || a.kind === 'callout') && <Slider label="Corner radius" value={a.cornerRadius ?? 8} min={0} max={60} step={1} onChange={v => set({ cornerRadius: v })} fmt={v => `${v}px`} />}
        {a.kind === 'blur' && <Slider label="Blur radius" value={a.blurRadius ?? 12} min={2} max={60} step={1} onChange={v => set({ blurRadius: v })} fmt={v => `${v}px`} />}
        {a.kind === 'pixelate' && <Slider label="Block size" value={a.blurRadius ?? 16} min={4} max={80} step={2} onChange={v => set({ blurRadius: v })} fmt={v => `${v}px`} />}
        {a.kind === 'callout' && <div className="grid2">
          <Num label="Tail X" value={(a.tailX ?? 0.4) * 100} onChange={v => set({ tailX: v / 100 })} step={1} unit="%" />
          <Num label="Tail Y" value={(a.tailY ?? 0.7) * 100} onChange={v => set({ tailY: v / 100 })} step={1} unit="%" />
        </div>}
        <div className="bin-actions"><button className="btn small" onClick={() => set({ x: 0.3, y: 0.3, w: 0.4, h: 0.25 })}>Reset size</button><button className="btn small" onClick={() => set({ x: 0.5 - a.w / 2, y: 0.5 - a.h / 2 })}>Center</button></div>
      </Section>
      <Section title="Effects">
        <Slider label="Opacity" value={clip.transform.opacity} min={0} max={1} onChange={v => upd({ transform: { ...clip.transform, opacity: v } })} fmt={v => `${Math.round(v * 100)}%`} />
        <div className="grid2">
          <Num label="Fade in" value={clip.fadeInTicks / TICKS_PER_SECOND} onChange={v => upd({ fadeInTicks: Math.round(Math.max(0, v) * TICKS_PER_SECOND) })} step={0.1} min={0} unit="s" />
          <Num label="Fade out" value={clip.fadeOutTicks / TICKS_PER_SECOND} onChange={v => upd({ fadeOutTicks: Math.round(Math.max(0, v) * TICKS_PER_SECOND) })} step={0.1} min={0} unit="s" />
        </div>
      </Section>
    </>);
  }
  const t = clip.text!; const set = (p: Partial<typeof t>) => upd({ text: { ...t, ...p } }, 'Text');
  return (<>
    <Section title="Text">
      <label className="field col"><span>Content</span><textarea rows={3} value={t.content} onChange={e => set({ content: e.target.value })} onKeyDown={e => e.stopPropagation()} /></label>
      <label className="field"><span>Font</span><select value={t.fontFamily} onChange={e => set({ fontFamily: e.target.value })}>{['Inter', 'Arial', 'Georgia', 'Impact', 'Courier New', 'Trebuchet MS', 'Verdana', 'Times New Roman', 'Comic Sans MS'].map(f => <option key={f}>{f}</option>)}</select></label>
      <Slider label="Size" value={t.fontSize} min={12} max={240} step={2} onChange={v => set({ fontSize: v })} fmt={v => `${v}`} />
      <label className="field"><span>Align</span><div className="seg">{(['left', 'center', 'right'] as const).map(a => <button key={a} className={t.align === a ? 'on' : ''} onClick={() => set({ align: a })}>{a === 'left' ? '⇤' : a === 'center' ? '↔' : '⇥'}</button>)}</div></label>
      <Color label="Colour" value={t.color} onChange={v => set({ color: v })} />
      <Color label="Background" value={t.background ?? '#000000'} onChange={v => set({ background: v + 'aa' })} allowNone onNone={() => set({ background: undefined })} />
    </Section>
    <Section title="Position">
      <div className="grid2">
        <Num label="X" value={clip.transform.x * 100} onChange={v => upd({ transform: { ...clip.transform, x: v / 100 } })} step={1} unit="%" />
        <Num label="Y" value={clip.transform.y * 100} onChange={v => upd({ transform: { ...clip.transform, y: v / 100 } })} step={1} unit="%" />
      </div>
      <Slider label="Scale" value={clip.transform.scale} min={0.1} max={4} onChange={v => upd({ transform: { ...clip.transform, scale: v } })} fmt={v => `${Math.round(v * 100)}%`} />
      <Slider label="Rotation" value={clip.transform.rotation} min={-180} max={180} step={1} onChange={v => upd({ transform: { ...clip.transform, rotation: v } })} fmt={v => `${v}°`} />
      <Slider label="Opacity" value={clip.transform.opacity} min={0} max={1} onChange={v => upd({ transform: { ...clip.transform, opacity: v } })} fmt={v => `${Math.round(v * 100)}%`} />
      <div className="seg">{([['Top', 0.7], ['Middle', 0], ['Lower third', -0.65], ['Bottom', -0.82]] as const).map(([l, y]) => <button key={l} onClick={() => upd({ transform: { ...clip.transform, y } })}>{l}</button>)}</div>
    </Section>
  </>);
}

/* ---------- Effects (Visual FX stack) ---------- */
function EffectsProps({ clip }: { clip: Clip }) {
  const store = useStore(); const sel = useSelection();
  const fx: VisualFx = clip.visualFx ?? {};
  const set = (p: Partial<VisualFx>, label = 'Visual FX') => { for (const id of sel) { const c = store.getDocument().clips[id]; store.updateClip(id, { visualFx: { ...c.visualFx, ...p } }, label); } };
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const tog = (k: string) => setOpen(o => ({ ...o, [k]: !o[k] }));
  const rc = { ...FX_DEFAULTS.removeColor, enabled: false, ...fx.removeColor }; const rpc = { ...FX_DEFAULTS.replaceColor, enabled: false, ...fx.replaceColor }; const ca = { ...FX_DEFAULTS.colorAdjust, ...fx.colorAdjust }; const bd = { ...FX_DEFAULTS.border, enabled: false, ...fx.border }; const sh = { ...FX_DEFAULTS.dropShadow, enabled: false, ...fx.dropShadow }; const gl = { ...FX_DEFAULTS.glow, enabled: false, ...fx.glow }; const mk = { shape: 'none' as const, inset: 0, feather: 0, invert: false, ...fx.mask };
  const Head = (label: string, on: boolean, onToggle: (v: boolean) => void) => <><input type="checkbox" checked={on} onChange={e => onToggle(e.target.checked)} onClick={e => e.stopPropagation()} /> {label}</>;
  return (<>
    <div className="pane-toolbar"><span className="dim">Effect stack</span><span className="spacer" /><button className="btn small" onClick={() => window.dispatchEvent(new CustomEvent('najhin:open-tab', { detail: { tab: 'visualfx' } }))}>＋ Add effect</button><button className="btn small" disabled={!clip.visualFx} onClick={() => { for (const id of sel) store.updateClip(id, { visualFx: undefined }, 'Remove effects'); }}>Clear</button></div>
    <Section title={Head('Remove a color (chroma key)', rc.enabled, v => set({ removeColor: { ...rc, enabled: v } }))} collapsed={!open.rc && !rc.enabled} onToggle={() => tog('rc')}>
      <label className="field"><span>Key colour</span><span className="field-input"><input type="color" value={toHex(rc.color)} onChange={e => set({ removeColor: { ...rc, color: e.target.value, enabled: true } })} /><code className="dim">{toHex(rc.color)}</code><EyeBtn onPick={hex => set({ removeColor: { ...rc, color: hex, enabled: true } })} /></span></label>
      <div className="seg">{[['#00ff00', 'Green'], ['#0000ff', 'Blue'], ['#ffffff', 'White'], ['#000000', 'Black']].map(([c, l]) => <button key={c} onClick={() => set({ removeColor: { ...rc, color: c, enabled: true } })}>{l}</button>)}</div>
      <Slider label="Similarity / tolerance" value={rc.tolerance} min={0} max={1} onChange={v => set({ removeColor: { ...rc, tolerance: v } })} fmt={v => `${Math.round(v * 100)}%`} />
      <Slider label="Softness / edge feather" value={rc.softness} min={0} max={1} onChange={v => set({ removeColor: { ...rc, softness: v } })} fmt={v => `${Math.round(v * 100)}%`} />
      <Check label="Defringe (de-spill edges)" checked={rc.defringe} onChange={v => set({ removeColor: { ...rc, defringe: v } })} />
    </Section>
    <Section title={Head('Replace a color (color swap)', rpc.enabled, v => set({ replaceColor: { ...rpc, enabled: v } }))} collapsed={!open.rp && !rpc.enabled} onToggle={() => tog('rp')}>
      <label className="field"><span>Source colour</span><span className="field-input"><input type="color" value={toHex(rpc.from)} onChange={e => set({ replaceColor: { ...rpc, from: e.target.value, enabled: true } })} /><code className="dim">{toHex(rpc.from)}</code><EyeBtn onPick={hex => set({ replaceColor: { ...rpc, from: hex, enabled: true } })} /></span></label>
      <label className="field"><span>Target colour</span><span className="field-input"><input type="color" value={toHex(rpc.to)} onChange={e => set({ replaceColor: { ...rpc, to: e.target.value, enabled: true } })} /><code className="dim">{toHex(rpc.to)}</code><EyeBtn onPick={hex => set({ replaceColor: { ...rpc, to: hex, enabled: true } })} /></span></label>
      <div className="seg">{[['#0000ff', '#22c55e', 'Blue→Green'], ['#0000ff', '#ec4899', 'Blue→Pink'], ['#ef4444', '#3b82f6', 'Red→Blue'], ['#22c55e', '#f59e0b', 'Green→Orange']].map(([f, t, l]) => <button key={l} onClick={() => set({ replaceColor: { ...rpc, from: f, to: t, enabled: true } })}>{l}</button>)}</div>
      <Slider label="Tolerance" value={rpc.tolerance} min={0} max={1} onChange={v => set({ replaceColor: { ...rpc, tolerance: v } })} fmt={v => `${Math.round(v * 100)}%`} />
      <Slider label="Smoothness" value={rpc.smoothness} min={0} max={1} onChange={v => set({ replaceColor: { ...rpc, smoothness: v } })} fmt={v => `${Math.round(v * 100)}%`} />
      <div className="bin-actions"><button className="btn small" onClick={() => set({ replaceColor: { ...rpc, from: rpc.to, to: rpc.from } })}>⇄ Swap</button></div>
    </Section>
    <Section title={Head('Color adjustment', !!fx.colorAdjust, v => set({ colorAdjust: v ? ca : undefined }))} collapsed={!open.ca && !fx.colorAdjust} onToggle={() => tog('ca')}>
      <Slider label="Brightness" value={ca.brightness} min={-1} max={1} onChange={v => set({ colorAdjust: { ...ca, brightness: v } })} />
      <Slider label="Contrast" value={ca.contrast} min={-1} max={1} onChange={v => set({ colorAdjust: { ...ca, contrast: v } })} />
      <Slider label="Saturation" value={ca.saturation} min={-1} max={1} onChange={v => set({ colorAdjust: { ...ca, saturation: v } })} />
      <Slider label="Temperature" value={ca.temperature} min={-1} max={1} onChange={v => set({ colorAdjust: { ...ca, temperature: v } })} fmt={v => (v > 0 ? `warm ${Math.round(v * 100)}` : v < 0 ? `cool ${Math.round(-v * 100)}` : 'neutral')} />
      <Slider label="Hue" value={ca.hue} min={-180} max={180} step={1} onChange={v => set({ colorAdjust: { ...ca, hue: v } })} fmt={v => `${v}°`} />
      <div className="bin-actions"><button className="btn small" onClick={() => set({ colorAdjust: FX_DEFAULTS.colorAdjust })}>Reset</button></div>
    </Section>
    <Section title={Head('Color LUT / look', !!fx.lut && fx.lut.id !== 'none', v => set({ lut: v ? { id: 'cinematic', intensity: 1 } : undefined }))} collapsed={!open.lut && !fx.lut} onToggle={() => tog('lut')}>
      <label className="field"><span>Look</span><select value={fx.lut?.id ?? 'none'} onChange={e => set({ lut: { id: e.target.value, intensity: fx.lut?.intensity ?? 1 } })}>{LUT_PRESETS.map(l => <option key={l.id} value={l.id}>{l.label}</option>)}</select></label>
      <Slider label="Intensity" value={fx.lut?.intensity ?? 1} min={0} max={1} onChange={v => set({ lut: { id: fx.lut?.id ?? 'cinematic', intensity: v } })} fmt={v => `${Math.round(v * 100)}%`} />
    </Section>
    <Section title={Head('Border', bd.enabled, v => set({ border: { ...bd, enabled: v } }))} collapsed={!open.bd && !bd.enabled} onToggle={() => tog('bd')}>
      <Slider label="Width" value={bd.width} min={1} max={60} step={1} onChange={v => set({ border: { ...bd, width: v } })} fmt={v => `${v}px`} />
      <Color label="Colour" value={bd.color} onChange={v => set({ border: { ...bd, color: v } })} />
      <Slider label="Corner radius" value={bd.radius} min={0} max={120} step={1} onChange={v => set({ border: { ...bd, radius: v } })} fmt={v => `${v}px`} />
    </Section>
    <Section title={Head('Drop shadow', sh.enabled, v => set({ dropShadow: { ...sh, enabled: v } }))} collapsed={!open.sh && !sh.enabled} onToggle={() => tog('sh')}>
      <Slider label="Blur" value={sh.blur} min={0} max={100} step={1} onChange={v => set({ dropShadow: { ...sh, blur: v } })} fmt={v => `${v}px`} />
      <div className="grid2"><Num label="Offset X" value={sh.offsetX} onChange={v => set({ dropShadow: { ...sh, offsetX: v } })} step={1} unit="px" /><Num label="Offset Y" value={sh.offsetY} onChange={v => set({ dropShadow: { ...sh, offsetY: v } })} step={1} unit="px" /></div>
      <Slider label="Opacity" value={sh.opacity} min={0} max={1} onChange={v => set({ dropShadow: { ...sh, opacity: v } })} fmt={v => `${Math.round(v * 100)}%`} />
      <Color label="Colour" value={sh.color} onChange={v => set({ dropShadow: { ...sh, color: v } })} />
    </Section>
    <Section title={Head('Glow', gl.enabled, v => set({ glow: { ...gl, enabled: v } }))} collapsed={!open.gl && !gl.enabled} onToggle={() => tog('gl')}>
      <Color label="Colour" value={gl.color} onChange={v => set({ glow: { ...gl, color: v } })} />
      <Slider label="Strength" value={gl.strength} min={0} max={1} onChange={v => set({ glow: { ...gl, strength: v } })} fmt={v => `${Math.round(v * 100)}%`} />
    </Section>
    <Section title={Head('Mask', mk.shape !== 'none', v => set({ mask: { ...mk, shape: v ? 'roundrect' : 'none' } }))} collapsed={!open.mk && mk.shape === 'none'} onToggle={() => tog('mk')}>
      <label className="field"><span>Shape</span><div className="seg">{(['none', 'rectangle', 'roundrect', 'ellipse'] as const).map(s => <button key={s} className={mk.shape === s ? 'on' : ''} onClick={() => set({ mask: { ...mk, shape: s } })}>{s === 'roundrect' ? 'rounded' : s}</button>)}</div></label>
      <Slider label="Inset" value={mk.inset} min={0} max={0.45} step={0.01} onChange={v => set({ mask: { ...mk, inset: v } })} fmt={v => `${Math.round(v * 100)}%`} />
      <Check label="Invert (cut-out)" checked={mk.invert} onChange={v => set({ mask: { ...mk, invert: v } })} />
    </Section>
    <Section title="Device frame">
      <div className="seg">{(['none', 'browser', 'laptop', 'phone'] as const).map(d => <button key={d} className={(fx.deviceFrame ?? 'none') === d ? 'on' : ''} onClick={() => set({ deviceFrame: d })}>{d}</button>)}</div>
    </Section>
  </>);
}

/* ---------- Cursor ---------- */
function CursorProps({ clip }: { clip: Clip }) {
  const store = useStore(); const sel = useSelection();
  const fx: CursorFx = { ...CURSOR_DEFAULT, ...clip.cursorFx };
  const set = (p: Partial<CursorFx>) => { for (const id of sel) { const c = store.getDocument().clips[id]; store.updateClip(id, { cursorFx: { ...CURSOR_DEFAULT, ...c.cursorFx, ...p } }, 'Cursor FX'); } };
  const hl = { enabled: false, color: '#fde047', size: 1.6, opacity: 0.45, ...fx.highlight }; const mg = { enabled: false, scale: 1.8, size: 1.5, ...fx.magnify }; const sp = { enabled: false, dim: 0.55, size: 2, ...fx.spotlight }; const ck = { kind: 'none' as const, color: '#ef4444', size: 1.4, leftOnly: false, ...fx.clickEffect };
  const n = clip.cursorData?.length ?? 0;
  return (<>
    <div className="pane-toolbar"><span className="dim">{n ? `${n} cursor samples` : 'No cursor telemetry on this clip'}</span><span className="spacer" /><button className="btn small" onClick={() => window.dispatchEvent(new CustomEvent('najhin:open-tab', { detail: { tab: 'cursorfx' } }))}>＋ Add</button><button className="btn small" disabled={!clip.cursorFx} onClick={() => { for (const id of sel) store.updateClip(id, { cursorFx: undefined }, 'Remove cursor fx'); }}>Clear</button></div>
    <Section title="Cursor">
      <Slider label="Size" value={fx.size} min={0} max={4} step={0.1} onChange={v => set({ size: v })} fmt={v => `${v.toFixed(1)}×`} />
      <Slider label="Smoothing" value={fx.smoothing} min={0} max={1} onChange={v => set({ smoothing: v })} fmt={v => `${Math.round(v * 100)}%`} />
      <Check label="Hide cursor" checked={fx.hidden} onChange={v => set({ hidden: v })} />
    </Section>
    <Section title={<><input type="checkbox" checked={hl.enabled} onChange={e => set({ highlight: { ...hl, enabled: e.target.checked } })} /> Highlight</>}>
      <Color label="Colour" value={hl.color} onChange={v => set({ highlight: { ...hl, color: v, enabled: true } })} />
      <Slider label="Size" value={hl.size} min={0.5} max={5} step={0.1} onChange={v => set({ highlight: { ...hl, size: v } })} />
      <Slider label="Opacity" value={hl.opacity} min={0} max={1} onChange={v => set({ highlight: { ...hl, opacity: v } })} fmt={v => `${Math.round(v * 100)}%`} />
    </Section>
    <Section title={<><input type="checkbox" checked={mg.enabled} onChange={e => set({ magnify: { ...mg, enabled: e.target.checked } })} /> Magnify</>}>
      <Slider label="Zoom" value={mg.scale} min={1.2} max={4} step={0.1} onChange={v => set({ magnify: { ...mg, scale: v } })} fmt={v => `${v.toFixed(1)}×`} />
      <Slider label="Size" value={mg.size} min={0.5} max={4} step={0.1} onChange={v => set({ magnify: { ...mg, size: v } })} />
    </Section>
    <Section title={<><input type="checkbox" checked={sp.enabled} onChange={e => set({ spotlight: { ...sp, enabled: e.target.checked } })} /> Spotlight</>}>
      <Slider label="Dim" value={sp.dim} min={0} max={0.95} onChange={v => set({ spotlight: { ...sp, dim: v } })} fmt={v => `${Math.round(v * 100)}%`} />
      <Slider label="Size" value={sp.size} min={0.5} max={6} step={0.1} onChange={v => set({ spotlight: { ...sp, size: v } })} />
    </Section>
    <Section title="Click effect">
      <div className="seg">{(['none', 'ring', 'ripple', 'burst'] as const).map(k => <button key={k} className={ck.kind === k ? 'on' : ''} onClick={() => set({ clickEffect: { ...ck, kind: k } })}>{k}</button>)}</div>
      <Color label="Colour" value={ck.color} onChange={v => set({ clickEffect: { ...ck, color: v } })} />
      <Slider label="Size" value={ck.size} min={0.5} max={4} step={0.1} onChange={v => set({ clickEffect: { ...ck, size: v } })} />
      <Check label="Left clicks only" checked={ck.leftOnly} onChange={v => set({ clickEffect: { ...ck, leftOnly: v } })} />
      <Check label="Click sound (desktop export)" checked={!!fx.clickSound?.enabled} onChange={v => set({ clickSound: { enabled: v, volume: fx.clickSound?.volume ?? 0.6 } })} />
    </Section>
  </>);
}

/* ---------- Track / project (nothing selected) ---------- */
function TrackProps() {
  const store = useStore(); const tracks = useTracks(); const settings = useDoc(p => p.settings); const markers = useDoc(p => p.markers); const captions = useDoc(p => p.captions ?? []);
  const activeId = useTransient(t => t.activeTrackId); const active = tracks.find(t => t.id === activeId);
  const dur = store.durationTicks();
  return (
    <aside id="inspector" className="inspector">
      <header className="pane-title">Properties</header>
      <div className="pane-scroll insp-body">
        {active && (
          <Section title={`Track: ${active.name}`} right={<button className="btn small" onClick={() => store.setActiveTrack(undefined)}>✕</button>}>
            <label className="field col"><span>Name</span><input defaultValue={active.name} key={active.id} onBlur={e => store.renameTrack(active.id, e.target.value.trim() || active.name)} onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} /></label>
            <div className="kv"><span>Kind</span><b>{active.kind}</b></div>
            <div className="kv"><span>Clips</span><b>{store.clipIdsOnTrack(active.id).length} <button className="link" onClick={() => store.select(store.clipIdsOnTrack(active.id))}>select all</button></b></div>
            <Check label="Locked" checked={active.locked} onChange={v => store.setTrackFlag(active.id, 'locked', v)} />
            {active.kind !== 'overlay' && <Check label="Muted" checked={active.muted} onChange={v => store.setTrackFlag(active.id, 'muted', v)} />}
            {active.kind !== 'audio' && <Check label="Hidden (disabled)" checked={active.hidden} onChange={v => store.setTrackFlag(active.id, 'hidden', v)} />}
            <Check label="Solo" checked={active.solo} onChange={v => store.setTrackFlag(active.id, 'solo', v)} />
            <Slider label="Height" value={active.height} min={36} max={240} step={4} onChange={v => store.setTrackHeight(active.id, v)} fmt={v => `${v}px`} />
            <div className="bin-actions"><button className="btn small" onClick={() => store.duplicateTrack(active.id)}>Duplicate</button><button className="btn small danger" onClick={() => { if (confirm(`Remove track "${active.name}"?`)) store.removeTrack(active.id); }}>Delete track</button></div>
          </Section>
        )}
        <Section title="Project" right={<button className="btn small" onClick={() => runCommand('file.projectSettings')}>Edit…</button>}>
          <div className="kv"><span>Name</span><b>{settings.name}</b></div>
          <div className="kv"><span>Canvas</span><b>{settings.width}×{settings.height} ({settings.aspect ?? '—'})</b></div>
          <div className="kv"><span>Frame rate</span><b>{(settings.fps.num / settings.fps.den).toFixed(2)} fps</b></div>
          <div className="kv"><span>Duration</span><b>{(dur / TICKS_PER_SECOND).toFixed(2)} s</b></div>
          <div className="kv"><span>Markers / captions</span><b>{markers.length} / {captions.length}</b></div>
        </Section>
        <Section title="Tracks">
          {[...tracks].reverse().map(t => (
            <div key={t.id} className={`track-row ${activeId === t.id ? 'active' : ''}`} onClick={() => store.setActiveTrack(t.id)}>
              <span className={`dot ${t.kind}`} /> <span className="track-name">{t.name}</span>
              <button className={`chip ${t.locked ? 'on' : ''}`} onClick={e => { e.stopPropagation(); store.setTrackFlag(t.id, 'locked', !t.locked); }}>🔒</button>
              <button className={`chip ${t.muted ? 'on' : ''}`} onClick={e => { e.stopPropagation(); store.setTrackFlag(t.id, 'muted', !t.muted); }}>🔈</button>
              <button className={`chip ${t.hidden ? 'on' : ''}`} onClick={e => { e.stopPropagation(); store.setTrackFlag(t.id, 'hidden', !t.hidden); }}>👁</button>
              <button className="chip danger" title="Remove track" onClick={e => { e.stopPropagation(); if (confirm(`Remove track "${t.name}" and its clips?`)) store.removeTrack(t.id); }}>✕</button>
            </div>
          ))}
          <div className="bin-actions"><button className="btn small" onClick={() => store.addTrack('video')}>+ Video</button><button className="btn small" onClick={() => store.addTrack('audio')}>+ Audio</button><button className="btn small" onClick={() => store.addTrack('overlay')}>+ Annotation</button></div>
        </Section>
        <p className="hint">Select a clip on the timeline or canvas to edit its Visual, Audio, Text, Effects or Cursor properties. Click a track header to edit the track.</p>
      </div>
    </aside>
  );
}
