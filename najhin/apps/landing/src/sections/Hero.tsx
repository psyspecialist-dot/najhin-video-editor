import { Button, Glass, WindowsIcon, AppleIcon, AndroidIcon, Icon, ICONS } from '../components/ui';
import { assetStatus, type ReleaseManifest } from '../lib/releases';
import { useDownload, useDownloadLink } from '../lib/download';
import { EditorMockup } from '../components/EditorMockup';

export function Hero({ releases }: { releases: ReleaseManifest | null }) {
  const { platform, arm, openInstall } = useDownload();
  const winLink = useDownloadLink('windows', 'hero'); const macLink = useDownloadLink(arm ? 'macArm' : 'macIntel', 'hero'); const androidLink = useDownloadLink('android', 'hero');
  const v = releases?.version ?? '1.0.5';
  const win = releases?.assets.windows, mac = releases ? (arm ? releases.assets.macArm : releases.assets.macIntel) : undefined;
  const primaryIsMac = platform === 'mac';
  const isMobile = platform === 'android' || platform === 'ios';

  const soon = (a?: { live: boolean | null }) => assetStatus(a as any) === 'soon';
  const WinBtn = <Button {...winLink} size="lg" variant={primaryIsMac ? 'secondary' : 'primary'} icon={<WindowsIcon />} data-cta="hero-windows">
    {soon(win) ? 'Windows build — coming soon' : <>Download for Windows (x64) <span className="ml-1 text-xs font-medium opacity-70">{win ? `${win.sizeMB} MB` : ''}</span></>}</Button>;
  const MacBtn = <Button {...macLink} size="lg" variant={primaryIsMac ? 'primary' : 'secondary'} icon={<AppleIcon />} data-cta="hero-mac">
    {soon(mac) ? 'macOS build — coming soon' : <>Download for macOS (.dmg) <span className="ml-1 text-xs font-medium opacity-70">{mac ? `${mac.sizeMB} MB` : ''}</span></>}</Button>;

  return (
    <section id="hero" className="relative overflow-hidden pt-28 pb-16 sm:pt-36 lg:pt-40">
      {/* ambient glows */}
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10">
        <div className="absolute left-1/2 top-[-10%] h-[42rem] w-[42rem] -translate-x-1/2 rounded-full bg-indigo-600/25 blur-[140px] animate-pulse-slow" />
        <div className="absolute right-[-10%] top-[30%] h-[28rem] w-[28rem] rounded-full bg-fuchsia-600/20 blur-[120px] animate-float" />
        <div className="absolute left-[-10%] bottom-[-10%] h-[26rem] w-[26rem] rounded-full bg-cyan-500/15 blur-[120px] animate-float-delay" />
        <div className="absolute inset-0 bg-grid opacity-[.35] [mask-image:radial-gradient(ellipse_at_center,black_30%,transparent_75%)]" />
      </div>

      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="mx-auto max-w-4xl text-center">
          <a href="#download" className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.05] px-3 py-1 text-xs text-zinc-300 backdrop-blur hover:border-indigo-400/50 transition">
            <span className="relative flex h-2 w-2"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" /><span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" /></span>
            Najhin v{v} is out — GPU export, 60 fps recorder, new Annotations
            <Icon d={ICONS.arrow} className="h-3.5 w-3.5" />
          </a>
          <h1 className="mt-6 text-4xl font-extrabold tracking-tight text-white sm:text-6xl lg:text-7xl leading-[1.05]">
            The Ultimate Professional <span className="text-gradient">Desktop Video Editor</span> for Creators
          </h1>
          <p className="mx-auto mt-6 max-w-2xl text-lg text-zinc-400 sm:text-xl">
            Blazing-fast GPU rendering, an intuitive multi-track timeline, and a built-in high-FPS screen recorder that captures your display, system audio and mic — then drops it straight onto the timeline.
          </p>
          <div className="mt-9 flex flex-col items-center justify-center gap-3 sm:flex-row">
            {isMobile ? <>
              <Button size="lg" icon={<Icon d={ICONS.bolt} className="h-5 w-5" />} onClick={() => openInstall(platform === 'ios' ? 'ios' : 'pwa', 'hero')} data-cta="hero-pwa">Install the app on this {platform === 'ios' ? 'iPhone / iPad' : 'phone'}</Button>
              <Button href="/app" size="lg" variant="secondary" icon={<Icon d={ICONS.play} className="h-5 w-5" />} data-cta="hero-open-mobile">Open mobile editor</Button>
              {platform === 'android' && <Button {...androidLink} size="lg" variant="ghost" icon={<AndroidIcon />} data-cta="hero-android">{assetStatus(releases?.assets.android) === 'soon' ? 'Android .apk — coming soon' : `Download Android .apk ${releases ? `${releases.assets.android.sizeMB} MB` : ''}`}</Button>}
            </> : primaryIsMac ? <>{MacBtn}{WinBtn}</> : <>{WinBtn}{MacBtn}</>}
          </div>
          <p className="mt-4 text-xs text-zinc-500">
            Windows · macOS · Android · iPhone/iPad · <a href="/app" className="underline decoration-dotted underline-offset-4 hover:text-zinc-300">or try the editor in your browser →</a>
          </p>
          <ul className="mt-8 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-sm text-zinc-400">
            {['NVENC · QuickSync · VideoToolbox', 'Frame-accurate multi-track', '4K / 60 fps screen capture', 'No subscription required'].map(t => (
              <li key={t} className="flex items-center gap-2"><Icon d={ICONS.check} className="h-4 w-4 text-emerald-400" />{t}</li>
            ))}
          </ul>
        </div>

        {/* Mockup */}
        <div className="relative mx-auto mt-16 max-w-6xl">
          <div aria-hidden className="absolute -inset-x-10 -top-10 h-40 bg-gradient-to-b from-indigo-500/20 to-transparent blur-3xl" />
          <Glass className="min-w-0 overflow-hidden p-1.5 sm:p-3 ring-1 ring-white/5" glow>
            <EditorMockup />
          </Glass>
          <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[['2.4×', 'faster export vs. CPU-only'], ['60 fps', 'screen capture, zero drops'], ['< 90 MB', 'installer size'], ['4.9 / 5', 'creator rating']].map(([n, l]) => (
              <Glass key={l} glow={false} className="px-4 py-3 text-center"><div className="text-2xl font-extrabold text-white">{n}</div><div className="text-xs text-zinc-400">{l}</div></Glass>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
