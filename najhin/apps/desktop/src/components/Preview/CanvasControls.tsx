/**
 * Bar below the preview (Camtasia): [Edit][Crop][Pan] tools · zoom % · ⏮ ◀︎ ▶ ▶︎ ⏭ · ⟲ loop · ⟦ ⟧ range · timecode (editable) · ⛶ full-screen.
 * Frame step uses the project frame rate; timecode input accepts HH:MM:SS:FF, MM:SS, or seconds.
 */
import { useState } from 'react';
import { useStore, useTransient, useSettings, usePlayhead, useDoc } from '../../hooks/useTimeline';
import { formatTimecode, frameDurationTicks } from '@najhin/timeline-engine';
import { TICKS_PER_SECOND } from '@najhin/shared-types';
import { runCommand, keyFor, prettyKey } from '../../state/shortcuts';

const ZOOMS = [0, 25, 50, 75, 100, 150, 200, 300, 400];

export function CanvasControls({ onFullscreen, fullscreen }: { onFullscreen?: () => void; fullscreen?: boolean }) {
  const store = useStore();
  const tool = useTransient(t => t.tool);
  const zoom = useTransient(t => t.canvasZoom);
  const isPlaying = useTransient(t => t.isPlaying);
  const loop = useTransient(t => t.loop);
  const range = useTransient(t => t.range);
  const playhead = usePlayhead(); const settings = useSettings();
  const dur = useDoc(() => store.durationTicks());
  const fd = frameDurationTicks(settings.fps);
  const [tcEdit, setTcEdit] = useState<string | null>(null);
  const tip = (id: string, label: string) => `${label} (${prettyKey(keyFor(id))})`;

  const commitTc = () => {
    if (tcEdit === null) return; const t = parseTimecode(tcEdit, settings.fps.num / settings.fps.den); if (t !== null) store.seek(t); setTcEdit(null);
  };

  return (
    <div id="canvas-controls" className="canvas-controls">
      <div className="cc-group">
        <button className={`cc-tool ${tool === 'select' ? 'on' : ''}`} title={tip('tool.select', 'Edit: move · scale (handles) · rotate (knob)')} onClick={() => store.setTool('select')}>⬚ Edit</button>
        <button className={`cc-tool ${tool === 'crop' ? 'on' : ''}`} title={tip('tool.crop', 'Crop: drag the edges of the selected clip')} onClick={() => store.setTool('crop')}>⌗ Crop</button>
        <button className={`cc-tool ${tool === 'pan' ? 'on' : ''}`} title={tip('tool.pan', 'Pan: drag the canvas when zoomed in')} onClick={() => store.setTool('pan')}>✋ Pan</button>
      </div>
      <span className="cc-sep" />
      <label className="cc-zoom" title="Canvas zoom (Ctrl + wheel over the canvas)">
        🔍
        <select value={ZOOMS.includes(zoom) ? zoom : 0} onChange={e => store.setCanvasZoom(+e.target.value)}>
          {ZOOMS.map(z => <option key={z} value={z}>{z === 0 ? 'Shrink to fit' : `${z}%`}</option>)}
          {!ZOOMS.includes(zoom) && <option value={0}>{zoom}%</option>}
        </select>
      </label>
      <button className="cc-dims" title="Project settings (canvas size / fps)" onClick={() => runCommand('file.projectSettings')}>{settings.width}×{settings.height}</button>
      <div className="spacer" />
      <div className="cc-transport">
        <button className="cc-btn" title={tip('play.home', 'Go to start')} onClick={() => store.seek(range && loop ? range.start : 0)}>⏮</button>
        <button className="cc-btn" title={tip('play.prevEdge', 'Previous clip edge')} onClick={() => runCommand('play.prevEdge')}>⇤</button>
        <button className="cc-btn" title={tip('play.prevFrame', 'Previous frame')} onClick={() => store.seek(playhead - fd)}>◀︎</button>
        <button className="cc-btn play" title={tip('play.toggle', 'Play / Pause')} onClick={() => store.setPlaying(!isPlaying)}>{isPlaying ? '❚❚' : '▶'}</button>
        <button className="cc-btn" title={tip('play.nextFrame', 'Next frame')} onClick={() => store.seek(playhead + fd)}>▶︎</button>
        <button className="cc-btn" title={tip('play.nextEdge', 'Next clip edge')} onClick={() => runCommand('play.nextEdge')}>⇥</button>
        <button className="cc-btn" title={tip('play.end', 'Go to end')} onClick={() => store.seek(range && loop ? range.end : dur)}>⏭</button>
        <span className="cc-sep" />
        <button className={`cc-btn toggle ${loop ? 'on' : ''}`} title={tip('play.loop', 'Loop playback (uses the range when set)')} onClick={() => runCommand('play.loop')}>⟲</button>
        <button className={`cc-btn range-in ${range ? 'on' : ''}`} title={tip('tl.rangeIn', 'Set range start at playhead')} onClick={() => runCommand('tl.rangeIn')}>⟦</button>
        <button className={`cc-btn range-out ${range ? 'on' : ''}`} title={tip('tl.rangeOut', 'Set range end at playhead')} onClick={() => runCommand('tl.rangeOut')}>⟧</button>
      </div>
      <div className="spacer" />
      <span className="cc-tc" title="Click to type a timecode (HH:MM:SS:FF, MM:SS or seconds)">
        {tcEdit === null
          ? <button className="tc-btn" onClick={() => setTcEdit(formatTimecode(playhead, settings.fps))}>{formatTimecode(playhead, settings.fps)}</button>
          : <input className="tc-input" autoFocus value={tcEdit} onChange={e => setTcEdit(e.target.value)} onBlur={commitTc} onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter') commitTc(); if (e.key === 'Escape') setTcEdit(null); }} />}
        <span className="dim"> / {formatTimecode(dur, settings.fps)}</span>
        <span className="dim fr"> · f{Math.round(playhead / fd)}</span>
      </span>
      <button className={`cc-btn ${fullscreen ? 'on' : ''}`} title={tip('view.fullscreenPreview', 'Full-screen preview')} onClick={onFullscreen}>⛶</button>
    </div>
  );
}

/** Accepts "HH:MM:SS:FF", "MM:SS:FF", "MM:SS", "SS.ss" or "123f" (frames). Returns ticks or null. */
export function parseTimecode(s: string, fps: number): number | null {
  s = s.trim(); if (!s) return null;
  const fm = s.match(/^(\d+)\s*f$/i); if (fm) return Math.round((+fm[1] / fps) * TICKS_PER_SECOND);
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(parseFloat(s) * TICKS_PER_SECOND);
  const parts = s.split(/[:;.]/).map(Number); if (parts.some(isNaN)) return null;
  let h = 0, m = 0, sec = 0, f = 0;
  if (parts.length === 4) [h, m, sec, f] = parts; else if (parts.length === 3) [m, sec, f] = parts; else if (parts.length === 2) [m, sec] = parts; else return null;
  return Math.round(((h * 3600 + m * 60 + sec) + f / fps) * TICKS_PER_SECOND);
}
