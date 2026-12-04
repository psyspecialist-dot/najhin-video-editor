/**
 * Preferences store (Settings/Preferences modal). Persisted in localStorage (browser) and
 * mirrored to the Tauri app-data dir on desktop via `native.savePrefs`. Tiny external store
 * consumed with useSyncExternalStore so every panel re-renders when a pref changes.
 */
import { useSyncExternalStore } from 'react';
import type { HwEncoder } from '@najhin/shared-types';

export type Theme = 'dark' | 'light' | 'system';

export interface Prefs {
  theme: Theme;
  accent: string;
  language: 'en' | 'fr' | 'ar';
  /* project */
  autoSave: boolean;
  autoSaveIntervalSec: number;
  autoSaveVersions: number;
  defaultProjectDir: string;
  defaultExportDir: string;
  defaultRecordingDir: string;
  defaultCanvas: { width: number; height: number };
  defaultFps: number;
  /* editing */
  defaultAnnotationSec: number;
  defaultTransitionSec: number;
  defaultImageSec: number;
  snapByDefault: boolean;
  rippleByDefault: boolean;
  thumbnailsOnClips: boolean;
  waveformsOnClips: boolean;
  confirmDeleteTrack: boolean;
  /* playback */
  previewQuality: 'full' | 'half' | 'quarter';
  loopPlayback: boolean;
  pauseOnEdit: boolean;
  /* hardware */
  hwDecode: boolean;
  hwEncoder: HwEncoder;
  proxy4k: boolean;
  gpuPreview: boolean;
  /* recorder */
  recCountdown: 0 | 3 | 5 | 10;
  recFps: 30 | 60;
  recSystemAudio: boolean;
  recMic: boolean;
  recCursor: boolean;
  recCursorTelemetry: boolean;
  recMinimizeOnStart: boolean;
  /* shortcuts: command id → key combo (see shortcuts.ts for defaults) */
  shortcuts: Record<string, string>;
  /* misc */
  showWelcome: boolean;
  recentProjects: { path: string; name: string; at: number }[];
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
export const DEFAULT_PREFS: Prefs = {
  theme: 'dark', accent: '#4f8cf0', language: 'en',
  autoSave: true, autoSaveIntervalSec: 120, autoSaveVersions: 5,
  defaultProjectDir: isMac ? '~/Movies/Najhin' : '~/Videos/Najhin', defaultExportDir: isMac ? '~/Movies' : '~/Videos', defaultRecordingDir: isMac ? '~/Movies/Najhin/Recordings' : '~/Videos/Najhin/Recordings',
  defaultCanvas: { width: 1920, height: 1080 }, defaultFps: 30,
  defaultAnnotationSec: 4, defaultTransitionSec: 1, defaultImageSec: 5, snapByDefault: true, rippleByDefault: false, thumbnailsOnClips: true, waveformsOnClips: true, confirmDeleteTrack: true,
  previewQuality: 'full', loopPlayback: false, pauseOnEdit: true,
  hwDecode: true, hwEncoder: 'auto', proxy4k: true, gpuPreview: true,
  recCountdown: 3, recFps: 30, recSystemAudio: true, recMic: true, recCursor: true, recCursorTelemetry: true, recMinimizeOnStart: true,
  shortcuts: {}, showWelcome: true, recentProjects: [],
};

const KEY = 'najhin:prefs:v1';
type Listener = () => void;
let prefs: Prefs = load();
const listeners = new Set<Listener>();

function load(): Prefs {
  try { const raw = localStorage.getItem(KEY); if (raw) return { ...DEFAULT_PREFS, ...JSON.parse(raw), defaultCanvas: { ...DEFAULT_PREFS.defaultCanvas, ...(JSON.parse(raw).defaultCanvas ?? {}) } }; } catch { /* ignore */ }
  return { ...DEFAULT_PREFS };
}
function persist() { try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch { /* quota */ } }

export const getPrefs = () => prefs;
export function setPrefs(patch: Partial<Prefs>) { prefs = { ...prefs, ...patch }; persist(); listeners.forEach(l => l()); applyTheme(); }
export function resetPrefs() { prefs = { ...DEFAULT_PREFS }; persist(); listeners.forEach(l => l()); applyTheme(); }
export function subscribePrefs(l: Listener) { listeners.add(l); return () => { listeners.delete(l); }; }
export function usePrefs(): Prefs { return useSyncExternalStore(subscribePrefs, getPrefs, getPrefs); }
export function addRecentProject(path: string, name: string) {
  const list = [{ path, name, at: Date.now() }, ...prefs.recentProjects.filter(r => r.path !== path)].slice(0, 10);
  setPrefs({ recentProjects: list });
}

/** Apply theme + accent to the document root (CSS variables in styles.css). */
export function applyTheme() {
  if (typeof document === 'undefined') return;
  const sys = window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  const t = prefs.theme === 'system' ? sys : prefs.theme;
  document.documentElement.dataset.theme = t;
  document.documentElement.style.setProperty('--accent', prefs.accent);
  // derive a darker accent for hover states
  const m = prefs.accent.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (m) { const [r, g, b] = [m[1], m[2], m[3]].map(h => Math.max(0, Math.round(parseInt(h, 16) * 0.8))); document.documentElement.style.setProperty('--accent2', `rgb(${r},${g},${b})`); }
}
if (typeof window !== 'undefined') { applyTheme(); window.matchMedia?.('(prefers-color-scheme: light)').addEventListener?.('change', applyTheme); }
