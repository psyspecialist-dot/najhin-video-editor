/**
 * Project session: New / Open / Save / Save As / auto-save / recent files.
 *
 * Desktop (Tauri): real .najhin files via plugin-dialog + Rust `save_project` / `load_project` (atomic write).
 * Browser/PWA:     File System Access API when available (real "Save As" sheet, handle kept for ⌘S),
 *                  otherwise download / <input type=file>; a localStorage slot keeps the last autosave.
 */
import { TimelineStore, createEmptyProject } from '@najhin/timeline-engine';
import type { Project } from '@najhin/shared-types';
import { native } from '../bridge/native';
import { getPrefs, addRecentProject } from './prefs';

export const PROJECT_EXT = 'najhin';
const AUTOSAVE_KEY = 'najhin:autosave';
let fileHandle: FileSystemFileHandle | null = null;   // browser FS-Access handle for Save
let autosaveTimer: number | undefined;

export const hasFsAccess = () => typeof (window as any).showSaveFilePicker === 'function';

export function newProject(store: TimelineStore, name = 'Untitled project') {
  const p = getPrefs();
  const proj = createEmptyProject(name, { num: p.defaultFps === 29.97 ? 30000 : p.defaultFps === 59.94 ? 60000 : p.defaultFps === 23.976 ? 24000 : p.defaultFps, den: [29.97, 59.94, 23.976].includes(p.defaultFps) ? 1001 : 1 }, p.defaultCanvas);
  store.replaceProject(proj);
  // Camtasia default stack: Track 1 (audio) at the bottom, then video tracks, annotations on top
  store.addTrack('audio', 'Track 1'); store.addTrack('video', 'Track 2'); store.addTrack('video', 'Track 3'); store.addTrack('overlay', 'Track 4');
  store.markSaved(); fileHandle = null;
  if (p.snapByDefault !== store.getTransient().snapEnabled) store.toggleSnap();
  if (p.rippleByDefault !== store.getTransient().rippleEnabled) store.toggleRipple();
}

/** Serialize with a stable envelope so other tools can sniff the format. */
export function serialize(store: TimelineStore): string {
  const doc: Project = { ...store.getDocument(), modifiedAt: Date.now() };
  return JSON.stringify({ app: 'najhin', formatVersion: 1, project: doc }, null, 0);
}
export function deserialize(json: string): Project {
  const parsed = JSON.parse(json);
  const proj: Project = parsed?.project ?? parsed; // accept bare Project (older saves)
  if (!proj || proj.version !== 1 || !proj.settings || !proj.tracks) throw new Error('Not a Najhin project file');
  proj.markers ??= []; proj.captions ??= [];
  return proj;
}

/** Save to the current location; falls back to Save As when the project was never saved. */
export async function saveProject(store: TimelineStore): Promise<string | null> {
  const path = store.getDocument().savedPath;
  if (native.isWeb) {
    if (fileHandle) { const w = await fileHandle.createWritable(); await w.write(serialize(store)); await w.close(); store.markSaved(fileHandle.name); return fileHandle.name; }
    if (!path) return saveProjectAs(store);
    localStorage.setItem(`najhin:project:${path}`, serialize(store)); store.markSaved(path); return path;
  }
  if (!path) return saveProjectAs(store);
  await native.saveProject(path, serialize(store)); store.markSaved(path); addRecentProject(path, store.getDocument().settings.name); return path;
}

export async function saveProjectAs(store: TimelineStore): Promise<string | null> {
  const name = `${store.getDocument().settings.name.replace(/[\\/:*?"<>|]+/g, '_')}.${PROJECT_EXT}`;
  if (native.isWeb) {
    if (hasFsAccess()) {
      try {
        const h: FileSystemFileHandle = await (window as any).showSaveFilePicker({ suggestedName: name, types: [{ description: 'Najhin project', accept: { 'application/json': [`.${PROJECT_EXT}`] } }] });
        fileHandle = h; const w = await h.createWritable(); await w.write(serialize(store)); await w.close();
        store.markSaved(h.name); addRecentProject(h.name, store.getDocument().settings.name); return h.name;
      } catch (e: any) { if (e?.name === 'AbortError') return null; }
    }
    // download fallback (Safari / Firefox / mobile)
    const blob = new Blob([serialize(store)], { type: 'application/json' }); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    localStorage.setItem(`najhin:project:${name}`, serialize(store)); store.markSaved(name); addRecentProject(name, store.getDocument().settings.name); return name;
  }
  const picked = await native.pickProjectSavePath({ defaultName: name });
  if (!picked) return null;
  await native.saveProject(picked, serialize(store)); store.markSaved(picked); addRecentProject(picked, store.getDocument().settings.name); return picked;
}

/** Open: native dialog on desktop, FS-Access / <input type=file> in the browser. */
export async function openProject(store: TimelineStore, path?: string): Promise<boolean> {
  let json: string | undefined; let where = path;
  if (native.isWeb) {
    if (path) json = localStorage.getItem(`najhin:project:${path}`) ?? undefined;
    else if (hasFsAccess()) {
      try { const [h]: FileSystemFileHandle[] = await (window as any).showOpenFilePicker({ types: [{ description: 'Najhin project', accept: { 'application/json': [`.${PROJECT_EXT}`, '.json'] } }], multiple: false }); fileHandle = h; const f = await h.getFile(); json = await f.text(); where = h.name; }
      catch (e: any) { if (e?.name === 'AbortError') return false; }
    } else {
      const f = await pickOne(`.${PROJECT_EXT},.json`); if (!f) return false; json = await f.text(); where = f.name;
    }
  } else {
    if (!where) { where = (await native.pickProjectOpenPath()) ?? undefined; if (!where) return false; }
    json = await native.loadProject(where);
  }
  if (!json) throw new Error('Project not found');
  const proj = deserialize(json); proj.savedPath = where;
  store.replaceProject(proj); store.markSaved(where);
  if (where) addRecentProject(where, proj.settings.name);
  return true;
}
/** Open from a File object (drag-drop / launchQueue / share target). */
export async function openProjectFile(store: TimelineStore, file: File) {
  const proj = deserialize(await file.text()); proj.savedPath = file.name; store.replaceProject(proj); store.markSaved(file.name); addRecentProject(file.name, proj.settings.name);
}

/* ---------- auto-save (lazy, prefs-driven) ---------- */
export function startAutosave(store: TimelineStore) {
  stopAutosave();
  const tick = async () => {
    const p = getPrefs(); if (!p.autoSave || !store.isDirty) return;
    try {
      if (native.isWeb && !fileHandle && !store.getDocument().savedPath) { localStorage.setItem(AUTOSAVE_KEY, serialize(store)); return; }
      if (!native.isWeb && !store.getDocument().savedPath) { await native.saveProject(`${p.defaultProjectDir}/autosave.${PROJECT_EXT}`, serialize(store)); return; }
      await saveProject(store);
    } catch (e) { console.warn('[najhin] autosave failed', e); }
  };
  autosaveTimer = window.setInterval(tick, Math.max(15, getPrefs().autoSaveIntervalSec) * 1000);
  return stopAutosave;
}
export function stopAutosave() { if (autosaveTimer) window.clearInterval(autosaveTimer); autosaveTimer = undefined; }
export function takeAutosave(): Project | null { try { const j = localStorage.getItem(AUTOSAVE_KEY); return j ? deserialize(j) : null; } catch { return null; } }
export function clearAutosave() { localStorage.removeItem(AUTOSAVE_KEY); }

function pickOne(accept: string): Promise<File | null> {
  return new Promise(res => { const i = document.createElement('input'); i.type = 'file'; i.accept = accept; i.onchange = () => res(i.files?.[0] ?? null); i.addEventListener('cancel', () => res(null)); i.click(); });
}

/** Export the current preview frame as PNG (File → Export frame). */
export async function exportFramePng(name: string) {
  const c = document.getElementById('preview-canvas') as HTMLCanvasElement | null; if (!c) return;
  const blob: Blob | null = await new Promise(r => c.toBlob(r, 'image/png')); if (!blob) return;
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `${name}.png`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
