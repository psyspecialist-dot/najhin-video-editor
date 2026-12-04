/**
 * Composite preview (Camtasia canvas).
 *  - One <video>/<audio> element per visible clip (HW decode by the WebView), pooled (max 4).
 *  - Keyframes + behaviors evaluated per frame via evaluateTransform (same code as export).
 *  - Visual FX / cursor FX / captions drawn by the shared compositor (WYSIWYG with export).
 *  - Tools: Edit (drag = move, 8 handles = scale, top knob = rotate, Shift = keep aspect/15° steps),
 *           Crop (drag edges/corners), Pan (drag canvas when zoomed). Double-click a text/annotation → edit text.
 *  - Playback honours the In/Out range + loop; preview quality from Preferences.
 */
import { useEffect, useRef, useState } from 'react';
import { TICKS_PER_SECOND, type MediaAsset, type Clip } from '@najhin/shared-types';
import { useStore, useDoc, useTransient } from '../../hooks/useTimeline';
import { fadeAlpha, clipBox, clipGeometry, drawSource, drawText, drawAnnotation, drawCaption, dbToLin, clamp01, handlePoints, HANDLE_NAMES, HANDLE_R, sampleColor, type HandleName } from './compositor';
import { getPrefs } from '../../state/prefs';
import { native } from '../../bridge/native';

const MAX_MOUNTED = 4;
type Drag = { kind: 'move' | 'pan' | 'crop' | 'scale' | 'rotate'; clipId?: string; edge?: string; handle?: HandleName; lx: number; ly: number; start?: { scale: number; rotation: number; x: number; y: number; dw: number; dh: number; cx: number; cy: number } };

export function Preview() {
  const store = useStore();
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const poolRef = useRef(new Map<string, HTMLVideoElement | HTMLAudioElement>());
  const srcSize = useRef(new Map<string, { w: number; h: number }>());
  const settings = useDoc(p => p.settings);
  const tool = useTransient(t => t.tool);
  const canvasZoom = useTransient(t => t.canvasZoom);
  const canvasPan = useTransient(t => t.canvasPan);
  const dragRef = useRef<Drag | null>(null);
  const [cursor, setCursor] = useState('default');
  const [editing, setEditing] = useState<{ clipId: string; x: number; y: number; value: string } | null>(null);

  /* ---------- render loop ---------- */
  useEffect(() => {
    let raf = 0; let last = performance.now();
    const pool = poolRef.current;
    const imgs = new Map<string, HTMLImageElement>();
    const getImg = (asset: MediaAsset) => { let i = imgs.get(asset.id); if (!i) { i = new Image(); i.crossOrigin = 'anonymous'; i.src = native.mediaUrl(asset.path); i.onload = () => srcSize.current.set(asset.id, { w: i!.naturalWidth, h: i!.naturalHeight }); imgs.set(asset.id, i); } return i; };
    const getEl = (asset: MediaAsset) => {
      let el = pool.get(asset.id);
      if (!el) {
        el = asset.kind === 'audio' ? document.createElement('audio') : document.createElement('video');
        el.src = native.mediaUrl(asset.proxyPath ?? asset.path); el.preload = 'auto'; el.crossOrigin = 'anonymous'; (el as HTMLVideoElement).playsInline = true;
        el.addEventListener('loadedmetadata', () => { const v = el as HTMLVideoElement; if (v.videoWidth) srcSize.current.set(asset.id, { w: v.videoWidth, h: v.videoHeight }); });
        pool.set(asset.id, el);
        if (pool.size > MAX_MOUNTED + 2) { const [k, v] = pool.entries().next().value!; v.pause(); v.removeAttribute('src'); v.load(); pool.delete(k); }
      }
      return el;
    };

    const frame = (now: number) => {
      const tr = store.getTransient(); const doc = store.getDocument(); const canvas = canvasRef.current;
      if (tr.isPlaying) {
        const next = tr.playheadTicks + ((now - last) / 1000) * TICKS_PER_SECOND;
        const end = tr.range && tr.loop ? tr.range.end : store.durationTicks();
        const begin = tr.range && tr.loop ? tr.range.start : 0;
        if (end > 0 && next >= end) { store.seek(begin, false); if (!tr.loop) store.setPlaying(false); } else store.seek(next, false);
      }
      last = now;
      if (canvas) {
        const q = getPrefs().previewQuality; const targetW = q === 'quarter' ? 480 : q === 'half' ? 720 : 960;
        if (canvas.width !== targetW) { canvas.width = targetW; canvas.height = Math.round(targetW / (doc.settings.width / doc.settings.height)); }
        const ctx = canvas.getContext('2d')!; const W = canvas.width, H = canvas.height;
        ctx.fillStyle = doc.settings.backgroundColor; ctx.fillRect(0, 0, W, H);
        const ph = store.getTransient().playheadTicks;
        const comp = store.compositionAt(ph);
        const active = new Set<string>(); const anySolo = Object.values(doc.tracks).some(t => t.solo);
        for (const { track, clip } of comp) {
          const selected = tr.selection.clipIds.has(clip.id);
          if (clip.annotation) { drawAnnotation(ctx, clip, canvas, ph, store.transformAt(clip, ph).opacity); if (selected) drawAnnotationHandles(ctx, clip, canvas); continue; }
          if (track.kind === 'overlay' && clip.text) { drawText(ctx, clip, canvas, ph); if (selected) drawTextHandles(ctx, clip, canvas, ph); continue; }
          const asset = clip.assetId ? doc.assets[clip.assetId] : undefined; if (!asset) continue;
          if (asset.kind === 'image') { const img = getImg(asset); if (img.complete && img.naturalWidth) drawSource(ctx, img, clip, canvas, ph, selected, tr.tool); continue; }
          const el = getEl(asset); active.add(asset.id);
          const localSec = ((ph - clip.startTicks) * clip.speed + clip.sourceInTicks) / TICKS_PER_SECOND;
          // Seek only when actually off-target. Re-assigning currentTime every rAF while paused re-triggers a seek each
          // frame, so readyState never settles at HAVE_CURRENT_DATA and the canvas stays black (seek storm).
          const tol = tr.isPlaying ? 0.08 : 0.5 / (doc.settings.fps.num / doc.settings.fps.den);
          if (!el.seeking && Math.abs(el.currentTime - localSec) > tol) el.currentTime = localSec;
          if (el.playbackRate !== clip.speed) el.playbackRate = Math.min(16, Math.max(0.0625, clip.speed));
          const pp = clip.preservePitch !== false; if ((el as any).preservesPitch !== pp) { (el as any).preservesPitch = pp; (el as any).mozPreservesPitch = pp; }
          const audible = asset.hasAudio && !clip.muted && !track.muted && !(anySolo && !track.solo);
          el.muted = !audible; el.volume = Math.min(1, clip.volume * dbToLin(clip.audioFx?.gainDb ?? 0)) * fadeAlpha(clip, ph);
          if (tr.isPlaying && el.paused) el.play().catch(() => {}); if (!tr.isPlaying && !el.paused) el.pause();
          if (asset.kind !== 'audio' && track.kind !== 'audio') { const v = el as HTMLVideoElement; if (v.readyState >= 2) drawSource(ctx, v, clip, canvas, ph, selected, tr.tool); }
        }
        for (const [id, el] of pool) if (!active.has(id) && !el.paused) el.pause();
        const cap = doc.captions?.find(c => ph >= c.startTicks && ph < c.endTicks); if (cap) drawCaption(ctx, cap, doc.captionStyle, canvas);
        // range/loop badge
        if (tr.range && tr.loop) { ctx.save(); ctx.fillStyle = '#22c55ecc'; ctx.font = '600 12px system-ui'; ctx.fillText('⟲ LOOP', 10, 18); ctx.restore(); }
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => { cancelAnimationFrame(raf); pool.forEach(el => el.pause()); };
  }, [store]);

  /* ---------- hit-testing helpers ---------- */
  const canvasPoint = (e: { clientX: number; clientY: number }) => {
    const c = canvasRef.current!; const r = c.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * c.width, y: ((e.clientY - r.top) / r.height) * c.height };
  };
  const sizeOf = (clip: Clip) => (clip.assetId ? srcSize.current.get(clip.assetId) : undefined);
  /** Which handle (if any) is under p for a selected raster clip — in the clip's rotated frame. */
  const handleAt = (clip: Clip, p: { x: number; y: number }, ph: number): HandleName | undefined => {
    if (clip.annotation || clip.text) return undefined;
    const g = clipGeometry(clip, canvasRef.current!, ph, sizeOf(clip));
    const dx = p.x - g.cx, dy = p.y - g.cy; const cos = Math.cos(-g.rot), sin = Math.sin(-g.rot); const lx = dx * cos - dy * sin, ly = dx * sin + dy * cos;
    const tol = HANDLE_R * 1.6;
    if (tool !== 'crop' && Math.hypot(lx, ly + g.dh / 2 + 34) < tol) return 'rotate';
    const pts = handlePoints(g.dw, g.dh); for (let i = 0; i < pts.length; i++) if (Math.hypot(lx - pts[i][0], ly - pts[i][1]) < tol) return HANDLE_NAMES[i];
    return undefined;
  };
  const topClipAt = (p: { x: number; y: number }, ph: number) => {
    const comp = store.compositionAt(ph).filter(c => c.track.kind !== 'audio').reverse();
    for (const { clip } of comp) { const box = clipBox(clip, canvasRef.current!, ph, sizeOf(clip)); if (box && p.x >= box.x && p.x <= box.x + box.w && p.y >= box.y && p.y <= box.y + box.h) return clip; }
    return undefined;
  };

  /* ---------- canvas tools ---------- */
  const onDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button === 2) return;
    // Eyedropper (Visual FX → Remove/Replace colour → 🧪): one click samples the composited pixel and resolves the pending request
    const pick = (window as any).__najhinEyedropper as ((hex: string) => void) | undefined;
    if (pick) { const p0 = canvasPoint(e); pick(sampleColor(canvasRef.current!, p0.x, p0.y)); (window as any).__najhinEyedropper = undefined; setCursor('default'); return; }
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = canvasPoint(e); const ph = store.getTransient().playheadTicks;
    if (tool === 'pan') { dragRef.current = { kind: 'pan', lx: e.clientX, ly: e.clientY }; return; }
    // 1. handles of the currently selected clip win
    const selId = [...store.getTransient().selection.clipIds][0]; const selClip = selId ? store.getDocument().clips[selId] : undefined;
    if (selClip && store.compositionAt(ph).some(c => c.clip.id === selClip.id)) {
      const h = handleAt(selClip, p, ph);
      if (h) {
        const g = clipGeometry(selClip, canvasRef.current!, ph, sizeOf(selClip));
        const t = selClip.transform;
        if (tool === 'crop' && h !== 'rotate') { dragRef.current = { kind: 'crop', clipId: selClip.id, edge: h, lx: p.x, ly: p.y }; store.beginBatch('Crop'); return; }
        dragRef.current = { kind: h === 'rotate' ? 'rotate' : 'scale', clipId: selClip.id, handle: h, lx: p.x, ly: p.y, start: { scale: t.scale, rotation: t.rotation, x: t.x, y: t.y, dw: g.dw, dh: g.dh, cx: g.cx, cy: g.cy } };
        store.beginBatch(h === 'rotate' ? 'Rotate on canvas' : 'Scale on canvas'); return;
      }
    }
    // 2. pick top-most visual clip under cursor
    const clip = topClipAt(p, ph);
    if (clip) {
      store.select([clip.id]);
      if (tool === 'crop' && !clip.annotation && !clip.text) {
        const box = clipBox(clip, canvasRef.current!, ph, sizeOf(clip)); const m = 14;
        const edge = p.x - box.x < m ? 'l' : box.x + box.w - p.x < m ? 'r' : p.y - box.y < m ? 't' : box.y + box.h - p.y < m ? 'b' : 'move';
        if (edge === 'move') { dragRef.current = { kind: 'move', clipId: clip.id, lx: p.x, ly: p.y }; store.beginBatch('Move on canvas'); }
        else { dragRef.current = { kind: 'crop', clipId: clip.id, edge, lx: p.x, ly: p.y }; store.beginBatch('Crop'); }
      } else { dragRef.current = { kind: 'move', clipId: clip.id, lx: p.x, ly: p.y }; store.beginBatch('Move on canvas'); }
      return;
    }
    if (!e.shiftKey) store.clearSelection();
  };

  const onMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = dragRef.current; const c = canvasRef.current!;
    if (!d) { // hover cursor feedback
      if ((window as any).__najhinEyedropper) { setCursor('crosshair'); return; }
      const p = canvasPoint(e); const ph = store.getTransient().playheadTicks;
      const selId = [...store.getTransient().selection.clipIds][0]; const selClip = selId ? store.getDocument().clips[selId] : undefined;
      const h = selClip ? handleAt(selClip, p, ph) : undefined;
      setCursor(tool === 'pan' ? 'grab' : h === 'rotate' ? 'crosshair' : h ? ({ tl: 'nwse-resize', br: 'nwse-resize', tr: 'nesw-resize', bl: 'nesw-resize', t: 'ns-resize', b: 'ns-resize', l: 'ew-resize', r: 'ew-resize' } as any)[h] : topClipAt(p, ph) ? (tool === 'crop' ? 'crosshair' : 'move') : 'default');
      return;
    }
    if (d.kind === 'pan') { store.setCanvasPan({ x: canvasPan.x + (e.clientX - d.lx), y: canvasPan.y + (e.clientY - d.ly) }); d.lx = e.clientX; d.ly = e.clientY; return; }
    const p = canvasPoint(e); const clip = store.getDocument().clips[d.clipId!]; if (!clip) return;
    const ph = store.getTransient().playheadTicks;
    if (d.kind === 'move') {
      const dx = (p.x - d.lx) / (c.width / 2), dy = -(p.y - d.ly) / (c.height / 2);
      if (clip.annotation) store.updateClip(clip.id, { annotation: { ...clip.annotation, x: clip.annotation.x + (p.x - d.lx) / c.width, y: clip.annotation.y + (p.y - d.ly) / c.height } }, 'Move annotation');
      else store.updateClip(clip.id, { transform: { ...clip.transform, x: clip.transform.x + dx, y: clip.transform.y + dy } }, 'Move on canvas');
    } else if (d.kind === 'scale' && d.start) {
      const s = d.start; const h = d.handle!;
      // distance from centre along the handle direction, in the rotated frame
      const rot = (s.rotation * Math.PI) / 180; const cos = Math.cos(-rot), sin = Math.sin(-rot);
      const toLocal = (x: number, y: number) => ({ x: (x - s.cx) * cos - (y - s.cy) * sin, y: (x - s.cx) * sin + (y - s.cy) * cos });
      const l0 = toLocal(d.lx, d.ly), l1 = toLocal(p.x, p.y);
      const horiz = h.includes('l') || h.includes('r'), vert = h.includes('t') || h.includes('b');
      const fx = horiz ? Math.abs(l1.x) / Math.max(1, Math.abs(l0.x)) : 1, fy = vert ? Math.abs(l1.y) / Math.max(1, Math.abs(l0.y)) : 1;
      const f = horiz && vert ? (e.shiftKey ? Math.max(fx, fy) : (fx + fy) / 2) : horiz ? fx : fy;
      const scale = Math.max(0.05, Math.min(8, s.scale * f));
      store.updateClip(clip.id, { transform: { ...clip.transform, scale } }, 'Scale on canvas');
      return; // keep lx/ly as the anchor for scale
    } else if (d.kind === 'rotate' && d.start) {
      const s = d.start; let ang = (Math.atan2(p.y - s.cy, p.x - s.cx) * 180) / Math.PI + 90; if (e.shiftKey) ang = Math.round(ang / 15) * 15;
      store.updateClip(clip.id, { transform: { ...clip.transform, rotation: ((ang + 180) % 360 + 360) % 360 - 180 } }, 'Rotate on canvas'); return;
    } else if (d.kind === 'crop') {
      const box = clipBox(clip, c, ph, sizeOf(clip)); if (!box) return;
      const crop = { left: 0, top: 0, right: 0, bottom: 0, ...clip.crop };
      const fullW = box.w / (1 - crop.left - crop.right), fullH = box.h / (1 - crop.top - crop.bottom);
      const dx = (p.x - d.lx) / fullW, dy = (p.y - d.ly) / fullH; const ed = d.edge ?? '';
      if (ed.includes('l')) crop.left = clamp01(crop.left + dx, 1 - crop.right - 0.05);
      if (ed.includes('r')) crop.right = clamp01(crop.right - dx, 1 - crop.left - 0.05);
      if (ed.includes('t')) crop.top = clamp01(crop.top + dy, 1 - crop.bottom - 0.05);
      if (ed.includes('b')) crop.bottom = clamp01(crop.bottom - dy, 1 - crop.top - 0.05);
      store.updateClip(clip.id, { crop }, 'Crop');
    }
    d.lx = p.x; d.ly = p.y;
  };
  const onUp = () => { if (dragRef.current && dragRef.current.kind !== 'pan') store.endBatch(); dragRef.current = null; };
  const onDouble = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const p = canvasPoint(e); const clip = topClipAt(p, store.getTransient().playheadTicks); if (!clip) return;
    const value = clip.text?.content ?? clip.annotation?.text; if (value === undefined) return;
    const r = canvasRef.current!.getBoundingClientRect(); const box = clipBox(clip, canvasRef.current!, store.getTransient().playheadTicks);
    setEditing({ clipId: clip.id, x: r.left + (box.x / canvasRef.current!.width) * r.width, y: r.top + (box.y / canvasRef.current!.height) * r.height, value });
  };
  const commitEdit = () => { if (!editing) return; const clip = store.getDocument().clips[editing.clipId]; if (clip?.text) store.updateClip(clip.id, { text: { ...clip.text, content: editing.value } }, 'Edit text'); else if (clip?.annotation) store.updateClip(clip.id, { annotation: { ...clip.annotation, text: editing.value } }, 'Edit text'); setEditing(null); };
  const onWheel = (e: React.WheelEvent) => { if (!(e.ctrlKey || e.metaKey)) return; e.preventDefault(); const cur = canvasZoom || 100; store.setCanvasZoom(Math.max(25, Math.min(400, Math.round(cur * (e.deltaY < 0 ? 1.1 : 1 / 1.1))))); };

  const aspect = settings.width / settings.height;
  const zoomStyle = canvasZoom === 0
    ? { maxWidth: '100%', maxHeight: '100%', width: 'auto', height: 'auto' }
    : { width: `${(settings.width * canvasZoom) / 100 / 2}px`, height: `${(settings.height * canvasZoom) / 100 / 2}px`, maxWidth: 'none', maxHeight: 'none', transform: `translate(${canvasPan.x}px, ${canvasPan.y}px)` };

  return (
    <div ref={wrapRef} className={`preview-wrap tool-${tool}`} onWheel={onWheel}>
      <canvas id="preview-canvas" ref={canvasRef} width={960} height={Math.round(960 / aspect)}
        style={{ aspectRatio: `${settings.width}/${settings.height}`, cursor, ...zoomStyle }}
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onDoubleClick={onDouble} />
      {editing && (
        <textarea className="canvas-text-editor" autoFocus value={editing.value} style={{ left: editing.x, top: editing.y }}
          onChange={e => setEditing({ ...editing, value: e.target.value })} onBlur={commitEdit}
          onKeyDown={e => { if (e.key === 'Escape') setEditing(null); if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) commitEdit(); e.stopPropagation(); }} />
      )}
    </div>
  );
}

function drawAnnotationHandles(ctx: CanvasRenderingContext2D, clip: Clip, canvas: HTMLCanvasElement) {
  const a = clip.annotation!; const x = a.x * canvas.width, y = a.y * canvas.height, w = a.w * canvas.width, h = a.h * canvas.height;
  ctx.save(); ctx.strokeStyle = '#ffd54f'; ctx.lineWidth = 1.5; ctx.setLineDash([5, 4]); ctx.strokeRect(Math.min(x, x + w), Math.min(y, y + h), Math.abs(w), Math.abs(h)); ctx.restore();
}
function drawTextHandles(ctx: CanvasRenderingContext2D, clip: Clip, canvas: HTMLCanvasElement, ph: number) {
  const box = clipBox(clip, canvas, ph, { w: canvas.width * 0.5, h: canvas.height * 0.15 });
  ctx.save(); ctx.strokeStyle = '#ffd54f'; ctx.lineWidth = 1.5; ctx.setLineDash([5, 4]); ctx.strokeRect(box.x, box.y, box.w, box.h); ctx.restore();
}
