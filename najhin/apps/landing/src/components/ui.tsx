/** Glassmorphic primitives shared across sections (Tailwind utility classes). */
import { useEffect, useRef, useState, type ReactNode } from 'react';

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

/** Frosted glass card with a soft glowing border on hover. */
export function Glass({ children, className, glow = true, as: Tag = 'div', ...rest }: { children: ReactNode; className?: string; glow?: boolean; as?: any } & Record<string, any>) {
  return (
    <Tag className={cx('relative min-w-0 max-w-full rounded-2xl border border-white/10 bg-white/[0.04] backdrop-blur-xl shadow-[0_8px_40px_-12px_rgba(0,0,0,.6)]', glow && 'glow-border', className)} {...rest}>
      {children}
    </Tag>
  );
}

/** Reveal-on-scroll wrapper (IntersectionObserver, respects reduced motion). */
export function Reveal({ children, className, delay = 0 }: { children: ReactNode; className?: string; delay?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [on, setOn] = useState(false);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { setOn(true); return; }
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setOn(true); io.disconnect(); } }, { threshold: 0.15 });
    io.observe(el); return () => io.disconnect();
  }, []);
  return <div ref={ref} style={{ transitionDelay: `${delay}ms` }} className={cx('min-w-0 max-w-full transition-all duration-700 ease-out will-change-transform', on ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-6', className)}>{children}</div>;
}

export function SectionTitle({ eyebrow, title, sub, align = 'center' }: { eyebrow?: string; title: ReactNode; sub?: ReactNode; align?: 'center' | 'left' }) {
  return (
    <div className={cx('max-w-3xl', align === 'center' ? 'mx-auto text-center' : '')}>
      {eyebrow && <span className="inline-flex items-center gap-2 rounded-full border border-indigo-400/30 bg-indigo-500/10 px-3 py-1 text-xs font-semibold uppercase tracking-wider text-indigo-300">{eyebrow}</span>}
      <h2 className="mt-4 text-3xl font-extrabold tracking-tight text-white sm:text-4xl lg:text-5xl">{title}</h2>
      {sub && <p className="mt-4 text-base text-zinc-400 sm:text-lg">{sub}</p>}
    </div>
  );
}

/** Primary / secondary CTA buttons. */
export function Button({ children, variant = 'primary', className, href, onClick, icon, size = 'md', ...rest }: { children: ReactNode; variant?: 'primary' | 'secondary' | 'ghost'; className?: string; href?: string; onClick?: (e: React.MouseEvent<HTMLElement>) => void; icon?: ReactNode; size?: 'md' | 'lg' } & Record<string, any>) {
  const base = cx('inline-flex items-center justify-center gap-2 rounded-xl font-semibold transition-all duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/70 active:scale-[.98]',
    size === 'lg' ? 'px-6 py-3.5 text-base' : 'px-4 py-2.5 text-sm');
  const styles = {
    primary: 'text-white bg-gradient-to-r from-indigo-500 via-violet-500 to-fuchsia-500 shadow-[0_10px_30px_-10px_rgba(139,92,246,.8)] hover:shadow-[0_14px_40px_-10px_rgba(139,92,246,1)] hover:brightness-110',
    secondary: 'text-white border border-white/15 bg-white/[0.06] backdrop-blur hover:bg-white/[0.12] hover:border-white/25',
    ghost: 'text-zinc-300 hover:text-white hover:bg-white/[0.06]',
  }[variant];
  const cls = cx(base, styles, className);
  if (href) return <a href={href} className={cls} onClick={onClick} {...rest}>{icon}{children}</a>;
  return <button className={cls} onClick={onClick} {...rest}>{icon}{children}</button>;
}

/* ---- Icons (inline SVG, no deps) ---- */
export const WindowsIcon = ({ className = 'h-5 w-5' }: { className?: string }) => (
  <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden><path d="M3 5.5 10.5 4.5v7H3zM11.5 4.3 21 3v8.5h-9.5zM3 12.5h7.5v7L3 18.5zM11.5 12.5H21V21l-9.5-1.3z" /></svg>
);
export const AppleIcon = ({ className = 'h-5 w-5' }: { className?: string }) => (
  <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden><path d="M16.4 12.6c0-2.3 1.9-3.4 2-3.5-1.1-1.6-2.8-1.8-3.4-1.8-1.4-.1-2.8.9-3.5.9-.7 0-1.9-.8-3.1-.8-1.6 0-3 .9-3.8 2.4-1.7 2.9-.4 7.1 1.2 9.4.8 1.1 1.7 2.4 3 2.3 1.2 0 1.6-.8 3.1-.8 1.4 0 1.8.8 3.1.8 1.3 0 2.1-1.2 2.9-2.3.9-1.3 1.3-2.6 1.3-2.7-.1 0-2.8-1-2.8-3.9zM14.1 5.7c.6-.8 1.1-1.9 1-3-.9 0-2.1.6-2.8 1.4-.6.7-1.2 1.8-1 2.9 1 .1 2.1-.5 2.8-1.3z" /></svg>
);
export const AndroidIcon = ({ className = 'h-5 w-5' }: { className?: string }) => (
  <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden><path d="M17.5 8.4l1.6-2.8a.4.4 0 0 0-.7-.4l-1.6 2.9A9.7 9.7 0 0 0 12 7.2a9.7 9.7 0 0 0-4.8.9L5.6 5.2a.4.4 0 1 0-.7.4l1.6 2.8A8.6 8.6 0 0 0 2.5 15h19a8.6 8.6 0 0 0-4-6.6zM7.8 12.3a.9.9 0 1 1 0-1.8.9.9 0 0 1 0 1.8zm8.4 0a.9.9 0 1 1 0-1.8.9.9 0 0 1 0 1.8z" /></svg>
);
export const Icon = ({ d, className = 'h-6 w-6' }: { d: string; className?: string }) => (
  <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={d} /></svg>
);
export const ICONS = {
  timeline: 'M3 6h18M3 12h12M3 18h16M15 10l3 2-3 2',
  scissors: 'M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm0 12a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM20 4 8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12',
  record: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm0 5a4 4 0 1 1 0 8 4 4 0 0 1 0-8z',
  audio: 'M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2',
  motion: 'M4 20 20 4M4 4h6v6M20 20h-6v-6',
  gpu: 'M4 7h16v10H4zM8 7V4M12 7V4M16 7V4M8 20v-3M12 20v-3M16 20v-3M8 11h8v2H8z',
  layers: 'm12 3 9 5-9 5-9-5 9-5zM3 13l9 5 9-5M3 17l9 5 9-5',
  shield: 'M12 3 4 6v6c0 5 3.4 8.3 8 9 4.6-.7 8-4 8-9V6l-8-3z',
  bolt: 'M13 2 4 14h7l-1 8 9-12h-7l1-8z',
  check: 'M5 12l5 5L20 7',
  play: 'M8 5v14l11-7z',
  download: 'M12 3v12m0 0 4-4m-4 4-4-4M4 17v3h16v-3',
  mic: 'M12 3a3 3 0 0 1 3 3v6a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zm-7 9a7 7 0 0 0 14 0M12 19v3',
  monitor: 'M3 5h18v11H3zM8 21h8M12 16v5',
  speaker: 'M4 10v4h4l5 4V6l-5 4H4zm13-2a5 5 0 0 1 0 8m2.5-10.5a8 8 0 0 1 0 13',
  star: 'm12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3 6.4 20.2l1.1-6.2L3 9.6l6.2-.9L12 3z',
  arrow: 'M5 12h14m-6-6 6 6-6 6',
  text: 'M4 6h16M12 6v14M8 20h8',
  cursor: 'm5 3 14 8-6 2-2 6-6-16z',
  crop: 'M6 2v14a2 2 0 0 0 2 2h14M2 6h14a2 2 0 0 1 2 2v14',
  phone: 'M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm5 17h.01',
};
