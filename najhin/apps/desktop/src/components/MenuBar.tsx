/**
 * Top bar (Camtasia layout): [File ▾][Edit ▾][View ▾][Help ▾] · ⏺ Record · 📂 Import · 🚀 Export
 *                             … project name (• dirty) · canvas/fps badge (click → Project settings) · Save
 * Every entry dispatches a command id (state/shortcuts.ts) so menus, toolbars and keyboard stay in sync.
 */
import { useEffect, useRef, useState } from 'react';
import { useStore, useSettings, useTransient, useSelection } from '../hooks/useTimeline';
import { runCommand, keyFor, prettyKey, commandById } from '../state/shortcuts';
import { usePrefs } from '../state/prefs';
import type { MenuItems } from './ContextMenu';

interface MenuSpec { label: string; items: () => MenuItems }

export function MenuBar() {
  const store = useStore(); const settings = useSettings(); const sel = useSelection();
  const dirty = useTransient(t => t.revision !== t.savedRevision);
  const ripple = useTransient(t => t.rippleEnabled); const snap = useTransient(t => t.snapEnabled); const loop = useTransient(t => t.loop); const range = useTransient(t => t.range);
  const prefs = usePrefs();
  const [open, setOpen] = useState<string | null>(null);
  const barRef = useRef<HTMLElement>(null);
  useEffect(() => { if (!open) return; const h = (e: PointerEvent) => { if (!barRef.current?.contains(e.target as Node)) setOpen(null); }; const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(null); }; window.addEventListener('pointerdown', h, true); window.addEventListener('keydown', k); return () => { window.removeEventListener('pointerdown', h, true); window.removeEventListener('keydown', k); }; }, [open]);

  const cmd = (id: string, extra: Partial<MenuItems[number] & object> = {}) => { const c = commandById[id]; return { label: c?.label ?? id, icon: c?.icon, shortcut: prettyKey(keyFor(id)), onClick: () => runCommand(id), ...extra } as Exclude<MenuItems[number], 'separator'>; };
  const has = sel.size > 0;
  const MENUS: MenuSpec[] = [
    { label: 'File', items: () => [
      cmd('file.new'), cmd('file.open'),
      { label: 'Open recent', icon: '🕘', disabled: !prefs.recentProjects.length, onClick: () => runCommand('file.openRecent') },
      'separator', cmd('file.save'), cmd('file.saveAs'), 'separator',
      cmd('file.import'), cmd('file.record'), 'separator',
      cmd('file.export'), cmd('file.exportFrame'), { label: 'Export captions (.srt)…', icon: '💬', onClick: () => runCommand('file.exportSrt') }, 'separator',
      cmd('file.projectSettings'), cmd('file.preferences'),
    ] },
    { label: 'Edit', items: () => [
      cmd('edit.undo', { label: `Undo${store.undoLabel ? ' ' + store.undoLabel : ''}`, disabled: !store.canUndo }), cmd('edit.redo', { label: `Redo${store.redoLabel ? ' ' + store.redoLabel : ''}`, disabled: !store.canRedo }), 'separator',
      cmd('edit.cut', { disabled: !has }), cmd('edit.copy', { disabled: !has }), cmd('edit.paste', { disabled: !store.hasClipboard }), cmd('edit.duplicate', { disabled: !has }), cmd('edit.delete', { disabled: !has }), cmd('edit.rippleDelete', { disabled: !has }), 'separator',
      cmd('tl.split'), cmd('tl.splitAll'), cmd('tl.trimIn', { disabled: !has }), cmd('tl.trimOut', { disabled: !has }), 'separator',
      cmd('edit.selectAll'), cmd('edit.deselect'), 'separator',
      cmd('tl.rangeIn'), cmd('tl.rangeOut'), cmd('tl.rangeSelect', { disabled: !range }), cmd('tl.rangeDelete', { disabled: !range }), cmd('tl.rangeClear', { disabled: !range }), 'separator',
      cmd('tl.ripple', { label: `${ripple ? '✓ ' : ''}Ripple edit` }), cmd('tl.snap', { label: `${snap ? '✓ ' : ''}Snapping` }),
    ] },
    { label: 'View', items: () => [
      cmd('tl.zoomIn'), cmd('tl.zoomOut'), cmd('tl.zoomFit'), 'separator',
      cmd('view.canvasFit'), cmd('view.canvas100'), cmd('view.fullscreenPreview'), 'separator',
      cmd('play.loop', { label: `${loop ? '✓ ' : ''}Loop playback` }), 'separator',
      cmd('mk.add'), cmd('mk.prev'), cmd('mk.next'), 'separator',
      cmd('view.toggleLeft'), cmd('view.toggleRight'), cmd('view.shortcuts'),
    ] },
    { label: 'Help', items: () => [
      { label: 'Keyboard shortcuts', icon: '⌨', shortcut: prettyKey(keyFor('view.shortcuts')), onClick: () => runCommand('view.shortcuts') },
      { label: 'Quick tour', icon: '🧭', onClick: () => runCommand('help.tour') },
      { label: 'Load sample project', icon: '🎬', onClick: () => runCommand('help.sample') },
      'separator',
      { label: 'About Najhin', icon: 'ℹ', onClick: () => runCommand('help.about') },
    ] },
  ];

  return (
    <header id="menu-bar" ref={barRef}>
      <div className="brand" title="Najhin"><span className="logo">N</span></div>
      <nav className="app-menus" aria-label="Main menu">
        {MENUS.map(m => (
          <div key={m.label} className={`app-menu ${open === m.label ? 'open' : ''}`}>
            <button className="menu-top" onClick={() => setOpen(o => (o === m.label ? null : m.label))} onMouseEnter={() => { if (open && open !== m.label) setOpen(m.label); }} aria-haspopup="menu" aria-expanded={open === m.label}>{m.label}</button>
            {open === m.label && (
              <div className="ctx-menu dropdown" role="menu" onClick={() => setOpen(null)}>
                {m.items().map((it, i) => it === 'separator' ? <div key={i} className="ctx-sep" /> : (
                  <button key={i} role="menuitem" className={`ctx-item ${it.disabled ? 'disabled' : ''} ${it.danger ? 'danger' : ''}`} disabled={it.disabled} onClick={e => { e.stopPropagation(); setOpen(null); it.onClick(); }}>
                    <span className="ctx-ico">{it.icon ?? ''}</span><span className="ctx-label">{it.label}</span>{it.shortcut && <span className="ctx-shortcut">{it.shortcut}</span>}
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
      </nav>
      <span className="mb-sep" />
      <button id="mb-record" className="menu-btn rec" onClick={() => runCommand('file.record')} title={`Record the screen (${prettyKey(keyFor('file.record'))})`}><span className="rec-dot" /> Record</button>
      <button id="mb-import" className="menu-btn" onClick={() => runCommand('file.import')} title={`Import media (${prettyKey(keyFor('file.import'))})`}>📂 Import</button>
      <button id="mb-export" className="menu-btn produce" onClick={() => runCommand('file.export')} title={`Export / Produce and share (${prettyKey(keyFor('file.export'))})`}>🚀 Export & Share</button>
      <div className="spacer" />
      <button className="proj-chip" onClick={() => runCommand('file.projectSettings')} title="Project settings">
        <strong>{settings.name}</strong>{dirty && <i className="dirty" title="Unsaved changes">•</i>}
        <span className="dim">{settings.width}×{settings.height} · {settings.aspect ?? ''} · {(settings.fps.num / settings.fps.den).toFixed(settings.fps.den === 1001 ? 2 : 0)} fps</span>
      </button>
      <button className="menu-btn" onClick={() => runCommand('file.save')} title={`Save (${prettyKey(keyFor('file.save'))})`}>💾{dirty ? ' Save' : ''}</button>
      <button className="menu-btn icon" onClick={() => runCommand('file.preferences')} title="Preferences">⚙</button>
    </header>
  );
}
