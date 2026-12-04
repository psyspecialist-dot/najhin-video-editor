/**
 * Track control column (left of the lanes) — Camtasia style:
 * name (double-click to rename) · 🔒 lock · 🔈 mute · 👁 hide · S solo · ⋮ menu · drag grip to reorder · bottom edge to resize.
 * Right-click → full track menu (insert above/below, duplicate, rename, select all clips, mute/solo/lock/hide, delete).
 * Rendered in the same vertical order as TimelineCanvas (top-most track first).
 */
import { useMemo, useRef, useState } from 'react';
import { useStore, useTracks, useTransient } from '../../hooks/useTimeline';
import { RULER_H } from './TimelineCanvas';
import type { Track, TrackKind } from '@najhin/shared-types';
import { useContextMenu, type MenuItems } from '../ContextMenu';
import { getPrefs } from '../../state/prefs';

const KIND_ICON: Record<Track['kind'], string> = { video: '🎞', audio: '🎵', overlay: '✎', recording: '⏺' };
const KIND_LABEL: Record<TrackKind, string> = { video: 'Video', audio: 'Audio', overlay: 'Annotation / text', recording: 'Screen recording' };

export function TrackHeaders() {
  const store = useStore();
  const bottomUp = useTracks();
  const tracks = useMemo(() => [...bottomUp].reverse(), [bottomUp]);
  const active = useTransient(t => t.activeTrackId);
  const [editing, setEditing] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState<{ id: string; where: 'above' | 'below' } | null>(null);
  const resize = useRef<{ id: string; startY: number; startH: number } | null>(null);
  const ctx = useContextMenu();

  const onResizeDown = (e: React.PointerEvent, t: Track) => { resize.current = { id: t.id, startY: e.clientY, startH: t.height }; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); store.beginBatch('Resize track'); };
  const onResizeMove = (e: React.PointerEvent) => { const r = resize.current; if (!r) return; store.setTrackHeight(r.id, Math.max(36, Math.min(240, r.startH + (e.clientY - r.startY)))); };
  const onResizeUp = () => { if (resize.current) store.endBatch(); resize.current = null; };

  const removeTrack = (t: Track) => { const n = store.clipIdsOnTrack(t.id).length; if (!getPrefs().confirmDeleteTrack || !n || confirm(`Remove track "${t.name}" and its ${n} clip(s)?`)) store.removeTrack(t.id); };
  const menuFor = (t: Track): MenuItems => {
    const clips = store.clipIdsOnTrack(t.id);
    const order = store.getDocument().trackOrder; const idx = order.indexOf(t.id);
    return [
      { label: 'Rename…', icon: '✏', onClick: () => setEditing(t.id) },
      { label: `Select all clips on track (${clips.length})`, icon: '▣', disabled: !clips.length, onClick: () => store.select(clips) },
      'separator',
      { label: 'Insert video track above', icon: '🎞', onClick: () => store.insertTrack('video', t.id, 'above') },
      { label: 'Insert audio track below', icon: '🎵', onClick: () => store.insertTrack('audio', t.id, 'below') },
      { label: 'Insert annotation track above', icon: '✎', onClick: () => store.insertTrack('overlay', t.id, 'above') },
      { label: 'Duplicate track', icon: '⧉', onClick: () => store.duplicateTrack(t.id) },
      'separator',
      { label: 'Move up', icon: '↑', disabled: idx >= order.length - 1, onClick: () => store.reorderTrack(t.id, idx + 1) },
      { label: 'Move down', icon: '↓', disabled: idx <= 0, onClick: () => store.reorderTrack(t.id, idx - 1) },
      { label: 'Move to top', icon: '⤒', disabled: idx >= order.length - 1, onClick: () => store.reorderTrack(t.id, order.length - 1) },
      { label: 'Move to bottom', icon: '⤓', disabled: idx <= 0, onClick: () => store.reorderTrack(t.id, 0) },
      'separator',
      { label: t.locked ? 'Unlock track' : 'Lock track', icon: t.locked ? '🔓' : '🔒', onClick: () => store.setTrackFlag(t.id, 'locked', !t.locked) },
      ...(t.kind !== 'overlay' ? [{ label: t.muted ? 'Unmute track' : 'Mute track', icon: t.muted ? '🔈' : '🔇', onClick: () => store.setTrackFlag(t.id, 'muted', !t.muted) }] : []),
      ...(t.kind !== 'audio' ? [{ label: t.hidden ? 'Show track' : 'Hide track (disable)', icon: t.hidden ? '👁' : '🙈', onClick: () => store.setTrackFlag(t.id, 'hidden', !t.hidden) }] : []),
      { label: t.solo ? 'Un-solo' : 'Solo track', icon: 'S', onClick: () => store.setTrackFlag(t.id, 'solo', !t.solo) },
      { label: 'Track height', icon: '↕', onClick: () => store.setTrackHeight(t.id, t.height >= 120 ? 48 : t.height >= 80 ? 120 : 80) },
      'separator',
      { label: 'Remove all clips', icon: '🧹', disabled: !clips.length, danger: true, onClick: () => { if (confirm(`Remove ${clips.length} clip(s) from "${t.name}"?`)) store.removeClips(clips); } },
      { label: 'Delete track', icon: '🗑', danger: true, onClick: () => removeTrack(t) },
    ];
  };
  const addMenu = (e: React.MouseEvent) => ctx.open(e, [
    { label: 'Add video track', icon: '🎞', onClick: () => store.addTrack('video') },
    { label: 'Add audio track', icon: '🎵', onClick: () => store.addTrack('audio') },
    { label: 'Add annotation / text track', icon: '✎', onClick: () => store.addTrack('overlay') },
    { label: 'Add screen-recording track', icon: '⏺', onClick: () => store.addTrack('recording', 'Screen Recording') },
    'separator',
    { label: 'Expand all tracks', icon: '⤢', onClick: () => tracks.forEach(t => store.setTrackHeight(t.id, 120)) },
    { label: 'Collapse all tracks', icon: '⤡', onClick: () => tracks.forEach(t => store.setTrackHeight(t.id, 44)) },
  ]);

  /* drag-to-reorder (HTML5 DnD on the grip) */
  const onDragStart = (e: React.DragEvent, t: Track) => { e.dataTransfer.setData('najhin/track', t.id); e.dataTransfer.effectAllowed = 'move'; };
  const onDragOver = (e: React.DragEvent, t: Track) => { if (!e.dataTransfer.types.includes('najhin/track')) return; e.preventDefault(); const r = e.currentTarget.getBoundingClientRect(); setDragOver({ id: t.id, where: e.clientY < r.top + r.height / 2 ? 'above' : 'below' }); };
  const onDrop = (e: React.DragEvent, t: Track) => {
    const id = e.dataTransfer.getData('najhin/track'); setDragOver(null); if (!id || id === t.id) return;
    const order = store.getDocument().trackOrder; const target = order.indexOf(t.id); const from = order.indexOf(id);
    // visual "above" = higher index (trackOrder is bottom→top)
    let to = dragOver?.where === 'above' ? target + 1 : target; if (from < to) to -= 1;
    store.reorderTrack(id, Math.max(0, Math.min(order.length - 1, to)));
  };

  return (
    <div id="track-headers" className="track-headers">
      {ctx.element}
      <div className="track-headers-ruler" style={{ height: RULER_H }}>
        <button className="th-add" title="Add track" onClick={addMenu} onContextMenu={addMenu}>＋</button>
        <span className="th-count dim">{tracks.length} tracks</span>
      </div>
      {tracks.map(t => (
        <div key={t.id} className={`track-header ${t.locked ? 'locked' : ''} ${t.hidden ? 'hidden' : ''} ${active === t.id ? 'active' : ''} ${dragOver?.id === t.id ? `drop-${dragOver.where}` : ''}`} style={{ height: t.height }}
          onClick={() => store.setActiveTrack(t.id)} onContextMenu={e => { store.setActiveTrack(t.id); ctx.open(e, menuFor(t)); }}
          onDragOver={e => onDragOver(e, t)} onDragLeave={() => setDragOver(null)} onDrop={e => onDrop(e, t)}>
          <span className="th-grip" title="Drag to reorder" draggable onDragStart={e => onDragStart(e, t)}>⋮⋮</span>
          <span className={`th-kind ${t.kind}`} title={KIND_LABEL[t.kind]}>{KIND_ICON[t.kind]}</span>
          {editing === t.id ? (
            <input autoFocus className="th-name-input" defaultValue={t.name}
              onBlur={e => { store.renameTrack(t.id, e.target.value.trim() || t.name); setEditing(null); }}
              onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setEditing(null); }} />
          ) : (
            <span className="th-name" onDoubleClick={() => setEditing(t.id)} title="Double-click to rename">{t.name}</span>
          )}
          <div className="th-buttons">
            <button className={`th-btn ${t.locked ? 'on' : ''}`} title={t.locked ? 'Unlock track' : 'Lock track'} onClick={e => { e.stopPropagation(); store.setTrackFlag(t.id, 'locked', !t.locked); }}>{t.locked ? '🔒' : '🔓'}</button>
            {t.kind !== 'overlay' && <button className={`th-btn ${t.muted ? 'on' : ''}`} title={t.muted ? 'Unmute' : 'Mute track'} onClick={e => { e.stopPropagation(); store.setTrackFlag(t.id, 'muted', !t.muted); }}>{t.muted ? '🔇' : '🔈'}</button>}
            {t.kind !== 'audio' && <button className={`th-btn ${t.hidden ? 'on' : ''}`} title={t.hidden ? 'Show (enable) track' : 'Hide (disable) track'} onClick={e => { e.stopPropagation(); store.setTrackFlag(t.id, 'hidden', !t.hidden); }}>{t.hidden ? '🙈' : '👁'}</button>}
            <button className={`th-btn ${t.solo ? 'on' : ''}`} title="Solo" onClick={e => { e.stopPropagation(); store.setTrackFlag(t.id, 'solo', !t.solo); }}>S</button>
            <button className="th-btn" title="Track menu" onClick={e => { e.stopPropagation(); ctx.open(e, menuFor(t)); }}>⋮</button>
          </div>
          <div className="th-resize" title="Drag to resize track" onPointerDown={e => onResizeDown(e, t)} onPointerMove={onResizeMove} onPointerUp={onResizeUp} />
        </div>
      ))}
    </div>
  );
}
