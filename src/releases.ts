/**
 * Release configuration — single source of truth for every download button.
 *
 * Nothing here is hardcoded to a GitHub path that may not exist yet:
 *   • `owner/repo/tag` are configurable via Pages env vars (NAJHIN_RELEASE_OWNER, NAJHIN_RELEASE_REPO,
 *     NAJHIN_VERSION) or a full override base (NAJHIN_RELEASE_BASE, e.g. an R2/CDN bucket).
 *   • Per-asset overrides: NAJHIN_ASSET_<KEY>=https://… (e.g. NAJHIN_ASSET_WINDOWS) for store / mirror links.
 *   • `/download/:platform` HEAD-checks the asset before redirecting. If it is not live (404/403/network),
 *     the user lands on `/download/:platform?unavailable=1` — a real page that explains the status and
 *     offers the working alternatives (web editor / PWA / release page) instead of a dead GitHub 404.
 *   • `/api/releases` reports `live: true|false|null` per asset (cached 5 min) so the landing can render
 *     "Available" vs "Coming soon" honestly.
 */
export type Bindings = {
  NAJHIN_RELEASE_BASE?: string; NAJHIN_VERSION?: string; NAJHIN_RELEASE_OWNER?: string; NAJHIN_RELEASE_REPO?: string;
  NAJHIN_RELEASES_PAGE?: string; NAJHIN_PLAY_URL?: string; NAJHIN_APPSTORE_URL?: string; NAJHIN_CHECK_ASSETS?: string;
  [k: `NAJHIN_ASSET_${string}`]: string | undefined;
};

export type AssetKey = 'windows' | 'windowsMsi' | 'macArm' | 'macIntel' | 'macArmZip' | 'macIntelZip' | 'android' | 'androidAab' | 'pwa' | 'ios';
export type AssetKind = 'installer' | 'archive' | 'store' | 'web';

export interface ReleaseAsset {
  key: AssetKey; label: string; platform: 'windows' | 'mac' | 'android' | 'ios' | 'web';
  kind: AssetKind; file: string; url: string; sizeMB: number; sha256: string; requirements: string;
  /** 'native' = standalone app (Rust + FFmpeg sidecar on desktop, native WebView on mobile) · 'web' = browser/PWA fallback. */
  tier: 'native' | 'web';
  /** What runs the export on this target — shown in the UI so users know why native is faster. */
  engine: string;
  /** true = HEAD 2xx/3xx, false = not published, null = not checked (store/web links are always "live"). */
  live: boolean | null;
  /** Internal, always-working entry point (redirect + fallback page). */
  href: string;
}

export const HANDLER_VERSION = 'v13-standalone';

export interface ReleaseManifest {
  /** Version of the download handler that produced this manifest — lets the client/CI detect a stale deployment. */
  handler: string;
  version: string; tag: string; releasedAt: string; channel: 'stable' | 'beta';
  owner: string; repo: string; notesUrl: string; releasesUrl: string; fallbackUrl: string; webAppUrl: string;
  assets: Record<AssetKey, ReleaseAsset>;
  /** Liveness of the repository releases page / the tag's notes page (null = not checked). */
  repoLive: boolean | null; notesLive: boolean | null;
  /** Count of installer/archive/store assets that are actually downloadable right now. */
  liveCount: number;
  checkedAt?: string;
}

export const DEFAULTS = {
  owner: 'psyspecialist-dot', repo: 'najhin-video-editor', version: '1.0.6', releasedAt: '2026-12-03', channel: 'stable' as const,
  webAppUrl: '/app?install=1',
};

export const assetFile = (v: string): Record<AssetKey, string> => ({
  windows: `Najhin_${v}_x64-setup.exe`, windowsMsi: `Najhin_${v}_x64_en-US.msi`,
  macArm: `Najhin_${v}_aarch64.dmg`, macIntel: `Najhin_${v}_x64.dmg`, macArmZip: `Najhin_${v}_aarch64.app.zip`, macIntelZip: `Najhin_${v}_x64.app.zip`,
  android: `Najhin_${v}_android-arm64.apk`, androidAab: 'play-store', pwa: 'install', ios: 'add-to-home-screen',
});

export function buildManifest(env: Bindings): ReleaseManifest {
  const version = env.NAJHIN_VERSION ?? DEFAULTS.version; const tag = `v${version}`;
  const owner = env.NAJHIN_RELEASE_OWNER ?? DEFAULTS.owner; const repo = env.NAJHIN_RELEASE_REPO ?? DEFAULTS.repo;
  const releasesUrl = env.NAJHIN_RELEASES_PAGE ?? `https://github.com/${owner}/${repo}/releases`;
  const base = (env.NAJHIN_RELEASE_BASE ?? `${releasesUrl}/download/${tag}`).replace(/\/$/, '');
  const files = assetFile(version);
  const over = (k: AssetKey) => env[`NAJHIN_ASSET_${k.toUpperCase()}` as `NAJHIN_ASSET_${string}`];
  const a = (key: AssetKey, platform: ReleaseAsset['platform'], kind: AssetKind, label: string, sizeMB: number, requirements: string, url?: string): ReleaseAsset => ({
    key, label, platform, kind, file: files[key], url: over(key) ?? url ?? `${base}/${files[key]}`, sizeMB, sha256: 'published-with-release', requirements,
    tier: kind === 'web' ? 'web' : 'native',
    engine: platform === 'windows' ? 'Rust + FFmpeg · NVENC / QuickSync / AMF' : platform === 'mac' ? 'Rust + FFmpeg · VideoToolbox' : platform === 'android' ? 'Native WebView · MediaCodec via WebCodecs' : platform === 'ios' ? 'WKWebView · VideoToolbox via WebCodecs' : 'Browser WebCodecs (fallback)',
    live: kind === 'web' ? true : null, href: `/download/${key}`,
  });
  return {
    handler: HANDLER_VERSION,
    version, tag, releasedAt: DEFAULTS.releasedAt, channel: DEFAULTS.channel, owner, repo,
    notesUrl: `${releasesUrl}/tag/${tag}`, releasesUrl, fallbackUrl: releasesUrl, webAppUrl: DEFAULTS.webAppUrl,
    repoLive: null, notesLive: null, liveCount: 0,
    assets: {
      windows: a('windows', 'windows', 'installer', 'Windows 10/11 (x64) installer', 86.4, 'Windows 10 1903+ · WebView2 · 8 GB RAM'),
      windowsMsi: a('windowsMsi', 'windows', 'installer', 'Windows (.msi)', 88.1, 'For IT deployment (silent install)'),
      macArm: a('macArm', 'mac', 'installer', 'macOS Apple Silicon (.dmg)', 71.2, 'macOS 12.3+ · M1/M2/M3/M4'),
      macIntel: a('macIntel', 'mac', 'installer', 'macOS Intel (.dmg)', 74.8, 'macOS 12.3+ · Intel'),
      macArmZip: a('macArmZip', 'mac', 'archive', 'macOS Apple Silicon (.zip)', 69.9, 'Portable .app · macOS 12.3+'),
      macIntelZip: a('macIntelZip', 'mac', 'archive', 'macOS Intel (.zip)', 73.1, 'Portable .app · macOS 12.3+'),
      android: a('android', 'android', 'installer', 'Android (.apk)', 38.6, 'Android 9+ · arm64 · sideload (allow "unknown sources")'),
      androidAab: a('androidAab', 'android', 'store', 'Google Play', 0, 'Store listing', env.NAJHIN_PLAY_URL ?? 'https://play.google.com/store/apps/details?id=app.najhin.desktop'),
      pwa: a('pwa', 'web', 'web', 'Web app (fallback)', 0.3, 'Any browser · no install · slower than the native builds', DEFAULTS.webAppUrl),
      ios: a('ios', 'ios', env.NAJHIN_APPSTORE_URL ? 'store' : 'web', env.NAJHIN_APPSTORE_URL ? 'iPhone / iPad (App Store)' : 'iPhone / iPad', 0.3, env.NAJHIN_APPSTORE_URL ? 'App Store listing' : 'Safari → Share → Add to Home Screen (App Store build via the release workflow)', env.NAJHIN_APPSTORE_URL ?? DEFAULTS.webAppUrl),
    },
  };
}

/* ---------------- liveness check (edge cache, never blocks a page render for long) ---------------- */
const liveCache = new Map<string, { ok: boolean; t: number }>();
const TTL = 5 * 60_000;

export async function isLive(url: string, timeoutMs = 3500): Promise<boolean> {
  if (url.startsWith('/')) return true;
  const hit = liveCache.get(url); if (hit && Date.now() - hit.t < TTL) return hit.ok;
  let ok = false;
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeoutMs);
    let r = await fetch(url, { method: 'HEAD', redirect: 'manual', signal: ctl.signal });
    // GitHub release assets answer 302 → objects.githubusercontent.com; 404 when the tag/asset does not exist.
    if (r.status === 405) r = await fetch(url, { method: 'GET', redirect: 'manual', signal: ctl.signal, headers: { Range: 'bytes=0-0' } });
    clearTimeout(t);
    ok = (r.status >= 200 && r.status < 400);
  } catch { ok = false; }
  liveCache.set(url, { ok, t: Date.now() });
  return ok;
}

export async function withLiveness(m: ReleaseManifest, check: boolean): Promise<ReleaseManifest> {
  if (!check) return m;
  const keys = (Object.keys(m.assets) as AssetKey[]).filter(k => m.assets[k].live === null);
  const [res, repoLive, notesLive] = await Promise.all([Promise.all(keys.map(k => isLive(m.assets[k].url))), isLive(m.releasesUrl), isLive(m.notesUrl)]);
  keys.forEach((k, i) => { m.assets[k].live = res[i]; });
  m.repoLive = repoLive; m.notesLive = notesLive;
  m.liveCount = (Object.values(m.assets) as ReleaseAsset[]).filter(a => a.kind !== 'web' && a.live === true).length;
  m.checkedAt = new Date().toISOString();
  return m;
}

/** Where "Release notes" / "All releases" should send people: the real page when it exists, else the Download Center. */
export const safeReleasesHref = (m: ReleaseManifest) => (m.repoLive ? m.releasesUrl : '/#download');
export const safeNotesHref = (m: ReleaseManifest) => (m.notesLive ? m.notesUrl : m.repoLive ? m.releasesUrl : '/#download');

export const resolvePlatformKey = (raw: string, ua: string): AssetKey | null => {
  if (raw === 'mac') return 'macArm';
  if (raw === 'auto') return /Android/.test(ua) ? 'android' : /iPhone|iPad|iPod/.test(ua) ? 'ios' : /Macintosh|Mac OS X/.test(ua) ? 'macArm' : /Windows/.test(ua) ? 'windows' : 'pwa';
  const keys: AssetKey[] = ['windows', 'windowsMsi', 'macArm', 'macIntel', 'macArmZip', 'macIntelZip', 'android', 'androidAab', 'pwa', 'ios'];
  return (keys as string[]).includes(raw) ? (raw as AssetKey) : null;
};

/** Fallback page shown when an asset is not live — no dead 404, clear status + working alternatives. */
export function unavailablePage(m: ReleaseManifest, asset: ReleaseAsset, origin: string): string {
  const alts: { label: string; href: string; primary?: boolean }[] = [];
  if (asset.platform === 'android') alts.push({ label: 'Open the mobile editor now (PWA, installs from the browser)', href: m.webAppUrl, primary: true });
  else if (asset.platform === 'ios') alts.push({ label: 'Open in Safari → Share → Add to Home Screen', href: m.webAppUrl, primary: true });
  else alts.push({ label: 'Use the editor in your browser now (import, edit, fast export — no install)', href: '/app', primary: true });
  if (asset.platform === 'mac') alts.push({ label: asset.kind === 'archive' ? 'Try the .dmg instead' : 'Try the portable .zip instead', href: asset.key.includes('Zip') ? `/download/${asset.key.replace('Zip', '')}` : `/download/${asset.key}Zip` });
  if (asset.platform === 'windows') alts.push({ label: asset.key === 'windows' ? 'Try the .msi package instead' : 'Try the .exe installer instead', href: asset.key === 'windows' ? '/download/windowsMsi' : '/download/windows' });
  if (m.repoLive) alts.push({ label: `All releases on GitHub (${m.owner}/${m.repo})`, href: m.releasesUrl });
  else alts.push({ label: 'Back to the Download Center', href: '/#download' });
  const steps = asset.platform === 'ios'
    ? ['Open this site in Safari', 'Tap Share ⎙ at the bottom', 'Choose “Add to Home Screen”', 'Open Najhin from your home screen — full screen, offline, opens shared videos']
    : asset.platform === 'android'
      ? ['Open this site in Chrome', 'Tap ⋮ → “Install app” (or “Add to Home screen”)', 'Confirm — Najhin appears in your app drawer', 'Share videos from Gallery → Najhin to import them']
      : ['Open /app in Chrome or Edge', 'Click the ⊕ “Install Najhin” icon in the address bar', 'Najhin opens in its own window and handles .mp4/.mov files'];
  const title = asset.kind === 'store' ? `${asset.label} listing isn't live yet` : `${asset.label} isn't published yet`;
  const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(asset.label)} — not published yet · Najhin</title><link rel="icon" href="/static/favicon.svg">
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0b12;color:#e4e4ea;font:15px/1.5 Inter,system-ui,sans-serif}
main{max-width:560px;padding:32px;border:1px solid #ffffff1a;border-radius:18px;background:#ffffff08;backdrop-filter:blur(12px);margin:16px}
h1{font-size:22px;margin:0 0 8px}p{color:#a1a1aa;margin:6px 0}code{background:#0006;padding:2px 6px;border-radius:6px;font-size:13px}
a.btn{display:block;margin-top:10px;padding:12px 16px;border-radius:12px;text-decoration:none;color:#fff;border:1px solid #ffffff22;background:#ffffff0d}
a.btn.p{background:linear-gradient(135deg,#6366f1,#a855f7);border:0;font-weight:600}.tag{display:inline-block;font-size:11px;padding:2px 8px;border-radius:999px;background:#f59e0b22;color:#fbbf24;border:1px solid #f59e0b44}
small{display:block;margin-top:14px;color:#71717a}</style></head><body><main>
<span class="tag">Coming soon</span><h1>${esc(title)}</h1>
<p>${asset.kind === 'store' ? 'The store listing' : `The <code>${esc(asset.file)}</code> build`} for Najhin <b>${esc(m.tag)}</b> isn't available yet, so we didn't send you to a broken link.</p>
<p>${esc(asset.requirements)}</p>
${alts.map(a => `<a class="btn${a.primary ? ' p' : ''}" href="${esc(a.href)}">${esc(a.label)} →</a>`).join('')}
<details style="margin-top:14px"><summary style="cursor:pointer;color:#c7d2fe">Install Najhin as an app on this device (no store needed)</summary><ol style="margin:8px 0 0 18px;color:#a1a1aa;font-size:13px">${steps.map(x => `<li>${esc(x)}</li>`).join('')}</ol></details>
<small>Expected location: <code>${esc(asset.url)}</code><br>Re-checked every 5 minutes; once live, <code>${esc(origin)}/download/${asset.key}</code> downloads it directly.</small>
</main></body></html>`;
}

/** Friendly 404 for any unknown path — the site must never dead-end a visitor. */
export function notFoundPage(path: string): string {
  const esc = (x: string) => x.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Page not found · Najhin</title><link rel="icon" href="/static/favicon.svg">
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0b12;color:#e4e4ea;font:15px/1.5 Inter,system-ui,sans-serif}main{max-width:520px;padding:32px;border:1px solid #ffffff1a;border-radius:18px;background:#ffffff08;margin:16px}h1{font-size:22px;margin:0 0 8px}p{color:#a1a1aa}code{background:#0006;padding:2px 6px;border-radius:6px;font-size:13px}a.btn{display:block;margin-top:10px;padding:12px 16px;border-radius:12px;text-decoration:none;color:#fff;border:1px solid #ffffff22;background:#ffffff0d}a.btn.p{background:linear-gradient(135deg,#6366f1,#a855f7);border:0;font-weight:600}</style></head>
<body><main><h1>That page doesn't exist</h1><p><code>${esc(path)}</code> isn't a Najhin page. Here's where you probably wanted to go:</p>
<a class="btn p" href="/app">Open the editor (works on this device) →</a><a class="btn" href="/#download">Download Center — desktop, Android, iPhone/iPad →</a><a class="btn" href="/app?install=1">Install Najhin as an app →</a><a class="btn" href="/">Home →</a></main></body></html>`;
}
