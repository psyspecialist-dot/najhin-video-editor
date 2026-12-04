import { describe, it, expect } from 'vitest';
import { clampRegion, fitAspect, resizeToAspect, presetRegion, outputSize, isFullRegion } from './region';

const fhd = { width: 1920, height: 1080 };
const retina = { id: 'display:1', kind: 'display' as const, name: 'Built-in', width: 1728, height: 1117, scaleFactor: 2 };

describe('capture region math', () => {
  it('clamps inside the display and enforces the 64 px minimum', () => {
    expect(clampRegion({ x: -50, y: -50, width: 10, height: 10 }, fhd)).toEqual({ x: 0, y: 0, width: 64, height: 64 });
    expect(clampRegion({ x: 1900, y: 1070, width: 500, height: 500 }, fhd)).toEqual({ x: 1420, y: 580, width: 500, height: 500 });
    expect(clampRegion({ x: 0, y: 0, width: 5000, height: 5000 }, fhd)).toEqual({ x: 0, y: 0, width: 1920, height: 1080 });
  });
  it('fits an aspect preset centred in the display', () => {
    const r = fitAspect(fhd, '9:16');
    expect(r.height).toBe(1080); expect(Math.abs(r.width / r.height - 9 / 16)).toBeLessThan(0.01); expect(r.x).toBe(Math.round((1920 - r.width) / 2));
    expect(fitAspect(fhd, 'free')).toEqual({ x: 0, y: 0, width: 1920, height: 1080 });
    const sq = fitAspect(fhd, '1:1', 0.5); expect(sq.width).toBe(540); expect(sq.height).toBe(540);
  });
  it('keeps the aspect while resizing from the bottom-right handle', () => {
    const r = resizeToAspect({ x: 100, y: 100, width: 800, height: 10 }, '16:9', fhd);
    expect(r.width).toBe(800); expect(r.height).toBe(450);
    const edge = resizeToAspect({ x: 1500, y: 100, width: 800, height: 450 }, '16:9', fhd);
    expect(edge.x + edge.width).toBeLessThanOrEqual(1920); expect(Math.abs(edge.width / edge.height - 16 / 9)).toBeLessThan(0.02);
  });
  it('presets shrink to fit small displays', () => {
    expect(presetRegion(fhd, '1080p')).toEqual({ x: 0, y: 0, width: 1920, height: 1080 });
    const v = presetRegion(fhd, 'vertical'); expect(v.height).toBe(1080); expect(v.width).toBe(608);
    const p = presetRegion(fhd, '720p'); expect(p).toEqual({ x: 320, y: 180, width: 1280, height: 720 });
  });
  it('output size is physical and even (Retina ×2)', () => {
    expect(outputSize(retina)).toEqual({ width: 3456, height: 2234 });
    expect(outputSize(retina, { x: 10.4, y: 7, width: 301, height: 199 })).toEqual({ width: 602, height: 398 });
    expect(outputSize({ ...retina, kind: 'window' }, { x: 0, y: 0, width: 100, height: 100 })).toEqual({ width: 3456, height: 2234 }); // region ignored for windows
  });
  it('detects the full-display region', () => {
    expect(isFullRegion(undefined, fhd)).toBe(true);
    expect(isFullRegion({ x: 0, y: 0, width: 1920, height: 1080 }, fhd)).toBe(true);
    expect(isFullRegion({ x: 1, y: 0, width: 1919, height: 1080 }, fhd)).toBe(false);
  });
});

import { applyHandle, setDimension, presetFrame } from './region';
describe('interactive frame handles', () => {
  const b = { width: 1920, height: 1080 };
  const r = { x: 400, y: 300, width: 800, height: 450 };
  it('edges move only their own side (free)', () => {
    expect(applyHandle(r, 'e', 100, 0, b)).toEqual({ x: 400, y: 300, width: 900, height: 450 });
    expect(applyHandle(r, 'w', 100, 0, b)).toEqual({ x: 500, y: 300, width: 700, height: 450 });
    expect(applyHandle(r, 'n', -50, -100, b)).toEqual({ x: 400, y: 200, width: 800, height: 550 });
    expect(applyHandle(r, 's', 0, 100, b)).toEqual({ x: 400, y: 300, width: 800, height: 550 });
  });
  it('corners move two sides, clamp to bounds and minimum', () => {
    expect(applyHandle(r, 'se', 100, 100, b)).toEqual({ x: 400, y: 300, width: 900, height: 550 });
    expect(applyHandle(r, 'nw', -1000, -1000, b)).toEqual({ x: 0, y: 0, width: 1200, height: 750 });
    const tiny = applyHandle(r, 'se', -2000, -2000, b); expect(tiny.width).toBe(64); expect(tiny.height).toBe(64);
  });
  it('move keeps the size and stays inside', () => {
    expect(applyHandle(r, 'move', 5000, 5000, b)).toEqual({ x: 1120, y: 630, width: 800, height: 450 });
  });
  it('aspect lock: edge drag keeps ratio and the opposite anchor / centre line', () => {
    const e = applyHandle(r, 'e', 160, 0, b, 16 / 9); expect(e.width).toBe(960); expect(e.height).toBe(540); expect(e.x).toBe(400); expect(e.y + e.height / 2).toBe(525);
    const n = applyHandle(r, 'n', 0, -90, b, 16 / 9); expect(n.height).toBe(540); expect(n.width).toBe(960); expect(n.y + n.height).toBe(750); expect(n.x + n.width / 2).toBe(800);
    const se = applyHandle(r, 'se', 320, 0, b, 16 / 9); expect(se.width).toBe(1120); expect(se.height).toBe(630); expect(se.x).toBe(400); expect(se.y).toBe(300);
  });
  it('aspect lock: shrinks instead of breaking the ratio at the bounds', () => {
    const out = applyHandle(r, 'se', 5000, 5000, b, 16 / 9);
    expect(out.x + out.width).toBeLessThanOrEqual(1920); expect(out.y + out.height).toBeLessThanOrEqual(1080); expect(Math.abs(out.width / out.height - 16 / 9)).toBeLessThan(0.01);
    const sq = applyHandle({ x: 1700, y: 900, width: 100, height: 100 }, 'se', 500, 500, b, 1); expect(sq.width).toBe(sq.height); expect(sq.x + sq.width).toBeLessThanOrEqual(1920);
  });
  it('numeric fields derive the other side when locked', () => {
    expect(setDimension(r, 'width', 1280, b, 16 / 9)).toEqual({ x: 400, y: 300, width: 1280, height: 720 });
    expect(setDimension(r, 'height', 300, b, null)).toEqual({ x: 400, y: 300, width: 800, height: 300 });
    expect(setDimension(r, 'width', 5000, b, 16 / 9)).toEqual({ x: 0, y: 0, width: 1920, height: 1080 });
    // slides instead of shrinking when the typed size fits the display
    expect(setDimension({ x: 1000, y: 300, width: 800, height: 450 }, 'width', 1280, b, null)).toEqual({ x: 640, y: 300, width: 1280, height: 450 });
    expect(setDimension({ x: 528, y: 108, width: 864, height: 864 }, 'width', 1280, b, 1)).toEqual({ x: 528, y: 0, width: 1080, height: 1080 });
  });
  it('presets', () => {
    expect(presetFrame(b, 'full')).toEqual({ x: 0, y: 0, width: 1920, height: 1080 });
    const v = presetFrame(b, '9:16'); expect(Math.abs(v.width / v.height - 9 / 16)).toBeLessThan(0.01); expect(v.height).toBe(864);
    const s = presetFrame(b, '1:1'); expect(s.width).toBe(864); expect(s.height).toBe(864);
  });
});
