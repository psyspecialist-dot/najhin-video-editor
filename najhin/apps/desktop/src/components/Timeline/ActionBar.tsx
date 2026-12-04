/**
 * Timeline Action Bar (Camtasia layout): sits directly above the timeline.
 * [zoom −  ──●──  + Fit] | ↶ ↷ | ✂ Split · Cut · Copy · Paste · Delete | 🔖 Marker | ⟦ ⟧ Range · ⟲ Loop | ⇆ Ripple(magnetic) | 🧲 Snap | ⋯ overflow
 * All buttons dispatch command ids so tooltips show the current (rebindable) shortcut.
 */
import { useStore, useTransient, useSelection, useDoc } from '../../hooks/useTimeline';
import { runCommand, keyFor, prettyKey } from '../../state/shortcuts';
import { useContextMenu } from '../ContextMenu';
import { formatTimecode } from '@najhin/timeline-engine';

export function ActionBar() {
  const store = useStore();
  const zoom = useTransient(t => t.zoom);
  const ripple = useTransient(t => t.rippleEnabled);
  const snap = useTransient(t => t.snapEnabled);
  const loop = useTransient(t => t.loop);
  const range = useTransient(t => t.range);
  const sel = useSelection();
  const settings = useDoc(p => p.settings);
  useTransient(t => t.revision); // re-render undo/redo availability
  const has = sel.size > 0;
  const zoomSlider = Math.round(Math.log(zoom / 5) / Math.log(2000 / 5) * 100); // log scale 5..2000 → 0..100
  const setZoomSlider = (v: number) => store.setZoom(5 * Math.pow(2000 / 5, Math.max(0, Math.min(100, v)) / 100));
  const more = useContextMenu();
  const tip = (id: string, label: string) => `${label} (${prettyKey(keyFor(id))})`;
  const Btn = ({ id, icon, label, disabled, cls = '', on }: { id: string; icon: string; label?: string; disabled?: boolean; cls?: string; on?: boolean }) => (
    <button className={`ab-btn ${cls} ${on ? 'on' : ''}`} title={tip(id, label ?? id)} disabled={disabled} onClick={() => runCommand(id)}>{icon} {label && <span>{label}</span>}</button>
  );

  return (
    <div id="timeline-actionbar" className="actionbar">
      {more.element}
      <div className="ab-group zoom-group" title="Timeline zoom (Ctrl + wheel · pinch)">
        <button className="ab-btn" onClick={() => setZoomSlider(zoomSlider - 8)} title={tip('tl.zoomOut', 'Zoom out')}>🔍−</button>
        <input type="range" min={0} max={100} value={zoomSlider} onChange={e => setZoomSlider(+e.target.value)} aria-label="Timeline zoom" />
        <button className="ab-btn" onClick={() => setZoomSlider(zoomSlider + 8)} title={tip('tl.zoomIn', 'Zoom in')}>🔍+</button>
        <button className="ab-btn small" title={tip('tl.zoomFit', 'Zoom to fit')} onClick={() => runCommand('tl.zoomFit')}>Fit</button>
      </div>
      <span className="ab-sep" />
      <div className="ab-group">
        <button className="ab-btn" title={`Undo${store.undoLabel ? ' ' + store.undoLabel : ''} (${prettyKey(keyFor('edit.undo'))})`} disabled={!store.canUndo} onClick={() => store.undo()}>↶</button>
        <button className="ab-btn" title={`Redo${store.redoLabel ? ' ' + store.redoLabel : ''} (${prettyKey(keyFor('edit.redo'))})`} disabled={!store.canRedo} onClick={() => store.redo()}>↷</button>
      </div>
      <span className="ab-sep" />
      <div className="ab-group">
        <Btn id="tl.split" icon="✂" label="Split" />
        <Btn id="edit.cut" icon="✁" label="Cut" disabled={!has} />
        <Btn id="edit.copy" icon="⎘" label="Copy" disabled={!has} />
        <Btn id="edit.paste" icon="📋" label="Paste" disabled={!store.hasClipboard} />
        <Btn id="edit.delete" icon="🗑" label="Delete" disabled={!has && !range} />
      </div>
      <span className="ab-sep" />
      <div className="ab-group">
        <Btn id="mk.add" icon="🔖" label="Marker" />
        <Btn id="tl.rangeIn" icon="⟦" cls="range-in" />
        <Btn id="tl.rangeOut" icon="⟧" cls="range-out" />
        {range && <span className="ab-range" title="Range (click to clear)" onClick={() => store.clearRange()}>{formatTimecode(range.start, settings.fps)} → {formatTimecode(range.end, settings.fps)} ✕</span>}
        <Btn id="play.loop" icon="⟲" cls="toggle" on={loop} />
      </div>
      <span className="ab-sep" />
      <div className="ab-group">
        <Btn id="tl.ripple" icon="⇆" label="Ripple" cls="toggle" on={ripple} />
        <Btn id="tl.snap" icon="🧲" label="Snap" cls="toggle" on={snap} />
      </div>
      <div className="spacer" />
      <span className="ab-hint">{has ? `${sel.size} selected` : range ? 'Range set · Shift+Del deletes · ⟲ loops · Export → "Range only"' : 'Drag on empty lane to marquee · Alt+drag edge = speed · Shift+drag ruler = range · dbl-click ruler = marker'}</span>
      <button className="ab-btn" title="More timeline actions" onClick={e => more.open(e, [
        { label: 'Select all', icon: '▣', shortcut: prettyKey(keyFor('edit.selectAll')), onClick: () => runCommand('edit.selectAll') },
        { label: 'Deselect', icon: '▢', shortcut: prettyKey(keyFor('edit.deselect')), onClick: () => runCommand('edit.deselect') },
        { label: 'Split all tracks at playhead', icon: '✂', shortcut: prettyKey(keyFor('tl.splitAll')), onClick: () => runCommand('tl.splitAll') },
        { label: 'Ripple delete selection', icon: '⇆', shortcut: prettyKey(keyFor('edit.rippleDelete')), disabled: !has, onClick: () => runCommand('edit.rippleDelete') },
        'separator',
        { label: 'Select clips in range', icon: '▣', disabled: !range, onClick: () => runCommand('tl.rangeSelect') },
        { label: 'Delete range', icon: '🗑', disabled: !range, danger: true, onClick: () => runCommand('tl.rangeDelete') },
        { label: 'Clear range', icon: '✕', disabled: !range, onClick: () => runCommand('tl.rangeClear') },
        'separator',
        { label: 'Previous marker', icon: '⏮', shortcut: prettyKey(keyFor('mk.prev')), onClick: () => runCommand('mk.prev') },
        { label: 'Next marker', icon: '⏭', shortcut: prettyKey(keyFor('mk.next')), onClick: () => runCommand('mk.next') },
        { label: 'Remove marker at playhead', icon: '🗑', onClick: () => runCommand('mk.remove') },
        'separator',
        { label: 'Add video track', icon: '🎞', onClick: () => store.addTrack('video') },
        { label: 'Add audio track', icon: '🎵', onClick: () => store.addTrack('audio') },
        { label: 'Add annotation track', icon: '✎', onClick: () => store.addTrack('overlay') },
        'separator',
        { label: 'Keyboard shortcuts…', icon: '⌨', onClick: () => runCommand('view.shortcuts') },
      ])}>⋯</button>
    </div>
  );
}
