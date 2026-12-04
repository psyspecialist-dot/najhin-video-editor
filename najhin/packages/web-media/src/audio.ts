/**
 * Offline audio renderer for exports (faster than real time).
 *
 *  clips → decodeAudioData (once per asset) → per-clip AudioBufferSourceNode
 *       → speed: playbackRate (resample) or WSOLA-style time-stretch (pitch preserved)
 *       → gain × fades × gainDb → OfflineAudioContext mix → Float32 planar → AudioEncoder (AAC/Opus)
 */
import { TICKS_PER_SECOND, type Clip, type Project } from '@najhin/shared-types';

const dbToLin = (db: number) => Math.pow(10, db / 20);

export interface RenderedAudio { buffer: AudioBuffer; sampleRate: number; channels: number }

/** Decode an asset once; cached by asset id for the lifetime of the export. */
export async function decodeAsset(url: string, sampleRate: number, cache: Map<string, AudioBuffer | null>, id: string, onLog?: (l: string) => void): Promise<AudioBuffer | null> {
  if (cache.has(id)) return cache.get(id)!;
  try {
    const res = await fetch(url); const buf = await res.arrayBuffer();
    const ctx = new OfflineAudioContext(2, 1, sampleRate); // decode-only context (no rendering)
    const decoded = await ctx.decodeAudioData(buf);
    cache.set(id, decoded); return decoded;
  } catch (e) { onLog?.(`audio decode skipped (${id}): ${(e as Error).message}`); cache.set(id, null); return null; }
}

/**
 * Granular OLA time-stretch (pitch preserved). factor > 1 = faster (shorter). Hann-windowed 46 ms grains,
 * output hop = grain/2, input hop = output hop × factor. Good for speech & screencast audio at 0.5–4×.
 */
export function timeStretch(src: AudioBuffer, factor: number, ctx: BaseAudioContext): AudioBuffer {
  if (Math.abs(factor - 1) < 1e-4) return src;
  const sr = src.sampleRate; const grain = Math.round(sr * 0.046); const hopOut = grain >> 1; const hopIn = hopOut * factor;
  const outLen = Math.max(1, Math.floor(src.length / factor));
  const out = ctx.createBuffer(src.numberOfChannels, outLen, sr);
  const win = new Float32Array(grain); for (let i = 0; i < grain; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (grain - 1));
  for (let ch = 0; ch < src.numberOfChannels; ch++) {
    const x = src.getChannelData(ch), y = out.getChannelData(ch); const norm = new Float32Array(outLen);
    for (let o = 0, k = 0; o < outLen; o += hopOut, k++) {
      const iStart = Math.floor(k * hopIn); if (iStart >= x.length) break;
      for (let j = 0; j < grain && o + j < outLen && iStart + j < x.length; j++) { y[o + j] += x[iStart + j] * win[j]; norm[o + j] += win[j]; }
    }
    for (let i = 0; i < outLen; i++) if (norm[i] > 1e-6) y[i] /= norm[i];
  }
  return out;
}

/** Render the whole mix for [start,end) ticks. Returns null when no clip has audio. */
export async function renderAudioMix(project: Project, start: number, end: number, mediaUrl: (p: string) => string, sampleRate = 48000, onLog?: (l: string) => void, onProgress?: (p: number) => void): Promise<RenderedAudio | null> {
  const total = Math.max(1, end - start); const totalSec = total / TICKS_PER_SECOND;
  const anySolo = Object.values(project.tracks).some(t => t.solo);
  const clips = Object.values(project.clips).filter(c => {
    const t = project.tracks[c.trackId]; const a = c.assetId ? project.assets[c.assetId] : undefined;
    return a && a.hasAudio && !c.muted && !t.muted && !t.hidden && !(anySolo && !t.solo) && c.startTicks < end && c.startTicks + c.durationTicks > start;
  });
  if (!clips.length) return null;
  // 2 ch × f32 × 48 kHz = 384 KB per second of mix; cap the offline buffer so a mistaken multi-hour span cannot OOM the tab.
  if (totalSec * sampleRate * 2 * 4 > 1.5 * 1024 ** 3) throw new Error(`Audio mix of ${(totalSec / 60).toFixed(0)} min exceeds the browser memory budget — export a shorter range or use the desktop app`);
  const ctx = new OfflineAudioContext(2, Math.ceil(totalSec * sampleRate), sampleRate);
  const cache = new Map<string, AudioBuffer | null>(); let done = 0;
  for (const c of clips) {
    const asset = project.assets[c.assetId!];
    const decoded = await decodeAsset(mediaUrl(asset.path), sampleRate, cache, asset.id, onLog);
    done++; onProgress?.(done / clips.length);
    if (!decoded) continue;
    const srcIn = c.sourceInTicks / TICKS_PER_SECOND; const tlStart = (c.startTicks - start) / TICKS_PER_SECOND; const dur = c.durationTicks / TICKS_PER_SECOND;
    const node = ctx.createBufferSource();
    const preserve = c.preservePitch !== false;
    if (Math.abs(c.speed - 1) > 1e-4 && preserve) {
      // stretch only the used slice to keep memory bounded
      const sliceLen = Math.min(decoded.length - Math.floor(srcIn * decoded.sampleRate), Math.ceil(dur * c.speed * decoded.sampleRate));
      const slice = ctx.createBuffer(decoded.numberOfChannels, Math.max(1, sliceLen), decoded.sampleRate);
      for (let ch = 0; ch < decoded.numberOfChannels; ch++) slice.copyToChannel(decoded.getChannelData(ch).subarray(Math.floor(srcIn * decoded.sampleRate), Math.floor(srcIn * decoded.sampleRate) + sliceLen), ch);
      node.buffer = timeStretch(slice, c.speed, ctx);
      node.start(Math.max(0, tlStart), Math.max(0, -tlStart), dur + Math.min(0, tlStart));
    } else {
      node.buffer = decoded; node.playbackRate.value = c.speed;
      const offset = srcIn + Math.max(0, -tlStart) * c.speed;
      node.start(Math.max(0, tlStart), offset, (dur + Math.min(0, tlStart)) * c.speed);
    }
    const g = ctx.createGain(); const base = c.volume * dbToLin(c.audioFx?.gainDb ?? 0);
    const t0 = Math.max(0, tlStart), t1 = Math.min(totalSec, tlStart + dur);
    g.gain.setValueAtTime(c.fadeInTicks > 0 && tlStart >= 0 ? 0 : base, t0);
    if (c.fadeInTicks > 0 && tlStart >= 0) g.gain.linearRampToValueAtTime(base, t0 + c.fadeInTicks / TICKS_PER_SECOND);
    if (c.fadeOutTicks > 0) { const fo = t1 - c.fadeOutTicks / TICKS_PER_SECOND; if (fo > t0) { g.gain.setValueAtTime(base, fo); g.gain.linearRampToValueAtTime(0, t1); } }
    node.connect(g); g.connect(ctx.destination);
  }
  const buffer = await ctx.startRendering();
  return { buffer, sampleRate, channels: 2 };
}

/** Encode an AudioBuffer with WebCodecs. Returns the codec actually used, or null if AudioEncoder is unavailable. */
export async function encodeAudio(audio: RenderedAudio, bitrate: number, prefer: 'aac' | 'opus', onChunk: (chunk: EncodedAudioChunk, meta?: EncodedAudioChunkMetadata) => void): Promise<'aac' | 'opus' | null> {
  if (typeof AudioEncoder === 'undefined') return null;
  const tryCodecs: { id: 'aac' | 'opus'; codec: string }[] = prefer === 'aac' ? [{ id: 'aac', codec: 'mp4a.40.2' }, { id: 'opus', codec: 'opus' }] : [{ id: 'opus', codec: 'opus' }, { id: 'aac', codec: 'mp4a.40.2' }];
  for (const c of tryCodecs) {
    const cfg: AudioEncoderConfig = { codec: c.codec, sampleRate: audio.sampleRate, numberOfChannels: audio.channels, bitrate };
    const ok = await AudioEncoder.isConfigSupported(cfg).then(r => r.supported).catch(() => false); if (!ok) continue;
    const enc = new AudioEncoder({ output: onChunk, error: e => console.error('[najhin] audio encoder', e) });
    enc.configure(cfg);
    const frames = 1024 * 20; const n = audio.buffer.length; const planar = new Float32Array(frames * audio.channels);
    for (let i = 0; i < n; i += frames) {
      const len = Math.min(frames, n - i);
      for (let ch = 0; ch < audio.channels; ch++) planar.set(audio.buffer.getChannelData(ch).subarray(i, i + len), ch * len);
      const data = new AudioData({ format: 'f32-planar', sampleRate: audio.sampleRate, numberOfFrames: len, numberOfChannels: audio.channels, timestamp: Math.round((i / audio.sampleRate) * 1e6), data: planar.subarray(0, len * audio.channels) });
      enc.encode(data); data.close();
      if (enc.encodeQueueSize > 16) await new Promise(r => setTimeout(r, 2));
    }
    await enc.flush(); enc.close();
    return c.id;
  }
  return null;
}
export type { Clip };
