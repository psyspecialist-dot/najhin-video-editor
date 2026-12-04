/** Download Center + FAQ + final CTA */
import { useState } from 'react';
import { Glass, Reveal, SectionTitle, Button, WindowsIcon, AppleIcon, AndroidIcon, Icon, ICONS, cx } from '../components/ui';
import { assetStatus, type ReleaseManifest, type ReleaseAsset, type AssetKey } from '../lib/releases';
import { useDownload, useDownloadLink, useInstallPrompt } from '../lib/download';

function StatusBadge({ a }: { a: ReleaseAsset }) {
  const st = assetStatus(a);
  if (a.kind === 'web') return <span className="rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">Available now</span>;
  if (a.kind === 'store') return <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] font-semibold text-zinc-300">Store</span>;
  if (st === 'live') return <span className="rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">Available</span>;
  if (st === 'soon') return <span className="rounded-full border border-amber-400/30 bg-amber-400/10 px-2 py-0.5 text-[10px] font-semibold text-amber-300" title="The release asset is not published yet — the button opens a status page with working alternatives, never a 404.">Coming soon</span>;
  return <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] font-semibold text-zinc-400">Checking…</span>;
}

function AssetCard({ k, a, icon, primary, version, alt, cta }: { k: AssetKey; a: ReleaseAsset; icon: React.ReactNode; primary?: boolean; version: string; alt?: { k: AssetKey; a: ReleaseAsset }; cta?: string }) {
  const [copied, setCopied] = useState(false);
  const { openInstall } = useDownload();
  const link = useDownloadLink(k, 'card'); const altLink = useDownloadLink(alt?.k ?? k, 'card-alt');
  const soon = assetStatus(a) === 'soon'; const isWeb = a.kind === 'web';
  return (
    <Glass className={cx('flex h-full flex-col p-6', primary && 'ring-1 ring-indigo-400/40')} data-asset={k} data-live={String(a.live)}>
      <div className="flex items-center gap-3">
        <span className="grid h-11 w-11 place-items-center rounded-xl border border-white/10 bg-white/5 text-white">{icon}</span>
        <div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><h3 className="font-bold text-white">{a.label}</h3><StatusBadge a={a} />{a.tier === 'native' && <span className="rounded-full border border-indigo-400/30 bg-indigo-400/10 px-2 py-0.5 text-[10px] font-semibold text-indigo-200">Native · standalone</span>}</div><p className="text-xs text-zinc-400">{a.requirements}</p><p className="mt-0.5 text-[11px] text-zinc-500">{a.engine}</p></div>
      </div>
      <dl className="mt-5 grid grid-cols-3 gap-2 text-xs">
        <div className="rounded-lg bg-black/30 p-2"><dt className="text-zinc-500">Version</dt><dd className="font-mono text-white">v{version}</dd></div>
        <div className="rounded-lg bg-black/30 p-2"><dt className="text-zinc-500">Size</dt><dd className="font-mono text-white">{a.sizeMB ? `${a.sizeMB} MB` : '—'}</dd></div>
        <div className="rounded-lg bg-black/30 p-2"><dt className="text-zinc-500">Format</dt><dd className="font-mono text-white">{a.file.includes('.') ? `.${a.file.split('.').pop()}` : a.file === 'install' ? 'PWA' : a.file === 'play-store' ? 'Play' : 'Web'}</dd></div>
      </dl>
      <div className="mt-auto pt-5">
        {isWeb
          ? <Button variant={primary ? 'primary' : 'secondary'} className="w-full" icon={<Icon d={ICONS.bolt} className="h-5 w-5" />} onClick={() => openInstall(k, 'card')} data-cta={`dl-${k}`}>{cta ?? 'Install as app'}</Button>
          : <Button {...link} variant={primary && !soon ? 'primary' : 'secondary'} className="w-full" icon={<Icon d={ICONS.download} className="h-5 w-5" />} data-cta={`dl-${k}`}>{cta ?? (soon ? `${a.file.split('.').pop()?.toUpperCase()} coming soon — see options` : `Download ${a.file}`)}</Button>}
        {soon && <p className="mt-2 text-center text-[11px] text-amber-200/80">Not on the release channel yet — the button opens working alternatives (install as app · open editor), never a 404.</p>}
        {alt && <a {...altLink} className="mt-2 block text-center text-[11px] text-indigo-300 hover:text-indigo-200">{assetStatus(alt.a) === 'live' ? `Or ${alt.a.label} ${alt.a.sizeMB ? `(${alt.a.sizeMB} MB)` : ''} →` : `${alt.a.label}: coming soon →`}</a>}
        {!isWeb && <button className="mt-1 w-full text-center text-[11px] text-zinc-500 hover:text-zinc-300" onClick={() => { navigator.clipboard?.writeText(`${location.origin}/download/${k}`); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>{copied ? 'Copied ✓' : 'Copy direct link (verified redirect)'}</button>}
      </div>
    </Glass>
  );
}

export function DownloadCenter({ releases }: { releases: ReleaseManifest | null }) {
  const v = releases?.version ?? '1.0.5';
  const { platform, openInstall } = useDownload(); const { canPrompt, standalone, prompt } = useInstallPrompt();
  const notesHref = releases?.notesLive ? releases.notesUrl : releases?.repoLive ? releases.releasesUrl : '#download';
  return (
    <section id="download" className="relative py-24">
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10"><div className="absolute left-1/2 top-0 h-[30rem] w-[50rem] -translate-x-1/2 rounded-full bg-indigo-600/15 blur-[140px]" /></div>
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <Reveal><SectionTitle eyebrow={`Download Center · v${v} · ${releases?.releasedAt ?? ''}`} title="Get the native app — Windows, iMac / macOS, Android" sub={<>Standalone installers run Najhin outside the browser: Rust + FFmpeg with your GPU encoder on desktop, a native shell on Android. The web app stays available as a no-install fallback. Every build is reproducible from CI and published with SHA-256 checksums. <a href={notesHref} className="text-indigo-300 underline decoration-dotted underline-offset-4" target={notesHref.startsWith('http') ? '_blank' : undefined} rel="noreferrer">{releases && !releases.notesLive ? 'Release notes (soon)' : 'Release notes →'}</a></>} /></Reveal>
        {releases ? (<>
          <h3 className="mt-12 flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-zinc-400"><Icon d={ICONS.monitor} className="h-4 w-4" />Desktop</h3>
          <div className="mt-4 grid gap-5 md:grid-cols-2 xl:grid-cols-4">
            <Reveal><AssetCard k="windows" a={releases.assets.windows} icon={<WindowsIcon className="h-6 w-6" />} primary={platform === 'windows'} version={v} /></Reveal>
            <Reveal delay={60}><AssetCard k="macArm" a={releases.assets.macArm} icon={<AppleIcon className="h-6 w-6" />} primary={platform === 'mac'} version={v} alt={{ k: 'macArmZip', a: releases.assets.macArmZip }} /></Reveal>
            <Reveal delay={120}><AssetCard k="macIntel" a={releases.assets.macIntel} icon={<AppleIcon className="h-6 w-6" />} version={v} alt={{ k: 'macIntelZip', a: releases.assets.macIntelZip }} /></Reveal>
            <Reveal delay={180}><AssetCard k="windowsMsi" a={releases.assets.windowsMsi} icon={<WindowsIcon className="h-6 w-6" />} version={v} /></Reveal>
          </div>
          <h3 className="mt-12 flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-zinc-400"><Icon d={ICONS.phone} className="h-4 w-4" />Mobile & tablet</h3>
          <div className="mt-4 grid gap-5 md:grid-cols-3">
            <Reveal><AssetCard k="android" a={releases.assets.android} icon={<AndroidIcon className="h-6 w-6" />} primary={platform === 'android'} version={v} alt={{ k: 'androidAab', a: releases.assets.androidAab }} /></Reveal>
            <Reveal delay={60}><AssetCard k="pwa" a={releases.assets.pwa} icon={<Icon d={ICONS.bolt} className="h-6 w-6" />} primary={platform === 'other' || platform === 'android'} version={v} cta="Install mobile app (PWA)" /></Reveal>
            <Reveal delay={120}><AssetCard k="ios" a={releases.assets.ios} icon={<AppleIcon className="h-6 w-6" />} primary={platform === 'ios'} version={v} cta="Add to Home Screen (iPhone / iPad)" /></Reveal>
          </div>
          <div className="mt-4 flex flex-col items-start gap-3 rounded-2xl border border-white/10 bg-white/[0.03] p-4 text-sm text-zinc-300 sm:flex-row sm:items-center sm:justify-between" id="mobile-quick-actions">
            <div><b className="text-white">On a phone right now?</b> The editor runs in your browser: import from your gallery or files, trim, split, change speed, remove/replace colours, flip, and export a real MP4 — no account, no install required.</div>
            <div className="flex shrink-0 gap-2"><Button href="/app" variant="secondary" data-cta="open-mobile-editor">Open mobile editor</Button>{!standalone && (canPrompt ? <Button onClick={() => prompt()} data-cta="install-mobile-prompt">Install app</Button> : <Button onClick={() => openInstall(platform === 'ios' ? 'ios' : 'pwa', 'quick')} data-cta="install-mobile">Install app</Button>)}</div>
          </div>
        </>) : <div className="mt-12 grid gap-5 md:grid-cols-2 xl:grid-cols-4">{Array.from({ length: 4 }).map((_, i) => <div key={i} className="h-64 animate-pulse rounded-2xl border border-white/10 bg-white/[0.03]" />)}
          <div className="md:col-span-2 xl:col-span-4 rounded-2xl border border-white/10 bg-white/[0.03] p-4 text-sm text-zinc-300">Loading the release manifest… you can already <a href="/app" className="text-indigo-300 underline decoration-dotted">open the web editor</a> or <a href="/app?install=1" className="text-indigo-300 underline decoration-dotted">install the mobile app</a>.</div></div>}

        <Reveal className="mt-10">
          <Glass glow={false} className="grid min-w-0 gap-6 p-6 text-sm text-zinc-300 md:grid-cols-3">
            <div><div className="flex items-center gap-2 font-semibold text-white"><Icon d={ICONS.shield} className="h-4 w-4 text-emerald-400" />Signed & notarised</div><p className="mt-1 text-zinc-400">Authenticode EV on Windows, Developer ID + notarisation on macOS. No SmartScreen or Gatekeeper warnings.</p></div>
            <div><div className="flex items-center gap-2 font-semibold text-white"><Icon d={ICONS.bolt} className="h-4 w-4 text-amber-300" />System requirements</div><p className="mt-1 text-zinc-400">Windows 10 1903+ / macOS 12.3+, 8 GB RAM (16 GB for 4K), any GPU with H.264 encode for hardware export.</p></div>
            <div><div className="flex items-center gap-2 font-semibold text-white"><Icon d={ICONS.layers} className="h-4 w-4 text-indigo-300" />Package managers & mobile</div><pre className="mt-1 max-w-full overflow-x-auto rounded-lg bg-black/40 p-2 font-mono text-[11px] text-zinc-300">winget install Najhin.Najhin{'\n'}brew install --cask najhin{'\n'}adb install Najhin_${v}_android-arm64.apk</pre></div>
          </Glass>
        </Reveal>
      </div>
    </section>
  );
}

const FAQ = [
  ['Is there a free version?', 'Yes. The free tier is fully functional for 30 days with 1080p export and no watermark. After that you can keep using it with a small export resolution cap, or upgrade to Pro / Lifetime.'],
  ['Does the screen recorder capture system audio on macOS?', 'Yes — Najhin uses ScreenCaptureKit (macOS 12.3+), which provides system audio natively. No virtual audio driver like BlackHole is required.'],
  ['Which GPUs are supported for fast export?', 'NVIDIA (NVENC, GTX 10-series and newer), Intel QuickSync (6th-gen+), AMD AMF (Windows) and Apple VideoToolbox (Intel & Apple Silicon). Najhin tests each encoder on launch and falls back to software automatically.'],
  ['Can I import my Camtasia projects?', 'Not yet. .tscproj import is on the roadmap; media files export from Camtasia work directly.'],
  ['Where do my recordings go?', 'By default to ~/Videos/Najhin/<date>. Screen, microphone and system audio are saved as separate files so nothing is ever lost, then imported as aligned clips.'],
  ['Is my footage uploaded anywhere?', 'Never. Najhin is 100% offline. Rendering, recording and project files stay on your machine.'],
];

export function Faq() {
  const [open, setOpen] = useState<number | null>(0);
  return (
    <section id="faq" className="py-24">
      <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8">
        <Reveal><SectionTitle eyebrow="FAQ" title="Questions, answered" /></Reveal>
        <div className="mt-10 space-y-3">
          {FAQ.map(([q, a], i) => (
            <Reveal key={q} delay={i * 40}>
              <Glass glow={false} className="overflow-hidden">
                <button className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left font-semibold text-white" onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i}>
                  {q}<span className={cx('grid h-7 w-7 shrink-0 place-items-center rounded-full border border-white/10 text-zinc-400 transition-transform', open === i && 'rotate-45 border-indigo-400/50 text-indigo-300')}>+</span>
                </button>
                <div className={cx('grid transition-all duration-300', open === i ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0')}><div className="overflow-hidden"><p className="px-5 pb-5 text-sm leading-relaxed text-zinc-400">{a}</p></div></div>
              </Glass>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}

export function FinalCta() {
  const { arm } = useDownload(); const win = useDownloadLink('windows', 'final'); const mac = useDownloadLink(arm ? 'macArm' : 'macIntel', 'final');
  return (
    <section className="py-20">
      <div className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8">
        <Reveal>
          <div className="relative overflow-hidden rounded-3xl border border-white/10 bg-gradient-to-br from-indigo-600/30 via-violet-600/20 to-fuchsia-600/30 p-10 text-center backdrop-blur-xl sm:p-16">
            <div aria-hidden className="absolute -right-20 -top-20 h-64 w-64 rounded-full bg-fuchsia-500/30 blur-3xl" /><div aria-hidden className="absolute -bottom-20 -left-20 h-64 w-64 rounded-full bg-cyan-500/20 blur-3xl" />
            <h2 className="relative text-3xl font-extrabold tracking-tight text-white sm:text-5xl">Record. Edit. Publish. <span className="text-gradient">Today.</span></h2>
            <p className="relative mx-auto mt-4 max-w-xl text-zinc-300">Join 180,000+ creators who switched to a faster, lighter desktop editor.</p>
            <div className="relative mt-8 flex flex-col justify-center gap-3 sm:flex-row">
              <Button {...win} size="lg" icon={<WindowsIcon />} data-cta="final-windows">Download for Windows</Button>
              <Button {...mac} size="lg" variant="secondary" icon={<AppleIcon />} data-cta="final-mac">Download for macOS</Button>
              <Button href="/app" size="lg" variant="ghost" icon={<Icon d={ICONS.play} className="h-5 w-5" />} data-cta="final-web">Open the editor now</Button>
            </div>
          </div>
        </Reveal>
      </div>
    </section>
  );
}
