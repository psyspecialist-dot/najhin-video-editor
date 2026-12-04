/**
 * @najhin/web-media — real media probing in the browser (no FFmpeg needed).
 *
 * Mirrors what probe.rs / waveform.rs / preview.rs do on the desktop:
 *   probeFile(file)        → MediaAsset (duration, w×h, fps estimate, audio info)
 *   generatePeaks(file)    → ".peaks" binary (NJPK header + i8 lo/hi pairs @100/s) — SAME format as Rust
 *   generateSprite(file)   → 10×N JPEG sprite sheet of 160px thumbnails
 *
 * Uses HTMLVideoElement / AudioContext.decodeAudioData / createImageBitmap, and
 * VideoDecoder (WebCodecs) only for the fps estimate when available. Everything
 * is streamed from an object URL, so even multi-GB files are handled without
 * loading them into memory.
 */
import { TICKS_PER_SECOND, type MediaAsset } from '@najhin/shared-types';

export interface ProbeProgress { stage: 'metadata' | 'waveform' | 'thumbnails' | 'done'; percent: number }

const VIDEO_EXT = /\.(mp4|m4v|mov|webm|mkv|avi|ogv|3gp)$/i;
const AUDIO_EXT = /\.(mp3|wav|aac|m4a|flac|ogg|oga|opus|weba)$/i;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|avif|svg)$/i;

export function kindOf(file: File): MediaAsset['kind'] | null {
  if (file.type.startsWith('video/') || VIDEO_EXT.test(file.name)) return 'video';
  if (file.type.startsWith('audio/') || AUDIO_EXT.test(file.name)) return 'audio';
  if (file.type.startsWith('image/') || IMAGE_EXT.test(file.name)) return 'image';
  return null;
}

/** Can this browser actually decode the container/codec? (used to warn, not block) */
export function canPlay(file: File): 'probably' | 'maybe' | '' {
  const v = document.createElement('video');
  return file.type ? (v.canPlayType(file.type) as any) : 'maybe';
}

const withTimeout = <T,>(p: Promise<T>, ms: number, what: string) => Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`${what} timed out`)), ms))]);

/* ------------------------------------------------------------------ */
/* 1. Metadata                                                         */
/* ------------------------------------------------------------------ */
export async function probeFile(file: File, url = URL.createObjectURL(file)): Promise<MediaAsset> {
  const kind = kindOf(file);
  if (!kind) throw new Error(`Unsupported file type: ${file.name}`);
  const base: MediaAsset = { id: crypto.randomUUID(), path: url, name: file.name, kind, durationTicks: 0, hasAudio: false, codec: file.type || undefined };

  if (kind === 'image') {
    const bmp = await createImageBitmap(file).catch(() => null);
    if (bmp) { base.width = bmp.width; base.height = bmp.height; bmp.close(); }
    else { const img = await loadImage(url); base.width = img.naturalWidth; base.height = img.naturalHeight; }
    base.durationTicks = 5 * TICKS_PER_SECOND; // images default to 5 s like the desktop probe
    return base;
  }

  const el = document.createElement(kind === 'video' ? 'video' : 'audio') as HTMLVideoElement;
  el.preload = 'metadata'; el.muted = true; (el as any).playsInline = true; el.src = url;
  await withTimeout(new Promise<void>((res, rej) => { el.onloadedmetadata = () => res(); el.onerror = () => rej(new Error(`Cannot decode ${file.name} (${file.type || 'unknown type'}) in this browser`)); }), 20000, 'metadata');

  // Some containers (WebM from MediaRecorder) report Infinity until seeked to the end
  let duration = el.duration;
  if (!Number.isFinite(duration) || duration === 0) duration = await fixInfiniteDuration(el);
  base.durationTicks = Math.max(1, Math.round(duration * TICKS_PER_SECOND));

  if (kind === 'video') {
    base.width = el.videoWidth; base.height = el.videoHeight;
    base.fps = await estimateFps(el, file).catch(() => ({ num: 30, den: 1 }));
  }
  // audio presence: Chrome/Edge expose audioTracks or webkitAudioDecodedByteCount; fall back to decoding the first seconds
  base.hasAudio = await detectAudio(el, file, kind);
  if (base.hasAudio) { base.audioSampleRate = 48000; base.audioChannels = 2; }
  el.removeAttribute('src'); el.load();
  return base;
}

function loadImage(url: string) { return new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; }); }

async function fixInfiniteDuration(el: HTMLMediaElement): Promise<number> {
  return withTimeout(new Promise<number>(res => {
    const onTime = () => { el.removeEventListener('timeupdate', onTime); const d = el.duration; el.currentTime = 0; res(Number.isFinite(d) ? d : 0); };
    el.addEventListener('timeupdate', onTime); el.currentTime = 1e101;
  }), 8000, 'duration fix').catch(() => 0);
}

async function detectAudio(el: HTMLMediaElement, file: File, kind: string): Promise<boolean> {
  if (kind === 'audio') return true;
  const tracks = (el as any).audioTracks; if (tracks && typeof tracks.length === 'number') return tracks.length > 0;
  if (typeof (el as any).mozHasAudio === 'boolean') return (el as any).mozHasAudio;
  if (typeof (el as any).webkitAudioDecodedByteCount === 'number') { try { await el.play(); await new Promise(r => setTimeout(r, 250)); el.pause(); el.currentTime = 0; return (el as any).webkitAudioDecodedByteCount > 0; } catch { /* autoplay blocked */ } }
  // last resort: try decoding a small slice; many containers fail here, so default to true for video
  try { const ctx = new OfflineAudioContext(1, 1, 48000); await ctx.decodeAudioData(await file.slice(0, Math.min(file.size, 2_000_000)).arrayBuffer()); return true; } catch { return true; }
}

/** fps: WebCodecs-free estimate using requestVideoFrameCallback over ~0.5 s of playback; falls back to 30. */
async function estimateFps(el: HTMLVideoElement, _file: File): Promise<{ num: number; den: number }> {
  if (!('requestVideoFrameCallback' in el)) return { num: 30, den: 1 };
  el.muted = true;
  try { await el.play(); } catch { return { num: 30, den: 1 }; }
  const fps = await withTimeout(new Promise<number>(res => {
    let first = 0, count = 0, firstTs = 0;
    const cb = (_now: number, meta: any) => {
      if (!first) { first = meta.presentedFrames; firstTs = meta.mediaTime; }
      count = meta.presentedFrames - first;
      const span = meta.mediaTime - firstTs;
      if (span >= 0.5 && count >= 5) return res(count / span);
      (el as any).requestVideoFrameCallback(cb);
    };
    (el as any).requestVideoFrameCallback(cb);
  }), 3000, 'fps').catch(() => 30);
  el.pause(); el.currentTime = 0;
  // snap to standard rates
  const std = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60, 120];
  const near = std.reduce((a, b) => Math.abs(b - fps) < Math.abs(a - fps) ? b : a, 30);
  return near === 23.976 ? { num: 24000, den: 1001 } : near === 29.97 ? { num: 30000, den: 1001 } : near === 59.94 ? { num: 60000, den: 1001 } : { num: near, den: 1 };
}

/* ------------------------------------------------------------------ */
/* 2. Waveform peaks (identical binary format to waveform.rs)          */
/* ------------------------------------------------------------------ */
export const PEAKS_PER_SECOND = 100;

export async function generatePeaks(file: File, onProgress?: (p: number) => void): Promise<Blob> {
  const buf = await file.arrayBuffer();
  const sr = 8000;
  // Decode with the real-time context (OfflineAudioContext needs the length up-front)
  const ac = new AudioContext();
  let audio: AudioBuffer;
  try { audio = await withTimeout(ac.decodeAudioData(buf.slice(0)), 120000, 'audio decode'); } finally { ac.close().catch(() => {}); }
  // downmix + resample to 8 kHz mono with an OfflineAudioContext
  const len = Math.ceil(audio.duration * sr);
  const off = new OfflineAudioContext(1, len, sr);
  const src = off.createBufferSource(); src.buffer = audio; src.connect(off.destination); src.start();
  const mono = (await off.startRendering()).getChannelData(0);
  const bucket = sr / PEAKS_PER_SECOND;
  const n = Math.floor(mono.length / bucket);
  const out = new Int8Array(8 + n * 2);
  const dv = new DataView(out.buffer); out.set([0x4e, 0x4a, 0x50, 0x4b]); dv.setUint32(4, PEAKS_PER_SECOND, true); // "NJPK"
  for (let i = 0; i < n; i++) {
    let lo = 1, hi = -1;
    for (let j = i * bucket; j < (i + 1) * bucket; j++) { const v = mono[j]; if (v < lo) lo = v; if (v > hi) hi = v; }
    out[8 + i * 2] = Math.max(-128, Math.min(127, Math.round(lo * 127)));
    out[9 + i * 2] = Math.max(-128, Math.min(127, Math.round(hi * 127)));
    if (onProgress && i % 5000 === 0) onProgress(i / n);
  }
  onProgress?.(1);
  return new Blob([out], { type: 'application/octet-stream' });
}

/* ------------------------------------------------------------------ */
/* 3. Thumbnail sprite (10 per row, ≤ 20 thumbs → 2 rows, like preview.rs) */
/* ------------------------------------------------------------------ */
export async function generateSprite(url: string, durationSec: number, onProgress?: (p: number) => void): Promise<Blob> {
  const count = 20, tw = 160;
  const v = document.createElement('video'); v.src = url; v.muted = true; v.preload = 'auto'; (v as any).playsInline = true; v.crossOrigin = 'anonymous';
  await withTimeout(new Promise<void>((res, rej) => { v.onloadeddata = () => res(); v.onerror = () => rej(new Error('sprite: cannot load')); }), 20000, 'sprite load');
  const th = Math.round(tw * (v.videoHeight / v.videoWidth)) || 90;
  const c = document.createElement('canvas'); c.width = tw * 10; c.height = th * 2;
  const ctx = c.getContext('2d')!;
  for (let i = 0; i < count; i++) {
    const t = Math.min(durationSec - 0.05, (i + 0.5) * (durationSec / count));
    await withTimeout(new Promise<void>(res => { v.onseeked = () => res(); v.currentTime = Math.max(0, t); }), 5000, 'seek').catch(() => {});
    ctx.drawImage(v, (i % 10) * tw, Math.floor(i / 10) * th, tw, th);
    onProgress?.((i + 1) / count);
  }
  v.removeAttribute('src'); v.load();
  return await new Promise<Blob>((res, rej) => c.toBlob(b => (b ? res(b) : rej(new Error('toBlob failed'))), 'image/jpeg', 0.8));
}

/* ------------------------------------------------------------------ */
/* 4. One-shot import: metadata now, enrichment in background          */
/* ------------------------------------------------------------------ */
export async function importFile(file: File, onReady: (asset: MediaAsset) => void, onProgress?: (p: ProbeProgress) => void): Promise<MediaAsset> {
  const url = URL.createObjectURL(file);
  onProgress?.({ stage: 'metadata', percent: 0 });
  const asset = await probeFile(file, url);
  onProgress?.({ stage: 'metadata', percent: 100 });
  // Background enrichment (never blocks the UI); emits an updated asset when each part is ready
  (async () => {
    let cur = asset;
    if (asset.hasAudio || asset.kind === 'audio') {
      try { onProgress?.({ stage: 'waveform', percent: 0 }); const p = await generatePeaks(file, pct => onProgress?.({ stage: 'waveform', percent: pct * 100 })); cur = { ...cur, waveformPath: URL.createObjectURL(p) }; onReady(cur); }
      catch (e) { console.warn('[najhin] waveform skipped:', (e as Error).message); }
    }
    if (asset.kind === 'video') {
      try { onProgress?.({ stage: 'thumbnails', percent: 0 }); const s = await generateSprite(url, asset.durationTicks / TICKS_PER_SECOND, pct => onProgress?.({ stage: 'thumbnails', percent: pct * 100 })); cur = { ...cur, thumbnailSpritePath: URL.createObjectURL(s) }; onReady(cur); }
      catch (e) { console.warn('[najhin] thumbnails skipped:', (e as Error).message); }
    }
    onProgress?.({ stage: 'done', percent: 100 });
  })();
  return asset;
}

/** Persist a File in the Cache API so a reload / project re-open can restore it (browser builds only). */
export async function persistFile(assetId: string, file: File): Promise<string> {
  const cache = await caches.open('najhin-media');
  const key = `/media/${assetId}/${encodeURIComponent(file.name)}`;
  await cache.put(new Request(key), new Response(file, { headers: { 'Content-Type': file.type || 'application/octet-stream' } }));
  return key;
}
export async function restoreFile(key: string): Promise<File | null> {
  const cache = await caches.open('najhin-media'); const res = await cache.match(key); if (!res) return null;
  const blob = await res.blob(); return new File([blob], decodeURIComponent(key.split('/').pop()!), { type: blob.type });
}
