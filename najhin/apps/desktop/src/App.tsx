/**
 * Najhin — Camtasia-style shell
 *
 *  ┌──────────────── Menu bar (File/Edit/View/Help · Record · Import · Export) ───────────────┐
 *  │ Left tabs+pane │        Preview canvas        │  Properties   │
 *  │                │     [canvas controls bar]    │  (Inspector)  │
 *  ├────────────── Timeline action bar (split/cut/copy/…/marker/range) ───────────────────────┤
 *  │ Track headers │          Timeline lanes (canvas)                                          │
 *  └──────────────────────────────────────────────────────────────────────────────────────────┘
 * All keyboard shortcuts come from state/shortcuts.ts (user-rebindable in Preferences).
 */
import { useEffect, useMemo, useState } from 'react';
import './styles.css';
import { TimelineContext, createStore, useStore, useTransient, useDoc } from './hooks/useTimeline';
import { useCommands, type UiActions } from './hooks/useCommands';
import { TimelineCanvas } from './components/Timeline/TimelineCanvas';
import { TrackHeaders } from './components/Timeline/TrackHeaders';
import { ActionBar } from './components/Timeline/ActionBar';
import { peaksCache, spriteCache } from './components/Timeline/peaks';
import { Preview } from './components/Preview/Preview';
import { CanvasControls } from './components/Preview/CanvasControls';
import { LeftPanel } from './components/LeftPanel/LeftPanel';
import { Inspector } from './components/Inspector/Inspector';
import { ExportDialog } from './components/ExportDialog';
import { RecorderDialog } from './components/RecorderDialog';
import { InstallBanner } from './components/InstallBanner';
import { MenuBar } from './components/MenuBar';
import { ProjectSettingsDialog } from './components/Dialogs/ProjectSettingsDialog';
import { PreferencesDialog } from './components/Dialogs/PreferencesDialog';
import { Modal } from './components/Dialogs/Modal';
import { isMobileUA, native, DEMO_MEDIA } from './bridge/native';
import { TimelineStore } from '@najhin/timeline-engine';
import { takePendingRecording } from '@najhin/web-recorder';
import { TICKS_PER_SECOND } from '@najhin/shared-types';
import { newProject, openProject, openProjectFile, startAutosave, takeAutosave, clearAutosave } from './state/project';
import { usePrefs, getPrefs } from './state/prefs';
import { COMMANDS, keyFor, prettyKey } from './state/shortcuts';
import { flash } from './components/LeftPanel/MediaBin';

export { flash };

export function App() {
  const store = useMemo(() => {
    const saved = sessionStorage.getItem('najhin:boot');
    if (saved) { sessionStorage.removeItem('najhin:boot'); try { return TimelineStore.fromJSON(saved); } catch { /* fallthrough */ } }
    const s = createStore(); newProject(s, 'Najhin Project'); return s;
  }, []);
  const prefs = usePrefs();
  const [dialog, setDialog] = useState<null | 'export' | 'recorder' | 'project' | 'prefs' | 'shortcuts' | 'recent' | 'about'>(null);
  const [prefsTab, setPrefsTab] = useState<string | undefined>(undefined);
  const [mobilePane, setMobilePane] = useState<'media' | 'preview' | 'props' | 'timeline'>('preview');
  const [showLeft, setShowLeft] = useState(true); const [showRight, setShowRight] = useState(true);
  const [fullPreview, setFullPreview] = useState(false);
  const isMobile = useIsMobile();
  useEffect(() => { const h = (e: Event) => setMobilePane((e as CustomEvent).detail); window.addEventListener('najhin:mobile-pane', h); return () => window.removeEventListener('najhin:mobile-pane', h); }, []);
  const [leftW, setLeftW] = useState(360);
  const [rightW, setRightW] = useState(300);
  const [timelineH, setTimelineH] = useState(300);

  /* ---- command wiring ---- */
  const ui = useMemo<UiActions>(() => ({
    openExport: () => setDialog('export'), openRecorder: () => setDialog('recorder'), openProjectSettings: () => setDialog('project'),
    openPreferences: (tab?: string) => { setPrefsTab(tab); setDialog('prefs'); }, openShortcuts: () => setDialog('shortcuts'), openRecent: () => setDialog('recent'), openAbout: () => setDialog('about'),
    toggleLeft: () => setShowLeft(v => !v), toggleRight: () => setShowRight(v => !v), fullscreenPreview: () => setFullPreview(v => !v),
    importMedia: () => { document.querySelector<HTMLButtonElement>('.tab-btn')?.click(); setTimeout(() => document.querySelector<HTMLButtonElement>('#media-bin .btn.primary')?.click(), 50); },
    loadSample: async () => { store.beginBatch('Load samples'); for (const p of Object.keys(DEMO_MEDIA)) { try { store.addAsset(await native.importMedia(p)); } catch { /* skip */ } } store.endBatch(); flash('Sample clips added to the Media Bin'); },
  }), [store]);
  useCommands(store, ui);
  useEffect(() => { const h = (e: Event) => { const m = (e as CustomEvent).detail?.mode; if (m) (window as any).__najhinRecMode = m; setDialog('recorder'); }; window.addEventListener('najhin:open-recorder', h); return () => window.removeEventListener('najhin:open-recorder', h); }, []);

  /* ---- autosave + recover ---- */
  useEffect(() => {
    const stop = startAutosave(store);
    const auto = takeAutosave();
    if (auto && !sessionStorage.getItem('najhin:recover-asked') && Object.keys(auto.clips).length) {
      sessionStorage.setItem('najhin:recover-asked', '1');
      if (confirm(`Recover the auto-saved project “${auto.settings.name}” (${Object.keys(auto.clips).length} clips)?`)) { store.replaceProject(auto); flash('Auto-saved project recovered'); }
      clearAutosave();
    }
    const before = (e: BeforeUnloadEvent) => { if (store.isDirty) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', before);
    return () => { stop(); window.removeEventListener('beforeunload', before); };
  }, [store]);
  useEffect(() => { if (prefs.loopPlayback !== store.getTransient().loop) store.setLoop(prefs.loopPlayback); }, [prefs.loopPlayback, store]);

  /* ---- URL intents (PWA): ?record · ?import=share · project files via launchQueue ---- */
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    if (q.has('record')) setTimeout(() => setDialog('recorder'), 300);
    if (q.get('shortcuts') === '1') setTimeout(() => setDialog('shortcuts'), 300);
    if (q.get('install') === '1') { sessionStorage.removeItem('najhin:install-dismissed'); setTimeout(() => window.dispatchEvent(new CustomEvent('najhin:show-install')), 400); }
    if (q.has('frametest')) import('./devtools/frametest').then(m => m.runFrameTest(store)).catch(console.error);
    if (q.has('rectest')) import('./devtools/rectest').then(m => m.runRecTest(store)).catch(console.error);
    if (q.has('usertest')) import('./devtools/usertest').then(m => m.runUserTest(store)).catch(e => console.error('[usertest] crashed', e));
    if (q.has('selftest')) import('./devtools/selftest').then(m => m.runSelfTest(store)).catch(e => console.error('[selftest] crashed', e));
    if (q.get('import') === 'share') {
      (async () => {
        const cache = await caches.open('najhin-share'); const keys = await cache.keys();
        const files: File[] = [];
        for (const k of keys) { const r = await cache.match(k); if (r) { const b = await r.blob(); files.push(new File([b], decodeURIComponent(k.url.split('/').pop()!.replace(/^\d+-\d+-/, '')), { type: b.type })); await cache.delete(k); } }
        const proj = files.find(f => /\.najhin$/i.test(f.name)); if (proj) { await openProjectFile(store, proj); flash('Project opened'); }
        const media = files.filter(f => f !== proj);
        if (media.length) { const assets = await native.importFiles(media); store.beginBatch('Shared media'); assets.forEach(a => store.addAsset(a)); store.endBatch(); flash(`${media.length} shared file(s) imported`); setMobilePane('media'); }
        history.replaceState(null, '', '/app');
      })().catch(console.error);
    }
    const onProjectDrop = (e: DragEvent) => { const f = [...(e.dataTransfer?.files ?? [])].find(x => /\.najhin$/i.test(x.name)); if (f) { e.preventDefault(); e.stopImmediatePropagation(); if (!store.isDirty || confirm('Discard unsaved changes and open the dropped project?')) openProjectFile(store, f).then(() => flash('Project opened')).catch(err => flash(err.message)); } };
    window.addEventListener('drop', onProjectDrop, true);
    return () => window.removeEventListener('drop', onProjectDrop, true);
  }, [store]);

  useEffect(() => { const repaint = () => store.setScroll(store.getTransient().scrollTicks); peaksCache.onLoaded = repaint; spriteCache.onLoaded = repaint; }, [store]);
  useEffect(() => { let u: (() => void) | undefined; native.onMediaReady(a => store.addAsset(a)).then(x => { u = x; }).catch(() => {}); return () => u?.(); }, [store]);

  // Recording handed off from the landing-page web recorder (or the desktop recorder in Tauri)
  useEffect(() => {
    if (!new URLSearchParams(location.search).has('import')) return;
    takePendingRecording().then(rec => {
      if (!rec) return;
      const id = crypto.randomUUID();
      store.addAsset({ id, path: rec.url, name: rec.meta.name, kind: 'video', durationTicks: Math.round((rec.meta.durationMs / 1000) * TICKS_PER_SECOND),
        width: rec.meta.width, height: rec.meta.height, fps: { num: rec.meta.fps || 30, den: 1 }, hasAudio: true, codec: rec.meta.mimeType });
      const doc = store.getDocument();
      const trackId = doc.trackOrder.map(t => doc.tracks[t]).find(t => t.kind === 'recording')?.id ?? store.addTrack('recording', 'Screen Recording');
      const clipId = store.addClip({ trackId, assetId: id, startTicks: store.getTransient().playheadTicks, durationTicks: Math.round((rec.meta.durationMs / 1000) * TICKS_PER_SECOND), sourceInTicks: 0, speed: 1,
        transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }, volume: 1, muted: false, fadeInTicks: 0, fadeOutTicks: 0, label: rec.meta.name });
      store.select([clipId]);
      history.replaceState(null, '', '/app');
      flash(`Imported “${rec.meta.name}” onto the timeline`);
    }).catch(console.error);
  }, [store]);

  const cols = `${showLeft ? leftW : 0}px 1fr ${showRight ? rightW : 0}px`;
  const classes = [isMobile ? `mobile pane-${mobilePane}` : '', showLeft ? '' : 'no-left', showRight ? '' : 'no-right', fullPreview ? 'full-preview' : ''].join(' ');

  return (
    <TimelineContext.Provider value={store}>
      <main id="najhin-shell" className={classes} style={isMobile ? undefined : { gridTemplateColumns: cols, gridTemplateRows: `44px 1fr 36px ${timelineH}px` }}>
        <MenuBar />
        {showLeft && <LeftPanel />}
        <section id="stage">
          <Preview />
          <CanvasControls onFullscreen={() => setFullPreview(v => !v)} fullscreen={fullPreview} />
        </section>
        {showRight && <Inspector />}
        <div id="timeline-bar"><ActionBar /></div>
        <section id="timeline-area">
          <TrackHeaders />
          <div id="timeline-lanes"><TimelineCanvas /></div>
        </section>
        {!isMobile && <>
          {showLeft && <Splitter axis="x" onDelta={d => setLeftW(w => Math.max(260, Math.min(560, w + d)))} style={{ left: leftW - 3, top: 44, bottom: timelineH + 36 }} />}
          {showRight && <Splitter axis="x" onDelta={d => setRightW(w => Math.max(240, Math.min(520, w - d)))} style={{ right: rightW - 3, top: 44, bottom: timelineH + 36 }} />}
          <Splitter axis="y" onDelta={d => setTimelineH(h => Math.max(160, Math.min(window.innerHeight - 320, h - d)))} style={{ bottom: timelineH + 36 - 3, left: 0, right: 0 }} />
        </>}
        {isMobile && (
          <nav id="mobile-tabs" aria-label="Panels">
            {([['media', '🗂', 'Media'], ['preview', '▶', 'Preview'], ['timeline', '🎞', 'Timeline'], ['props', '⚙', 'Edit']] as const).map(([id, ico, label]) => (
              <button key={id} className={mobilePane === id ? 'on' : ''} onClick={() => setMobilePane(id)}><span>{ico}</span>{label}</button>
            ))}
            <button className="export" onClick={() => setDialog('export')} title="Export MP4"><span>⬆</span>Export</button>
          </nav>
        )}
      </main>
      {dialog === 'export' && <ExportDialog onClose={() => setDialog(null)} />}
      {dialog === 'recorder' && <RecorderDialog onClose={() => setDialog(null)} />}
      {dialog === 'project' && <ProjectSettingsDialog onClose={() => setDialog(null)} />}
      {dialog === 'prefs' && <PreferencesDialog onClose={() => setDialog(null)} initialTab={prefsTab as any} />}
      {dialog === 'shortcuts' && <ShortcutsCheatSheet onClose={() => setDialog(null)} onEdit={() => { setPrefsTab('shortcuts'); setDialog('prefs'); }} />}
      {dialog === 'recent' && <RecentDialog onClose={() => setDialog(null)} />}
      {dialog === 'about' && <Modal title="About Najhin" onClose={() => setDialog(null)} width={440}><AboutBody /></Modal>}
      <InstallBanner />
      <TitleSync />
    </TimelineContext.Provider>
  );
}

/** Keeps the window title in sync with the project name and the dirty flag (subscribed, not polled). */
function TitleSync() {
  const dirty = useTransient(t => t.revision !== t.savedRevision); const name = useDoc(p => p.settings.name);
  useEffect(() => { document.title = `${dirty ? '• ' : ''}${name} — Najhin`; }, [dirty, name]);
  return null;
}

function RecentDialog({ onClose }: { onClose: () => void }) {
  const store = useStore(); const prefs = usePrefs();
  return (
    <Modal title="Open recent" onClose={onClose} width={520}>
      {!prefs.recentProjects.length && <p className="hint">No recent projects yet.</p>}
      <ul className="recent-list">
        {prefs.recentProjects.map(r => (
          <li key={r.path}><button className="link" onClick={async () => { if (store.isDirty && !confirm('Discard unsaved changes?')) return; try { const ok = await openProject(store, r.path); if (ok) { flash(`Opened ${r.name}`); onClose(); } else flash('Could not open — pick the file manually'); } catch (e: any) { flash(e.message); } }}><b>{r.name}</b><span className="dim">{r.path} · {new Date(r.at).toLocaleString()}</span></button></li>
        ))}
      </ul>
      {native.isWeb && <p className="hint">In the web runtime, projects saved with the native “Save as” sheet (Chromium) can be re-opened from here; downloads must be opened with <b>File → Open</b>.</p>}
    </Modal>
  );
}

function ShortcutsCheatSheet({ onClose, onEdit }: { onClose: () => void; onEdit: () => void }) {
  const groups = useMemo(() => { const g = new Map<string, typeof COMMANDS>(); for (const c of COMMANDS) g.set(c.group, [...(g.get(c.group) ?? []), c]); return [...g.entries()]; }, []);
  return (
    <Modal title="Keyboard shortcuts" onClose={onClose} width={820} footer={<><button className="btn" onClick={onEdit}>Customize…</button><span className="spacer" /><button className="btn primary" onClick={onClose}>Close</button></>}>
      <div className="cheat-grid">{groups.map(([g, cmds]) => <section key={g}><h4>{g}</h4>{cmds.map(c => <div key={c.id} className="cheat-row"><span>{c.label}</span><kbd>{prettyKey(keyFor(c.id)) || '—'}</kbd></div>)}</section>)}</div>
    </Modal>
  );
}

function AboutBody() {
  return (<div className="about">
    <div className="logo big">N</div>
    <h2>Najhin</h2>
    <p className="dim">Desktop & web video editor · screen recorder<br />Tauri 2 · Rust · FFmpeg · React · WebCodecs/MediaRecorder</p>
    <p className="dim">Runtime: {native.runtimeLabel} · {navigator.userAgent.split(') ')[0]})</p>
    <p className="dim">Preferences: {Object.keys(getPrefs().shortcuts).length} custom shortcut(s)</p>
  </div>);
}

function Splitter({ axis, onDelta, style }: { axis: 'x' | 'y'; onDelta: (d: number) => void; style: React.CSSProperties }) {
  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    let last = axis === 'x' ? e.clientX : e.clientY;
    const move = (ev: PointerEvent) => { const v = axis === 'x' ? ev.clientX : ev.clientY; onDelta(v - last); last = v; };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };
  return <div className={`splitter ${axis}`} style={style} onPointerDown={onDown} />;
}

function useIsMobile() {
  const q = () => window.matchMedia('(max-width: 900px), (pointer: coarse) and (max-width: 1100px)').matches || isMobileUA() && window.innerWidth < 1100;
  const [m, setM] = useState(q);
  useEffect(() => { const h = () => setM(q()); window.addEventListener('resize', h); window.addEventListener('orientationchange', h); return () => { window.removeEventListener('resize', h); window.removeEventListener('orientationchange', h); }; }, []);
  return m;
}
