/** Release manifest client + OS detection for the download CTAs. */
import { useEffect, useState } from 'react';

export type AssetKey = 'windows' | 'windowsMsi' | 'macArm' | 'macIntel' | 'macArmZip' | 'macIntelZip' | 'android' | 'androidAab' | 'pwa' | 'ios';
export type AssetKind = 'installer' | 'archive' | 'store' | 'web';
export interface ReleaseAsset {
  key: AssetKey; label: string; platform: 'windows' | 'mac' | 'android' | 'ios' | 'web'; kind: AssetKind;
  file: string; url: string; sizeMB: number; sha256: string; requirements: string;
  tier: 'native' | 'web'; engine: string;
  /** true = published & reachable · false = not published yet · null = unknown (not checked) */
  live: boolean | null;
  /** Always-working internal entry: redirects when live, otherwise shows the "not published yet" page. */
  href: string;
}
export interface ReleaseManifest {
  handler?: string;
  version: string; tag: string; releasedAt: string; channel: string; owner: string; repo: string;
  notesUrl: string; releasesUrl: string; fallbackUrl: string; webAppUrl: string; checkedAt?: string;
  repoLive: boolean | null; notesLive: boolean | null; liveCount: number;
  assets: Record<AssetKey, ReleaseAsset>;
}
/** Human status for a button / badge. */
export const assetStatus = (a?: ReleaseAsset | null): 'live' | 'soon' | 'unknown' => !a ? 'unknown' : a.live === true ? 'live' : a.live === false ? 'soon' : 'unknown';

export type Platform = 'windows' | 'mac' | 'android' | 'ios' | 'other';

export function detectPlatform(): Platform {
  if (typeof navigator === 'undefined') return 'other';
  const p = (navigator as any).userAgentData?.platform ?? navigator.platform ?? '';
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/i.test(ua) || (/Mac/i.test(p) && navigator.maxTouchPoints > 1)) return 'ios';
  if (/Win/i.test(p) || /Windows/i.test(ua)) return 'windows';
  if (/Mac/i.test(p) || /Macintosh|Mac OS X/i.test(ua)) return 'mac';
  return 'other';
}

/** Apple Silicon heuristic: WebGL renderer string mentions "Apple" GPU on M-series. */
export function isAppleSilicon(): boolean {
  try {
    const c = document.createElement('canvas'); const gl = c.getContext('webgl') as WebGLRenderingContext | null; if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info'); const r = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : '';
    return /Apple (M\d|GPU)/i.test(r) || !/Intel|AMD|NVIDIA/i.test(r);
  } catch { return true; }
}

export function useReleases() {
  const [data, setData] = useState<ReleaseManifest | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { fetch('/api/releases').then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); }).then(setData).catch(e => setError(String(e))); }, []);
  return { data, error };
}

/** Fire a lightweight analytics beacon, then let the browser follow the href. */
export function trackDownload(platform: string) {
  try { navigator.sendBeacon?.('/api/health', new Blob([JSON.stringify({ evt: 'download_click', platform, t: Date.now() })], { type: 'application/json' })); } catch {}
}
