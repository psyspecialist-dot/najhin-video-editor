/**
 * Najhin Timeline Engine — core state manager.
 *
 * Design principles
 * -----------------
 * 1. Normalized state (Record<id, entity>) → O(1) lookups, cheap structural
 *    sharing, trivially serializable to the Rust side.
 * 2. Immutable updates via Immer; every mutation goes through `commit()` so
 *    undo/redo is a side effect of the architecture, not an afterthought.
 * 3. UI-agnostic: this package has zero React imports. React binds to it via
 *    `useSyncExternalStore` (see apps/desktop/src/hooks/useTimeline.ts).
 * 4. Hot path separation: `playhead` lives OUTSIDE the undoable document and
 *    is updated at 60 Hz without touching history or triggering document
 *    subscribers (prevents re-rendering 500 clips on every scrub tick).
 */
import { produce, enablePatches, applyPatches, current, type Patch } from 'immer';
import type { Clip, Project, Ticks, Track, TrackKind, MediaAsset, FrameRate, Keyframe, Transform, ProjectSettings, Marker, Caption, CaptionStyle } from '@najhin/shared-types';
import { snapToFrame, frameDurationTicks } from './time';

enablePatches();

export interface Selection { clipIds: Set<string>; trackId?: string }

export interface TransientState {
  playheadTicks: Ticks;
  isPlaying: boolean;
  zoom: number;            // pixels per second
  scrollTicks: Ticks;      // left edge of the viewport
  snapEnabled: boolean;
  rippleEnabled: boolean;  // Camtasia "ripple": shifting/deleting a clip moves everything after it
  selection: Selection;
  tool: 'select' | 'crop' | 'pan';
  canvasZoom: number;      // preview zoom: 0 = fit, else percentage (25..400)
  canvasPan: { x: number; y: number };
  marquee?: { x0: number; y0: number; x1: number; y1: number }; // in timeline px, for rendering only
  /** In/Out work area (Camtasia green/red range handles). Used for loop playback, range export, "delete range". */
  range?: { start: Ticks; end: Ticks };
  loop: boolean;
  /** Track focused in the header column (for Inspector "Track" tab & keyboard ops) */
  activeTrackId?: string;
  /** Revision counters so the UI can show a dirty flag and auto-save only when something changed */
  revision: number;
  savedRevision: number;
}

interface HistoryEntry { label: string; patches: Patch[]; inverse: Patch[] }

type Listener = () => void;

const uid = () => crypto.randomUUID();

export class TimelineStore {
  private doc: Project;
  private transient: TransientState;
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  private readonly maxHistory = 200;
  private docListeners = new Set<Listener>();
  private transientListeners = new Set<Listener>();
  /** Batching: group many mutations (e.g. during a drag) into one undo step */
  private batch: { label: string; patches: Patch[]; inverse: Patch[] } | null = null;
  private clipboard: Clip[];

  constructor(project: Project) {
    this.doc = project;
    this.transient = {
      playheadTicks: 0, isPlaying: false, zoom: 100, scrollTicks: 0, snapEnabled: true, rippleEnabled: false,
      selection: { clipIds: new Set() }, tool: 'select', canvasZoom: 0, canvasPan: { x: 0, y: 0 },
      loop: false, revision: 0, savedRevision: 0,
    };
    this.clipboard = [];
  }

  /* ---------- Subscriptions (for useSyncExternalStore) ---------- */
  getDocument = () => this.doc;
  getTransient = () => this.transient;
  subscribeDocument = (l: Listener) => { this.docListeners.add(l); return () => this.docListeners.delete(l); };
  subscribeTransient = (l: Listener) => { this.transientListeners.add(l); return () => this.transientListeners.delete(l); };

  /* ---------- Core commit ---------- */
  private commit(label: string, recipe: (draft: Project) => void) {
    let patches: Patch[] = [], inverse: Patch[] = [];
    const next = produce(this.doc, recipe, (p, ip) => { patches = p; inverse = ip; });
    if (patches.length === 0) return;
    this.doc = next;
    this.bumpRevision();
    if (this.batch) {
      this.batch.patches.push(...patches);
      this.batch.inverse.unshift(...inverse);
    } else {
      this.pushHistory({ label, patches, inverse });
    }
    this.docListeners.forEach(l => l());
  }

  private pushHistory(e: HistoryEntry) {
    this.undoStack.push(e);
    if (this.undoStack.length > this.maxHistory) this.undoStack.shift();
    this.redoStack = [];
  }

  beginBatch(label: string) { this.batch = { label, patches: [], inverse: [] }; }
  endBatch() {
    if (this.batch && this.batch.patches.length) this.pushHistory(this.batch);
    this.batch = null;
  }

  undo() {
    const e = this.undoStack.pop(); if (!e) return;
    this.doc = applyPatches(this.doc, e.inverse);
    this.redoStack.push(e);
    this.bumpRevision();
    this.docListeners.forEach(l => l());
  }
  redo() {
    const e = this.redoStack.pop(); if (!e) return;
    this.doc = applyPatches(this.doc, e.patches);
    this.undoStack.push(e);
    this.bumpRevision();
    this.docListeners.forEach(l => l());
  }
  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }
  get undoLabel() { return this.undoStack[this.undoStack.length - 1]?.label; }
  get redoLabel() { return this.redoStack[this.redoStack.length - 1]?.label; }
  private bumpRevision() { this.transient = { ...this.transient, revision: this.transient.revision + 1 }; this.transientListeners.forEach(l => l()); }
  get isDirty() { return this.transient.revision !== this.transient.savedRevision; }
  /** Call after a successful save so the dirty flag clears. */
  markSaved(path?: string) {
    if (path && this.doc.savedPath !== path) this.doc = { ...this.doc, savedPath: path }; // not undoable
    this.setTransient({ savedRevision: this.transient.revision });
    this.docListeners.forEach(l => l());
  }
  /** Replace the whole document (Open / New). Clears history, selection and range. */
  replaceProject(project: Project) {
    this.doc = project; this.undoStack = []; this.redoStack = []; this.batch = null;
    this.transient = { ...this.transient, playheadTicks: 0, isPlaying: false, scrollTicks: 0, selection: { clipIds: new Set() }, range: undefined, marquee: undefined, revision: 0, savedRevision: 0 };
    this.docListeners.forEach(l => l()); this.transientListeners.forEach(l => l());
  }

  private setTransient(patch: Partial<TransientState>) {
    this.transient = { ...this.transient, ...patch };
    this.transientListeners.forEach(l => l());
  }

  /* ---------- Playhead / viewport (NOT undoable) ---------- */
  seek(ticks: Ticks, snap = true) {
    const fps = this.doc.settings.fps;
    const clamped = Math.max(0, ticks);
    this.setTransient({ playheadTicks: snap ? snapToFrame(clamped, fps) : clamped });
  }
  setPlaying(v: boolean) { this.setTransient({ isPlaying: v }); }
  setZoom(pxPerSec: number) { this.setTransient({ zoom: Math.min(2000, Math.max(5, pxPerSec)) }); }
  setScroll(t: Ticks) { this.setTransient({ scrollTicks: Math.max(0, t) }); }
  toggleSnap() { this.setTransient({ snapEnabled: !this.transient.snapEnabled }); }
  toggleRipple() { this.setTransient({ rippleEnabled: !this.transient.rippleEnabled }); }
  setTool(tool: TransientState['tool']) { this.setTransient({ tool }); }
  setCanvasZoom(z: number) { this.setTransient({ canvasZoom: z, canvasPan: z === 0 ? { x: 0, y: 0 } : this.transient.canvasPan }); }
  setCanvasPan(p: { x: number; y: number }) { this.setTransient({ canvasPan: p }); }
  setMarquee(m: TransientState['marquee']) { this.setTransient({ marquee: m }); }
  /* ---------- Range (work area) / loop ---------- */
  setRange(r: TransientState['range']) {
    if (!r) { this.setTransient({ range: undefined }); return; }
    const fps = this.doc.settings.fps; const a = Math.max(0, snapToFrame(Math.min(r.start, r.end), fps)), b = Math.max(a + frameDurationTicks(fps), snapToFrame(Math.max(r.start, r.end), fps));
    this.setTransient({ range: { start: a, end: b } });
  }
  setRangeIn(t: Ticks = this.transient.playheadTicks) { const r = this.transient.range; this.setRange({ start: t, end: r && r.end > t ? r.end : Math.max(t + frameDurationTicks(this.doc.settings.fps), this.durationTicks()) }); }
  setRangeOut(t: Ticks = this.transient.playheadTicks) { const r = this.transient.range; this.setRange({ start: r && r.start < t ? r.start : 0, end: t }); }
  clearRange() { this.setTransient({ range: undefined }); }
  setLoop(v: boolean) { this.setTransient({ loop: v }); }
  setActiveTrack(id?: string) { this.setTransient({ activeTrackId: id }); }
  /** Select every clip intersecting the range (all tracks). */
  selectRange() { const r = this.transient.range; if (r) this.selectInRange(this.doc.trackOrder, r.start, r.end); }
  /** Camtasia "Delete range": razor both edges, remove the middle, optionally ripple. */
  deleteRange(ripple = this.transient.rippleEnabled) {
    const r = this.transient.range; if (!r) return;
    this.beginBatch(ripple ? 'Ripple delete range' : 'Delete range');
    for (const id of Object.keys(this.doc.clips)) { const c = this.doc.clips[id]; if (c.startTicks < r.end && c.startTicks + c.durationTicks > r.start && !this.doc.tracks[c.trackId].locked) { this.splitClip(id, r.end); this.splitClip(id, r.start); } }
    const victims = Object.values(this.doc.clips).filter(c => c.startTicks >= r.start && c.startTicks + c.durationTicks <= r.end && !this.doc.tracks[c.trackId].locked).map(c => c.id);
    if (victims.length) this.commit('Delete range', d => { for (const id of victims) delete d.clips[id]; });
    if (ripple) this.commit('Close gap', d => { const len = r.end - r.start; for (const c of Object.values(d.clips)) if (!d.tracks[c.trackId].locked && c.startTicks >= r.end) c.startTicks -= len; for (const m of d.markers) if (m.atTicks >= r.end) m.atTicks -= len; });
    this.endBatch(); this.clearSelection(); this.clearRange();
  }
  /** Navigation helpers (keyboard ↑/↓ … like Camtasia "previous / next marker", "previous / next clip edge") */
  nextEdge(from: Ticks = this.transient.playheadTicks): Ticks | undefined {
    const pts = [...new Set(Object.values(this.doc.clips).flatMap(c => [c.startTicks, c.startTicks + c.durationTicks]))].filter(p => p > from + 1).sort((a, b) => a - b); return pts[0];
  }
  prevEdge(from: Ticks = this.transient.playheadTicks): Ticks | undefined {
    const pts = [...new Set(Object.values(this.doc.clips).flatMap(c => [c.startTicks, c.startTicks + c.durationTicks]))].filter(p => p < from - 1).sort((a, b) => b - a); return pts[0];
  }
  nextMarker(from: Ticks = this.transient.playheadTicks) { return [...this.doc.markers].filter(m => m.atTicks > from + 1).sort((a, b) => a.atTicks - b.atTicks)[0]; }
  prevMarker(from: Ticks = this.transient.playheadTicks) { return [...this.doc.markers].filter(m => m.atTicks < from - 1).sort((a, b) => b.atTicks - a.atTicks)[0]; }
  selectAll() { this.select(Object.keys(this.doc.clips)); }
  /** Marquee: select every clip whose [start,end) intersects [t0,t1) on any of the given tracks. */
  selectInRange(trackIds: string[], t0: Ticks, t1: Ticks, additive = false) {
    const [a, b] = t0 < t1 ? [t0, t1] : [t1, t0];
    const set = new Set(trackIds);
    const ids = Object.values(this.doc.clips).filter(c => set.has(c.trackId) && c.startTicks < b && c.startTicks + c.durationTicks > a).map(c => c.id);
    this.select(ids, additive);
  }
  select(clipIds: string[], additive = false) {
    const next = additive ? new Set([...this.transient.selection.clipIds, ...clipIds]) : new Set(clipIds);
    this.setTransient({ selection: { ...this.transient.selection, clipIds: next } });
  }
  clearSelection() { this.setTransient({ selection: { clipIds: new Set() } }); }

  /* ---------- Project settings ---------- */
  updateSettings(patch: Partial<ProjectSettings>, label = 'Project settings') {
    this.commit(label, d => { Object.assign(d.settings, patch); d.modifiedAt = Date.now(); });
    // re-snap the playhead to the (possibly new) frame grid
    this.seek(this.transient.playheadTicks);
  }

  /* ---------- Markers ---------- */
  addMarker(atTicks: Ticks = this.transient.playheadTicks, label = '', color = '#22c55e', clipId?: string): string {
    const id = uid(); const at = snapToFrame(Math.max(0, atTicks), this.doc.settings.fps);
    this.commit('Add marker', d => { d.markers.push({ id, atTicks: at, label: label || `Marker ${d.markers.length + 1}`, color, clipId }); d.markers.sort((a, b) => a.atTicks - b.atTicks); });
    return id;
  }
  updateMarker(id: string, patch: Partial<Omit<Marker, 'id'>>) { this.commit('Edit marker', d => { const m = d.markers.find(x => x.id === id); if (m) { Object.assign(m, patch); d.markers.sort((a, b) => a.atTicks - b.atTicks); } }); }
  removeMarker(id: string) { this.commit('Remove marker', d => { d.markers = d.markers.filter(m => m.id !== id); }); }
  clearMarkers() { this.commit('Clear markers', d => { d.markers = []; }); }
  markerAt(t: Ticks, tolerance = 1): Marker | undefined { return this.doc.markers.find(m => Math.abs(m.atTicks - t) <= tolerance); }

  /* ---------- Captions ---------- */
  addCaption(startTicks: Ticks, endTicks: Ticks, text = '', speaker?: string): string {
    const id = uid(); const fps = this.doc.settings.fps;
    this.commit('Add caption', d => { d.captions ??= []; d.captions.push({ id, startTicks: snapToFrame(Math.max(0, startTicks), fps), endTicks: snapToFrame(Math.max(startTicks + frameDurationTicks(fps), endTicks), fps), text, speaker }); d.captions.sort((a, b) => a.startTicks - b.startTicks); });
    return id;
  }
  updateCaption(id: string, patch: Partial<Omit<Caption, 'id'>>) { this.commit('Edit caption', d => { const c = d.captions?.find(x => x.id === id); if (c) { Object.assign(c, patch); d.captions!.sort((a, b) => a.startTicks - b.startTicks); } }); }
  removeCaption(id: string) { this.commit('Remove caption', d => { d.captions = (d.captions ?? []).filter(c => c.id !== id); }); }
  setCaptions(list: Caption[], label = 'Import captions') { this.commit(label, d => { d.captions = [...list].sort((a, b) => a.startTicks - b.startTicks); }); }
  setCaptionStyle(patch: Partial<CaptionStyle>) { this.commit('Caption style', d => { d.captionStyle = { ...DEFAULT_CAPTION_STYLE, ...d.captionStyle, ...patch }; }); }
  /** Split the caption under the playhead into two (Camtasia "Split caption"). */
  splitCaption(id: string, at: Ticks) {
    const c = this.doc.captions?.find(x => x.id === id); if (!c || at <= c.startTicks || at >= c.endTicks) return;
    const nid = uid();
    this.commit('Split caption', d => { const cc = d.captions!.find(x => x.id === id)!; const words = cc.text.split(/\s+/); const half = Math.ceil(words.length / 2); d.captions!.push({ id: nid, startTicks: at, endTicks: cc.endTicks, text: words.slice(half).join(' '), speaker: cc.speaker }); cc.endTicks = at; cc.text = words.slice(0, half).join(' '); d.captions!.sort((a, b) => a.startTicks - b.startTicks); });
  }
  captionAt(t: Ticks): Caption | undefined { return this.doc.captions?.find(c => t >= c.startTicks && t < c.endTicks); }

  /* ---------- Assets ---------- */
  addAsset(asset: MediaAsset) { this.commit('Import media', d => { d.assets[asset.id] = asset; }); }
  /** Remove an asset and every clip that references it. */
  removeAsset(assetId: string) {
    this.commit('Remove media', d => { delete d.assets[assetId]; for (const c of Object.values(d.clips)) if (c.assetId === assetId) delete d.clips[c.id]; });
    this.clearSelection();
  }

  /* ---------- Tracks ---------- */
  addTrack(kind: TrackKind, name?: string): string {
    const id = uid();
    this.commit('Add track', d => {
      const index = d.trackOrder.length;
      d.tracks[id] = { id, kind, name: name ?? `${kind[0].toUpperCase()}${kind.slice(1)} ${index + 1}`, index, locked: false, muted: false, hidden: false, solo: false, height: kind === 'audio' ? 64 : 80 };
      d.trackOrder.push(id);
    });
    return id;
  }
  removeTrack(trackId: string) {
    this.commit('Remove track', d => {
      delete d.tracks[trackId];
      d.trackOrder = d.trackOrder.filter(t => t !== trackId);
      for (const c of Object.values(d.clips)) if (c.trackId === trackId) delete d.clips[c.id];
      d.trackOrder.forEach((t, i) => { d.tracks[t].index = i; });
    });
  }
  reorderTrack(trackId: string, newIndex: number) {
    this.commit('Reorder track', d => {
      const from = d.trackOrder.indexOf(trackId); if (from < 0) return;
      d.trackOrder.splice(from, 1);
      d.trackOrder.splice(newIndex, 0, trackId);
      d.trackOrder.forEach((t, i) => { d.tracks[t].index = i; });
    });
  }
  /** Insert a new track directly above/below `refTrackId` (Camtasia header context menu). */
  insertTrack(kind: TrackKind, refTrackId: string, where: 'above' | 'below', name?: string): string {
    const id = this.addTrack(kind, name);
    const order = this.doc.trackOrder; const ref = order.indexOf(refTrackId); if (ref < 0) return id;
    this.reorderTrack(id, where === 'above' ? ref + 1 : ref); // trackOrder is bottom→top
    return id;
  }
  /** Clip ids on a track (for "Select all on track"). */
  clipIdsOnTrack(trackId: string) { return Object.values(this.doc.clips).filter(c => c.trackId === trackId).map(c => c.id); }
  duplicateTrack(trackId: string): string | undefined {
    const t = this.doc.tracks[trackId]; if (!t) return;
    const id = uid();
    this.commit('Duplicate track', d => {
      const idx = d.trackOrder.indexOf(trackId) + 1;
      d.tracks[id] = { ...t, id, name: `${t.name} copy`, locked: false };
      d.trackOrder.splice(idx, 0, id); d.trackOrder.forEach((x, i) => { d.tracks[x].index = i; });
      for (const c of Object.values(d.clips)) if (c.trackId === trackId) { const nid = uid(); d.clips[nid] = { ...structuredClone(current(c)), id: nid, trackId: id }; }
    });
    return id;
  }
  setTrackHeight(trackId: string, height: number) { this.commit('Resize track', d => { if (d.tracks[trackId]) d.tracks[trackId].height = height; }); }
  renameTrack(trackId: string, name: string) { this.commit('Rename track', d => { if (d.tracks[trackId]) d.tracks[trackId].name = name; }); }
  setTrackFlag(trackId: string, flag: 'locked' | 'muted' | 'hidden' | 'solo', value: boolean) {
    this.commit(`Track ${flag}`, d => { if (d.tracks[trackId]) d.tracks[trackId][flag] = value; });
  }

  /* ---------- Clips ---------- */
  private assertUnlocked(trackId: string) {
    const t = this.doc.tracks[trackId];
    if (!t) throw new Error(`Track ${trackId} not found`);
    if (t.locked) throw new Error(`Track "${t.name}" is locked`);
  }

  /** Insert a clip; if `startTicks` overlaps, it is pushed to the first free gap (ripple-free insert). */
  addClip(partial: Omit<Clip, 'id'>): string {
    this.assertUnlocked(partial.trackId);
    const id = uid();
    const fps = this.doc.settings.fps;
    this.commit('Add clip', d => {
      const start = this.resolveOverlap(d, partial.trackId, snapToFrame(partial.startTicks, fps), partial.durationTicks, undefined);
      d.clips[id] = { ...partial, id, startTicks: start };
    });
    return id;
  }

  removeClips(clipIds: string[]) {
    const ripple = this.transient.rippleEnabled;
    const ids = clipIds.filter(id => this.doc.clips[id] && !this.doc.tracks[this.doc.clips[id].trackId]?.locked);
    if (!ids.length) return;
    this.commit(ripple ? 'Ripple delete' : 'Delete clip(s)', d => {
      // Process right-to-left so earlier shifts don't invalidate later positions
      const victims = ids.map(id => d.clips[id]).sort((a, b) => b.startTicks - a.startTicks);
      for (const v of victims) {
        const { trackId, startTicks, durationTicks } = v;
        delete d.clips[v.id];
        if (ripple) for (const c of Object.values(d.clips)) if (c.trackId === trackId && c.startTicks >= startTicks + durationTicks) c.startTicks -= durationTicks;
      }
    });
    this.clearSelection();
  }

  /* ---------- Clipboard (Camtasia-style: paste at playhead, same tracks) ---------- */
  copy(clipIds = [...this.transient.selection.clipIds]) {
    this.clipboard = clipIds.map(id => this.doc.clips[id]).filter(Boolean).map(c => structuredClone(c));
    return this.clipboard.length;
  }
  cut(clipIds = [...this.transient.selection.clipIds]) { const n = this.copy(clipIds); if (n) this.removeClips(clipIds); return n; }
  paste(atTicks = this.transient.playheadTicks): string[] {
    if (!this.clipboard.length) return [];
    const origin = Math.min(...this.clipboard.map(c => c.startTicks));
    const fps = this.doc.settings.fps;
    const newIds: string[] = [];
    this.commit('Paste', d => {
      for (const src of this.clipboard) {
        const id = uid();
        const trackId = d.tracks[src.trackId] ? src.trackId : d.trackOrder.find(t => d.tracks[t].kind === (d.tracks[src.trackId]?.kind ?? 'video')) ?? src.trackId;
        const start = this.resolveOverlap(d, trackId, snapToFrame(atTicks + (src.startTicks - origin), fps), src.durationTicks, undefined);
        d.clips[id] = { ...structuredClone(src), id, trackId, startTicks: start };
        newIds.push(id);
      }
    });
    this.select(newIds);
    return newIds;
  }
  duplicate(clipIds = [...this.transient.selection.clipIds]) { this.copy(clipIds); const end = Math.max(...clipIds.map(id => { const c = this.doc.clips[id]; return c ? c.startTicks + c.durationTicks : 0; })); return this.paste(end); }
  get hasClipboard() { return this.clipboard.length > 0; }

  /** Move with collision handling: a clip can never overlap another on the same track. */
  moveClip(clipId: string, newStartTicks: Ticks, newTrackId?: string) {
    const clip = this.doc.clips[clipId]; if (!clip) return;
    const targetTrack = newTrackId ?? clip.trackId;
    this.assertUnlocked(targetTrack);
    if (newTrackId && this.doc.tracks[newTrackId].kind !== this.doc.tracks[clip.trackId].kind) return; // kind mismatch
    const fps = this.doc.settings.fps;
    this.commit('Move clip', d => {
      const c = d.clips[clipId];
      let start = Math.max(0, snapToFrame(newStartTicks, fps));
      if (this.transient.snapEnabled) start = this.magneticSnap(d, start, c.durationTicks, clipId);
      c.startTicks = this.resolveOverlap(d, targetTrack, start, c.durationTicks, clipId);
      c.trackId = targetTrack;
    });
  }

  /** Move several clips together by the same delta (keeps relative layout, optional track offset). */
  moveClips(clipIds: string[], deltaTicks: Ticks, trackDelta = 0) {
    const fps = this.doc.settings.fps;
    const ids = clipIds.filter(id => this.doc.clips[id] && !this.doc.tracks[this.doc.clips[id].trackId].locked);
    if (!ids.length) return;
    // clamp so the earliest clip never goes below 0
    const minStart = Math.min(...ids.map(id => this.doc.clips[id].startTicks));
    const delta = snapToFrame(Math.max(-minStart, deltaTicks), fps);
    const order = this.doc.trackOrder;
    this.commit('Move clips', d => {
      // compute targets first (avoid colliding with the moving group itself)
      const moving = new Set(ids);
      const targets = ids.map(id => {
        const c = d.clips[id];
        let trackId = c.trackId;
        if (trackDelta) {
          const idx = order.indexOf(c.trackId) + trackDelta;
          const cand = order[Math.max(0, Math.min(order.length - 1, idx))];
          if (cand && d.tracks[cand].kind === d.tracks[c.trackId].kind && !d.tracks[cand].locked) trackId = cand;
        }
        return { c, trackId, start: c.startTicks + delta };
      });
      for (const t of targets) {
        const others = Object.values(d.clips).filter(o => o.trackId === t.trackId && !moving.has(o.id)).sort((a, b) => a.startTicks - b.startTicks);
        let st = t.start;
        for (const o of others) { const oe = o.startTicks + o.durationTicks; if (st < oe && st + t.c.durationTicks > o.startTicks) st = oe; }
        t.c.startTicks = st; t.c.trackId = t.trackId;
      }
    });
  }

  /** Speed-stretch (Camtasia Alt+drag): changing the out-edge changes duration WITHOUT changing source material → speed changes. */
  stretchClip(clipId: string, edge: 'in' | 'out', deltaTicks: Ticks) {
    const clip = this.doc.clips[clipId]; if (!clip || !clip.assetId) return;
    this.assertUnlocked(clip.trackId);
    const fps = this.doc.settings.fps;
    const minDur = frameDurationTicks(fps);
    this.commit('Stretch clip (speed)', d => {
      const c = d.clips[clipId];
      const srcLen = c.durationTicks * c.speed; // source material currently used
      const delta = snapToFrame(deltaTicks, fps);
      let newDur = edge === 'out' ? c.durationTicks + delta : c.durationTicks - delta;
      newDur = Math.max(minDur, Math.min(srcLen / 0.1, newDur)); // speed ∈ [0.1, ∞)
      const newSpeed = srcLen / newDur;
      if (newSpeed > 16) return;
      const oldDur = c.durationTicks, oldEnd = c.startTicks + oldDur;
      if (edge === 'in') c.startTicks += oldDur - newDur;
      c.durationTicks = newDur; c.speed = newSpeed;
      if (edge === 'out' && this.transient.rippleEnabled) this.rippleAfter(d, c.trackId, oldEnd, newDur - oldDur, clipId);
    });
  }

  /** Trim: 'in' keeps the end fixed, 'out' keeps the start fixed. Frame-accurate, bounded by source. */
  trimClip(clipId: string, edge: 'in' | 'out', deltaTicks: Ticks) {
    const clip = this.doc.clips[clipId]; if (!clip) return;
    this.assertUnlocked(clip.trackId);
    const fps = this.doc.settings.fps;
    const minDur = snapToFrame(1, fps) || 1;
    this.commit('Trim clip', d => {
      const c = d.clips[clipId];
      const asset = c.assetId ? d.assets[c.assetId] : undefined;
      const srcLen = asset ? asset.durationTicks : Number.MAX_SAFE_INTEGER;
      const delta = snapToFrame(deltaTicks, fps);
      if (edge === 'in') {
        // moving the in-point also consumes source material
        const maxDelta = c.durationTicks - minDur;
        const minDelta = -Math.min(c.startTicks, c.sourceInTicks / c.speed);
        const dd = Math.min(maxDelta, Math.max(minDelta, delta));
        c.startTicks += dd; c.durationTicks -= dd; c.sourceInTicks += Math.round(dd * c.speed);
      } else {
        const maxDur = Math.floor((srcLen - c.sourceInTicks) / c.speed);
        const before = c.durationTicks;
        c.durationTicks = Math.max(minDur, Math.min(maxDur, c.durationTicks + delta));
        if (this.transient.rippleEnabled) this.rippleAfter(d, c.trackId, c.startTicks + before, c.durationTicks - before, clipId);
      }
    });
  }

  /** Shift every clip on `trackId` that starts at/after `fromTicks` by `delta` (negative = close gap). */
  private rippleAfter(d: Project, trackId: string, fromTicks: Ticks, delta: Ticks, excludeId?: string) {
    if (!delta) return;
    const after = Object.values(d.clips).filter(c => c.trackId === trackId && c.id !== excludeId && c.startTicks >= fromTicks - 1).sort((a, b) => a.startTicks - b.startTicks);
    for (const c of after) c.startTicks = Math.max(0, c.startTicks + delta);
  }

  /** Split every selected clip that spans the playhead (Camtasia "Split" button / S). */
  splitSelectionAt(atTicks: Ticks): string[] {
    const ids = this.transient.selection.clipIds.size ? [...this.transient.selection.clipIds] : Object.keys(this.doc.clips);
    const out: string[] = [];
    this.beginBatch('Split');
    for (const id of ids) { const r = this.splitClip(id, atTicks); if (r) out.push(...r); }
    this.endBatch();
    if (out.length) this.select(out.filter((_, i) => i % 2 === 1)); // select right halves like Camtasia
    return out;
  }

  /* ---------- Keyframes (Animations / Zoom-n-Pan) ---------- */
  addKeyframe(clipId: string, prop: string, atTicks: Ticks, value: number, easing: Keyframe['easing'] = 'easeInOut') {
    this.commit('Add keyframe', d => {
      const c = d.clips[clipId]; if (!c) return;
      c.keyframes ??= {}; c.keyframes[prop] ??= [];
      const local = Math.max(0, Math.min(c.durationTicks, atTicks - c.startTicks));
      const list = c.keyframes[prop];
      const i = list.findIndex(k => k.atTicks === local);
      if (i >= 0) list[i] = { atTicks: local, value, easing }; else { list.push({ atTicks: local, value, easing }); list.sort((a, b) => a.atTicks - b.atTicks); }
    });
  }
  removeKeyframe(clipId: string, prop: string, atTicks: Ticks) {
    this.commit('Remove keyframe', d => { const c = d.clips[clipId]; const l = c?.keyframes?.[prop]; if (!l) return; const local = atTicks - c.startTicks; c.keyframes![prop] = l.filter(k => Math.abs(k.atTicks - local) > 1); });
  }
  clearKeyframes(clipId: string) { this.commit('Clear animation', d => { const c = d.clips[clipId]; if (c) delete c.keyframes; }); }
  /**
   * Clip speed (Camtasia "Clip Speed"): keeps the SAME source material, changes the timeline duration
   * (duration = sourceLen / speed). `ripple` shifts later clips on the track so nothing overlaps or gaps appear.
   * Returns the new duration in ticks.
   */
  setClipSpeed(clipId: string, speed: number, opts: { ripple?: boolean; preservePitch?: boolean } = {}): Ticks {
    const clip = this.doc.clips[clipId]; if (!clip) return 0;
    this.assertUnlocked(clip.trackId);
    const fps = this.doc.settings.fps; const minDur = frameDurationTicks(fps);
    const sp = Math.min(16, Math.max(0.05, speed));
    const srcLen = clip.durationTicks * clip.speed;
    let newDur = Math.max(minDur, snapToFrame(srcLen / sp, fps));
    this.commit('Clip speed', d => {
      const c = d.clips[clipId]; const oldDur = c.durationTicks, oldEnd = c.startTicks + oldDur;
      c.speed = srcLen / newDur; c.durationTicks = newDur;
      if (opts.preservePitch !== undefined) c.preservePitch = opts.preservePitch;
      if (c.keyframes) for (const list of Object.values(c.keyframes)) for (const k of list) k.atTicks = Math.round(k.atTicks * (newDur / oldDur));
      if (opts.ripple) this.rippleAfter(d, c.trackId, oldEnd, newDur - oldDur, clipId);
      else { // no ripple: never overlap the next clip — clamp the duration to the gap
        const next = Object.values(d.clips).filter(o => o.trackId === c.trackId && o.id !== clipId && o.startTicks >= oldEnd - 1).sort((a, b) => a.startTicks - b.startTicks)[0];
        if (next && c.startTicks + c.durationTicks > next.startTicks) { c.durationTicks = Math.max(minDur, next.startTicks - c.startTicks); c.speed = srcLen / c.durationTicks; newDur = c.durationTicks; }
      }
    });
    return newDur;
  }
  /** Set speed so the clip lasts exactly `targetTicks` on the timeline. */
  setClipDuration(clipId: string, targetTicks: Ticks, opts: { ripple?: boolean } = {}): Ticks {
    const clip = this.doc.clips[clipId]; if (!clip) return 0;
    const srcLen = clip.durationTicks * clip.speed; return this.setClipSpeed(clipId, srcLen / Math.max(1, targetTicks), opts);
  }
  /** Mirror helpers (Transform.flipH / flipV). */
  toggleFlip(clipIds: string[], axis: 'h' | 'v') {
    this.commit(axis === 'h' ? 'Flip horizontal' : 'Flip vertical', d => { for (const id of clipIds) { const c = d.clips[id]; if (!c) continue; if (axis === 'h') c.transform.flipH = !c.transform.flipH; else c.transform.flipV = !c.transform.flipV; } });
  }

  /** Toggle a keyframe for one property at the playhead (Inspector ◆ buttons). */
  toggleKeyframe(clipId: string, prop: string, atTicks: Ticks, value: number) {
    const c = this.doc.clips[clipId]; if (!c) return;
    const local = atTicks - c.startTicks; const has = c.keyframes?.[prop]?.some(k => Math.abs(k.atTicks - local) <= 1);
    if (has) this.removeKeyframe(clipId, prop, atTicks); else this.addKeyframe(clipId, prop, atTicks, value);
  }
  hasKeyframeAt(clip: Clip, prop: string, atTicks: Ticks) { const local = atTicks - clip.startTicks; return !!clip.keyframes?.[prop]?.some(k => Math.abs(k.atTicks - local) <= 1); }
  /** Effective transform at an absolute time, with keyframes + behaviors applied. */
  transformAt(clip: Clip, atTicks: Ticks): Transform { return evaluateTransform(clip, atTicks); }

  /** Razor: split the clip under `atTicks` into two independent clips. */
  splitClip(clipId: string, atTicks: Ticks): [string, string] | null {
    const clip = this.doc.clips[clipId]; if (!clip) return null;
    this.assertUnlocked(clip.trackId);
    const at = snapToFrame(atTicks, this.doc.settings.fps);
    if (at <= clip.startTicks || at >= clip.startTicks + clip.durationTicks) return null;
    const rightId = uid();
    this.commit('Split clip', d => {
      const left = d.clips[clipId];
      const offset = at - left.startTicks;
      const right: Clip = {
        ...current(left), id: rightId, startTicks: at,
        durationTicks: left.durationTicks - offset,
        sourceInTicks: left.sourceInTicks + Math.round(offset * left.speed),
        fadeInTicks: 0,
      };
      left.durationTicks = offset; left.fadeOutTicks = 0;
      d.clips[rightId] = right;
    });
    return [clipId, rightId];
  }

  /** Ripple delete: remove clip and shift everything after it on the same track. */
  rippleDelete(clipId: string) {
    const clip = this.doc.clips[clipId]; if (!clip) return;
    this.assertUnlocked(clip.trackId);
    this.commit('Ripple delete', d => {
      const { trackId, startTicks, durationTicks } = d.clips[clipId];
      delete d.clips[clipId];
      for (const c of Object.values(d.clips)) if (c.trackId === trackId && c.startTicks >= startTicks + durationTicks) c.startTicks -= durationTicks;
    });
  }

  updateClip(clipId: string, patch: Partial<Omit<Clip, 'id' | 'trackId'>>, label = 'Edit clip') {
    this.commit(label, d => { const c = d.clips[clipId]; if (c) Object.assign(c, patch); });
  }

  /* ---------- Queries (pure, memo-friendly) ---------- */
  clipsOnTrack(trackId: string): Clip[] {
    return Object.values(this.doc.clips).filter(c => c.trackId === trackId).sort((a, b) => a.startTicks - b.startTicks);
  }
  clipAt(trackId: string, t: Ticks): Clip | undefined {
    return this.clipsOnTrack(trackId).find(c => t >= c.startTicks && t < c.startTicks + c.durationTicks);
  }
  /** Total project length = end of the last clip. */
  durationTicks(): Ticks {
    return Object.values(this.doc.clips).reduce((m, c) => Math.max(m, c.startTicks + c.durationTicks), 0);
  }
  /** Active clips at the playhead, bottom → top, honoring hidden/solo — used by the preview compositor. */
  compositionAt(t: Ticks): { track: Track; clip: Clip }[] {
    const anySolo = Object.values(this.doc.tracks).some(tr => tr.solo);
    const out: { track: Track; clip: Clip }[] = [];
    for (const trackId of this.doc.trackOrder) {
      const track = this.doc.tracks[trackId];
      if (track.hidden || (anySolo && !track.solo)) continue;
      const clip = this.clipAt(trackId, t);
      if (clip) out.push({ track, clip });
    }
    return out;
  }

  /* ---------- Internals ---------- */
  /** Candidate snap points: clip edges on all tracks, playhead, markers (within ±8 px at current zoom). */
  private magneticSnap(d: Project, start: Ticks, dur: Ticks, selfId: string): Ticks {
    const tolerance = (8 / this.transient.zoom) * 705_600_000; // 8px → ticks
    const points: Ticks[] = [this.transient.playheadTicks, ...d.markers.map(m => m.atTicks)];
    for (const c of Object.values(d.clips)) if (c.id !== selfId) points.push(c.startTicks, c.startTicks + c.durationTicks);
    let best = start, bestDist = tolerance;
    for (const p of points) {
      for (const edge of [start, start + dur]) {
        const dist = Math.abs(p - edge);
        if (dist < bestDist) { bestDist = dist; best = start + (p - edge); }
      }
    }
    return Math.max(0, best);
  }

  /** If [start,start+dur) collides with another clip on the track, slide right to the next free gap. */
  private resolveOverlap(d: Project, trackId: string, start: Ticks, dur: Ticks, selfId?: string): Ticks {
    const others = Object.values(d.clips).filter(c => c.trackId === trackId && c.id !== selfId).sort((a, b) => a.startTicks - b.startTicks);
    let s = start;
    for (const o of others) {
      const oEnd = o.startTicks + o.durationTicks;
      if (s < oEnd && s + dur > o.startTicks) s = oEnd; // push past this clip
    }
    return s;
  }

  /* ---------- Persistence ---------- */
  toJSON(): string { return JSON.stringify(this.doc); }
  static fromJSON(json: string) { return new TimelineStore(JSON.parse(json) as Project); }
}

export const DEFAULT_CAPTION_STYLE: CaptionStyle = { fontFamily: 'Inter', fontSize: 42, color: '#ffffff', background: '#000000b3', outline: true, position: 'bottom', align: 'center', maxWidth: 0.8, uppercase: false };

export function createEmptyProject(name = 'Untitled', fps: FrameRate = { num: 30, den: 1 }, size: { width: number; height: number } = { width: 1920, height: 1080 }): Project {
  return {
    version: 1, id: uid(),
    settings: { name, width: size.width, height: size.height, fps, audioSampleRate: 48000, backgroundColor: '#000000', aspect: aspectLabel(size.width, size.height) },
    assets: {}, tracks: {}, clips: {}, trackOrder: [], markers: [], captions: [], captionStyle: DEFAULT_CAPTION_STYLE, modifiedAt: Date.now(),
  };
}
export function aspectLabel(w: number, h: number): string {
  const g = (a: number, b: number): number => (b ? g(b, a % b) : a); const d = g(w, h) || 1; const r = `${w / d}:${h / d}`;
  const known: Record<string, string> = { '16:9': '16:9', '9:16': '9:16', '4:3': '4:3', '1:1': '1:1', '21:9': '21:9', '64:27': '21:9', '3:4': '3:4', '4:5': '4:5' };
  return known[r] ?? 'custom';
}
/** Common canvas presets (Camtasia "Project Settings → Canvas dimensions"). */
export const CANVAS_PRESETS: { label: string; width: number; height: number }[] = [
  { label: '4K UHD (3840×2160)', width: 3840, height: 2160 }, { label: '1080p Full HD (1920×1080)', width: 1920, height: 1080 }, { label: '720p HD (1280×720)', width: 1280, height: 720 },
  { label: 'Vertical 9:16 (1080×1920)', width: 1080, height: 1920 }, { label: 'Square 1:1 (1080×1080)', width: 1080, height: 1080 }, { label: 'Portrait 4:5 (1080×1350)', width: 1080, height: 1350 },
  { label: 'Ultrawide 21:9 (2560×1080)', width: 2560, height: 1080 }, { label: '4:3 (1440×1080)', width: 1440, height: 1080 },
];
export const FPS_PRESETS: { label: string; fps: FrameRate }[] = [
  { label: '23.976', fps: { num: 24000, den: 1001 } }, { label: '24', fps: { num: 24, den: 1 } }, { label: '25', fps: { num: 25, den: 1 } }, { label: '29.97', fps: { num: 30000, den: 1001 } },
  { label: '30', fps: { num: 30, den: 1 } }, { label: '50', fps: { num: 50, den: 1 } }, { label: '59.94', fps: { num: 60000, den: 1001 } }, { label: '60', fps: { num: 60, den: 1 } },
];

/* ---------- Keyframe / behavior evaluation (shared by preview & export) ---------- */
const EASE: Record<NonNullable<Keyframe['easing']>, (t: number) => number> = {
  linear: t => t, easeIn: t => t * t, easeOut: t => 1 - (1 - t) * (1 - t), easeInOut: t => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
};
export function sampleKeyframes(list: Keyframe[] | undefined, local: Ticks, fallback: number): number {
  if (!list || !list.length) return fallback;
  if (local <= list[0].atTicks) return list[0].value;
  const last = list[list.length - 1];
  if (local >= last.atTicks) return last.value;
  for (let i = 0; i < list.length - 1; i++) {
    const a = list[i], b = list[i + 1];
    if (local >= a.atTicks && local <= b.atTicks) {
      const span = b.atTicks - a.atTicks || 1;
      const t = EASE[b.easing ?? 'easeInOut']((local - a.atTicks) / span);
      return a.value + (b.value - a.value) * t;
    }
  }
  return fallback;
}
export function evaluateTransform(clip: Clip, atTicks: Ticks): Transform {
  const local = atTicks - clip.startTicks;
  const k = clip.keyframes ?? {};
  const t: Transform = {
    x: sampleKeyframes(k['transform.x'], local, clip.transform.x),
    y: sampleKeyframes(k['transform.y'], local, clip.transform.y),
    scale: sampleKeyframes(k['transform.scale'], local, clip.transform.scale),
    rotation: sampleKeyframes(k['transform.rotation'], local, clip.transform.rotation),
    opacity: sampleKeyframes(k['transform.opacity'], local, clip.transform.opacity),
  };
  const b = clip.behavior;
  if (b && b.durationTicks > 0) {
    const d = b.durationTicks;
    const pIn = Math.min(1, Math.max(0, local / d));
    const pOut = Math.min(1, Math.max(0, (clip.durationTicks - local) / d));
    const e = EASE.easeOut;
    const applyIn = (kind: typeof b.in, p: number) => {
      switch (kind) {
        case 'fadeIn': t.opacity *= e(p); break;
        case 'popIn': t.scale *= 0.2 + 0.8 * (p < 1 ? 1 + 0.15 * Math.sin(p * Math.PI) : 1) * e(p); t.opacity *= e(p); break;
        case 'slideInLeft': t.x += -(1 - e(p)) * 1.5; break;
        case 'slideInRight': t.x += (1 - e(p)) * 1.5; break;
        default: break;
      }
    };
    if (local < d) applyIn(b.in, pIn);
    if (clip.durationTicks - local < d) applyIn(b.out, pOut);
    const secs = local / 705_600_000;
    switch (b.during) {
      case 'pulse': t.scale *= 1 + 0.04 * Math.sin(secs * Math.PI * 2); break;
      case 'drift': t.x += 0.02 * Math.sin(secs * 0.8); t.y += 0.015 * Math.cos(secs * 0.6); break;
      case 'spin': t.rotation += (secs * 45) % 360; break;
      default: break;
    }
  }
  return t;
}
