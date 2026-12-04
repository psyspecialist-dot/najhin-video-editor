/**
 * Custom right-click context menu.
 *
 * - `useContextMenu()` returns `{ open(e, items), close, element }`.
 * - Rendered through a portal at the pointer position, clamped to the viewport.
 * - Closes on outside click, Escape, scroll, blur, or item click.
 * - Keyboard: ↑/↓ navigate, Enter activates.
 * Styled to match the native Camtasia dark menus (shortcut hints on the right).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export interface MenuItem {
  label: string;
  icon?: string;
  shortcut?: string;
  disabled?: boolean;
  danger?: boolean;
  separatorAfter?: boolean;
  onClick: () => void;
}
export type MenuItems = (MenuItem | 'separator')[];

interface State { x: number; y: number; items: MenuItems }

export function useContextMenu() {
  const [state, setState] = useState<State | null>(null);
  const open = useCallback((e: { clientX: number; clientY: number; preventDefault(): void; stopPropagation(): void }, items: MenuItems) => {
    e.preventDefault(); e.stopPropagation();
    setState({ x: e.clientX, y: e.clientY, items });
  }, []);
  const close = useCallback(() => setState(null), []);
  const element = state ? <ContextMenu {...state} onClose={close} /> : null;
  return { open, close, element, isOpen: !!state };
}

function ContextMenu({ x, y, items, onClose }: State & { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  const [focus, setFocus] = useState(-1);
  const actionable = items.map((it, i) => (it !== 'separator' && !it.disabled ? i : -1)).filter(i => i >= 0);

  // clamp inside viewport after first layout
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ x: Math.min(x, window.innerWidth - r.width - 6), y: Math.min(y, window.innerHeight - r.height - 6) });
  }, [x, y]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setFocus(f => { const idx = actionable.indexOf(f); const n = e.key === 'ArrowDown' ? (idx + 1) % actionable.length : (idx - 1 + actionable.length) % actionable.length; return actionable[n] ?? -1; });
      }
      if (e.key === 'Enter' && focus >= 0) { const it = items[focus]; if (it !== 'separator') { it.onClick(); onClose(); } }
    };
    const onScroll = () => onClose();
    window.addEventListener('pointerdown', onDown, true); window.addEventListener('keydown', onKey); window.addEventListener('wheel', onScroll, { passive: true }); window.addEventListener('blur', onClose); window.addEventListener('resize', onClose);
    return () => { window.removeEventListener('pointerdown', onDown, true); window.removeEventListener('keydown', onKey); window.removeEventListener('wheel', onScroll); window.removeEventListener('blur', onClose); window.removeEventListener('resize', onClose); };
  }, [onClose, items, focus, actionable]);

  return createPortal(
    <div ref={ref} className="ctx-menu" role="menu" style={{ left: pos.x, top: pos.y }} onContextMenu={e => e.preventDefault()}>
      {items.map((it, i) => it === 'separator' ? <div key={i} className="ctx-sep" /> : (
        <div key={i}>
          <button role="menuitem" className={`ctx-item ${it.disabled ? 'disabled' : ''} ${it.danger ? 'danger' : ''} ${focus === i ? 'focus' : ''}`}
            disabled={it.disabled} onMouseEnter={() => setFocus(i)}
            onClick={() => { if (!it.disabled) { it.onClick(); onClose(); } }}>
            <span className="ctx-ico">{it.icon ?? ''}</span>
            <span className="ctx-label">{it.label}</span>
            {it.shortcut && <span className="ctx-shortcut">{it.shortcut}</span>}
          </button>
          {it.separatorAfter && <div className="ctx-sep" />}
        </div>
      ))}
    </div>,
    document.body,
  );
}

/** Platform-aware modifier label for shortcut hints. */
export const MOD = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';
