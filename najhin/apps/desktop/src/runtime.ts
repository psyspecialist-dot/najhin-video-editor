/**
 * Runtime gate — the ONE place that answers "where are we running?".
 *
 *   native-desktop  Tauri shell on Windows / macOS / Linux  → Rust + FFmpeg sidecar (HW encoders), OS dialogs, direct disk I/O
 *   native-mobile   Tauri shell on Android / iOS            → native WebView (no browser chrome), OS pickers, in-app WebCodecs engine
 *   web             a browser tab / installed PWA            → web-media engines (fallback tier)
 *
 * Browser-only machinery (service worker, install banner, MediaRecorder fallback, IndexedDB persistence of files,
 * encoder probing with VideoEncoder.isConfigSupported) is gated on `isWeb` so the standalone apps never run it.
 */
export type RuntimeKind = 'native-desktop' | 'native-mobile' | 'web';

const w = typeof window !== 'undefined' ? (window as any) : undefined;
export const isTauri: boolean = !!w && '__TAURI_INTERNALS__' in w;
const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
const mobileOS = /Android|iPhone|iPad|iPod/i.test(ua) || (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1 && /Macintosh/.test(ua) && isTauri);

export const runtimeKind: RuntimeKind = isTauri ? (mobileOS ? 'native-mobile' : 'native-desktop') : 'web';
export const isNative = runtimeKind !== 'web';
export const isNativeDesktop = runtimeKind === 'native-desktop';
export const isNativeMobile = runtimeKind === 'native-mobile';
export const isWeb = runtimeKind === 'web';

/** Which export engine the UI should expect from `native.startExport`. */
export const exportEngine: 'ffmpeg' | 'webcodecs' = isNativeDesktop ? 'ffmpeg' : 'webcodecs';

/** Human label for About / Export dialog. */
export const runtimeLabel = isNativeDesktop ? 'Native app · Rust + FFmpeg sidecar' : isNativeMobile ? 'Native app · WebView + WebCodecs' : 'Web runtime · browser engines';

/** Things that must never happen inside the standalone apps. */
export const webOnly = {
  serviceWorker: isWeb,
  installBanner: isWeb,
  mediaRecorderFallback: isWeb,
  indexedDbFilePersistence: isWeb,
  encoderProbe: isWeb,          // native-desktop asks ffmpeg; native-mobile uses WebCodecs directly
} as const;
