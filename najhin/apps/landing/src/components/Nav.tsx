import { useEffect, useState } from 'react';
import { Button, cx, WindowsIcon, AppleIcon, Icon, ICONS } from './ui';
import { useDownload, useDownloadLink, preferredKey } from '../lib/download';

const LINKS = [['#features', 'Features'], ['#recorder', 'Recorder'], ['#pricing', 'Pricing'], ['#download', 'Download'], ['#faq', 'FAQ']];

export function Nav() {
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);
  const { platform, arm, openInstall } = useDownload();
  const key = preferredKey(platform, arm);
  const link = useDownloadLink(key, 'nav');
  useEffect(() => { const f = () => setScrolled(window.scrollY > 24); f(); window.addEventListener('scroll', f, { passive: true }); return () => window.removeEventListener('scroll', f); }, []);
  const dl = platform === 'mac' ? { label: 'Download for macOS', icon: <AppleIcon className="h-4 w-4" /> }
    : platform === 'android' ? { label: 'Get for Android', icon: <Icon d={ICONS.download} className="h-4 w-4" /> }
    : platform === 'ios' ? { label: 'Install on iPhone', icon: <Icon d={ICONS.bolt} className="h-4 w-4" /> }
    : platform === 'windows' ? { label: 'Download for Windows', icon: <WindowsIcon className="h-4 w-4" /> }
    : { label: 'Install app', icon: <Icon d={ICONS.bolt} className="h-4 w-4" /> };

  return (
    <header className={cx('fixed inset-x-0 top-0 z-50 transition-all', scrolled ? 'py-2' : 'py-4')}>
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <nav className={cx('flex items-center justify-between rounded-2xl border px-4 py-2.5 transition-all', scrolled ? 'border-white/10 bg-[#0b0b12]/70 backdrop-blur-xl shadow-lg' : 'border-transparent')} aria-label="Main">
          <a href="#hero" className="flex items-center gap-2.5">
            <span className="grid h-8 w-8 place-items-center rounded-lg bg-gradient-to-br from-indigo-500 to-fuchsia-500 text-sm font-extrabold text-white shadow-[0_0_20px_-4px_rgba(168,85,247,.9)]">N</span>
            <span className="text-base font-bold text-white">Najhin</span>
            <span className="hidden rounded-full border border-white/10 px-2 py-0.5 text-[10px] text-zinc-400 sm:inline">Video Editor</span>
          </a>
          <ul className="hidden items-center gap-1 md:flex">{LINKS.map(([h, l]) => <li key={h}><a href={h} className="rounded-lg px-3 py-2 text-sm text-zinc-300 transition hover:bg-white/5 hover:text-white">{l}</a></li>)}</ul>
          <div className="hidden items-center gap-2 md:flex">
            <Button variant="ghost" href="/app">Try in browser</Button>
            <Button {...link} icon={dl.icon} data-cta="nav-download">{dl.label}</Button>
          </div>
          <button className="grid h-10 w-10 place-items-center rounded-lg text-white md:hidden" aria-label="Menu" aria-expanded={open} onClick={() => setOpen(v => !v)}>
            <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth={2}>{open ? <path d="M6 6l12 12M18 6 6 18" /> : <path d="M4 7h16M4 12h16M4 17h16" />}</svg>
          </button>
        </nav>
        {open && (
          <div className="mt-2 rounded-2xl border border-white/10 bg-[#0b0b12]/90 p-3 backdrop-blur-xl md:hidden">
            {LINKS.map(([h, l]) => <a key={h} href={h} onClick={() => setOpen(false)} className="block rounded-lg px-3 py-2.5 text-sm text-zinc-200 hover:bg-white/5">{l}</a>)}
            <div className="mt-2 grid gap-2 border-t border-white/10 pt-3">
              <Button {...link} icon={dl.icon} data-cta="nav-mobile-download">{dl.label}</Button>
              <Button variant="secondary" onClick={() => { setOpen(false); openInstall(undefined, 'nav-mobile'); }} icon={<Icon d={ICONS.bolt} className="h-4 w-4" />}>Install as app / Add to Home Screen</Button>
              <Button variant="secondary" href="/app" icon={<Icon d={ICONS.play} className="h-4 w-4" />}>Open the editor now</Button>
            </div>
          </div>
        )}
      </div>
    </header>
  );
}

const FOOTER: [string, [string, string][]][] = [
  ['Product', [['Features', '#features'], ['Screen recorder', '#recorder'], ['Pricing', '#pricing'], ['Download', '#download'], ['Install as app', '/install'], ['Changelog', '/releases/notes']]],
  ['Resources', [['Open the editor', '/app'], ['Keyboard shortcuts', '/app?shortcuts=1'], ['FAQ', '#faq'], ['All releases', '/releases']]],
  ['Company', [['About', '#hero'], ['Mobile app', '#download'], ['Desktop app', '#download']]],
];

export function Footer() {
  return (
    <footer className="border-t border-white/10 py-12">
      <div className="mx-auto grid max-w-7xl gap-10 px-4 sm:px-6 md:grid-cols-4 lg:px-8">
        <div className="md:col-span-1">
          <div className="flex items-center gap-2.5"><span className="grid h-8 w-8 place-items-center rounded-lg bg-gradient-to-br from-indigo-500 to-fuchsia-500 text-sm font-extrabold text-white">N</span><span className="text-base font-bold text-white">Najhin</span></div>
          <p className="mt-3 text-sm text-zinc-400">Professional desktop video editing and screen recording. Built with Rust, Tauri and FFmpeg.</p>
        </div>
        {FOOTER.map(([t, items]) => (
          <div key={t}><h4 className="text-sm font-semibold text-white">{t}</h4><ul className="mt-3 space-y-2 text-sm text-zinc-400">{items.map(([label, href]) => <li key={label}><a href={href} className="hover:text-white">{label}</a></li>)}</ul></div>
        ))}
      </div>
      <div className="mx-auto mt-10 flex max-w-7xl flex-col items-center justify-between gap-3 border-t border-white/10 px-4 pt-6 text-xs text-zinc-500 sm:flex-row sm:px-6 lg:px-8">
        <span>© {new Date().getFullYear()} Najhin. All rights reserved.</span>
        <span>Windows is a trademark of Microsoft · macOS is a trademark of Apple Inc. · Camtasia is a trademark of TechSmith; Najhin is not affiliated.</span>
      </div>
    </footer>
  );
}
