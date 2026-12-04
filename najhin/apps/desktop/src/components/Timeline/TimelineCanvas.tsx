/**
 * TimelineCanvas — the clip lane surface (track headers live in <TrackHeaders/>).
 *
 * ONE <canvas>, virtualized to the visible tick range. Interaction state machine:
 *   idle → scrub | move(group) | trim | stretch(Alt) | marquee
 * A whole gesture = ONE undo step (beginBatch/endBatch).
 *
 * Camtasia parity:
 *  - click empty lane + drag  → rectangle marquee across tracks
 *  - drag a selected clip     → whole selection moves together (moveClips)
 *  - drag clip edge           → trim ; Alt+drag edge → speed stretch
 *  - Shift+click              → additive select
 *  - Ctrl/Cmd + wheel         → zoom anchored at cursor ; wheel → scroll
 */
import { useEffect, useRef, useCallback, useMemo, useState } from 'react';
import { TICKS_PER_SECOND, type Clip, type Track } from '@najhin/shared-types';
import { formatTimecode, frameDurationTicks } from '@najhin/timeline-engine';
import { useStore, useTracks, useDoc, useTransient } from '../../hooks/useTimeline';
import { peaksCache, spriteCache } from './peaks';
import { useContextMenu, MOD, type MenuItems } from '../ContextMenu';
import { getPrefs } from '../../state/prefs';
import { runCommand } from '../../state/shortcuts';

export const RULER_H = 26;
const TRACK_COLORS: Record<Track['kind'], string> = { video: '#4f8cf0', audio: '#2fb36a', overlay: '#b06cf5', recording: '#f59a3b' };
const HANDLE_PX = typeof window !== 'undefined' && matchMedia('(pointer: coarse)').matches ? 16 : 7;

type Drag =
  | { mode: 'idle' }
  | { mode: 'scrub' }
  | { mode: 'move'; ids: string[]; lastTicks: number; startY: number; trackDelta: number }
  | { mode: 'trim'; clipId: string; edge: 'in' | 'out'; lastX: number; stretch: boolean }
  | { mode: 'marquee'; x0: number; y0: number; additive: boolean }
  | { mode: 'range'; edge: 'start' | 'end' | 'new'; anchor: number }
  | { mode: 'marker'; id: string };
const RANGE_HANDLE_PX = 9;
let fxClipboard: Partial<Clip> | null = null;

export function TimelineCanvas() {
  const store = useStore();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<Drag>({ mode: 'idle' });
  const tracksBottomUp = useTracks();
  const tracks = useMemo(() => [...tracksBottomUp].reverse(), [tracksBottomUp]); // top-most first
  const clips = useDoc(p => p.clips);
  const assets = useDoc(p => p.assets);
  const settings = useDoc(p => p.settings);
  const markers = useDoc(p => p.markers);
  const t = useTransient(s => s);
  const showThumbs = getPrefs().thumbnailsOnClips, showWaves = getPrefs().waveformsOnClips;

  const pxPerTick = t.zoom / TICKS_PER_SECOND;
  const xOf = useCallback((ticks: number) => (ticks - t.scrollTicks) * pxPerTick, [t.scrollTicks, pxPerTick]);
  const ticksOf = useCallback((x: number) => t.scrollTicks + x / pxPerTick, [t.scrollTicks, pxPerTick]);

  const ctx = useContextMenu();
  // touch: pinch-to-zoom + long-press → context menu
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ dist: number; zoom: number; anchorTicks: number; cx: number } | null>(null);
  const longPress = useRef<number | undefined>(undefined);
  const [, force] = useState(0);
  useEffect(() => { const ro = new ResizeObserver(() => force(n => n + 1)); if (canvasRef.current) ro.observe(canvasRef.current); return () => ro.disconnect(); }, []);

  /* ---------------- Paint ---------------- */
  useEffect(() => {
    const canvas = canvasRef.current; if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const W = canvas.clientWidth, H = canvas.clientHeight;
    if (canvas.width !== W * dpr || canvas.height !== H * dpr) { canvas.width = W * dpr; canvas.height = H * dpr; }
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#1b1b1d'; ctx.fillRect(0, 0, W, H);
    const visStart = t.scrollTicks, visEnd = ticksOf(W);

    // Ruler
    ctx.fillStyle = '#141416'; ctx.fillRect(0, 0, W, RULER_H);
    const step = t.zoom > 240 ? 0.5 : t.zoom > 90 ? 1 : t.zoom > 40 ? 5 : t.zoom > 14 ? 10 : t.zoom > 6 ? 30 : 60;
    ctx.fillStyle = '#9a9aa3'; ctx.font = '10px ui-monospace, Menlo, monospace'; ctx.textBaseline = 'top';
    const firstSec = Math.floor(visStart / TICKS_PER_SECOND / step) * step;
    const fd = frameDurationTicks(settings.fps);
    for (let s = firstSec; s * TICKS_PER_SECOND < visEnd; s += step) {
      const x = xOf(s * TICKS_PER_SECOND);
      ctx.fillStyle = '#5a5a63'; ctx.fillRect(x, RULER_H - 9, 1, 9);
      ctx.fillStyle = '#9a9aa3'; ctx.fillText(formatTimecode(s * TICKS_PER_SECOND, settings.fps), x + 4, 5);
      if (fd * pxPerTick > 5) for (let f = fd; f < step * TICKS_PER_SECOND; f += fd) { ctx.fillStyle = '#3a3a42'; ctx.fillRect(xOf(s * TICKS_PER_SECOND + f), RULER_H - 4, 1, 4); }
      else { const sub = (step * TICKS_PER_SECOND) / 5; for (let k = 1; k < 5; k++) { ctx.fillStyle = '#3a3a42'; ctx.fillRect(xOf(s * TICKS_PER_SECOND + k * sub), RULER_H - 5, 1, 5); } }
      // vertical grid in lanes
      ctx.fillStyle = '#232327'; ctx.fillRect(x, RULER_H, 1, H - RULER_H);
    }

    // Range (work area): green/red handles on the ruler, dimmed lanes outside the range
    if (t.range) {
      const x0 = xOf(t.range.start), x1 = xOf(t.range.end);
      ctx.fillStyle = '#22c55e22'; ctx.fillRect(x0, 0, x1 - x0, RULER_H);
      ctx.fillStyle = '#00000055'; if (x0 > 0) ctx.fillRect(0, RULER_H, x0, H - RULER_H); if (x1 < W) ctx.fillRect(x1, RULER_H, W - x1, H - RULER_H);
      ctx.fillStyle = '#22c55e'; ctx.fillRect(x0 - 1, 0, 2, H); ctx.fillStyle = '#ef4444'; ctx.fillRect(x1 - 1, 0, 2, H);
      ctx.fillStyle = '#22c55e'; ctx.beginPath(); ctx.moveTo(x0, 0); ctx.lineTo(x0 + RANGE_HANDLE_PX, 0); ctx.lineTo(x0 + RANGE_HANDLE_PX, RULER_H - 10); ctx.lineTo(x0, RULER_H - 4); ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#ef4444'; ctx.beginPath(); ctx.moveTo(x1, 0); ctx.lineTo(x1 - RANGE_HANDLE_PX, 0); ctx.lineTo(x1 - RANGE_HANDLE_PX, RULER_H - 10); ctx.lineTo(x1, RULER_H - 4); ctx.closePath(); ctx.fill();
    }
    // Markers: flag on the ruler + thin line through the lanes
    for (const m of markers) {
      const mx = xOf(m.atTicks); if (mx < -40 || mx > W + 40) continue;
      ctx.fillStyle = m.color; ctx.fillRect(mx - 0.5, RULER_H - 8, 1, H - RULER_H + 8);
      ctx.beginPath(); ctx.moveTo(mx, RULER_H - 2); ctx.lineTo(mx - 6, RULER_H - 9); ctx.lineTo(mx - 6, RULER_H - 18); ctx.lineTo(mx + 6, RULER_H - 18); ctx.lineTo(mx + 6, RULER_H - 9); ctx.closePath(); ctx.fill();
      if (m.label && t.zoom > 20) { ctx.fillStyle = '#e7e7ea'; ctx.font = '600 10px system-ui'; ctx.textBaseline = 'top'; ctx.fillText(m.label, mx + 9, RULER_H - 19, 120); }
    }

    // Tracks
    let y = RULER_H;
    for (const track of tracks) {
      const h = track.height;
      ctx.fillStyle = track.locked ? '#1d1d1f' : '#202024'; ctx.fillRect(0, y, W, h);
      if (track.locked) { ctx.fillStyle = '#ffffff08'; for (let xx = -h; xx < W; xx += 14) { ctx.beginPath(); ctx.moveTo(xx, y + h); ctx.lineTo(xx + h, y); ctx.lineWidth = 4; ctx.strokeStyle = '#ffffff06'; ctx.stroke(); } }
      ctx.fillStyle = '#0d0d0f'; ctx.fillRect(0, y + h - 1, W, 1);
      for (const clip of Object.values(clips)) {
        if (clip.trackId !== track.id) continue;
        const cEnd = clip.startTicks + clip.durationTicks;
        if (cEnd < visStart || clip.startTicks > visEnd) continue;
        drawClip(ctx, clip, track, assets[clip.assetId ?? ''], xOf(clip.startTicks), y + 3, Math.max(2, clip.durationTicks * pxPerTick), h - 6, t.selection.clipIds.has(clip.id), pxPerTick, track.hidden || track.muted, showThumbs, showWaves);
      }
      y += h;
    }

    // Marquee
    if (t.marquee) {
      const { x0, y0, x1, y1 } = t.marquee;
      ctx.fillStyle = '#4f8cf033'; ctx.strokeStyle = '#4f8cf0'; ctx.lineWidth = 1;
      ctx.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
      ctx.strokeRect(Math.min(x0, x1) + 0.5, Math.min(y0, y1) + 0.5, Math.abs(x1 - x0), Math.abs(y1 - y0));
    }

    // Playhead
    const px = xOf(t.playheadTicks);
    if (px >= -8 && px <= W + 8) {
      ctx.fillStyle = '#e53935'; ctx.fillRect(px - 0.5, 0, 1.5, H);
      ctx.beginPath(); ctx.moveTo(px - 7, 0); ctx.lineTo(px + 7, 0); ctx.lineTo(px + 7, 8); ctx.lineTo(px, 14); ctx.lineTo(px - 7, 8); ctx.closePath(); ctx.fill();
    }
  }, [tracks, clips, assets, settings, markers, t, xOf, ticksOf, pxPerTick, showThumbs, showWaves]);

  /* ---------------- Hit testing ---------------- */
  const hit = useCallback((x: number, yPos: number): { track?: Track; trackIndex: number; clip?: Clip; edge?: 'in' | 'out' } => {
    let y = RULER_H;
    for (let i = 0; i < tracks.length; i++) {
      const track = tracks[i];
      if (yPos >= y && yPos < y + track.height) {
        const ticks = ticksOf(x);
        for (const clip of Object.values(clips)) {
          if (clip.trackId !== track.id) continue;
          if (ticks >= clip.startTicks && ticks < clip.startTicks + clip.durationTicks) {
            const x0 = xOf(clip.startTicks), x1 = xOf(clip.startTicks + clip.durationTicks);
            const edge = x - x0 < HANDLE_PX ? 'in' : x1 - x < HANDLE_PX ? 'out' : undefined;
            return { track, trackIndex: i, clip, edge };
          }
        }
        return { track, trackIndex: i };
      }
      y += track.height;
    }
    return { trackIndex: -1 };
  }, [tracks, clips, ticksOf, xOf]);

  const tracksBetweenY = (yA: number, yB: number) => {
    const [a, b] = yA < yB ? [yA, yB] : [yB, yA];
    let y = RULER_H; const out: string[] = [];
    for (const tr of tracks) { if (y + tr.height > a && y < b) out.push(tr.id); y += tr.height; }
    return out;
  };

  /* ---------------- Pointer ---------------- */
  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button === 2) return; // context menu handled by onContextMenu
    const rect = e.currentTarget.getBoundingClientRect();
    if (e.pointerType === 'touch') {
      pointers.current.set(e.pointerId, { x: e.clientX - rect.left, y: e.clientY - rect.top });
      if (pointers.current.size === 2) {
        // second finger: cancel any gesture, start pinch
        if (dragRef.current.mode === 'move' || dragRef.current.mode === 'trim') store.endBatch();
        dragRef.current = { mode: 'idle' }; store.setMarquee(undefined);
        const [a, b] = [...pointers.current.values()]; const cx = (a.x + b.x) / 2;
        pinch.current = { dist: Math.hypot(a.x - b.x, a.y - b.y), zoom: t.zoom, anchorTicks: ticksOf(cx), cx };
        window.clearTimeout(longPress.current); return;
      }
      // long-press (600 ms without moving) → context menu
      const sx = e.clientX, sy = e.clientY, target = e.currentTarget;
      longPress.current = window.setTimeout(() => { if (dragRef.current.mode !== 'idle') { if (dragRef.current.mode === 'move' || dragRef.current.mode === 'trim') store.endBatch(); dragRef.current = { mode: 'idle' }; store.setMarquee(undefined); } onContextMenu({ clientX: sx, clientY: sy, currentTarget: target, preventDefault() {}, stopPropagation() {} } as any); }, 600);
    }
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    e.currentTarget.setPointerCapture(e.pointerId);
    if (y < RULER_H) {
      // range handles
      if (t.range) { const x0 = xOf(t.range.start), x1 = xOf(t.range.end); if (Math.abs(x - x0) <= RANGE_HANDLE_PX) { dragRef.current = { mode: 'range', edge: 'start', anchor: t.range.end }; return; } if (Math.abs(x - x1) <= RANGE_HANDLE_PX) { dragRef.current = { mode: 'range', edge: 'end', anchor: t.range.start }; return; } }
      // marker flag
      const mk = markers.find(m => Math.abs(xOf(m.atTicks) - x) <= 7 && y >= RULER_H - 19); if (mk) { dragRef.current = { mode: 'marker', id: mk.id }; store.beginBatch('Move marker'); store.seek(mk.atTicks); return; }
      // Shift+drag on the ruler = draw a new range (Camtasia: drag the green/red handles)
      if (e.shiftKey) { const a = ticksOf(x); dragRef.current = { mode: 'range', edge: 'new', anchor: a }; store.setRange({ start: a, end: a + frameDurationTicks(settings.fps) }); return; }
      dragRef.current = { mode: 'scrub' }; store.seek(ticksOf(x)); return;
    }
    const h = hit(x, y);
    if (h.clip && h.track && !h.track.locked) {
      const sel = store.getTransient().selection.clipIds;
      if (h.edge) {
        store.select([h.clip.id]);
        store.beginBatch(e.altKey ? 'Stretch clip' : 'Trim clip');
        dragRef.current = { mode: 'trim', clipId: h.clip.id, edge: h.edge, lastX: x, stretch: e.altKey };
      } else {
        const ids = sel.has(h.clip.id) && !e.shiftKey ? [...sel] : (e.shiftKey ? [...sel, h.clip.id] : [h.clip.id]);
        store.select(ids);
        store.beginBatch('Move clip(s)');
        dragRef.current = { mode: 'move', ids, lastTicks: ticksOf(x), startY: y, trackDelta: 0 };
      }
    } else {
      if (!e.shiftKey) store.clearSelection();
      dragRef.current = { mode: 'marquee', x0: x, y0: y, additive: e.shiftKey };
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    if (e.pointerType === 'touch') {
      const prev = pointers.current.get(e.pointerId);
      if (prev && Math.hypot(prev.x - x, prev.y - y) > 8) window.clearTimeout(longPress.current);
      pointers.current.set(e.pointerId, { x, y });
      if (pinch.current && pointers.current.size === 2) {
        const [a, b] = [...pointers.current.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        const newZoom = Math.min(2000, Math.max(5, pinch.current.zoom * (dist / pinch.current.dist)));
        store.setZoom(newZoom);
        const cx = (a.x + b.x) / 2;
        store.setScroll(pinch.current.anchorTicks - cx / (newZoom / TICKS_PER_SECOND));
        return;
      }
    }
    const d = dragRef.current;
    if (d.mode === 'idle') {
      const h = hit(x, y);
      const onRange = y < RULER_H && t.range && (Math.abs(x - xOf(t.range.start)) <= RANGE_HANDLE_PX || Math.abs(x - xOf(t.range.end)) <= RANGE_HANDLE_PX);
      const onMarker = y < RULER_H && markers.some(m => Math.abs(xOf(m.atTicks) - x) <= 7);
      e.currentTarget.style.cursor = onRange || onMarker ? 'ew-resize' : y < RULER_H ? 'col-resize' : h.edge ? (e.altKey ? 'e-resize' : 'ew-resize') : h.clip ? 'grab' : 'crosshair';
      return;
    }
    if (d.mode === 'scrub') { store.seek(ticksOf(Math.max(0, x)), !e.altKey); return; }
    if (d.mode === 'range') { const v = Math.max(0, ticksOf(x)); if (d.edge === 'start') store.setRange({ start: Math.min(v, d.anchor - 1), end: d.anchor }); else if (d.edge === 'end') store.setRange({ start: d.anchor, end: Math.max(v, d.anchor + 1) }); else store.setRange({ start: Math.min(d.anchor, v), end: Math.max(d.anchor, v) }); return; }
    if (d.mode === 'marker') { const v = Math.max(0, ticksOf(x)); store.updateMarker(d.id, { atTicks: v }); store.seek(v); return; }
    if (d.mode === 'move') {
      const nowTicks = ticksOf(x);
      const dt = nowTicks - d.lastTicks;
      // vertical track change: compute delta in track slots relative to drag start
      const h = hit(x, y); const start = hit(x, d.startY);
      const wantDelta = h.trackIndex >= 0 && start.trackIndex >= 0 ? -(h.trackIndex - start.trackIndex) : 0; // reversed because tracks drawn top→bottom
      const trackDelta = wantDelta - d.trackDelta;
      if (Math.abs(dt) >= frameDurationTicks(settings.fps) / 2 || trackDelta) {
        store.moveClips(d.ids, dt, trackDelta);
        d.lastTicks = nowTicks; d.trackDelta = wantDelta;
      }
      return;
    }
    if (d.mode === 'trim') {
      const deltaTicks = (x - d.lastX) / pxPerTick;
      if (d.stretch) store.stretchClip(d.clipId, d.edge, deltaTicks); else store.trimClip(d.clipId, d.edge, deltaTicks);
      d.lastX = x; return;
    }
    if (d.mode === 'marquee') {
      store.setMarquee({ x0: d.x0, y0: d.y0, x1: x, y1: y });
      store.selectInRange(tracksBetweenY(d.y0, y), ticksOf(d.x0), ticksOf(x), d.additive);
      // auto-scrub playhead to marquee start like Camtasia? keep playhead still.
    }
  };

  const onPointerUp = (e?: React.PointerEvent<HTMLCanvasElement>) => {
    if (e) { pointers.current.delete(e.pointerId); if (pointers.current.size < 2) pinch.current = null; }
    window.clearTimeout(longPress.current);
    const d = dragRef.current;
    if (d.mode === 'move' || d.mode === 'trim' || d.mode === 'marker') store.endBatch();
    if (d.mode === 'marquee') store.setMarquee(undefined);
    dragRef.current = { mode: 'idle' };
  };

  const onWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (e.ctrlKey || e.metaKey) {
      const rect = e.currentTarget.getBoundingClientRect();
      const cx = e.clientX - rect.left; const anchor = ticksOf(cx);
      const newZoom = Math.min(2000, Math.max(5, t.zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
      store.setZoom(newZoom);
      store.setScroll(anchor - cx / (newZoom / TICKS_PER_SECOND));
    } else store.setScroll(t.scrollTicks + (e.deltaX || e.deltaY) / pxPerTick);
  };

  /* Drop from the media bin / annotations panel */
  const onDragOver = (e: React.DragEvent<HTMLCanvasElement>) => { if (e.dataTransfer.types.includes('najhin/asset') || e.dataTransfer.types.includes('najhin/annotation')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } };
  const onDrop = (e: React.DragEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    const at = Math.max(0, ticksOf(Math.max(0, x)));
    const assetId = e.dataTransfer.getData('najhin/asset');
    const annot = e.dataTransfer.getData('najhin/annotation');
    if (!assetId && !annot) return;
    e.preventDefault();
    const doc = store.getDocument();
    if (assetId) {
      const asset = doc.assets[assetId]; if (!asset) return;
      const wanted = asset.kind === 'audio' ? 'audio' : 'video';
      let track = hit(x, y).track;
      if (!track || track.kind !== wanted || track.locked) track = tracks.find(tr => tr.kind === wanted && !tr.locked);
      const trackId = track?.id ?? store.addTrack(wanted);
      store.addClip({ trackId, assetId, startTicks: at, durationTicks: asset.durationTicks, sourceInTicks: 0, speed: 1,
        transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }, volume: 1, muted: false, fadeInTicks: 0, fadeOutTicks: 0 });
    } else {
      window.dispatchEvent(new CustomEvent('najhin:add-annotation', { detail: { preset: annot, atTicks: at, trackId: hit(x, y).track?.kind === 'overlay' ? hit(x, y).track?.id : undefined } }));
    }
  };

  const onDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect(); const x = e.clientX - rect.left, y = e.clientY - rect.top;
    if (y >= RULER_H) { const h = hit(x, y); if (h.clip) window.dispatchEvent(new CustomEvent('najhin:show-properties', { detail: { clipId: h.clip.id } })); return; }
    const mk = markers.find(m => Math.abs(xOf(m.atTicks) - x) <= 7);
    if (mk) { const label = prompt('Marker name', mk.label); if (label !== null) store.updateMarker(mk.id, { label }); }
    else store.addMarker(ticksOf(x));
  };

  const onContextMenu = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    const h = hit(x, y);
    const ph = store.getTransient().playheadTicks;
    const sel = store.getTransient().selection.clipIds;
    if (y < RULER_H) {
      const at = ticksOf(Math.max(0, x)); const mk = markers.find(m => Math.abs(xOf(m.atTicks) - x) <= 7); const r = store.getTransient().range;
      const items: MenuItems = mk ? [
        { label: `Rename “${mk.label}”`, icon: '✏', onClick: () => { const l = prompt('Marker name', mk.label); if (l !== null) store.updateMarker(mk.id, { label: l }); } },
        { label: 'Colour', icon: '🎨', onClick: () => { const colors = ['#22c55e', '#3b82f6', '#f59e0b', '#ef4444', '#a855f7', '#ec4899']; store.updateMarker(mk.id, { color: colors[(colors.indexOf(mk.color) + 1) % colors.length] }); } },
        { label: 'Go to marker', icon: '⤓', onClick: () => store.seek(mk.atTicks) },
        { label: 'Split all tracks here', icon: '✂', onClick: () => { store.seek(mk.atTicks); store.clearSelection(); store.splitSelectionAt(mk.atTicks); } },
        'separator',
        { label: 'Remove marker', icon: '🗑', danger: true, onClick: () => store.removeMarker(mk.id) },
        { label: 'Remove all markers', icon: '🗑', danger: true, disabled: markers.length < 2, onClick: () => { if (confirm(`Remove ${markers.length} markers?`)) store.clearMarkers(); } },
      ] : [
        { label: 'Add marker here', icon: '🔖', shortcut: 'M', onClick: () => store.addMarker(at) },
        { label: 'Move playhead here', icon: '▼', onClick: () => store.seek(at) },
        'separator',
        { label: 'Set range start here', icon: '⟦', shortcut: '[', onClick: () => store.setRangeIn(at) },
        { label: 'Set range end here', icon: '⟧', shortcut: ']', onClick: () => store.setRangeOut(at) },
        { label: 'Range = whole timeline', icon: '⟷', onClick: () => store.setRange({ start: 0, end: store.durationTicks() }) },
        { label: 'Select clips in range', icon: '▣', disabled: !r, onClick: () => store.selectRange() },
        { label: 'Delete range', icon: '✂', disabled: !r, danger: true, onClick: () => store.deleteRange(false) },
        { label: 'Ripple delete range (close gap)', icon: '⇆', disabled: !r, danger: true, onClick: () => store.deleteRange(true) },
        { label: 'Export range…', icon: '🚀', disabled: !r, onClick: () => runCommand('file.export') },
        { label: 'Clear range', icon: '✕', disabled: !r, onClick: () => store.clearRange() },
        'separator',
        { label: `${store.getTransient().loop ? '✓ ' : ''}Loop playback in range`, icon: '⟲', shortcut: 'L', onClick: () => store.setLoop(!store.getTransient().loop) },
      ];
      ctx.open(e, items); return;
    }
    if (h.clip) {
      // right-clicking an unselected clip selects it (like Camtasia)
      if (!sel.has(h.clip.id)) store.select([h.clip.id]);
      const ids = [...store.getTransient().selection.clipIds];
      const locked = !!h.track?.locked;
      const spans = ids.some(id => { const c = store.getDocument().clips[id]; return c && ph > c.startTicks && ph < c.startTicks + c.durationTicks; });
      const items: MenuItems = [
        { label: 'Split at Playhead', icon: '✂', shortcut: 'S', disabled: locked || !spans, onClick: () => store.splitSelectionAt(ph) },
        'separator',
        { label: 'Cut', icon: '✁', shortcut: `${MOD}X`, disabled: locked, onClick: () => store.cut(ids) },
        { label: 'Copy', icon: '⎘', shortcut: `${MOD}C`, onClick: () => store.copy(ids) },
        { label: 'Paste', icon: '📋', shortcut: `${MOD}V`, disabled: !store.hasClipboard, onClick: () => store.paste(ph) },
        { label: 'Duplicate', icon: '⧉', shortcut: `${MOD}D`, disabled: locked, onClick: () => store.duplicate(ids) },
        'separator',
        { label: 'Trim start to playhead', icon: '⇤', shortcut: 'I', disabled: locked || ids.length !== 1 || !spans, onClick: () => { const c = store.getDocument().clips[ids[0]]; store.trimClip(ids[0], 'in', ph - c.startTicks); } },
        { label: 'Trim end to playhead', icon: '⇥', shortcut: 'O', disabled: locked || ids.length !== 1 || !spans, onClick: () => { const c = store.getDocument().clips[ids[0]]; store.trimClip(ids[0], 'out', ph - (c.startTicks + c.durationTicks)); } },
        { label: h.clip.muted ? 'Unmute clip' : 'Mute clip', icon: h.clip.muted ? '🔈' : '🔇', disabled: locked, onClick: () => { for (const id of ids) store.updateClip(id, { muted: !h.clip!.muted }, 'Mute'); } },
        'separator',
        { label: 'Delete', icon: '🗑', shortcut: 'Del', disabled: locked, danger: true, onClick: () => store.removeClips(ids) },
        { label: store.getTransient().rippleEnabled ? 'Ripple delete (on)' : 'Ripple delete', icon: '⇆', disabled: locked, danger: true, onClick: () => { const was = store.getTransient().rippleEnabled; if (!was) store.toggleRipple(); store.removeClips(ids); if (!was) store.toggleRipple(); } },
        'separator',
        { label: 'Add marker on clip start', icon: '🔖', onClick: () => store.addMarker(h.clip!.startTicks, h.clip!.label ?? 'Clip', '#3b82f6', h.clip!.id) },
        { label: 'Colour tag', icon: '🏷', onClick: () => { const colors = [undefined, '#ef4444', '#f59e0b', '#22c55e', '#06b6d4', '#a855f7', '#ec4899']; const i = colors.indexOf(h.clip!.color); for (const id of ids) store.updateClip(id, { color: colors[(i + 1) % colors.length] }, 'Colour tag'); } },
        { label: `Clip speed… (${h.clip.speed.toFixed(2)}×)`, icon: '⏩', disabled: locked || !h.clip.assetId, onClick: () => { const v = prompt('Speed multiplier (0.25 – 8) or target seconds with "s" (e.g. 40s)', h.clip!.speed.toFixed(2)); if (!v) return; store.beginBatch('Clip speed'); for (const id of ids) { if (/s$/i.test(v.trim())) store.setClipDuration(id, Math.round(parseFloat(v) * TICKS_PER_SECOND), { ripple: store.getTransient().rippleEnabled }); else store.setClipSpeed(id, parseFloat(v), { ripple: store.getTransient().rippleEnabled }); } store.endBatch(); } },
        { label: h.clip.transform.flipH ? '✓ Flip horizontal' : 'Flip horizontal', icon: '⇋', disabled: locked, onClick: () => store.toggleFlip(ids, 'h') },
        { label: h.clip.transform.flipV ? '✓ Flip vertical' : 'Flip vertical', icon: '⇅', disabled: locked, onClick: () => store.toggleFlip(ids, 'v') },
        { label: 'Separate audio and video', icon: '⫶', disabled: locked || !h.clip.assetId || h.track?.kind === 'audio' || !store.getDocument().assets[h.clip.assetId!]?.hasAudio, onClick: () => separateAudio(h.clip!.id) },
        { label: 'Copy effects', icon: '🪄', onClick: () => { fxClipboard = { visualFx: h.clip!.visualFx, audioFx: h.clip!.audioFx, cursorFx: h.clip!.cursorFx, behavior: h.clip!.behavior, transitionIn: h.clip!.transitionIn, transitionOut: h.clip!.transitionOut }; } },
        { label: 'Paste effects', icon: '🪄', disabled: !fxClipboard || locked, onClick: () => { for (const id of ids) store.updateClip(id, { ...fxClipboard }, 'Paste effects'); } },
        { label: 'Remove all effects', icon: '🧹', disabled: locked, onClick: () => { for (const id of ids) store.updateClip(id, { visualFx: undefined, audioFx: undefined, cursorFx: undefined, behavior: undefined, transitionIn: undefined, transitionOut: undefined, keyframes: undefined, crop: undefined, transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 } }, 'Remove effects'); } },
        'separator',
        { label: 'Properties', icon: 'ℹ', onClick: () => window.dispatchEvent(new CustomEvent('najhin:show-properties', { detail: { clipId: h.clip!.id } })) },
      ];
      ctx.open(e, items);
    } else {
      const items: MenuItems = [
        { label: 'Paste', icon: '📋', shortcut: `${MOD}V`, disabled: !store.hasClipboard, onClick: () => store.paste(ticksOf(Math.max(0, x))) },
        { label: 'Select all', icon: '▣', shortcut: `${MOD}A`, onClick: () => store.selectAll() },
        'separator',
        { label: 'Add video track', icon: '🎞', onClick: () => store.addTrack('video') },
        { label: 'Add audio track', icon: '🎵', onClick: () => store.addTrack('audio') },
        { label: 'Add annotation track', icon: '✎', onClick: () => store.addTrack('overlay') },
        ...(h.track ? ['separator' as const,
          { label: h.track.locked ? `Unlock "${h.track.name}"` : `Lock "${h.track.name}"`, icon: '🔒', onClick: () => store.setTrackFlag(h.track!.id, 'locked', !h.track!.locked) },
          { label: `Remove track "${h.track.name}"`, icon: '🗑', danger: true, onClick: () => { if (confirm(`Remove track "${h.track!.name}" and its clips?`)) store.removeTrack(h.track!.id); } }] : []),
        'separator',
        { label: `Snap: ${store.getTransient().snapEnabled ? 'on' : 'off'}`, icon: '🧲', shortcut: 'N', onClick: () => store.toggleSnap() },
        { label: `Ripple edit: ${store.getTransient().rippleEnabled ? 'on' : 'off'}`, icon: '⇆', shortcut: 'R', onClick: () => store.toggleRipple() },
      ];
      ctx.open(e, items);
    }
  };

  /** Camtasia "Separate audio and video": duplicate the clip on an audio track, mute the video copy. */
  const separateAudio = (clipId: string) => {
    const c = store.getDocument().clips[clipId]; if (!c) return;
    const doc = store.getDocument();
    store.beginBatch('Separate audio and video');
    const audioTrack = doc.trackOrder.map(id => doc.tracks[id]).find(t => t.kind === 'audio' && !t.locked)?.id ?? store.addTrack('audio', 'Audio');
    store.addClip({ ...structuredClone(c), trackId: audioTrack, transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }, visualFx: undefined, keyframes: undefined, label: `${c.label ?? 'audio'} (audio)` } as any);
    store.updateClip(clipId, { muted: true }, 'Mute video');
    store.endBatch();
  };

  return (<>
    {ctx.element}
    <canvas id="timeline-canvas" ref={canvasRef} className="timeline-canvas" onDragOver={onDragOver} onDrop={onDrop}
      style={{ width: '100%', height: '100%', display: 'block', touchAction: 'none' }}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} onWheel={onWheel} onContextMenu={onContextMenu} onDoubleClick={onDoubleClick} />
  </>);
}

/* ---------------- Clip painter ---------------- */
function drawClip(ctx: CanvasRenderingContext2D, clip: Clip, track: Track, asset: { name?: string; waveformPath?: string; thumbnailSpritePath?: string; durationTicks: number } | undefined,
  x: number, y: number, w: number, h: number, selected: boolean, pxPerTick: number, dim: boolean, showThumbs = true, showWaves = true) {
  const color = clip.color ?? TRACK_COLORS[track.kind];
  ctx.save();
  if (dim) ctx.globalAlpha = 0.45;
  ctx.beginPath(); roundRect(ctx, x, y, w, h, 4); ctx.clip();
  // body gradient
  const g = ctx.createLinearGradient(0, y, 0, y + h); g.addColorStop(0, color + 'aa'); g.addColorStop(1, color + '66');
  ctx.fillStyle = track.kind === 'audio' ? '#1f3b2a' : g; ctx.fillRect(x, y, w, h);

  // filmstrip
  if (showThumbs && asset?.thumbnailSpritePath && track.kind !== 'audio') {
    const img = spriteCache.get(asset.thumbnailSpritePath);
    if (img) {
      const tw = 160, th = img.height / 2, drawH = h - 16, drawW = drawH * (tw / th);
      const secPerThumb = Math.max(1, Math.floor(asset.durationTicks / TICKS_PER_SECOND) / 20);
      for (let px = 0; px < w; px += drawW) {
        const srcSec = (clip.sourceInTicks + (px / pxPerTick) * clip.speed) / TICKS_PER_SECOND;
        const idx = Math.min(19, Math.floor(srcSec / secPerThumb));
        ctx.drawImage(img, (idx % 10) * tw, Math.floor(idx / 10) * th, tw, th, x + px, y + 16, Math.min(drawW, w - px), drawH);
      }
    }
  }
  // waveform
  const peaks = showWaves && asset?.waveformPath ? peaksCache.get(asset.waveformPath) : undefined;
  if (peaks) {
    const top = track.kind === 'audio' ? y : y + 16; const hh = track.kind === 'audio' ? h : h - 16;
    const mid = top + hh / 2, amp = (hh / 2 - 2) / 128;
    ctx.fillStyle = track.kind === 'audio' ? '#6ee7a0' : '#ffffffaa';
    const startSec = clip.sourceInTicks / TICKS_PER_SECOND, ticksPerPx = 1 / pxPerTick;
    for (let px = 0; px < w; px++) {
      const srcSec = startSec + (px * ticksPerPx * clip.speed) / TICKS_PER_SECOND;
      const i = Math.floor(srcSec * peaks.perSecond); if (i >= peaks.count) break;
      const lo = peaks.data[i * 2], hi = peaks.data[i * 2 + 1];
      const vol = clip.volume;
      ctx.fillRect(x + px, mid - hi * amp * vol, 1, Math.max(1, (hi - lo) * amp * vol));
    }
  }
  // annotation glyph
  if (clip.annotation) { ctx.fillStyle = '#ffffff22'; ctx.fillRect(x, y, w, h); }

  // header strip + label
  ctx.fillStyle = '#00000066'; ctx.fillRect(x, y, w, 16);
  ctx.fillStyle = '#f4f4f5'; ctx.font = '600 11px system-ui'; ctx.textBaseline = 'middle';
  const label = clip.label ?? clip.text?.content ?? (clip.annotation ? `${clip.annotation.kind}` : asset?.name ?? '');
  const speedTag = Math.abs(clip.speed - 1) > 0.001 ? `  ${clip.speed.toFixed(2)}×` : '';
  ctx.fillText(label + speedTag, x + 6, y + 8, Math.max(0, w - 12));
  // fades
  ctx.strokeStyle = '#ffffffcc'; ctx.lineWidth = 1;
  if (clip.fadeInTicks) { ctx.beginPath(); ctx.moveTo(x, y + h); ctx.lineTo(x + clip.fadeInTicks * pxPerTick, y + 16); ctx.stroke(); }
  if (clip.fadeOutTicks) { ctx.beginPath(); ctx.moveTo(x + w, y + h); ctx.lineTo(x + w - clip.fadeOutTicks * pxPerTick, y + 16); ctx.stroke(); }
  // transitions
  if (clip.transitionIn) { ctx.fillStyle = '#ffffff33'; const tw = clip.transitionIn.durationTicks * pxPerTick; ctx.beginPath(); ctx.moveTo(x, y + h); ctx.lineTo(x + tw, y + 16); ctx.lineTo(x + tw, y + h); ctx.closePath(); ctx.fill(); }
  if (clip.transitionOut) { ctx.fillStyle = '#ffffff33'; const tw = clip.transitionOut.durationTicks * pxPerTick; ctx.beginPath(); ctx.moveTo(x + w, y + h); ctx.lineTo(x + w - tw, y + 16); ctx.lineTo(x + w - tw, y + h); ctx.closePath(); ctx.fill(); }
  // effect badges (fx / cursor / captions)
  const badges = [clip.visualFx && 'fx', clip.cursorFx && 'cursor', clip.audioFx?.noiseRemoval && 'nr'].filter(Boolean) as string[];
  if (badges.length && w > 60) { ctx.font = '600 9px system-ui'; ctx.textBaseline = 'middle'; let bx = x + w - 6; for (const b of badges.reverse()) { const bw = ctx.measureText(b).width + 8; bx -= bw + 3; ctx.fillStyle = '#000000aa'; ctx.beginPath(); roundRect(ctx, bx, y + 3, bw, 11, 3); ctx.fill(); ctx.fillStyle = '#fbbf24'; ctx.fillText(b, bx + 4, y + 8.5); } }
  // keyframe diamonds
  if (clip.keyframes) {
    const all = new Set<number>(); for (const l of Object.values(clip.keyframes)) for (const k of l) all.add(k.atTicks);
    ctx.fillStyle = '#fbbf24';
    for (const at of all) { const kx = x + at * pxPerTick, ky = y + h - 7; ctx.beginPath(); ctx.moveTo(kx, ky - 4); ctx.lineTo(kx + 4, ky); ctx.lineTo(kx, ky + 4); ctx.lineTo(kx - 4, ky); ctx.closePath(); ctx.fill(); }
  }
  ctx.restore();
  ctx.strokeStyle = selected ? '#ffd54f' : '#00000088'; ctx.lineWidth = selected ? 2 : 1;
  ctx.beginPath(); roundRect(ctx, x + 0.5, y + 0.5, w - 1, h - 1, 4); ctx.stroke();
  if (selected && w > HANDLE_PX * 3) { ctx.fillStyle = '#ffd54f'; ctx.fillRect(x, y + 2, 3, h - 4); ctx.fillRect(x + w - 3, y + 2, 3, h - 4); }
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
