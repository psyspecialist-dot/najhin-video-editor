/**
 * Region / aspect-ratio math for the native screen recorder (pure, unit-tested).
 * All values are LOGICAL pixels of the chosen display; the Rust side multiplies by `scaleFactor`
 * and even-aligns (see `CaptureRegion::to_physical`).
 */
import type { CaptureAspect, CaptureRegion, CaptureSource } from '@najhin/shared-types';

export const ASPECTS: { id: CaptureAspect; label: string; ratio: number | null }[] = [
  { id: 'free', label: 'Free', ratio: null },
  { id: '16:9', label: '16:9', ratio: 16 / 9 },
  { id: '9:16', label: '9:16 (vertical)', ratio: 9 / 16 },
  { id: '4:3', label: '4:3', ratio: 4 / 3 },
  { id: '1:1', label: '1:1', ratio: 1 },
  { id: '21:9', label: '21:9', ratio: 21 / 9 },
];

export const aspectRatio = (a: CaptureAspect) => ASPECTS.find(x => x.id === a)?.ratio ?? null;

const MIN = 64;

/** Clamp a region inside `source` (logical px) and enforce the minimum size. Values are rounded to whole px. */
export function clampRegion(r: CaptureRegion, source: Pick<CaptureSource, 'width' | 'height'>): CaptureRegion {
  const W = source.width, H = source.height;
  let width = Math.round(Math.min(Math.max(MIN, r.width), W));
  let height = Math.round(Math.min(Math.max(MIN, r.height), H));
  let x = Math.round(Math.min(Math.max(0, r.x), W - width));
  let y = Math.round(Math.min(Math.max(0, r.y), H - height));
  return { x, y, width, height };
}

/** Largest centred region of `aspect` that fits the display (used when the user picks an aspect preset). */
export function fitAspect(source: Pick<CaptureSource, 'width' | 'height'>, aspect: CaptureAspect, scale = 1): CaptureRegion {
  const ratio = aspectRatio(aspect);
  const W = source.width, H = source.height;
  if (!ratio) return { x: 0, y: 0, width: W, height: H };
  let width = W * scale, height = width / ratio;
  if (height > H * scale) { height = H * scale; width = height * ratio; }
  return clampRegion({ x: (W - width) / 2, y: (H - height) / 2, width, height }, source);
}

/** Resize keeping the top-left anchor and the aspect (drag of the bottom-right handle). */
export function resizeToAspect(r: CaptureRegion, aspect: CaptureAspect, source: Pick<CaptureSource, 'width' | 'height'>): CaptureRegion {
  const ratio = aspectRatio(aspect);
  if (!ratio) return clampRegion(r, source);
  let width = Math.max(MIN, r.width), height = width / ratio;
  if (r.x + width > source.width) { width = source.width - r.x; height = width / ratio; }
  if (r.y + height > source.height) { height = source.height - r.y; width = height * ratio; }
  return clampRegion({ x: r.x, y: r.y, width, height }, source);
}

/** Common capture presets inside a display (centred). */
export function presetRegion(source: Pick<CaptureSource, 'width' | 'height'>, preset: '1080p' | '720p' | 'square' | 'vertical'): CaptureRegion {
  const want = preset === '1080p' ? { w: 1920, h: 1080 } : preset === '720p' ? { w: 1280, h: 720 } : preset === 'square' ? { w: 1080, h: 1080 } : { w: 1080, h: 1920 };
  const s = Math.min(1, source.width / want.w, source.height / want.h);
  const width = want.w * s, height = want.h * s;
  return clampRegion({ x: (source.width - width) / 2, y: (source.height - height) / 2, width, height }, source);
}

/** Output size (physical px, even) the Rust side will produce for a display + optional region. */
export function outputSize(source: CaptureSource, region?: CaptureRegion): { width: number; height: number } {
  const scale = source.scaleFactor > 0 ? source.scaleFactor : 1;
  const r = source.kind === 'display' && region ? clampRegion(region, source) : { x: 0, y: 0, width: source.width, height: source.height };
  const even = (v: number) => Math.max(2, Math.round(v * scale) & ~1);
  return { width: even(r.width), height: even(r.height) };
}

export const isFullRegion = (r: CaptureRegion | undefined, source: Pick<CaptureSource, 'width' | 'height'>) =>
  !r || (r.x === 0 && r.y === 0 && r.width === source.width && r.height === source.height);

export const fmtRegion = (r: CaptureRegion) => `${Math.round(r.width)}×${Math.round(r.height)} @ ${Math.round(r.x)},${Math.round(r.y)}`;

/* ------------------------------------------------------------------ */
/* Interactive frame: 8 handles + move, optional aspect lock            */
/* ------------------------------------------------------------------ */
export type FrameHandle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw' | 'move';
export const HANDLES: FrameHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

/**
 * Apply a drag of (dx, dy) units to `handle` of `start`. `ratio` (w/h) locks the aspect: the opposite
 * edge/corner stays anchored (edges keep their centre line). Result is clamped inside `bounds`
 * and never smaller than `min` — when the lock + bounds conflict, the frame shrinks to keep the ratio.
 */
export function applyHandle(start: CaptureRegion, handle: FrameHandle, dx: number, dy: number, bounds: { width: number; height: number }, ratio: number | null = null, min = MIN): CaptureRegion {
  const W = bounds.width, H = bounds.height;
  if (handle === 'move') return clampRegion({ ...start, x: start.x + dx, y: start.y + dy }, bounds);
  let { x, y, width, height } = start;
  const right = x + width, bottom = y + height;
  const hasN = handle.includes('n'), hasS = handle.includes('s'), hasE = handle.includes('e'), hasW = handle.includes('w');
  // free resize of the dragged edges
  if (hasE) width = Math.max(min, Math.min(W - x, width + dx));
  if (hasW) { const nx = Math.min(right - min, Math.max(0, x + dx)); width = right - nx; x = nx; }
  if (hasS) height = Math.max(min, Math.min(H - y, height + dy));
  if (hasN) { const ny = Math.min(bottom - min, Math.max(0, y + dy)); height = bottom - ny; y = ny; }
  if (!ratio) return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };

  // aspect lock: derive the other dimension from the dominant axis, keep the opposite side anchored
  const corner = (hasN || hasS) && (hasE || hasW);
  let w = width, h = height;
  if (corner) { if (Math.abs(dx) * (1 / ratio) >= Math.abs(dy)) h = w / ratio; else w = h * ratio; }
  else if (hasE || hasW) h = w / ratio; else w = h * ratio;
  // anchors
  const ax = hasW ? right : hasE ? x : start.x + start.width / 2;      // x anchor: right edge, left edge, or centre
  const ay = hasN ? bottom : hasS ? y : start.y + start.height / 2;
  const place = (w: number, h: number): CaptureRegion => ({ x: hasW ? ax - w : hasE ? ax : ax - w / 2, y: hasN ? ay - h : hasS ? ay : ay - h / 2, width: w, height: h });
  // shrink until it fits the bounds (keeps ratio + anchor)
  let r = place(w, h); let guard = 0;
  while (guard++ < 8 && (r.x < 0 || r.y < 0 || r.x + r.width > W || r.y + r.height > H || r.width < min || r.height < min)) {
    const overflowW = Math.max(0, -r.x) + Math.max(0, r.x + r.width - W), overflowH = Math.max(0, -r.y) + Math.max(0, r.y + r.height - H);
    const kw = overflowW > 0 ? (r.width - overflowW * (hasE || hasW ? 1 : 2)) / r.width : 1;
    const kh = overflowH > 0 ? (r.height - overflowH * (hasN || hasS ? 1 : 2)) / r.height : 1;
    const k = Math.max(0.01, Math.min(kw, kh));
    if (k >= 1) break;
    w *= k; h = w / ratio; r = place(w, h);
  }
  if (r.width < min || r.height < min) { w = Math.max(min, min * ratio); h = w / ratio; r = place(w, h); }
  return clampRegion(r, bounds);
}

/**
 * Frame edited through the W / H fields. `ratio` derives the other side. The top-left anchor is kept when the
 * requested size fits there; otherwise the frame SLIDES (not shrinks) so the user gets the size they typed.
 * Only sizes larger than the display are capped (ratio preserved).
 */
export function setDimension(region: CaptureRegion, dim: 'width' | 'height', value: number, bounds: { width: number; height: number }, ratio: number | null): CaptureRegion {
  const v = Math.max(MIN, Math.round(value));
  let width = region.width, height = region.height;
  if (dim === 'width') { width = v; if (ratio) height = width / ratio; } else { height = v; if (ratio) width = height * ratio; }
  if (width > bounds.width) { width = bounds.width; if (ratio) height = width / ratio; }
  if (height > bounds.height) { height = bounds.height; if (ratio) width = height * ratio; }
  const x = Math.min(region.x, bounds.width - width), y = Math.min(region.y, bounds.height - height);
  return clampRegion({ x, y, width, height }, bounds);
}

/** Quick presets (centred): full · 16:9 (YouTube) · 9:16 (Shorts/Reels) · 1:1 · free (keeps the current frame). */
export function presetFrame(bounds: { width: number; height: number }, preset: 'full' | '16:9' | '9:16' | '1:1', fraction = 0.8): CaptureRegion {
  if (preset === 'full') return { x: 0, y: 0, width: bounds.width, height: bounds.height };
  return fitAspect(bounds, preset, fraction);
}
