/**
 * Shared compositor: the SAME draw functions are used by the live Preview and by
 * the browser exporter (WebExporter) → what you see is exactly what you export.
 *
 * Pipeline per visual clip:  source (video/image) → crop → VisualFx.removeColor (chroma key, offscreen)
 *   → transform (x/y/scale/rotation, keyframes+behaviors) → mask → filter (color adjust / LUT) → border/shadow/glow
 *   → device frame → transitions → CursorFx overlay (recordings with telemetry) → selection handles (preview only)
 * Then: annotations & text overlays → captions (project-level).
 */
import { type Clip, type Annotation, type Project, type MediaAsset, type VisualFx, type CursorFx, type CursorSample, type Caption, type CaptionStyle, TICKS_PER_SECOND } from '@najhin/shared-types';
import { evaluateTransform, DEFAULT_CAPTION_STYLE } from '@najhin/timeline-engine';

/* ---------- helpers ---------- */
export const clamp01 = (v: number, max = 1) => Math.max(0, Math.min(max, v));
export const dbToLin = (db: number) => Math.pow(10, db / 20);
type Source = HTMLVideoElement | HTMLImageElement | HTMLCanvasElement;
const srcW = (s: Source) => (s as HTMLVideoElement).videoWidth || (s as HTMLImageElement).naturalWidth || (s as HTMLCanvasElement).width;
const srcH = (s: Source) => (s as HTMLVideoElement).videoHeight || (s as HTMLImageElement).naturalHeight || (s as HTMLCanvasElement).height;

export function fadeAlpha(clip: Clip, playhead: number): number {
  const local = playhead - clip.startTicks; let a = 1;
  if (clip.fadeInTicks > 0 && local < clip.fadeInTicks) a = Math.min(a, local / clip.fadeInTicks);
  const toEnd = clip.durationTicks - local;
  if (clip.fadeOutTicks > 0 && toEnd < clip.fadeOutTicks) a = Math.min(a, toEnd / clip.fadeOutTicks);
  if (clip.transitionIn && local < clip.transitionIn.durationTicks) a = Math.min(a, local / clip.transitionIn.durationTicks);
  if (clip.transitionOut && toEnd < clip.transitionOut.durationTicks) a = Math.min(a, toEnd / clip.transitionOut.durationTicks);
  return Math.max(0, Math.min(1, a));
}

/** Geometry of a visual clip on the canvas (centre, drawn size, rotation) — single source of truth for drawing AND hit-testing. */
export function clipGeometry(clip: Clip, canvas: { width: number; height: number }, ph: number, source?: Source | { w: number; h: number }) {
  const W = canvas.width, H = canvas.height; const t = evaluateTransform(clip, ph);
  const crop = { left: 0, top: 0, right: 0, bottom: 0, ...clip.crop };
  const sw = source ? ('w' in source ? source.w : srcW(source)) : 1920, sh = source ? ('h' in source ? source.h : srcH(source)) : 1080;
  const s = Math.min(W / sw, H / sh) * t.scale;
  const dw = sw * (1 - crop.left - crop.right) * s, dh = sh * (1 - crop.top - crop.bottom) * s;
  return { cx: W / 2 + (t.x * W) / 2, cy: H / 2 - (t.y * H) / 2, dw, dh, rot: (t.rotation * Math.PI) / 180, t, crop, sw, sh };
}

/** Axis-aligned bounding box (canvas px) — for hit-testing. Rotated clips use the rotated corners' AABB. */
export function clipBox(clip: Clip, canvas: HTMLCanvasElement, ph: number, source?: Source | { w: number; h: number }) {
  if (clip.annotation) { const a = clip.annotation; return { x: a.x * canvas.width, y: a.y * canvas.height, w: a.w * canvas.width, h: a.h * canvas.height }; }
  const g = clipGeometry(clip, canvas, ph, source);
  const c = Math.abs(Math.cos(g.rot)), s = Math.abs(Math.sin(g.rot)); const w = g.dw * c + g.dh * s, h = g.dw * s + g.dh * c;
  return { x: g.cx - w / 2, y: g.cy - h / 2, w, h };
}

/* ---------- Visual FX ---------- */
export const LUT_PRESETS: { id: string; label: string; filter: string }[] = [
  { id: 'none', label: 'None', filter: '' },
  { id: 'cinematic', label: 'Cinematic', filter: 'contrast(1.12) saturate(0.85) sepia(0.12)' },
  { id: 'warm', label: 'Warm', filter: 'sepia(0.25) saturate(1.2) brightness(1.03)' },
  { id: 'cool', label: 'Cool', filter: 'hue-rotate(-12deg) saturate(1.1) brightness(1.02)' },
  { id: 'bw', label: 'Black & white', filter: 'grayscale(1) contrast(1.1)' },
  { id: 'vintage', label: 'Vintage', filter: 'sepia(0.45) contrast(0.9) brightness(1.05) saturate(0.8)' },
  { id: 'vivid', label: 'Vivid', filter: 'saturate(1.5) contrast(1.08)' },
  { id: 'fade', label: 'Faded film', filter: 'contrast(0.85) brightness(1.1) saturate(0.7)' },
  { id: 'noir', label: 'Noir', filter: 'grayscale(1) contrast(1.4) brightness(0.9)' },
];
export function cssFilterFor(fx?: VisualFx): string {
  if (!fx) return '';
  const parts: string[] = [];
  const c = fx.colorAdjust;
  if (c) { if (c.brightness) parts.push(`brightness(${1 + c.brightness})`); if (c.contrast) parts.push(`contrast(${1 + c.contrast})`); if (c.saturation) parts.push(`saturate(${1 + c.saturation})`); if (c.hue) parts.push(`hue-rotate(${c.hue}deg)`); if (c.temperature) parts.push(c.temperature > 0 ? `sepia(${c.temperature * 0.4})` : `hue-rotate(${c.temperature * 20}deg)`); }
  if (fx.lut && fx.lut.id !== 'none') { const l = LUT_PRESETS.find(x => x.id === fx.lut!.id); if (l?.filter) parts.push(fx.lut.intensity >= 0.99 ? l.filter : scaleFilter(l.filter, fx.lut.intensity)); }
  return parts.join(' ');
}
function scaleFilter(f: string, k: number) { return f.replace(/(\w+)\(([-\d.]+)(deg)?\)/g, (_m, fn, v, unit) => fn === 'hue-rotate' ? `${fn}(${+v * k}deg)` : fn === 'grayscale' || fn === 'sepia' ? `${fn}(${+v * k})` : `${fn}(${1 + (+v - 1) * k}${unit ?? ''})`); }

const keyCanvas = typeof document !== 'undefined' ? document.createElement('canvas') : null;
const hexRgb = (c: string): [number, number, number] | null => { const m = c.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i); return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null; };
function rgb2hsl(r: number, g: number, b: number): [number, number, number] { r /= 255; g /= 255; b /= 255; const mx = Math.max(r, g, b), mn = Math.min(r, g, b); let h = 0, s = 0; const l = (mx + mn) / 2; if (mx !== mn) { const d = mx - mn; s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn); h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h /= 6; } return [h, s, l]; }
function hsl2rgb(h: number, s: number, l: number): [number, number, number] { if (s === 0) { const v = Math.round(l * 255); return [v, v, v]; } const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q; const f = (t: number) => { t = ((t % 1) + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; }; return [Math.round(f(h + 1 / 3) * 255), Math.round(f(h) * 255), Math.round(f(h - 1 / 3) * 255)]; }
/** Hue distance in 0..0.5 (circular) */
const hueDist = (a: number, b: number) => { const d = Math.abs(a - b); return Math.min(d, 1 - d); };

/**
 * Per-pixel colour pass on an offscreen canvas: Remove a Color (chroma key → alpha) and/or Replace Color
 * (hue/sat/light shift toward the target, shading preserved). Returns the processed canvas (≤ 960 px wide for
 * interactive speed; export calls it at full output size) or null when nothing is enabled / the source is tainted.
 * Mirrors FFmpeg: chromakey=color:similarity:blend  ·  replace = hue-rotate on a hue-keyed mask (geq / colorkey+hue).
 */
export function colorPass(src: Source, sx: number, sy: number, sw: number, sh: number, fx: VisualFx, maxW = 960): HTMLCanvasElement | null {
  const rc = fx.removeColor?.enabled ? fx.removeColor : null; const rp = fx.replaceColor?.enabled ? fx.replaceColor : null;
  if (!keyCanvas || (!rc && !rp) || sw < 2 || sh < 2) return null;
  const scale = Math.min(1, maxW / sw); const w = Math.max(2, Math.round(sw * scale)), h = Math.max(2, Math.round(sh * scale));
  keyCanvas.width = w; keyCanvas.height = h; const kc = keyCanvas.getContext('2d', { willReadFrequently: true })!;
  kc.drawImage(src, sx, sy, sw, sh, 0, 0, w, h);
  let img: ImageData; try { img = kc.getImageData(0, 0, w, h); } catch { return null; } // tainted cross-origin source
  const d = img.data;
  const key = rc ? hexRgb(rc.color) : null; const tol = rc ? 30 + rc.tolerance * 170 : 0, soft = rc ? Math.max(1, rc.softness * 120) : 1;
  const from = rp ? hexRgb(rp.from) : null, to = rp ? hexRgb(rp.to) : null;
  let fh = 0, fs = 0, fl = 0, th = 0, ts = 0, tl = 0, hueTol = 0, hueSoft = 0;
  if (from && to) { [fh, fs, fl] = rgb2hsl(...from); [th, ts, tl] = rgb2hsl(...to); hueTol = 0.02 + rp!.tolerance * 0.18; hueSoft = 0.005 + rp!.smoothness * 0.12; }
  for (let i = 0; i < d.length; i += 4) {
    let r = d[i], g = d[i + 1], b = d[i + 2];
    if (from && to) {
      const [hh, ss, ll] = rgb2hsl(r, g, b);
      // mask: hue proximity (dominant), plus saturation/lightness proximity so greys don't shift
      const dh = fs < 0.08 ? Math.abs(ll - fl) : hueDist(hh, fh);
      const sat = fs < 0.08 ? 1 : Math.max(0, 1 - Math.abs(ss - fs) * 1.2);
      let m = dh <= hueTol ? 1 : dh < hueTol + hueSoft ? 1 - (dh - hueTol) / hueSoft : 0; m *= sat * Math.min(1, ss * 3 + 0.15);
      if (m > 0) {
        const nh = fs < 0.08 ? th : hh + (th - fh), ns = Math.min(1, Math.max(0, ss + (ts - fs) * 0.9)), nl = Math.min(1, Math.max(0, ll + (tl - fl) * 0.5));
        const [nr, ng, nb] = hsl2rgb(nh, ns, nl);
        r = Math.round(r + (nr - r) * m); g = Math.round(g + (ng - g) * m); b = Math.round(b + (nb - b) * m);
        d[i] = r; d[i + 1] = g; d[i + 2] = b;
      }
    }
    if (key) {
      const dr = r - key[0], dg = g - key[1], db = b - key[2]; const dist = Math.sqrt(dr * dr + dg * dg + db * db);
      if (dist < tol) d[i + 3] = 0; else if (dist < tol + soft) { const a = (dist - tol) / soft; d[i + 3] = Math.round(d[i + 3] * a); if (rc!.defringe) { d[i] = Math.round(r * a + 128 * (1 - a)); d[i + 1] = Math.round(g * a + 128 * (1 - a)); d[i + 2] = Math.round(b * a + 128 * (1 - a)); } }
    }
  }
  kc.putImageData(img, 0, 0); return keyCanvas;
}
/** Sample the colour under a canvas point (eyedropper). Returns #rrggbb. */
export function sampleColor(canvas: HTMLCanvasElement, x: number, y: number): string {
  try { const d = canvas.getContext('2d')!.getImageData(Math.max(0, Math.min(canvas.width - 1, Math.round(x))), Math.max(0, Math.min(canvas.height - 1, Math.round(y))), 1, 1).data; return '#' + [d[0], d[1], d[2]].map(v => v.toString(16).padStart(2, '0')).join(''); } catch { return '#00ff00'; }
}

function applyMaskPath(ctx: CanvasRenderingContext2D, fx: VisualFx | undefined, dw: number, dh: number) {
  const m = fx?.mask; if (!m || m.shape === 'none') return;
  const inset = m.inset * Math.min(dw, dh) / 2; const x = -dw / 2 + inset, y = -dh / 2 + inset, w = dw - inset * 2, h = dh - inset * 2;
  ctx.beginPath();
  if (m.invert) ctx.rect(-dw / 2, -dh / 2, dw, dh);
  if (m.shape === 'rectangle') ctx.rect(x, y, w, h); else if (m.shape === 'ellipse') ctx.ellipse(0, 0, w / 2, h / 2, 0, 0, Math.PI * 2); else rr(ctx, x, y, w, h, Math.min(w, h) * 0.18);
  ctx.clip(m.invert ? 'evenodd' : 'nonzero');
}

function drawDecorations(ctx: CanvasRenderingContext2D, fx: VisualFx | undefined, dw: number, dh: number, phase: 'under' | 'over') {
  if (!fx) return;
  if (phase === 'under') {
    if (fx.dropShadow?.enabled) { ctx.save(); ctx.shadowColor = fx.dropShadow.color; ctx.shadowBlur = fx.dropShadow.blur; ctx.shadowOffsetX = fx.dropShadow.offsetX; ctx.shadowOffsetY = fx.dropShadow.offsetY; ctx.globalAlpha *= fx.dropShadow.opacity; ctx.fillStyle = '#000'; ctx.fillRect(-dw / 2, -dh / 2, dw, dh); ctx.restore(); }
    if (fx.glow?.enabled) { ctx.save(); ctx.shadowColor = fx.glow.color; ctx.shadowBlur = 20 + fx.glow.strength * 60; ctx.fillStyle = fx.glow.color; ctx.globalAlpha *= 0.9; ctx.fillRect(-dw / 2, -dh / 2, dw, dh); ctx.restore(); }
    if (fx.deviceFrame && fx.deviceFrame !== 'none') drawDeviceFrame(ctx, fx.deviceFrame, dw, dh);
  } else if (fx.border?.enabled && fx.border.width > 0) {
    ctx.save(); ctx.lineWidth = fx.border.width; ctx.strokeStyle = fx.border.color; ctx.beginPath(); rr(ctx, -dw / 2 + fx.border.width / 2, -dh / 2 + fx.border.width / 2, dw - fx.border.width, dh - fx.border.width, fx.border.radius); ctx.stroke(); ctx.restore();
  }
}
function drawDeviceFrame(ctx: CanvasRenderingContext2D, kind: 'browser' | 'laptop' | 'phone', dw: number, dh: number) {
  ctx.save(); const r = Math.min(dw, dh) * 0.03;
  if (kind === 'browser') { const bar = Math.max(18, dh * 0.06); ctx.fillStyle = '#2b2b30'; ctx.beginPath(); rr(ctx, -dw / 2 - 6, -dh / 2 - bar - 6, dw + 12, dh + bar + 12, r); ctx.fill(); for (let i = 0; i < 3; i++) { ctx.fillStyle = ['#ff5f57', '#febc2e', '#28c840'][i]; ctx.beginPath(); ctx.arc(-dw / 2 + 14 + i * 18, -dh / 2 - bar / 2, 5, 0, Math.PI * 2); ctx.fill(); } ctx.fillStyle = '#1b1b1f'; ctx.beginPath(); rr(ctx, -dw / 2 + 80, -dh / 2 - bar * 0.8, dw - 100, bar * 0.6, 6); ctx.fill(); }
  else if (kind === 'laptop') { ctx.fillStyle = '#111'; ctx.beginPath(); rr(ctx, -dw / 2 - dw * 0.03, -dh / 2 - dh * 0.03, dw * 1.06, dh * 1.06, r); ctx.fill(); ctx.fillStyle = '#2a2a2e'; ctx.beginPath(); rr(ctx, -dw / 2 - dw * 0.12, dh / 2 + dh * 0.03, dw * 1.24, dh * 0.06, r); ctx.fill(); }
  else { ctx.fillStyle = '#0b0b0d'; ctx.beginPath(); rr(ctx, -dw / 2 - dw * 0.04, -dh / 2 - dh * 0.03, dw * 1.08, dh * 1.06, Math.min(dw, dh) * 0.12); ctx.fill(); ctx.fillStyle = '#222'; ctx.beginPath(); rr(ctx, -dw * 0.15, -dh / 2 - dh * 0.02, dw * 0.3, dh * 0.03, 8); ctx.fill(); }
  ctx.restore();
}

/** Core: draw any raster source (video/image/keyed canvas) with crop, transform, fx, transitions. */
export function drawSource(ctx: CanvasRenderingContext2D, src: Source, clip: Clip, canvas: HTMLCanvasElement, ph: number, selected = false, tool = 'select') {
  const g = clipGeometry(clip, canvas, ph, src); const { crop, sw, sh } = g;
  const sx = sw * crop.left, sy = sh * crop.top, cw = sw * (1 - crop.left - crop.right), chh = sh * (1 - crop.top - crop.bottom);
  const fx = clip.visualFx; let source: Source = src; let ssx = sx, ssy = sy, ssw = cw, ssh = chh;
  if (fx && (fx.removeColor?.enabled || fx.replaceColor?.enabled)) { const k = colorPass(src, sx, sy, cw, chh, fx, canvas.width >= 1000 ? Math.max(1920, canvas.width) : 960); if (k) { source = k; ssx = 0; ssy = 0; ssw = k.width; ssh = k.height; } }
  ctx.save();
  ctx.globalAlpha = g.t.opacity * fadeAlpha(clip, ph);
  ctx.translate(g.cx, g.cy); ctx.rotate(g.rot);
  if (clip.transform.flipH || clip.transform.flipV) ctx.scale(clip.transform.flipH ? -1 : 1, clip.transform.flipV ? -1 : 1); // mirror (ffmpeg hflip/vflip)
  // transitions: slide/wipe/circle approximations (fade handled by fadeAlpha)
  const tin = clip.transitionIn; const local = ph - clip.startTicks;
  if (tin && local < tin.durationTicks) { const p = local / tin.durationTicks; if (tin.kind === 'slideup') ctx.translate(0, (1 - p) * canvas.height * 0.3); if (tin.kind === 'slidedown') ctx.translate(0, -(1 - p) * canvas.height * 0.3); if (tin.kind === 'wipeleft') { ctx.beginPath(); ctx.rect(-g.dw / 2, -g.dh / 2, g.dw * p, g.dh); ctx.clip(); } if (tin.kind === 'wiperight') { ctx.beginPath(); ctx.rect(g.dw / 2 - g.dw * p, -g.dh / 2, g.dw * p, g.dh); ctx.clip(); } if (tin.kind === 'circleopen') { ctx.beginPath(); ctx.arc(0, 0, Math.hypot(g.dw, g.dh) / 2 * p, 0, Math.PI * 2); ctx.clip(); } if (tin.kind === 'pixelize') ctx.filter = `blur(${(1 - p) * 12}px)`; }
  drawDecorations(ctx, fx, g.dw, g.dh, 'under');
  ctx.save(); applyMaskPath(ctx, fx, g.dw, g.dh);
  const f = cssFilterFor(fx); if (f) ctx.filter = (ctx.filter && ctx.filter !== 'none' ? ctx.filter + ' ' : '') + f;
  ctx.drawImage(source, ssx, ssy, ssw, ssh, -g.dw / 2, -g.dh / 2, g.dw, g.dh);
  ctx.restore();
  drawDecorations(ctx, fx, g.dw, g.dh, 'over');
  if (clip.cursorData?.length && !clip.cursorFx?.hidden) drawCursorFx(ctx, clip, ph, g.dw, g.dh);
  if (selected) { if (clip.transform.flipH || clip.transform.flipV) ctx.scale(clip.transform.flipH ? -1 : 1, clip.transform.flipV ? -1 : 1); drawHandles(ctx, g.dw, g.dh, tool); }
  ctx.restore();
}
export const drawVideo = (ctx: CanvasRenderingContext2D, v: HTMLVideoElement, clip: Clip, canvas: HTMLCanvasElement, ph: number, selected: boolean, tool: string) => drawSource(ctx, v, clip, canvas, ph, selected, tool);
export const drawImage = (ctx: CanvasRenderingContext2D, img: HTMLImageElement, clip: Clip, canvas: HTMLCanvasElement, ph: number, selected = false, tool = 'select') => drawSource(ctx, img, clip, canvas, ph, selected, tool);

/** Selection chrome: 8 scale handles + rotation handle (preview only; never exported). */
export const HANDLE_R = 7;
export function drawHandles(ctx: CanvasRenderingContext2D, dw: number, dh: number, tool: string) {
  ctx.globalAlpha = 1; ctx.strokeStyle = tool === 'crop' ? '#22d3ee' : '#ffd54f'; ctx.lineWidth = 2; ctx.setLineDash(tool === 'crop' ? [6, 4] : []); ctx.strokeRect(-dw / 2, -dh / 2, dw, dh); ctx.setLineDash([]);
  ctx.fillStyle = '#fff'; ctx.strokeStyle = tool === 'crop' ? '#0891b2' : '#b45309'; ctx.lineWidth = 1.5;
  for (const [hx, hy] of handlePoints(dw, dh)) { ctx.beginPath(); ctx.rect(hx - HANDLE_R, hy - HANDLE_R, HANDLE_R * 2, HANDLE_R * 2); ctx.fill(); ctx.stroke(); }
  if (tool !== 'crop') { ctx.beginPath(); ctx.moveTo(0, -dh / 2); ctx.lineTo(0, -dh / 2 - 28); ctx.stroke(); ctx.beginPath(); ctx.arc(0, -dh / 2 - 34, HANDLE_R, 0, Math.PI * 2); ctx.fillStyle = '#ffd54f'; ctx.fill(); ctx.stroke(); }
}
export const handlePoints = (dw: number, dh: number): [number, number][] => [[-dw / 2, -dh / 2], [dw / 2, -dh / 2], [-dw / 2, dh / 2], [dw / 2, dh / 2], [0, -dh / 2], [0, dh / 2], [-dw / 2, 0], [dw / 2, 0]];
export const HANDLE_NAMES = ['tl', 'tr', 'bl', 'br', 't', 'b', 'l', 'r'] as const;
export type HandleName = typeof HANDLE_NAMES[number] | 'rotate';

/* ---------- Cursor FX (telemetry-driven) ---------- */
export function cursorAt(samples: CursorSample[], srcTicks: number, smoothing = 0): { x: number; y: number; click?: CursorSample['click']; clickAge?: number } | null {
  if (!samples.length) return null;
  let lo = 0, hi = samples.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (samples[mid].atTicks <= srcTicks) lo = mid; else hi = mid - 1; }
  const a = samples[lo], b = samples[Math.min(lo + 1, samples.length - 1)];
  const span = b.atTicks - a.atTicks || 1; const p = clamp01((srcTicks - a.atTicks) / span);
  let x = a.x + (b.x - a.x) * p, y = a.y + (b.y - a.y) * p;
  if (smoothing > 0) { const n = Math.round(smoothing * 6); let sx = 0, sy = 0, c = 0; for (let i = Math.max(0, lo - n); i <= lo; i++) { sx += samples[i].x; sy += samples[i].y; c++; } x = x * (1 - smoothing) + (sx / c) * smoothing; y = y * (1 - smoothing) + (sy / c) * smoothing; }
  let click: CursorSample['click'] | undefined, clickAge: number | undefined;
  for (let i = lo; i >= 0 && srcTicks - samples[i].atTicks < TICKS_PER_SECOND * 0.6; i--) if (samples[i].click) { click = samples[i].click; clickAge = (srcTicks - samples[i].atTicks) / (TICKS_PER_SECOND * 0.6); break; }
  return { x, y, click, clickAge };
}
function drawCursorFx(ctx: CanvasRenderingContext2D, clip: Clip, ph: number, dw: number, dh: number) {
  const fx: CursorFx = { size: 1, smoothing: 0, hidden: false, ...clip.cursorFx };
  const srcTicks = (ph - clip.startTicks) * clip.speed + clip.sourceInTicks;
  const c = cursorAt(clip.cursorData!, srcTicks, fx.smoothing); if (!c) return;
  const px = -dw / 2 + c.x * dw, py = -dh / 2 + c.y * dh; const unit = Math.min(dw, dh) / 40;
  ctx.save();
  if (fx.spotlight?.enabled) { ctx.save(); ctx.beginPath(); ctx.rect(-dw / 2, -dh / 2, dw, dh); ctx.arc(px, py, fx.spotlight.size * unit * 3, 0, Math.PI * 2, true); ctx.fillStyle = `rgba(0,0,0,${fx.spotlight.dim})`; ctx.fill('evenodd'); ctx.restore(); }
  if (fx.highlight?.enabled) { ctx.beginPath(); ctx.arc(px, py, fx.highlight.size * unit, 0, Math.PI * 2); ctx.fillStyle = fx.highlight.color; ctx.globalAlpha *= fx.highlight.opacity; ctx.fill(); ctx.globalAlpha /= fx.highlight.opacity || 1; }
  if (fx.magnify?.enabled) { const r = fx.magnify.size * unit * 2; ctx.save(); ctx.beginPath(); ctx.arc(px, py, r, 0, Math.PI * 2); ctx.clip(); ctx.translate(px, py); ctx.scale(fx.magnify.scale, fx.magnify.scale); ctx.translate(-px, -py); ctx.drawImage(ctx.canvas, 0, 0); ctx.restore(); ctx.beginPath(); ctx.arc(px, py, r, 0, Math.PI * 2); ctx.strokeStyle = '#fff'; ctx.lineWidth = 3; ctx.stroke(); }
  if (fx.clickEffect && fx.clickEffect.kind !== 'none' && c.click && c.clickAge !== undefined && (!fx.clickEffect.leftOnly || c.click === 'left')) {
    const age = c.clickAge; const r = fx.clickEffect.size * unit * (fx.clickEffect.kind === 'burst' ? 0.5 + age * 2 : 1 + age * 1.5);
    ctx.strokeStyle = fx.clickEffect.color; ctx.lineWidth = 3 * (1 - age) + 1; ctx.globalAlpha *= 1 - age;
    if (fx.clickEffect.kind === 'burst') { for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2; ctx.beginPath(); ctx.moveTo(px + Math.cos(a) * r * 0.6, py + Math.sin(a) * r * 0.6); ctx.lineTo(px + Math.cos(a) * r, py + Math.sin(a) * r); ctx.stroke(); } }
    else { ctx.beginPath(); ctx.arc(px, py, r, 0, Math.PI * 2); ctx.stroke(); if (fx.clickEffect.kind === 'ripple') { ctx.beginPath(); ctx.arc(px, py, r * 0.6, 0, Math.PI * 2); ctx.stroke(); } }
  }
  if (fx.size > 0) { const s = unit * 1.6 * fx.size; ctx.globalAlpha = 1; ctx.fillStyle = '#fff'; ctx.strokeStyle = '#000'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px, py + s * 1.4); ctx.lineTo(px + s * 0.35, py + s * 1.05); ctx.lineTo(px + s * 0.6, py + s * 1.6); ctx.lineTo(px + s * 0.8, py + s * 1.5); ctx.lineTo(px + s * 0.55, py + s * 0.95); ctx.lineTo(px + s, py + s * 0.95); ctx.closePath(); ctx.fill(); ctx.stroke(); }
  ctx.restore();
}

/* ---------- Text & annotations ---------- */
export function drawText(ctx: CanvasRenderingContext2D, clip: Clip, canvas: HTMLCanvasElement, ph: number) {
  const t = clip.text!; const W = canvas.width, H = canvas.height; const tr = evaluateTransform(clip, ph);
  const px = (t.fontSize / 1080) * H * tr.scale;
  ctx.save(); ctx.globalAlpha = tr.opacity * fadeAlpha(clip, ph);
  ctx.font = `600 ${px}px ${t.fontFamily}, system-ui`; ctx.textAlign = t.align; ctx.textBaseline = 'middle';
  const cx = W / 2 + (tr.x * W) / 2, cy = H / 2 - (tr.y * H) / 2;
  ctx.translate(cx, cy); ctx.rotate((tr.rotation * Math.PI) / 180);
  const lines = t.content.split('\n'); const lh = px * 1.25; const y0 = -((lines.length - 1) * lh) / 2;
  if (t.background) { const w = Math.max(...lines.map(l => ctx.measureText(l).width)); ctx.fillStyle = t.background; const bx = t.align === 'left' ? -px * 0.4 : t.align === 'right' ? -w - px * 0.4 : -w / 2 - px * 0.4; ctx.fillRect(bx, y0 - px * 0.7, w + px * 0.8, lh * (lines.length - 1) + px * 1.4); }
  ctx.fillStyle = t.color; lines.forEach((l, i) => ctx.fillText(l, 0, y0 + i * lh)); ctx.restore();
}

export function drawAnnotation(ctx: CanvasRenderingContext2D, clip: Clip, canvas: HTMLCanvasElement, ph: number, opacity = 1) {
  const a = clip.annotation as Annotation; const W = canvas.width, H = canvas.height;
  const x = a.x * W, y = a.y * H, w = a.w * W, h = a.h * H;
  ctx.save(); ctx.globalAlpha = opacity * fadeAlpha(clip, ph);
  ctx.lineWidth = a.strokeWidth; ctx.strokeStyle = a.stroke; ctx.fillStyle = a.fill; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  switch (a.kind) {
    case 'rectangle': { ctx.beginPath(); rr(ctx, x, y, w, h, a.cornerRadius ?? 6); ctx.fill(); ctx.stroke(); break; }
    case 'ellipse': { ctx.beginPath(); ctx.ellipse(x + w / 2, y + h / 2, Math.abs(w) / 2, Math.abs(h) / 2, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); break; }
    case 'line': { ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + w, y + h); ctx.stroke(); break; }
    case 'arrow': { drawArrow(ctx, x, y, x + w, y + h, a.strokeWidth, a.stroke); break; }
    case 'callout': {
      const tx = (a.tailX ?? a.x + a.w * 0.2) * W, ty = (a.tailY ?? a.y + a.h + 0.1) * H; const r = a.cornerRadius ?? 10;
      ctx.beginPath(); rr(ctx, x, y, w, h, r); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(x + w * 0.25, y + h); ctx.lineTo(tx, ty); ctx.lineTo(x + w * 0.45, y + h); ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.fillStyle = a.fill; ctx.fillRect(x + w * 0.25 + 1, y + h - a.strokeWidth, w * 0.2 - 2, a.strokeWidth * 1.5);
      break;
    }
    case 'highlight': { ctx.globalAlpha *= 0.45; ctx.fillRect(x, y, w, h); break; }
    case 'spotlight': { ctx.fillStyle = a.fill; ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2, true); ctx.fill('evenodd'); break; }
    case 'blur': {
      const rad = a.blurRadius ?? 12;
      try { ctx.save(); ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip(); ctx.filter = `blur(${rad}px)`; ctx.drawImage(canvas, x - rad, y - rad, w + rad * 2, h + rad * 2, x - rad, y - rad, w + rad * 2, h + rad * 2); ctx.restore(); }
      catch { ctx.fillStyle = '#80808099'; ctx.fillRect(x, y, w, h); }
      break;
    }
    case 'pixelate': {
      const block = Math.max(4, a.blurRadius ?? 16); const bw = Math.max(1, Math.round(w / block)), bh = Math.max(1, Math.round(h / block));
      try { const tmp = scratch(bw, bh); const tc = tmp.getContext('2d')!; tc.imageSmoothingEnabled = false; tc.drawImage(canvas, x, y, w, h, 0, 0, bw, bh); ctx.imageSmoothingEnabled = false; ctx.drawImage(tmp, 0, 0, bw, bh, x, y, w, h); ctx.imageSmoothingEnabled = true; }
      catch { ctx.fillStyle = '#80808099'; ctx.fillRect(x, y, w, h); }
      break;
    }
    case 'sketch': {
      // draws itself in over sketchDurationTicks (Camtasia "Sketch motion")
      const dur = a.sketchDurationTicks ?? TICKS_PER_SECOND; const p = clamp01((ph - clip.startTicks) / dur);
      const shape = a.sketchShape ?? 'rectangle'; ctx.lineWidth = a.strokeWidth || 6;
      const len = shape === 'ellipse' ? Math.PI * (w + h) : shape === 'rectangle' ? 2 * (w + h) : shape === 'underline' ? w : Math.hypot(w, h);
      ctx.setLineDash([len, len]); ctx.lineDashOffset = len * (1 - p);
      ctx.beginPath();
      if (shape === 'rectangle') { ctx.moveTo(x, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y + h); ctx.lineTo(x, y + h); ctx.closePath(); }
      else if (shape === 'ellipse') ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, -Math.PI / 2, Math.PI * 1.5);
      else if (shape === 'underline') { ctx.moveTo(x, y + h); ctx.bezierCurveTo(x + w * 0.3, y + h + 6, x + w * 0.7, y + h - 6, x + w, y + h); }
      else if (shape === 'check') { ctx.moveTo(x, y + h * 0.55); ctx.lineTo(x + w * 0.38, y + h); ctx.lineTo(x + w, y); }
      else { ctx.moveTo(x, y); ctx.lineTo(x + w, y + h); }
      ctx.stroke(); ctx.setLineDash([]);
      if (shape === 'arrow' && p >= 0.95) drawArrow(ctx, x + w * 0.9, y + h * 0.9, x + w, y + h, a.strokeWidth, a.stroke, true);
      break;
    }
    case 'keystroke': {
      const keys = (a.keys ?? a.text ?? 'Ctrl+S').split('+').map(k => k.trim()).filter(Boolean);
      const fs = ((a.fontSize ?? 28) / 1080) * H; ctx.font = `600 ${fs}px system-ui`; const pad = fs * 0.6, gap = fs * 0.45;
      const widths = keys.map(k => ctx.measureText(k).width + pad * 2); const total = widths.reduce((s, v) => s + v, 0) + gap * (keys.length - 1);
      let kx = x + w / 2 - total / 2; const ky = y + h / 2 - fs * 0.9, kh = fs * 1.8;
      keys.forEach((k, i) => { ctx.fillStyle = a.fill; ctx.strokeStyle = a.stroke; ctx.lineWidth = Math.max(1, a.strokeWidth); ctx.beginPath(); rr(ctx, kx, ky, widths[i], kh, fs * 0.3); ctx.fill(); ctx.stroke(); ctx.fillStyle = '#00000055'; ctx.fillRect(kx + 2, ky + kh - 5, widths[i] - 4, 3); ctx.fillStyle = a.textColor ?? '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(k, kx + widths[i] / 2, ky + kh / 2 - 1); if (i < keys.length - 1) { ctx.fillStyle = a.textColor ?? '#fff'; ctx.fillText('+', kx + widths[i] + gap / 2, ky + kh / 2); } kx += widths[i] + gap; });
      ctx.restore(); return;
    }
  }
  if (a.text && !['line', 'arrow', 'blur', 'pixelate', 'sketch', 'keystroke'].includes(a.kind)) {
    ctx.fillStyle = a.textColor ?? '#fff'; ctx.font = `600 ${((a.fontSize ?? 28) / 1080) * H}px system-ui`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const lines = a.text.split('\n'); const lh = ((a.fontSize ?? 28) / 1080) * H * 1.2; lines.forEach((l, i) => ctx.fillText(l, x + w / 2, y + h / 2 + (i - (lines.length - 1) / 2) * lh, w - 16));
  }
  ctx.restore();
}
function drawArrow(ctx: CanvasRenderingContext2D, x: number, y: number, x2: number, y2: number, sw: number, color: string, headOnly = false) {
  const ang = Math.atan2(y2 - y, x2 - x); const head = Math.max(14, sw * 4);
  if (!headOnly) { ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x2 - Math.cos(ang) * head * 0.6, y2 - Math.sin(ang) * head * 0.6); ctx.stroke(); }
  ctx.fillStyle = color; ctx.beginPath(); ctx.moveTo(x2, y2); ctx.lineTo(x2 - head * Math.cos(ang - Math.PI / 7), y2 - head * Math.sin(ang - Math.PI / 7)); ctx.lineTo(x2 - head * Math.cos(ang + Math.PI / 7), y2 - head * Math.sin(ang + Math.PI / 7)); ctx.closePath(); ctx.fill();
}
let scratchCanvas: HTMLCanvasElement | null = null;
function scratch(w: number, h: number) { scratchCanvas ??= document.createElement('canvas'); scratchCanvas.width = w; scratchCanvas.height = h; return scratchCanvas; }
export function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) { r = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }

/* ---------- Captions ---------- */
export function drawCaption(ctx: CanvasRenderingContext2D, cap: Caption, style: CaptionStyle | undefined, canvas: { width: number; height: number }) {
  const st = { ...DEFAULT_CAPTION_STYLE, ...style }; const W = canvas.width, H = canvas.height;
  const px = (st.fontSize / 1080) * H; ctx.save(); ctx.font = `600 ${px}px ${st.fontFamily}, system-ui`; ctx.textBaseline = 'middle'; ctx.textAlign = st.align;
  const text = st.uppercase ? cap.text.toUpperCase() : cap.text; const maxW = W * st.maxWidth;
  const lines: string[] = []; for (const para of text.split('\n')) { let cur = ''; for (const w of para.split(' ')) { const t = cur ? cur + ' ' + w : w; if (ctx.measureText(t).width > maxW && cur) { lines.push(cur); cur = w; } else cur = t; } lines.push(cur); }
  const lh = px * 1.3; const totalH = lh * lines.length; const y0 = st.position === 'bottom' ? H - H * 0.06 - totalH + lh / 2 : H * 0.06 + lh / 2;
  const x = st.align === 'left' ? W * (1 - st.maxWidth) / 2 : st.align === 'right' ? W - W * (1 - st.maxWidth) / 2 : W / 2;
  lines.forEach((l, i) => {
    const y = y0 + i * lh; const w = ctx.measureText(l).width; const bx = st.align === 'left' ? x - px * 0.3 : st.align === 'right' ? x - w - px * 0.3 : x - w / 2 - px * 0.3;
    if (st.background && st.background !== 'transparent') { ctx.fillStyle = st.background; ctx.fillRect(bx, y - lh / 2, w + px * 0.6, lh); }
    if (st.outline) { ctx.lineWidth = px * 0.12; ctx.strokeStyle = '#000'; ctx.lineJoin = 'round'; ctx.strokeText(l, x, y); }
    ctx.fillStyle = st.color; ctx.fillText(l, x, y);
  });
  ctx.restore();
}

/** Draw the whole composition at `at` onto ctx (used by WebExporter). `media` maps assetId → decoded element. */
export function drawComposition(ctx: CanvasRenderingContext2D, project: Project, at: number, media: Map<string, HTMLVideoElement | HTMLImageElement | HTMLCanvasElement>, opts: { captions?: boolean } = { captions: true }) {
  const canvas = ctx.canvas;
  const anySolo = Object.values(project.tracks).some(t => t.solo);
  for (const trackId of project.trackOrder) {
    const track = project.tracks[trackId];
    if (track.hidden || (anySolo && !track.solo) || track.kind === 'audio') continue;
    const clip = Object.values(project.clips).find(c => c.trackId === trackId && at >= c.startTicks && at < c.startTicks + c.durationTicks);
    if (!clip) continue;
    if (clip.annotation) { drawAnnotation(ctx, clip, canvas, at, evaluateTransform(clip, at).opacity); continue; }
    if (clip.text) { drawText(ctx, clip, canvas, at); continue; }
    const el = clip.assetId ? media.get(clip.assetId) : undefined; if (!el) continue;
    if (el instanceof HTMLImageElement) { if (el.complete && el.naturalWidth) drawSource(ctx, el, clip, canvas, at); }
    else if (el instanceof HTMLCanvasElement) { if (el.width && el.height) drawSource(ctx, el, clip, canvas, at); }
    else if (el.readyState >= 2) drawSource(ctx, el, clip, canvas, at);
  }
  if (opts.captions !== false) { const cap = project.captions?.find(c => at >= c.startTicks && at < c.endTicks); if (cap) drawCaption(ctx, cap, project.captionStyle, canvas); }
}
export type { MediaAsset };
