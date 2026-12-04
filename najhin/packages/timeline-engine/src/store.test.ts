import { describe, it, expect, beforeEach } from 'vitest';
import { TimelineStore, createEmptyProject } from './store';
import { exportSpan } from './exportSpan';
import { secondsToTicks, frameDurationTicks, snapToFrame, formatTimecode, ticksToFrame } from './time';
import { TICKS_PER_SECOND, type MediaAsset, type Clip } from '@najhin/shared-types';

const S = secondsToTicks;
const FPS_2997 = { num: 30000, den: 1001 };

const asset = (id: string, dur: number): MediaAsset => ({
  id, path: `/media/${id}.mp4`, name: `${id}.mp4`, kind: 'video', durationTicks: S(dur), hasAudio: true,
});
const baseClip = (trackId: string, assetId: string, start: number, dur: number): Omit<Clip, 'id'> => ({
  trackId, assetId, startTicks: S(start), durationTicks: S(dur), sourceInTicks: 0, speed: 1,
  transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }, volume: 1, muted: false, fadeInTicks: 0, fadeOutTicks: 0,
});

describe('time maths', () => {
  it('frame durations are exact integers for every standard rate', () => {
    for (const fps of [{ num: 24, den: 1 }, { num: 25, den: 1 }, { num: 30, den: 1 }, { num: 60, den: 1 }, { num: 24000, den: 1001 }, FPS_2997, { num: 60000, den: 1001 }]) {
      expect(Number.isInteger(frameDurationTicks(fps))).toBe(true);
    }
    // audio sample accuracy too
    expect(TICKS_PER_SECOND % 48000).toBe(0);
    expect(TICKS_PER_SECOND % 44100).toBe(0);
  });
  it('no drift after 10 hours at 29.97', () => {
    const fd = frameDurationTicks(FPS_2997);
    const frames = 10 * 3600 * 30000 / 1001;
    expect(ticksToFrame(Math.round(frames) * fd, FPS_2997)).toBe(Math.round(frames));
  });
  it('snapToFrame & timecode', () => {
    const fps = { num: 30, den: 1 };
    expect(snapToFrame(S(1) + 1234, fps)).toBe(S(1));
    expect(formatTimecode(S(3661) + frameDurationTicks(fps) * 12, fps)).toBe('01:01:01:12');
  });
});

describe('TimelineStore', () => {
  let store: TimelineStore; let v1: string; let a1: string;
  beforeEach(() => {
    store = new TimelineStore(createEmptyProject('t'));
    store.addAsset(asset('A', 60)); store.addAsset(asset('B', 60));
    v1 = store.addTrack('video'); a1 = store.addTrack('audio');
  });

  it('adds clips and pushes overlapping clips to the next free gap', () => {
    const c1 = store.addClip(baseClip(v1, 'A', 0, 10));
    const c2 = store.addClip(baseClip(v1, 'B', 5, 10)); // overlaps c1 → should land at 10 s
    expect(store.getDocument().clips[c2].startTicks).toBe(S(10));
    expect(store.clipsOnTrack(v1).map(c => c.id)).toEqual([c1, c2]);
    expect(store.durationTicks()).toBe(S(20));
  });

  it('moveClip never produces overlaps', () => {
    const c1 = store.addClip(baseClip(v1, 'A', 0, 10));
    const c2 = store.addClip(baseClip(v1, 'B', 20, 10));
    store.toggleSnap(); // disable magnetic snap for deterministic maths
    store.moveClip(c2, S(5));
    expect(store.getDocument().clips[c2].startTicks).toBe(S(10)); // pushed to end of c1
    expect(store.getDocument().clips[c1].startTicks).toBe(0);
  });

  it('refuses moves to locked tracks and kind-mismatched tracks', () => {
    const c1 = store.addClip(baseClip(v1, 'A', 0, 10));
    store.moveClip(c1, S(3), a1); // video → audio: ignored
    expect(store.getDocument().clips[c1].trackId).toBe(v1);
    store.setTrackFlag(v1, 'locked', true);
    expect(() => store.moveClip(c1, S(3))).toThrow(/locked/);
  });

  it('trim in/out is bounded by source material and min 1 frame', () => {
    const c = store.addClip({ ...baseClip(v1, 'A', 10, 10), sourceInTicks: S(5) });
    store.trimClip(c, 'in', S(3));
    let clip = store.getDocument().clips[c];
    expect(clip.startTicks).toBe(S(13)); expect(clip.durationTicks).toBe(S(7)); expect(clip.sourceInTicks).toBe(S(8));
    store.trimClip(c, 'in', -S(100)); // can't go before source start (sourceIn=8 → max -8 s)
    clip = store.getDocument().clips[c];
    expect(clip.sourceInTicks).toBe(0); expect(clip.startTicks).toBe(S(5));
    store.trimClip(c, 'out', S(1000)); // can't exceed 60 s source
    clip = store.getDocument().clips[c];
    expect(clip.sourceInTicks + clip.durationTicks).toBe(S(60));
  });

  it('split produces two contiguous clips with correct source offsets', () => {
    const c = store.addClip({ ...baseClip(v1, 'A', 0, 10), sourceInTicks: S(2), speed: 2 });
    const [l, r] = store.splitClip(c, S(4))!;
    const L = store.getDocument().clips[l], R = store.getDocument().clips[r];
    expect(L.durationTicks).toBe(S(4)); expect(R.startTicks).toBe(S(4)); expect(R.durationTicks).toBe(S(6));
    expect(R.sourceInTicks).toBe(S(2) + S(4) * 2); // speed 2 consumes 8 s of source for 4 s timeline
    expect(store.splitClip(c, S(0))).toBeNull(); // boundary → no-op
  });

  it('ripple delete shifts following clips on the same track only', () => {
    const c1 = store.addClip(baseClip(v1, 'A', 0, 10));
    const c2 = store.addClip(baseClip(v1, 'B', 10, 5));
    const audio = store.addClip(baseClip(a1, 'A', 10, 5));
    store.rippleDelete(c1);
    expect(store.getDocument().clips[c2].startTicks).toBe(0);
    expect(store.getDocument().clips[audio].startTicks).toBe(S(10));
  });

  it('undo/redo round-trips and batches a drag into one step', () => {
    const c = store.addClip(baseClip(v1, 'A', 0, 10));
    store.toggleSnap();
    store.beginBatch('drag');
    for (let i = 1; i <= 30; i++) store.moveClip(c, S(i));
    store.endBatch();
    expect(store.getDocument().clips[c].startTicks).toBe(S(30));
    store.undo();
    expect(store.getDocument().clips[c].startTicks).toBe(0); // one undo reverts whole drag
    store.redo();
    expect(store.getDocument().clips[c].startTicks).toBe(S(30));
    store.undo(); store.undo(); // undo add clip
    expect(store.getDocument().clips[c]).toBeUndefined();
  });

  it('playhead changes never enter history and seek snaps to frames', () => {
    store.addClip(baseClip(v1, 'A', 0, 10));
    const before = store.canUndo;
    store.seek(S(1) + 999);
    expect(store.getTransient().playheadTicks).toBe(S(1));
    expect(store.canUndo).toBe(before);
  });

  it('compositionAt honours hidden/solo and z-order', () => {
    const v2 = store.addTrack('video');
    store.addClip(baseClip(v1, 'A', 0, 10)); store.addClip(baseClip(v2, 'B', 0, 10));
    expect(store.compositionAt(S(1)).map(x => x.track.id)).toEqual([v1, v2]);
    store.setTrackFlag(v2, 'solo', true);
    expect(store.compositionAt(S(1)).map(x => x.track.id)).toEqual([v2]);
  });

  it('serializes and restores', () => {
    store.addClip(baseClip(v1, 'A', 0, 10));
    const copy = TimelineStore.fromJSON(store.toJSON());
    expect(copy.durationTicks()).toBe(S(10));
  });
});

describe('Camtasia editing ops', () => {
  let store: TimelineStore; let v1: string; let v2: string; let a1: string;
  beforeEach(() => {
    store = new TimelineStore(createEmptyProject('t'));
    store.addAsset(asset('A', 60)); store.addAsset(asset('B', 60));
    v1 = store.addTrack('video'); v2 = store.addTrack('video'); a1 = store.addTrack('audio');
    store.toggleSnap();
  });

  it('ripple delete closes the gap only when ripple is enabled', () => {
    const c1 = store.addClip(baseClip(v1, 'A', 0, 10));
    const c2 = store.addClip(baseClip(v1, 'B', 10, 5));
    const c3 = store.addClip(baseClip(v1, 'A', 20, 5));
    store.removeClips([c1]);
    expect(store.getDocument().clips[c2].startTicks).toBe(S(10)); // no ripple
    store.toggleRipple();
    store.removeClips([c2]);
    expect(store.getDocument().clips[c3].startTicks).toBe(S(15)); // shifted left by 5
  });

  it('ripple trim-out shifts following clips by the delta', () => {
    const c1 = store.addClip(baseClip(v1, 'A', 0, 10));
    const c2 = store.addClip(baseClip(v1, 'B', 10, 5));
    store.toggleRipple();
    store.trimClip(c1, 'out', -S(4));
    expect(store.getDocument().clips[c1].durationTicks).toBe(S(6));
    expect(store.getDocument().clips[c2].startTicks).toBe(S(6));
    store.trimClip(c1, 'out', S(2));
    expect(store.getDocument().clips[c2].startTicks).toBe(S(8));
  });

  it('speed-stretch keeps source material and changes speed', () => {
    const c = store.addClip({ ...baseClip(v1, 'A', 0, 10), sourceInTicks: S(5) });
    store.stretchClip(c, 'out', S(10)); // 10 s → 20 s on timeline = 0.5×
    let clip = store.getDocument().clips[c];
    expect(clip.durationTicks).toBe(S(20)); expect(clip.speed).toBeCloseTo(0.5); expect(clip.sourceInTicks).toBe(S(5));
    store.stretchClip(c, 'in', S(15)); // from the in-edge: 20 → 5 s = 2×, start moves right
    clip = store.getDocument().clips[c];
    expect(clip.durationTicks).toBe(S(5)); expect(clip.speed).toBeCloseTo(2); expect(clip.startTicks).toBe(S(15));
  });

  it('marquee selectInRange picks intersecting clips across tracks only', () => {
    const c1 = store.addClip(baseClip(v1, 'A', 0, 10));
    const c2 = store.addClip(baseClip(v2, 'B', 8, 10));
    const c3 = store.addClip(baseClip(a1, 'A', 30, 10));
    store.selectInRange([v1, v2, a1], S(9), S(12));
    expect([...store.getTransient().selection.clipIds].sort()).toEqual([c1, c2].sort());
    store.selectInRange([v1], S(9), S(12));
    expect([...store.getTransient().selection.clipIds]).toEqual([c1]);
    expect(store.getTransient().selection.clipIds.has(c3)).toBe(false);
  });

  it('moveClips moves a group by the same delta and never below 0', () => {
    const c1 = store.addClip(baseClip(v1, 'A', 2, 5));
    const c2 = store.addClip(baseClip(v2, 'B', 4, 5));
    store.moveClips([c1, c2], -S(10)); // clamped to -2
    expect(store.getDocument().clips[c1].startTicks).toBe(0);
    expect(store.getDocument().clips[c2].startTicks).toBe(S(2));
    store.moveClips([c1, c2], S(3));
    expect(store.getDocument().clips[c1].startTicks).toBe(S(3));
    expect(store.getDocument().clips[c2].startTicks).toBe(S(5));
  });

  it('copy / cut / paste keeps relative layout and pastes at the playhead', () => {
    const c1 = store.addClip(baseClip(v1, 'A', 0, 5));
    const c2 = store.addClip(baseClip(v2, 'B', 2, 5));
    store.select([c1, c2]);
    expect(store.copy()).toBe(2);
    store.seek(S(20));
    const ids = store.paste();
    expect(ids.length).toBe(2);
    const pasted = ids.map(id => store.getDocument().clips[id]).sort((a, b) => a.startTicks - b.startTicks);
    expect(pasted[0].startTicks).toBe(S(20)); expect(pasted[1].startTicks).toBe(S(22));
    expect(pasted[0].trackId).toBe(v1); expect(pasted[1].trackId).toBe(v2);
    store.select([c1]); store.cut();
    expect(store.getDocument().clips[c1]).toBeUndefined();
    expect(Object.keys(store.getDocument().clips).length).toBe(3);
  });

  it('splitSelectionAt splits only selected clips spanning the playhead and selects right halves', () => {
    const c1 = store.addClip(baseClip(v1, 'A', 0, 10));
    const c2 = store.addClip(baseClip(v2, 'B', 0, 10));
    store.select([c1]);
    const out = store.splitSelectionAt(S(4));
    expect(out.length).toBe(2);
    expect(Object.keys(store.getDocument().clips).length).toBe(3);
    expect(store.getDocument().clips[c2].durationTicks).toBe(S(10));
    expect(store.getTransient().selection.clipIds.size).toBe(1);
    expect(store.getTransient().selection.clipIds.has(c1)).toBe(false);
  });

  it('keyframes interpolate scale over time (Zoom-n-Pan) with easing clamp', () => {
    const c = store.addClip(baseClip(v1, 'A', 0, 10));
    store.addKeyframe(c, 'transform.scale', S(0), 1, 'linear');
    store.addKeyframe(c, 'transform.scale', S(10), 3, 'linear');
    const clip = store.getDocument().clips[c];
    expect(store.transformAt(clip, S(0)).scale).toBe(1);
    expect(store.transformAt(clip, S(5)).scale).toBeCloseTo(2);
    expect(store.transformAt(clip, S(10)).scale).toBe(3);
    expect(store.transformAt(clip, S(50)).scale).toBe(3); // clamped after last key
    store.removeKeyframe(c, 'transform.scale', S(10));
    expect(store.transformAt(store.getDocument().clips[c], S(5)).scale).toBe(1);
  });
});

/* ---------- v6: settings · markers · captions · range · dirty tracking ---------- */
import { parseCaptions, toSrt, toVtt, autoChunk } from './captions';
import { aspectLabel, CANVAS_PRESETS } from './store';

describe('project settings & dirty tracking', () => {
  let s: TimelineStore;
  beforeEach(() => { s = new TimelineStore(createEmptyProject('P')); });
  it('updateSettings is undoable and re-snaps the playhead', () => {
    s.seek(S(1) + 7, false); // off-grid
    s.updateSettings({ fps: { num: 25, den: 1 }, width: 1280, height: 720 });
    expect(s.getDocument().settings.fps.num).toBe(25);
    expect(s.getTransient().playheadTicks % frameDurationTicks({ num: 25, den: 1 })).toBe(0);
    s.undo(); expect(s.getDocument().settings.width).toBe(1920);
  });
  it('revision / markSaved / replaceProject', () => {
    expect(s.isDirty).toBe(false);
    s.addTrack('video'); expect(s.isDirty).toBe(true);
    s.markSaved('/tmp/p.najhin'); expect(s.isDirty).toBe(false); expect(s.getDocument().savedPath).toBe('/tmp/p.najhin');
    s.undo(); expect(s.isDirty).toBe(true);
    s.replaceProject(createEmptyProject('Q')); expect(s.isDirty).toBe(false); expect(s.canUndo).toBe(false); expect(s.getDocument().settings.name).toBe('Q');
  });
  it('aspect labels & presets', () => {
    expect(aspectLabel(1920, 1080)).toBe('16:9'); expect(aspectLabel(1080, 1920)).toBe('9:16'); expect(aspectLabel(1234, 777)).toBe('custom');
    expect(CANVAS_PRESETS.some(p => p.width === 3840)).toBe(true);
  });
});

describe('markers', () => {
  it('adds sorted, snapped markers; next/prev navigation; undo', () => {
    const s = new TimelineStore(createEmptyProject('M'));
    s.addMarker(S(5), 'B'); s.addMarker(S(2) + 3, 'A');
    const m = s.getDocument().markers; expect(m.map(x => x.label)).toEqual(['A', 'B']); expect(m[0].atTicks % frameDurationTicks(s.getDocument().settings.fps)).toBe(0);
    expect(s.nextMarker(S(3))?.label).toBe('B'); expect(s.prevMarker(S(3))?.label).toBe('A');
    s.updateMarker(m[1].id, { atTicks: S(1) }); expect(s.getDocument().markers[0].label).toBe('B');
    s.removeMarker(m[0].id); expect(s.getDocument().markers).toHaveLength(1);
    s.undo(); s.undo(); s.undo(); expect(s.getDocument().markers).toHaveLength(1);
  });
});

describe('captions', () => {
  it('SRT/VTT round-trip keeps millisecond timing and speaker', () => {
    const srt = '1\n00:00:01,500 --> 00:00:03,250\nAlice: Hello there\n\n2\n00:01:00,000 --> 00:01:02,000\n<i>Second</i> line\nmore\n';
    const caps = parseCaptions(srt);
    expect(caps).toHaveLength(2); expect(caps[0].speaker).toBe('Alice'); expect(caps[0].text).toBe('Hello there');
    expect(caps[0].startTicks).toBe(S(1.5)); expect(caps[1].endTicks).toBe(S(62)); expect(caps[1].text).toBe('Second line\nmore');
    const back = parseCaptions(toSrt(caps)); expect(back.map(c => [c.startTicks, c.endTicks, c.text])).toEqual(caps.map(c => [c.startTicks, c.endTicks, c.text]));
    expect(toVtt(caps).startsWith('WEBVTT')).toBe(true); expect(parseCaptions(toVtt(caps))).toHaveLength(2);
  });
  it('store CRUD + split + captionAt', () => {
    const s = new TimelineStore(createEmptyProject('C'));
    const id = s.addCaption(S(0), S(4), 'one two three four');
    expect(s.captionAt(S(2))?.id).toBe(id);
    s.splitCaption(id, S(2));
    const caps = s.getDocument().captions!; expect(caps).toHaveLength(2); expect(caps[0].text).toBe('one two'); expect(caps[1].startTicks).toBe(S(2));
    s.setCaptionStyle({ fontSize: 60 }); expect(s.getDocument().captionStyle?.fontSize).toBe(60);
    s.removeCaption(caps[1].id); expect(s.getDocument().captions).toHaveLength(1);
  });
  it('autoChunk distributes a transcript over a duration', () => {
    const caps = autoChunk('a '.repeat(100), S(10), S(20), 30);
    expect(caps.length).toBeGreaterThan(3); expect(caps[0].startTicks).toBe(S(10)); expect(Math.abs(caps[caps.length - 1].endTicks - S(30))).toBeLessThan(caps.length * 2);
  });
});

describe('range (work area)', () => {
  let s: TimelineStore; let v: string;
  beforeEach(() => { s = new TimelineStore(createEmptyProject('R')); v = s.addTrack('video'); s.addAsset(asset('a', 20)); s.addClip(baseClip(v, 'a', 0, 10)); s.addClip(baseClip(v, 'a', 10, 10)); });
  it('normalizes, snaps and clamps the range', () => {
    s.setRange({ start: S(6), end: S(2) + 5 });
    const r = s.getTransient().range!; expect(r.start).toBeLessThan(r.end); expect(r.start).toBe(S(2)); expect(r.end).toBe(S(6));
    s.setRangeIn(S(3)); expect(s.getTransient().range!.start).toBe(S(3)); s.setRangeOut(S(4)); expect(s.getTransient().range!.end).toBe(S(4));
    s.clearRange(); expect(s.getTransient().range).toBeUndefined();
  });
  it('deleteRange with ripple removes the middle and closes the gap as ONE undo step', () => {
    s.setRange({ start: S(4), end: S(12) });
    s.deleteRange(true);
    const clips = Object.values(s.getDocument().clips).sort((a, b) => a.startTicks - b.startTicks);
    expect(clips).toHaveLength(2); expect(clips[0].durationTicks).toBe(S(4)); expect(clips[1].startTicks).toBe(S(4)); expect(clips[1].durationTicks).toBe(S(8)); expect(clips[1].sourceInTicks).toBe(S(2));
    expect(s.durationTicks()).toBe(S(12));
    s.undo(); expect(Object.keys(s.getDocument().clips)).toHaveLength(2); expect(s.durationTicks()).toBe(S(20));
  });
  it('deleteRange without ripple leaves a gap', () => {
    s.setRange({ start: S(4), end: S(12) }); s.deleteRange(false);
    expect(s.durationTicks()).toBe(S(20)); expect(Object.keys(s.getDocument().clips)).toHaveLength(2);
  });
  it('track helpers: insertTrack above/below, duplicateTrack, clipIdsOnTrack', () => {
    const above = s.insertTrack('overlay', v, 'above'); const below = s.insertTrack('audio', v, 'below');
    const order = s.getDocument().trackOrder; expect(order.indexOf(below)).toBeLessThan(order.indexOf(v)); expect(order.indexOf(above)).toBeGreaterThan(order.indexOf(v));
    const dup = s.duplicateTrack(v)!; expect(s.clipIdsOnTrack(dup)).toHaveLength(2); expect(s.getDocument().tracks[dup].name).toContain('copy');
  });
  it('toggleKeyframe adds then removes', () => {
    const id = Object.keys(s.getDocument().clips)[0];
    s.toggleKeyframe(id, 'transform.scale', S(2), 1.5); expect(s.hasKeyframeAt(s.getDocument().clips[id], 'transform.scale', S(2))).toBe(true);
    s.toggleKeyframe(id, 'transform.scale', S(2), 1.5); expect(s.hasKeyframeAt(s.getDocument().clips[id], 'transform.scale', S(2))).toBe(false);
  });
});

describe('clip speed & flips', () => {
  let s: TimelineStore; let v: string; let a: string; let b: string;
  beforeEach(() => { s = new TimelineStore(createEmptyProject('S')); v = s.addTrack('video'); s.addAsset(asset('x', 60)); a = s.addClip(baseClip(v, 'x', 0, 10)); b = s.addClip(baseClip(v, 'x', 10, 10)); });
  it('1.5× keeps source material and shortens the timeline duration', () => {
    const d = s.setClipSpeed(a, 1.5);
    expect(d).toBe(S(10) / 1.5); const c = s.getDocument().clips[a]; expect(c.speed).toBeCloseTo(1.5, 6); expect(c.durationTicks * c.speed).toBe(S(10));
    expect(s.getDocument().clips[b].startTicks).toBe(S(10)); // no ripple → gap stays
  });
  it('ripple closes the gap / pushes later clips', () => {
    s.setClipSpeed(a, 2, { ripple: true }); expect(s.getDocument().clips[b].startTicks).toBe(S(5));
    s.setClipSpeed(a, 0.5, { ripple: true }); expect(s.getDocument().clips[b].startTicks).toBe(S(20)); expect(s.getDocument().clips[a].durationTicks).toBe(S(20));
  });
  it('slowing down without ripple never overlaps the next clip', () => {
    s.setClipSpeed(a, 0.5); const c = s.getDocument().clips[a]; expect(c.startTicks + c.durationTicks).toBeLessThanOrEqual(S(10)); expect(c.durationTicks * c.speed).toBeCloseTo(S(10), -3);
  });
  it('setClipDuration targets an exact timeline length (60 min → 40 min = 1.5×)', () => {
    const s2 = new TimelineStore(createEmptyProject('L')); const t = s2.addTrack('video'); s2.addAsset(asset('long', 3600)); const id = s2.addClip(baseClip(t, 'long', 0, 3600));
    s2.setClipDuration(id, S(2400)); const c = s2.getDocument().clips[id]; expect(c.durationTicks).toBe(S(2400)); expect(c.speed).toBeCloseTo(1.5, 9);
  });
  it('keyframes are rescaled with the clip; preservePitch stored; undo restores', () => {
    s.addKeyframe(a, 'transform.scale', S(5), 2); s.setClipSpeed(a, 2, { preservePitch: false });
    expect(s.getDocument().clips[a].keyframes!['transform.scale'][0].atTicks).toBe(S(2.5)); expect(s.getDocument().clips[a].preservePitch).toBe(false);
    s.undo(); expect(s.getDocument().clips[a].speed).toBe(1); expect(s.getDocument().clips[a].keyframes!['transform.scale'][0].atTicks).toBe(S(5));
  });
  it('flip toggles are per-axis and undoable', () => {
    s.toggleFlip([a, b], 'h'); expect(s.getDocument().clips[a].transform.flipH).toBe(true); expect(s.getDocument().clips[b].transform.flipH).toBe(true);
    s.toggleFlip([a], 'h'); expect(s.getDocument().clips[a].transform.flipH).toBe(false); s.toggleFlip([a], 'v'); expect(s.getDocument().clips[a].transform.flipV).toBe(true);
    s.undo(); expect(s.getDocument().clips[a].transform.flipV).toBeFalsy();
  });
});

describe('export span (trim/split → exact export bounds)', () => {
  const mk = () => {
    const s = new TimelineStore(createEmptyProject('X'));
    const vId = s.addTrack('video'); const v = s.getDocument().tracks[vId];
    const hour = 3600 * TICKS_PER_SECOND;
    const asset = { id: 'src', path: '/x.mp4', name: 'x.mp4', kind: 'video' as const, durationTicks: hour, hasAudio: true, width: 1920, height: 1080, fps: { num: 30, den: 1 } };
    s.addAsset(asset);
    const base = { trackId: v.id, assetId: 'src', sourceInTicks: 0, speed: 1, transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }, volume: 1, muted: false, fadeInTicks: 0, fadeOutTicks: 0 };
    return { s, v, hour, base };
  };
  it('a 2-minute trimmed clip out of a 1-hour source exports as exactly 2 minutes', () => {
    const { s, hour, base } = mk();
    const two = 120 * TICKS_PER_SECOND;
    s.addClip({ ...base, startTicks: 0, durationTicks: two, sourceInTicks: 600 * TICKS_PER_SECOND });
    const span = exportSpan(s.getDocument());
    expect(span.totalTicks).toBe(two); expect(span.totalFrames).toBe(3600); expect(span.gapTicks).toBe(0); expect(span.warnings).toEqual([]);
    expect(span.totalTicks).toBeLessThan(hour / 10);
  });
  it('split + delete the middle: leading content only, trailing leftover far away is flagged and gaps are trimmed from the ends', () => {
    const { s, hour, base } = mk();
    const id = s.addClip({ ...base, startTicks: 0, durationTicks: hour });
    s.splitClip(id, 120 * TICKS_PER_SECOND); const ids = Object.keys(s.getDocument().clips);
    const right = ids.find(x => x !== id)!;
    // user trims the right part down to a 30 s tail at the 3 h mark (simulates a stray leftover)
    s.moveClip(right, 3 * hour, s.getDocument().clips[right].trackId); s.trimClip(right, 'out', -(s.getDocument().clips[right].durationTicks - 30 * TICKS_PER_SECOND));
    const span = exportSpan(s.getDocument());
    expect(span.strayClips.length).toBe(1); expect(span.warnings.some(w => /far from the rest/.test(w))).toBe(true);
    // selection scope = only the 2-minute head
    const sel = exportSpan(s.getDocument(), { scope: 'selection', selection: [id] });
    expect(sel.totalTicks).toBe(120 * TICKS_PER_SECOND); expect(sel.warnings).toEqual([]);
  });
  it('leading gap is not rendered; range is clamped to content', () => {
    const { s, base } = mk();
    s.addClip({ ...base, startTicks: 600 * TICKS_PER_SECOND, durationTicks: 60 * TICKS_PER_SECOND });
    const span = exportSpan(s.getDocument());
    expect(span.start).toBe(600 * TICKS_PER_SECOND); expect(span.totalTicks).toBe(60 * TICKS_PER_SECOND);
    const r = exportSpan(s.getDocument(), { scope: 'range', range: { start: 0, end: 2 * 3600 * TICKS_PER_SECOND } });
    expect(r.start).toBe(600 * TICKS_PER_SECOND); expect(r.end).toBe(660 * TICKS_PER_SECOND);
    const noTrim = exportSpan(s.getDocument(), { trimGaps: false });
    expect(noTrim.start).toBe(0); expect(noTrim.warnings.some(w => /leading black/.test(w))).toBe(true);
  });
  it('frame count uses round(), 29.97 fps', () => {
    const { s, base } = mk();
    s.addClip({ ...base, startTicks: 0, durationTicks: 10 * TICKS_PER_SECOND });
    expect(exportSpan(s.getDocument(), { fps: { num: 30000, den: 1001 } }).totalFrames).toBe(300);
  });
});
