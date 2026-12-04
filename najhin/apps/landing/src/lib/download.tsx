/**
 * Download Manager (client side) — the ONLY way landing buttons start a download.
 *
 *  • Reads the verified manifest (`/api/releases`, `live` per asset — HEAD-checked server-side).
 *  • `resolve(key)` returns what the button should do:
 *      - 'direct'  : asset is live → navigate to `/download/<key>` (302 to the real file)
 *      - 'web'     : PWA / web editor → open /app or trigger the install flow
 *      - 'unavailable' : not published → open the Install/Status modal (never a 404)
 *      - 'checking': manifest not loaded yet → open the modal in "checking" state (still never a dead link)
 *  • `beforeinstallprompt` is captured once at module scope so any button can call `promptInstall()`.
 *  • `<DownloadProvider>` hosts the modal; `useDownload()` exposes `start(key)` and `openInstall()`.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { detectPlatform, isAppleSilicon, trackDownload, assetStatus, type AssetKey, type ReleaseAsset, type ReleaseManifest, type Platform } from './releases';
import { InstallModal } from '../components/InstallModal';

/* ---------------- PWA install prompt (captured early, shared) ---------------- */
let deferredPrompt: any = null;
const promptListeners = new Set<() => void>();
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e: Event) => { e.preventDefault(); deferredPrompt = e; promptListeners.forEach(l => l()); });
  window.addEventListener('appinstalled', () => { deferredPrompt = null; promptListeners.forEach(l => l()); try { localStorage.setItem('najhin:installed', '1'); } catch {} });
}
export const canPromptInstall = () => !!deferredPrompt;
export const isStandalone = () => typeof window !== 'undefined' && (matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone === true);
export async function promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  if (!deferredPrompt) return 'unavailable';
  try { deferredPrompt.prompt(); const r = await deferredPrompt.userChoice; if (r.outcome === 'accepted') deferredPrompt = null; return r.outcome; } catch { return 'unavailable'; }
}
export function useInstallPrompt() {
  const [, bump] = useState(0);
  useEffect(() => { const l = () => bump(x => x + 1); promptListeners.add(l); return () => { promptListeners.delete(l); }; }, []);
  return { canPrompt: canPromptInstall(), standalone: isStandalone(), prompt: promptInstall };
}

/* ---------------- resolution ---------------- */
export type Action = { kind: 'direct'; href: string; asset: ReleaseAsset } | { kind: 'web'; href: string } | { kind: 'unavailable'; asset: ReleaseAsset | null; key: AssetKey } | { kind: 'checking'; key: AssetKey };

export function resolveAction(m: ReleaseManifest | null, key: AssetKey): Action {
  if (key === 'pwa' || key === 'ios') return { kind: 'web', href: '/app?install=1' };
  if (!m) return { kind: 'checking', key };
  const a = m.assets[key];
  if (!a) return { kind: 'unavailable', asset: null, key };
  if (assetStatus(a) === 'live') return { kind: 'direct', href: a.href, asset: a };
  return { kind: 'unavailable', asset: a, key };
}

/** Best default target for this visitor (used by Nav / Hero / Final CTA). */
export function preferredKey(platform: Platform, arm = true): AssetKey {
  switch (platform) {
    case 'mac': return arm ? 'macArm' : 'macIntel';
    case 'android': return 'android';
    case 'ios': return 'ios';
    case 'windows': return 'windows';
    default: return 'pwa';
  }
}

/* ---------------- context ---------------- */
interface Ctx {
  manifest: ReleaseManifest | null; error: string | null; platform: Platform; arm: boolean;
  /** Start a download / install for `key`. Returns false when it opened the modal instead of navigating. */
  start: (key: AssetKey, source?: string) => boolean;
  openInstall: (key?: AssetKey, source?: string) => void;
  action: (key: AssetKey) => Action;
  label: (key: AssetKey, fallback: string) => string;
}
const DownloadCtx = createContext<Ctx | null>(null);

export function DownloadProvider({ manifest, error, children }: { manifest: ReleaseManifest | null; error: string | null; children: ReactNode }) {
  const platform = useMemo(detectPlatform, []);
  const [arm, setArm] = useState(true);
  useEffect(() => { if (platform === 'mac') setArm(isAppleSilicon()); }, [platform]);
  const [modal, setModal] = useState<{ key: AssetKey; source?: string } | null>(null);
  // deep link: /#install or ?install=1 on the landing opens the install sheet
  useEffect(() => { const q = new URLSearchParams(location.search); if (location.hash === '#install' || q.get('install') === '1') setModal({ key: preferredKey(platform, arm), source: 'deeplink' }); }, [platform, arm]);

  const action = useCallback((key: AssetKey) => resolveAction(manifest, key), [manifest]);
  const start = useCallback((key: AssetKey, source = 'button') => {
    trackDownload(`${source}:${key}`);
    const a = resolveAction(manifest, key);
    if (a.kind === 'direct') { location.assign(a.href); return true; }
    if (a.kind === 'web') { setModal({ key, source }); return false; }
    setModal({ key, source }); return false;
  }, [manifest]);
  const openInstall = useCallback((key?: AssetKey, source = 'install') => setModal({ key: key ?? preferredKey(platform, arm), source }), [platform, arm]);
  const label = useCallback((key: AssetKey, fallback: string) => {
    const a = resolveAction(manifest, key);
    if (a.kind === 'direct') return fallback;
    if (a.kind === 'checking') return fallback;
    if (a.kind === 'web') return fallback;
    return `${fallback} — coming soon`;
  }, [manifest]);

  const value = useMemo<Ctx>(() => ({ manifest, error, platform, arm, start, openInstall, action, label }), [manifest, error, platform, arm, start, openInstall, action, label]);
  return (
    <DownloadCtx.Provider value={value}>
      {children}
      {modal && <InstallModal manifest={manifest} assetKey={modal.key} platform={platform} onClose={() => setModal(null)} onStart={k => { setModal(null); start(k, 'modal'); }} />}
    </DownloadCtx.Provider>
  );
}

export function useDownload(): Ctx {
  const c = useContext(DownloadCtx);
  if (!c) throw new Error('useDownload outside <DownloadProvider>');
  return c;
}

/** Anchor-compatible props for a download button: real href for middle-click/SEO, JS intercept for the verified flow. */
export function useDownloadLink(key: AssetKey, source: string) {
  const { start, action } = useDownload();
  const a = action(key);
  const href = a.kind === 'direct' ? a.href : a.kind === 'web' ? a.href : `/download/${key}`; // server also never 404s
  return { href, onClick: (e: React.MouseEvent) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return; e.preventDefault(); start(key, source); }, 'data-action': a.kind } as const;
}
