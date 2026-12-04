/**
 * React bindings for the TimelineStore.
 *
 * Two separate subscriptions so that the 60 Hz playhead never re-renders the
 * clip tree, and clip edits never re-render the playhead/ruler.
 * Selectors return stable references when unchanged (Immer structural sharing).
 */
import { createContext, useContext, useSyncExternalStore, useCallback, useRef } from 'react';
import { TimelineStore, createEmptyProject, type TransientState } from '@najhin/timeline-engine';
import type { Project } from '@najhin/shared-types';

export const TimelineContext = createContext<TimelineStore | null>(null);

export function useStore(): TimelineStore {
  const s = useContext(TimelineContext);
  if (!s) throw new Error('TimelineContext missing');
  return s;
}

/** Subscribe to a slice of the undoable document.
 *  The selector result is cached per document identity so selectors may return
 *  fresh arrays/objects without triggering useSyncExternalStore's infinite-loop guard. */
export function useDoc<T>(selector: (p: Project) => T): T {
  const store = useStore();
  const sel = useRef(selector); sel.current = selector;
  const cache = useRef<{ doc: Project; value: T } | null>(null);
  const get = () => {
    const doc = store.getDocument();
    if (!cache.current || cache.current.doc !== doc) cache.current = { doc, value: sel.current(doc) };
    return cache.current.value;
  };
  return useSyncExternalStore(store.subscribeDocument, get, get);
}

/** Subscribe to transient (non-undoable) UI state: playhead, zoom, selection… (cached per state identity) */
export function useTransient<T>(selector: (t: TransientState) => T): T {
  const store = useStore();
  const sel = useRef(selector); sel.current = selector;
  const cache = useRef<{ st: TransientState; value: T } | null>(null);
  const get = () => {
    const st = store.getTransient();
    if (!cache.current || cache.current.st !== st) cache.current = { st, value: sel.current(st) };
    return cache.current.value;
  };
  return useSyncExternalStore(store.subscribeTransient, get, get);
}

/* Convenience selectors */
export const useTracks = () => useDoc(p => p.trackOrder.map(id => p.tracks[id]));
export const useClipsOnTrack = (trackId: string) =>
  useDoc(p => Object.values(p.clips).filter(c => c.trackId === trackId).sort((a, b) => a.startTicks - b.startTicks));
export const usePlayhead = () => useTransient(t => t.playheadTicks);
export const useZoom = () => useTransient(t => t.zoom);
export const useSelection = () => useTransient(t => t.selection.clipIds);
export const useSettings = () => useDoc(p => p.settings);

export function useTimelineActions() {
  const store = useStore();
  return {
    seek: useCallback((t: number) => store.seek(t), [store]),
    undo: useCallback(() => store.undo(), [store]),
    redo: useCallback(() => store.redo(), [store]),
    moveClip: store.moveClip.bind(store),
    trimClip: store.trimClip.bind(store),
    splitClip: store.splitClip.bind(store),
    removeClips: store.removeClips.bind(store),
    select: store.select.bind(store),
    beginBatch: store.beginBatch.bind(store),
    endBatch: store.endBatch.bind(store),
  };
}

export const createStore = (project?: Project) => new TimelineStore(project ?? createEmptyProject('Najhin Project'));
