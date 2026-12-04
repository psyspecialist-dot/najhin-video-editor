/**
 * Binds every command id (state/shortcuts.ts) to an action on the store / UI.
 * One place for menus, toolbars, context menus and keyboard shortcuts.
 */
import { useEffect } from 'react';
import { frameDurationTicks, toSrt } from '@najhin/timeline-engine';
import type { TimelineStore } from '@najhin/timeline-engine';
import { native } from '../bridge/native';
import { onCommand, resolveCommand, runCommand } from '../state/shortcuts';
import { getPrefs } from '../state/prefs';
import { newProject, openProject, saveProject, saveProjectAs, exportFramePng } from '../state/project';
import { flash } from '../components/LeftPanel/MediaBin';

export interface UiActions {
  openExport(): void; openRecorder(): void; openProjectSettings(): void; openPreferences(tab?: string): void; openShortcuts(): void; openRecent(): void; openAbout(): void;
  toggleLeft(): void; toggleRight(): void; fullscreenPreview(): void; importMedia(): void; loadSample(): void;
}

export function useCommands(store: TimelineStore, ui: UiActions) {
  useEffect(() => {
    const fps = () => store.getDocument().settings.fps;
    const ph = () => store.getTransient().playheadTicks;
    const sel = () => [...store.getTransient().selection.clipIds];
    const confirmDiscard = () => !store.isDirty || confirm('You have unsaved changes. Discard them?');
    const handler = (id: string): boolean => {
      const fd = frameDurationTicks(fps());
      switch (id) {
        /* ---- File ---- */
        case 'file.new': if (confirmDiscard()) { newProject(store); flash('New project'); } return true;
        case 'file.open': if (confirmDiscard()) openProject(store).then(ok => ok && flash('Project opened')).catch(e => flash(`Open failed: ${e.message}`)); return true;
        case 'file.openRecent': ui.openRecent(); return true;
        case 'file.save': saveProject(store).then(p => p && flash(`Saved ${p.split(/[\\/]/).pop()}`)).catch(e => flash(`Save failed: ${e.message}`)); return true;
        case 'file.saveAs': saveProjectAs(store).then(p => p && flash(`Saved as ${p.split(/[\\/]/).pop()}`)).catch(e => flash(`Save failed: ${e.message}`)); return true;
        case 'file.import': ui.importMedia(); return true;
        case 'file.record': ui.openRecorder(); return true;
        case 'file.export': ui.openExport(); return true;
        case 'file.exportFrame': exportFramePng(`${store.getDocument().settings.name}-frame`); return true;
        case 'file.exportSrt': { const caps = store.getDocument().captions ?? []; if (!caps.length) { flash('No captions to export'); return true; } native.saveTextFile(`${store.getDocument().settings.name}.srt`, toSrt(caps), 'application/x-subrip').then(p => p && flash('Captions exported')); return true; }
        case 'file.projectSettings': ui.openProjectSettings(); return true;
        case 'file.preferences': ui.openPreferences(); return true;
        /* ---- Edit ---- */
        case 'edit.undo': store.undo(); return true;
        case 'edit.redo': store.redo(); return true;
        case 'edit.cut': store.cut(); return true;
        case 'edit.copy': { const n = store.copy(); if (n) flash(`Copied ${n} clip(s)`); return true; }
        case 'edit.paste': store.paste(); return true;
        case 'edit.duplicate': store.duplicate(); return true;
        case 'edit.delete': if (sel().length) store.removeClips(sel()); else if (store.getTransient().range) store.deleteRange(false); return true;
        case 'edit.rippleDelete': { const was = store.getTransient().rippleEnabled; if (!was) store.toggleRipple(); store.removeClips(sel()); if (!was) store.toggleRipple(); return true; }
        case 'edit.selectAll': store.selectAll(); return true;
        case 'edit.deselect': store.clearSelection(); return true;
        case 'clip.flipH': if (sel().length) store.toggleFlip(sel(), 'h'); return true;
        case 'clip.flipV': if (sel().length) store.toggleFlip(sel(), 'v'); return true;
        case 'clip.speedUp': case 'clip.speedDown': case 'clip.speedReset': { store.beginBatch('Clip speed'); for (const cid of sel()) { const c = store.getDocument().clips[cid]; if (!c?.assetId) continue; store.setClipSpeed(cid, id === 'clip.speedReset' ? 1 : id === 'clip.speedUp' ? c.speed * 2 : c.speed / 2, { ripple: store.getTransient().rippleEnabled }); } store.endBatch(); return true; }
        case 'edit.group': flash('Grouping: select clips and use Duplicate / move together — stitch groups arrive with the desktop build'); return true;
        /* ---- Timeline ---- */
        case 'tl.split': store.splitSelectionAt(ph()); return true;
        case 'tl.splitAll': { store.clearSelection(); store.splitSelectionAt(ph()); return true; }
        case 'tl.trimIn': { const id = sel()[0]; if (id) { const c = store.getDocument().clips[id]; store.trimClip(id, 'in', ph() - c.startTicks); } return true; }
        case 'tl.trimOut': { const id = sel()[0]; if (id) { const c = store.getDocument().clips[id]; store.trimClip(id, 'out', ph() - (c.startTicks + c.durationTicks)); } return true; }
        case 'tl.ripple': store.toggleRipple(); flash(`Ripple edit ${store.getTransient().rippleEnabled ? 'on' : 'off'}`); return true;
        case 'tl.snap': store.toggleSnap(); flash(`Snapping ${store.getTransient().snapEnabled ? 'on' : 'off'}`); return true;
        case 'tl.rangeIn': store.setRangeIn(); return true;
        case 'tl.rangeOut': store.setRangeOut(); return true;
        case 'tl.rangeClear': store.clearRange(); return true;
        case 'tl.rangeDelete': store.deleteRange(); return true;
        case 'tl.rangeSelect': store.selectRange(); return true;
        case 'tl.zoomIn': store.setZoom(store.getTransient().zoom * 1.25); return true;
        case 'tl.zoomOut': store.setZoom(store.getTransient().zoom / 1.25); return true;
        case 'tl.zoomFit': { const dur = store.durationTicks() || 1; const w = document.getElementById('timeline-canvas')?.clientWidth ?? 800; store.setZoom(Math.max(5, (w - 40) / (dur / 705_600_000))); store.setScroll(0); return true; }
        case 'tl.addTrack': store.addTrack('video'); return true;
        /* ---- Playback ---- */
        case 'play.toggle': store.setPlaying(!store.getTransient().isPlaying); return true;
        case 'play.stop': store.setPlaying(false); store.seek(store.getTransient().range?.start ?? 0); return true;
        case 'play.prevFrame': store.seek(ph() - fd); return true;
        case 'play.nextFrame': store.seek(ph() + fd); return true;
        case 'play.prev10': store.seek(ph() - fd * 10); return true;
        case 'play.next10': store.seek(ph() + fd * 10); return true;
        case 'play.prevEdge': { const t = store.prevEdge(); if (t !== undefined) store.seek(t); else store.seek(0); return true; }
        case 'play.nextEdge': { const t = store.nextEdge(); if (t !== undefined) store.seek(t); return true; }
        case 'play.home': store.seek(0); return true;
        case 'play.end': store.seek(store.durationTicks()); return true;
        case 'play.loop': store.setLoop(!store.getTransient().loop); flash(`Loop ${store.getTransient().loop ? 'on' : 'off'}`); return true;
        /* ---- Markers ---- */
        case 'mk.add': { const m = store.markerAt(ph(), fd / 2); if (m) { const label = prompt('Marker name', m.label); if (label !== null) store.updateMarker(m.id, { label }); } else store.addMarker(ph()); return true; }
        case 'mk.prev': { const m = store.prevMarker(); if (m) store.seek(m.atTicks); return true; }
        case 'mk.next': { const m = store.nextMarker(); if (m) store.seek(m.atTicks); return true; }
        case 'mk.remove': { const m = store.markerAt(ph(), fd / 2); if (m) store.removeMarker(m.id); return true; }
        /* ---- Tools / View ---- */
        case 'tool.select': store.setTool('select'); return true;
        case 'tool.crop': store.setTool('crop'); return true;
        case 'tool.pan': store.setTool('pan'); return true;
        case 'tool.escape': store.clearSelection(); store.setTool('select'); return true;
        case 'view.canvasFit': store.setCanvasZoom(0); return true;
        case 'view.canvas100': store.setCanvasZoom(100); return true;
        case 'view.toggleLeft': ui.toggleLeft(); return true;
        case 'view.toggleRight': ui.toggleRight(); return true;
        case 'view.fullscreenPreview': ui.fullscreenPreview(); return true;
        case 'view.shortcuts': ui.openShortcuts(); return true;
        case 'help.about': ui.openAbout(); return true;
        case 'help.sample': ui.loadSample(); return true;
        case 'help.tour': flash('Tip: drag media onto the timeline, press S to split, M for a marker, [ ] to set a range, Ctrl+E to export.', 4000); return true;
      }
      return false;
    };
    const off = onCommand(handler);
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName; const editable = (e.target as HTMLElement)?.isContentEditable;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || editable) { if (e.key === 'Escape') (e.target as HTMLElement).blur(); return; }
      if (document.querySelector('.modal-backdrop')) return; // dialogs own the keyboard
      const id = resolveCommand(e); if (!id) return;
      e.preventDefault(); runCommand(id);
      if (getPrefs().pauseOnEdit && id.startsWith('edit.') && store.getTransient().isPlaying) store.setPlaying(false);
    };
    window.addEventListener('keydown', onKey);
    return () => { off(); window.removeEventListener('keydown', onKey); };
  }, [store, ui]);
}
