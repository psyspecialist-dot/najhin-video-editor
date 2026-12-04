/**
 * Media Bin — real import. Sources:
 *   • "Import media…" → native dialog (Tauri) or <input type=file> (browser/mobile)
 *   • drag & drop files from the OS onto the bin (or anywhere in the app)
 *   • Web Share Target / "Open with" on mobile PWA (files arrive via launchQueue)
 *   • optional sample media (clearly labelled, never required)
 * Each file is probed for real (duration, w×h, fps, audio); waveform & thumbnails
 * are generated in the background and patched in through onMediaReady.
 */
import { useEffect, useRef, useState } from 'react';
import { TICKS_PER_SECOND, type MediaAsset } from '@najhin/shared-types';
import { kindOf } from '@najhin/web-media';
import { native, DEMO_MEDIA, pickFilesBrowser, isMobileUA } from '../../bridge/native';
import { useStore, useDoc } from '../../hooks/useTimeline';
import { useContextMenu, MOD, type MenuItems } from '../ContextMenu';

const fmt = (t: number) => { const s = t / TICKS_PER_SECOND; return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`; };
const ICON: Record<MediaAsset['kind'], string> = { video: '🎬', audio: '🎵', image: '🖼' };
export function flash(msg: string, ms = 2400) { const el = document.createElement('div'); el.className = 'toast'; el.textContent = msg; document.body.appendChild(el); setTimeout(() => el.classList.add('show')); setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.remove(), 300); }, ms); }

interface Job { name: string; stage: string; percent: number; error?: string }

export function MediaBin() {
  const store = useStore();
  const assets = useDoc(p => Object.values(p.assets));
  const [jobs, setJobs] = useState<Record<string, Job>>({});
  const [dragOver, setDragOver] = useState(false);
  const ctx = useContextMenu();
  const fileInput = useRef<HTMLInputElement>(null);

  /* ---------- import pipeline ---------- */
  const importFiles = async (files: File[]) => {
    const valid = files.filter(f => kindOf(f));
    const rejected = files.length - valid.length;
    if (rejected) flash(`${rejected} file(s) skipped — not a video, audio or image`);
    if (!valid.length) return;
    for (const f of valid) setJobs(j => ({ ...j, [f.name]: { name: f.name, stage: 'metadata', percent: 0 } }));
    try {
      const imported = await native.importFiles(valid, (f, p) => setJobs(j => ({ ...j, [f.name]: { name: f.name, stage: p.stage, percent: p.percent } })));
      store.beginBatch('Import media');
      for (const a of imported) store.addAsset(a);
      store.endBatch();
      // Phone flow: the first imported video goes straight onto the timeline so the user sees a result immediately.
      if (isMobileUA() && Object.keys(store.getDocument().clips).length === 0) { const first = imported.find(a => a.kind !== 'audio') ?? imported[0]; if (first) { addToTimeline(first); flash(`${first.name} added to the timeline — open ▶ Preview or 🎞 Timeline`); window.dispatchEvent(new CustomEvent('najhin:mobile-pane', { detail: 'preview' })); } }
      setTimeout(() => setJobs(j => { const n = { ...j }; for (const f of valid) if (!n[f.name]?.error) delete n[f.name]; return n; }), 1200);
    } catch (e: any) {
      const msg = e?.message ?? String(e);
      for (const f of valid) setJobs(j => ({ ...j, [f.name]: { ...(j[f.name] ?? { name: f.name, stage: 'error', percent: 0 }), stage: 'error', error: msg } }));
    }
  };

  const importFromDisk = async () => {
    if (native.isWeb) { importFiles(await pickFilesBrowser()); return; }
    const paths = await native.pickMediaFiles();
    for (const p of paths) { try { store.addAsset(await native.importMedia(p)); } catch (e) { flash(String(e)); } }
  };

  // Global drop target: files dropped anywhere in the editor land here
  useEffect(() => {
    const over = (e: DragEvent) => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); setDragOver(true); } };
    const leave = (e: DragEvent) => { if (!e.relatedTarget) setDragOver(false); };
    const drop = (e: DragEvent) => { if (!e.dataTransfer?.files.length) return; e.preventDefault(); setDragOver(false); importFiles(Array.from(e.dataTransfer.files)); };
    window.addEventListener('dragover', over); window.addEventListener('dragleave', leave); window.addEventListener('drop', drop);
    // Native app: the OS hands us absolute paths (Tauri drag-drop), probed by ffprobe — no File objects, no upload sandbox
    let unNative: (() => void) | undefined;
    if (!native.isWeb) native.onNativeFileDrop(async paths => { setDragOver(false); const media = paths.filter(p => !/\.najhin$/i.test(p)); if (!media.length) return; try { const assets = await Promise.all(media.map(p => native.importMedia(p))); store.beginBatch('Import media'); assets.forEach(a => store.addAsset(a)); store.endBatch(); flash(`${assets.length} file(s) imported`); } catch (e: any) { flash(e?.message ?? String(e)); } }).then(u => { unNative = u; }).catch(() => {});
    return () => { window.removeEventListener('dragover', over); window.removeEventListener('dragleave', leave); window.removeEventListener('drop', drop); unNative?.(); };
  });
  // PWA: files shared / opened with the app (Android "Share to Najhin", desktop "Open with")
  useEffect(() => {
    const lq = (window as any).launchQueue;
    if (lq?.setConsumer) lq.setConsumer(async (p: any) => { const files = await Promise.all((p.files ?? []).map((h: any) => h.getFile())); if (files.length) importFiles(files); });
  }, []);

  /* ---------- timeline helpers ---------- */
  const addToTimeline = (a: MediaAsset) => {
    const doc = store.getDocument();
    const kind = a.kind === 'audio' ? 'audio' : 'video';
    const track = doc.trackOrder.map(id => doc.tracks[id]).find(t => t.kind === kind && !t.locked);
    const trackId = track?.id ?? store.addTrack(kind);
    const id = store.addClip({ trackId, assetId: a.id, startTicks: store.getTransient().playheadTicks, durationTicks: a.durationTicks, sourceInTicks: 0, speed: 1,
      transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }, volume: 1, muted: false, fadeInTicks: 0, fadeOutTicks: 0 });
    store.select([id]);
  };
  const addTitle = () => {
    const doc = store.getDocument();
    const trackId = doc.trackOrder.map(id => doc.tracks[id]).find(t => t.kind === 'overlay')?.id ?? store.addTrack('overlay', 'Text');
    store.addClip({ trackId, startTicks: store.getTransient().playheadTicks, durationTicks: 4 * TICKS_PER_SECOND, sourceInTicks: 0, speed: 1,
      transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }, volume: 1, muted: false, fadeInTicks: TICKS_PER_SECOND / 2, fadeOutTicks: TICKS_PER_SECOND / 2,
      text: { content: 'Najhin', fontFamily: 'Inter', fontSize: 96, color: '#ffffff', background: 'rgba(0,0,0,0.45)', align: 'center' } });
  };
  const removeAsset = (a: MediaAsset) => {
    const used = Object.values(store.getDocument().clips).filter(c => c.assetId === a.id);
    if (used.length && !confirm(`"${a.name}" is used by ${used.length} clip(s). Remove it and those clips?`)) return;
    store.removeAsset(a.id);
  };
  const assetMenu = (e: React.MouseEvent, a: MediaAsset) => {
    const ph = store.getTransient().playheadTicks;
    const usedBy = Object.values(store.getDocument().clips).filter(c => c.assetId === a.id).map(c => c.id);
    const items: MenuItems = [
      { label: 'Add to timeline at playhead', icon: '＋', shortcut: 'Enter', onClick: () => addToTimeline(a) },
      { label: 'Preview from start', icon: '▶', onClick: () => { addToTimeline(a); store.seek(ph); store.setPlaying(true); } },
      'separator',
      { label: 'Split clips at playhead', icon: '✂', shortcut: 'S', disabled: !usedBy.length, onClick: () => { store.select(usedBy); store.splitSelectionAt(ph); } },
      { label: 'Cut clips', icon: '✁', shortcut: `${MOD}X`, disabled: !usedBy.length, onClick: () => store.cut(usedBy) },
      { label: 'Copy clips', icon: '⎘', shortcut: `${MOD}C`, disabled: !usedBy.length, onClick: () => store.copy(usedBy) },
      { label: 'Paste', icon: '📋', shortcut: `${MOD}V`, disabled: !store.hasClipboard, onClick: () => store.paste(ph) },
      'separator',
      { label: `Select clips using this media (${usedBy.length})`, icon: '▣', disabled: !usedBy.length, onClick: () => store.select(usedBy) },
      { label: 'Delete from timeline', icon: '🗑', shortcut: 'Del', disabled: !usedBy.length, danger: true, onClick: () => store.removeClips(usedBy) },
      { label: 'Remove from Media Bin', icon: '✕', danger: true, onClick: () => removeAsset(a) },
      'separator',
      { label: 'Properties', icon: 'ℹ', onClick: () => alert(`${a.name}\n${a.width ? `${a.width}×${a.height} · ` : ''}${a.fps ? `${(a.fps.num / a.fps.den).toFixed(2)} fps · ` : ''}${fmt(a.durationTicks)}\ncodec/type: ${a.codec ?? '—'} · audio: ${a.hasAudio ? 'yes' : 'none'}`) },
    ];
    ctx.open(e, items);
  };

  const samplesLeft = Object.keys(DEMO_MEDIA).filter(p => !assets.some(a => a.path === p));
  const jobList = Object.values(jobs);

  return (
    <div id="media-bin" className={`tab-pane ${dragOver ? 'drag-over' : ''}`}>
      {ctx.element}
      <header className="pane-title">Media Bin <span className="dim">· {assets.length}</span></header>
      <div className="bin-actions">
        <button className="btn primary" onClick={importFromDisk} title="Video, audio or image files from this device">📂 Import media…</button>
        <button className="btn" onClick={addTitle}>＋ Title</button>
        <button className="btn" onClick={() => window.dispatchEvent(new CustomEvent('najhin:open-recorder'))} title="Record your screen or camera">⏺ Record</button>
      </div>
      {/* hidden input kept for mobile browsers that need a user-gesture-bound element */}
      <input ref={fileInput} type="file" multiple accept="video/*,audio/*,image/*,.mkv,.mov,.m4a,.flac" style={{ display: 'none' }} onChange={e => { importFiles(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
      {/* Phone / tablet: direct pickers bound to a user gesture (iOS Safari & Android need the input itself to be clicked) */}
      {isMobileUA() && (
        <div className="mobile-import" id="mobile-import">
          <label className="btn"><span>🖼 Gallery</span><input type="file" multiple accept="video/*,image/*" hidden onChange={e => { importFiles(Array.from(e.target.files ?? [])); e.target.value = ''; }} /></label>
          <label className="btn"><span>📷 Camera</span><input type="file" accept="video/*" capture="environment" hidden onChange={e => { importFiles(Array.from(e.target.files ?? [])); e.target.value = ''; }} /></label>
          <label className="btn"><span>🎵 Audio</span><input type="file" multiple accept="audio/*,.m4a,.flac,.mp3,.wav" hidden onChange={e => { importFiles(Array.from(e.target.files ?? [])); e.target.value = ''; }} /></label>
          <label className="btn"><span>📁 Files</span><input type="file" multiple accept="video/*,audio/*,image/*,.mkv,.mov,.m4a,.flac" hidden onChange={e => { importFiles(Array.from(e.target.files ?? [])); e.target.value = ''; }} /></label>
        </div>
      )}

      {jobList.length > 0 && (
        <ul className="job-list">
          {jobList.map(j => (
            <li key={j.name} className={`job ${j.error ? 'err' : ''}`}>
              <div className="job-row"><span className="job-name">{j.name}</span><span className="job-stage">{j.error ? 'failed' : j.stage === 'done' ? 'ready' : j.stage}</span></div>
              {j.error ? <div className="job-err">{j.error}</div> : <div className="job-bar"><div style={{ width: `${j.percent}%` }} /></div>}
            </li>
          ))}
        </ul>
      )}

      <ul className="asset-list" onDoubleClick={e => { if (e.target === e.currentTarget) importFromDisk(); }}>
        {assets.map(a => (
          <li key={a.id} className="asset-item" draggable
            onDragStart={e => { e.dataTransfer.setData('najhin/asset', a.id); e.dataTransfer.effectAllowed = 'copy'; }}
            onDoubleClick={() => addToTimeline(a)} onContextMenu={e => assetMenu(e, a)} title="Double-click or drag onto the timeline · right-click / long-press for options">
            <div className="asset-thumb" style={a.thumbnailSpritePath ? { backgroundImage: `url(${native.mediaUrl(a.thumbnailSpritePath)})`, backgroundSize: '1000% auto' } : a.kind === 'image' ? { backgroundImage: `url(${native.mediaUrl(a.path)})` } : undefined}>
              {!a.thumbnailSpritePath && a.kind !== 'image' && <span>{ICON[a.kind]}</span>}
            </div>
            <div className="asset-meta">
              <div className="asset-name">{a.name}</div>
              <div className="asset-sub">{fmt(a.durationTicks)}{a.width ? ` · ${a.width}×${a.height}` : ''}{a.fps ? ` · ${(a.fps.num / a.fps.den).toFixed(0)}fps` : ''}{a.hasAudio ? (a.waveformPath ? ' · ∿' : ' · ∿…') : ''}</div>
            </div>
            <button className="btn-icon" onClick={() => addToTimeline(a)} title="Add at playhead">＋</button>
          </li>
        ))}
        {assets.length === 0 && jobList.length === 0 && (
          <li className="drop-hint" onClick={importFromDisk}>
            <div className="drop-icon">⬇</div>
            <b>Drop video, audio or images here</b>
            <span>or tap to browse this device — MP4, MOV, WebM, MKV*, MP3, WAV, PNG, JPG…</span>
            {samplesLeft.length > 0 && <button className="link" onClick={e => { e.stopPropagation(); samplesLeft.forEach(p => native.importMedia(p).then(a => store.addAsset(a))); }}>or load sample clips</button>}
          </li>
        )}
      </ul>
      <footer className="panel-foot dim">
        {native.isWeb ? 'Files stay on this device — nothing is uploaded. MKV/HEVC depend on the browser decoder; the desktop app decodes everything via FFmpeg.' : 'Probed with ffprobe · proxies & waveforms cached locally.'}
      </footer>
    </div>
  );
}
