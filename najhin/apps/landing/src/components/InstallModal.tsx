/**
 * Install / Download status sheet — opened by the Download Manager instead of ever sending a visitor to a 404.
 *
 *  - Shows the real status of the requested build (Available / Coming soon / Checking…) with the configured repo/tag.
 *  - Always offers working actions: Open editor now · Install as app (native prompt when the browser allows,
 *    otherwise step-by-step for iOS Safari / Android Chrome / desktop Chrome-Edge) · other live builds for the platform.
 */
import { useEffect, useMemo, useState } from 'react';
import { Button, Icon, ICONS, cx, WindowsIcon, AppleIcon, AndroidIcon } from './ui';
import { assetStatus, type AssetKey, type ReleaseAsset, type ReleaseManifest, type Platform } from '../lib/releases';
import { useInstallPrompt } from '../lib/download';

const PLATFORM_ICON = { windows: <WindowsIcon className="h-5 w-5" />, mac: <AppleIcon className="h-5 w-5" />, android: <AndroidIcon className="h-5 w-5" />, ios: <AppleIcon className="h-5 w-5" />, web: <Icon d={ICONS.bolt} className="h-5 w-5" /> };

function steps(p: Platform, canPrompt: boolean): { title: string; items: string[] } {
  if (p === 'ios') return { title: 'Install on iPhone / iPad (Safari)', items: ['Open this page in Safari (Chrome on iOS cannot install web apps).', 'Tap the Share button ⎙ at the bottom of the screen.', 'Scroll and tap “Add to Home Screen”, then “Add”.', 'Open Najhin from your home screen — full screen, offline, and it appears in the Share sheet for videos.'] };
  if (p === 'android') return canPrompt ? { title: 'Install on Android', items: ['Tap “Install app” below — Chrome shows a confirmation.', 'Najhin appears in your app drawer and the Share sheet.', 'Share any video from Gallery → Najhin to import it.'] } : { title: 'Install on Android (Chrome / Samsung Internet)', items: ['Tap the ⋮ menu (top right).', 'Choose “Install app” or “Add to Home screen”.', 'Confirm — Najhin appears in your app drawer and in the Share sheet.'] };
  if (p === 'mac' || p === 'windows') return canPrompt ? { title: 'Install the desktop web app', items: ['Click “Install app” below — it opens in its own window.', 'It handles .mp4 / .mov / .webm files from Explorer / Finder.', 'Exports use your GPU encoder through WebCodecs.'] } : { title: 'Install the desktop web app (Chrome / Edge)', items: ['Open the editor, then click the ⊕ install icon at the right of the address bar.', 'Or: ⋮ menu → “Install Najhin…” / “Apps → Install this site as an app”.', 'Safari 17+: File → Add to Dock.'] };
  return { title: 'Install as an app', items: ['Open the editor and use your browser’s “Install” / “Add to Home screen” option.'] };
}

export function InstallModal({ manifest, assetKey, platform, onClose, onStart }: { manifest: ReleaseManifest | null; assetKey: AssetKey; platform: Platform; onClose: () => void; onStart: (k: AssetKey) => void }) {
  const { canPrompt, standalone, prompt } = useInstallPrompt();
  const [promptResult, setPromptResult] = useState<string | null>(null);
  const asset: ReleaseAsset | null = manifest?.assets[assetKey] ?? null;
  const st = assetStatus(asset);
  const checking = !manifest;
  const targetPlatform = asset?.platform ?? (platform === 'other' ? 'web' : platform);
  const platformAssets = useMemo(() => manifest ? (Object.values(manifest.assets) as ReleaseAsset[]).filter(a => a.platform === targetPlatform && a.key !== assetKey && a.kind !== 'web') : [], [manifest, targetPlatform, assetKey]);
  const liveAlternatives = platformAssets.filter(a => assetStatus(a) === 'live');
  const guide = steps(platform, canPrompt);
  const isWebTarget = assetKey === 'pwa' || assetKey === 'ios' || asset?.kind === 'web';

  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', k); document.body.style.overflow = 'hidden'; return () => { window.removeEventListener('keydown', k); document.body.style.overflow = ''; }; }, [onClose]);

  const title = isWebTarget ? 'Install Najhin on this device' : checking ? 'Checking the release channel…' : st === 'live' ? `${asset!.label} is ready` : st === 'soon' ? `${asset!.label} isn't published yet` : asset ? asset.label : 'Download';

  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/70 p-0 backdrop-blur-sm sm:items-center sm:p-6" role="dialog" aria-modal="true" aria-labelledby="install-title" onClick={e => { if (e.target === e.currentTarget) onClose(); }} id="install-modal" data-status={checking ? 'checking' : st}>
      <div className="max-h-[94vh] w-full max-w-lg overflow-y-auto rounded-t-3xl border border-white/10 bg-[#111118] p-6 shadow-2xl sm:rounded-3xl">
        <div className="flex items-start gap-3">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl border border-white/10 bg-white/5 text-white">{PLATFORM_ICON[targetPlatform]}</span>
          <div className="min-w-0 flex-1">
            <h2 id="install-title" className="text-lg font-bold text-white">{title}</h2>
            {!isWebTarget && asset && (
              <p className="mt-0.5 text-xs text-zinc-400">
                {checking ? 'Verifying the build…' : st === 'live' ? <>Verified <span className="text-emerald-300">● live</span> · {asset.file}{asset.sizeMB ? ` · ${asset.sizeMB} MB` : ''}</>
                  : <>Status <span className="text-amber-300">● coming soon</span> · {manifest?.owner}/{manifest?.repo} · {manifest?.tag}{manifest?.checkedAt ? ` · checked ${new Date(manifest.checkedAt).toLocaleTimeString()}` : ''}</>}
              </p>
            )}
          </div>
          <button className="grid h-9 w-9 place-items-center rounded-lg text-zinc-400 hover:bg-white/5 hover:text-white" onClick={onClose} aria-label="Close">✕</button>
        </div>

        {!isWebTarget && st === 'soon' && asset && (
          <p className="mt-4 rounded-xl border border-amber-400/20 bg-amber-400/10 p-3 text-sm text-amber-100/90">
            The <code className="rounded bg-black/40 px-1">{asset.file}</code> build hasn't been uploaded to the release channel yet, so we didn't send you to a broken link. Everything below works right now.
          </p>
        )}

        <div className="mt-5 grid gap-2">
          {!isWebTarget && st === 'live' && asset && <Button className="w-full" size="lg" icon={<Icon d={ICONS.download} className="h-5 w-5" />} onClick={() => onStart(assetKey)} data-cta="modal-direct">Download {asset.file}</Button>}
          {liveAlternatives.map(a => <Button key={a.key} className="w-full" variant="secondary" icon={<Icon d={ICONS.download} className="h-5 w-5" />} onClick={() => onStart(a.key)} data-cta={`modal-alt-${a.key}`}>Download {a.label}</Button>)}
          {!standalone && (canPrompt
            ? <Button className="w-full" size="lg" variant={st === 'live' ? 'secondary' : 'primary'} icon={<Icon d={ICONS.bolt} className="h-5 w-5" />} onClick={async () => { const r = await prompt(); setPromptResult(r); if (r === 'accepted') setTimeout(onClose, 600); }} data-cta="modal-install-prompt">{promptResult === 'dismissed' ? 'Install app (try again)' : 'Install app on this device'}</Button>
            : <Button className="w-full" size="lg" variant={st === 'live' ? 'secondary' : 'primary'} href="/app?install=1" icon={<Icon d={ICONS.bolt} className="h-5 w-5" />} data-cta="modal-open-install">Open the editor & install as app</Button>)}
          {standalone && <p className="rounded-xl border border-emerald-400/20 bg-emerald-400/10 p-3 text-sm text-emerald-200">Najhin is already installed on this device — you're using the app right now.</p>}
          <Button className="w-full" variant="secondary" href="/app" icon={<Icon d={ICONS.play} className="h-5 w-5" />} data-cta="modal-open-editor">Open editor now — import, edit, export MP4</Button>
        </div>

        <details className="mt-5 rounded-xl border border-white/10 bg-white/[0.03] p-4 text-sm text-zinc-300" open={isWebTarget || st !== 'live'}>
          <summary className="cursor-pointer font-semibold text-white">{guide.title}</summary>
          <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-zinc-400">{guide.items.map(s => <li key={s}>{s}</li>)}</ol>
          <p className="mt-3 text-xs text-zinc-500">Installed apps work offline, open video files directly, and appear in the system Share sheet. Your media never leaves the device.</p>
        </details>

        {manifest && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500">
            <span>Release channel: <code className="rounded bg-black/40 px-1">{manifest.owner}/{manifest.repo}</code> · {manifest.tag} · {manifest.liveCount} build{manifest.liveCount === 1 ? '' : 's'} live</span>
            <a href={manifest.repoLive ? manifest.releasesUrl : '/#download'} target={manifest.repoLive ? '_blank' : undefined} rel="noreferrer" className={cx('underline decoration-dotted', manifest.repoLive ? 'text-indigo-300' : 'text-zinc-500')}>{manifest.repoLive ? 'All releases →' : 'Download Center →'}</a>
          </div>
        )}
      </div>
    </div>
  );
}
