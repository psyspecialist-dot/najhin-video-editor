/** Shared modal chrome: backdrop, title, close button, optional footer. Esc closes unless `locked`. */
import { useEffect, type ReactNode } from 'react';

export function Modal({ title, onClose, children, footer, width = 560, locked = false, className = '' }:
  { title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; width?: number; locked?: boolean; className?: string }) {
  useEffect(() => { const h = (e: KeyboardEvent) => { if (e.key === 'Escape' && !locked) { e.stopPropagation(); onClose(); } }; window.addEventListener('keydown', h, true); return () => window.removeEventListener('keydown', h, true); }, [onClose, locked]);
  return (
    <div className="modal-backdrop" onClick={locked ? undefined : onClose}>
      <section className={`modal ${className}`} style={{ width }} onClick={e => e.stopPropagation()} role="dialog" aria-modal="true">
        <header className="modal-head"><h3>{title}</h3><button className="btn-icon" onClick={onClose} disabled={locked} aria-label="Close">✕</button></header>
        <div className="modal-body">{children}</div>
        {footer && <footer className="modal-foot">{footer}</footer>}
      </section>
    </div>
  );
}
