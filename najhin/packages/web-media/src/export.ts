/**
 * Export engine (web runtime) — faster than real time, no FFmpeg needed.
 *
 *  PRIMARY  (WebCodecs, Chrome/Edge/Safari 16.4+/Firefox 130+):
 *    sources  ─▶ mp4box demux → VideoDecoder (hardware ▸ software), frame-exact, no media clock  (decode.ts)
 *             ─▶ (fallback) <video> element scanned at scanRate× with requestVideoFrameCallback
 *    timeline ─▶ compositor (canvas 2D, same draw order as the Preview)
 *             ─▶ VideoFrame → VideoEncoder (H.264 hardware ▸ VP9 ▸ VP8)  ─▶ mp4-muxer / webm-muxer
 *    clips    ─▶ decodeAudioData → OfflineAudioContext mix (speed via time-stretch or resample, gain, fades)
 *             ─▶ AudioEncoder (AAC ▸ Opus)                               ─▶ same muxer
 *    Video sources are scanned at `scanRate`× real time (default 4×, auto-reduced if the decoder drops frames);
 *    segments without video (images, titles, annotations) render at full CPU/GPU speed.
 *    Progress: exact frame count = ceil(duration × fps) of the project/range — nothing else.
 *
 *  FALLBACK (MediaRecorder, real-time paced): used only when VideoEncoder is unavailable.
 */
import { TICKS_PER_SECOND, type Clip, type MediaAsset, type Project, type Track } from '@najhin/shared-types';
import { Muxer as Mp4Muxer, ArrayBufferTarget as Mp4Target } from 'mp4-muxer';
import { Muxer as WebmMuxer, ArrayBufferTarget as WebmTarget } from 'webm-muxer';
import { renderAudioMix, encodeAudio } from './audio';
import { DecodedSource, type FrameSource } from './decode';

export interface WebExportOptions {
  width: number; height: number; fps: number;
  videoBitsPerSecond?: number; audioBitsPerSecond?: number;
  /** Preferred container; the encoder picks the first supported codec for it. */
  container?: 'mp4' | 'webm';
  mimeType?: string;
  rangeTicks?: { start: number; end: number };
  /** How many times faster than real time video sources are scanned (1–8). */
  scanRate?: number;
  /** Encoder quality/speed hint → VideoEncoder.latencyMode / bitrate mode */
  encodeSpeed?: 'fast' | 'balanced' | 'quality';
  includeAudio?: boolean;
  /** Resolve an asset path to a fetchable/playable URL (desktop: convertFileSrc). */
  mediaUrl?: (path: string) => string;
  /** false → skip the demux+VideoDecoder path and always scan media elements (debug). */
  decoder?: boolean;
  /** false → never fall back to the real-time MediaRecorder path (native shells: fail loudly instead). Default true. */
  allowMediaRecorder?: boolean;
}
export interface WebExportProgress { percent: number; frame: number; totalFrames: number; fps: number; speed: number; outTimeTicks: number; elapsedMs: number; stage?: string }
export interface WebExportResult { blob: Blob; mimeType: string; durationMs: number; bytes: number; elapsedMs: number; width: number; height: number; engine: 'webcodecs' | 'mediarecorder'; codec: string }

export type MediaEl = HTMLVideoElement | HTMLImageElement | HTMLCanvasElement;
type DrawFn = (ctx: CanvasRenderingContext2D, project: Project, atTicks: number, media: Map<string, MediaEl>) => void;

const MIME_PREFS = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
export function pickExportMime(preferMp4 = true): string {
  const list = preferMp4 ? MIME_PREFS : [...MIME_PREFS.slice(1), MIME_PREFS[0]];
  return list.find(m => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m)) ?? 'video/webm';
}
export const extensionFor = (mime: string) => (mime.includes('mp4') ? 'mp4' : 'webm');
/** Hard ceiling for a single export (web runtime). Desktop/FFmpeg has its own 24 h rail. */
export const MAX_EXPORT_SECONDS = 6 * 3600;
export const hasWebCodecs = () => typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined';

/** Probe what this machine can encode right now (used by the Export dialog's capability box). */
export async function probeEncoders(): Promise<{ engine: 'webcodecs' | 'mediarecorder'; codecs: string[]; hardware: boolean }> {
  if (!hasWebCodecs()) return { engine: 'mediarecorder', codecs: [pickExportMime()], hardware: false };
  const out: string[] = []; let hardware = false;
  for (const c of ['avc1.640028', 'hvc1.1.6.L120.B0', 'vp09.00.10.08', 'av01.0.08M.08', 'vp8']) {
    const r = await VideoEncoder.isConfigSupported({ codec: c, width: 1920, height: 1080, bitrate: 8e6, framerate: 30, hardwareAcceleration: 'prefer-hardware' } as VideoEncoderConfig).catch(() => null);
    if (r?.supported) { out.push(c.split('.')[0]); if (r.config?.hardwareAcceleration === 'prefer-hardware') hardware = true; }
  }
  return { engine: 'webcodecs', codecs: out, hardware };
}

/* ------------------------------------------------------------------ */
/* Video source wrapper: plays at scanRate× and tells us when a given  */
/* source time has actually been presented (rVFC) so every output      */
/* frame gets the right picture — deterministic, not wall-clock paced. */
/* ------------------------------------------------------------------ */
class VideoSource implements FrameSource {
  label = 'media element'; el: HTMLVideoElement; presented = -1; private waiters: { t: number; res: () => void }[] = []; private stalls = 0; rate = 4;
  constructor(url: string, private onLog?: (l: string) => void) {
    const el: HTMLVideoElement = document.createElement('video'); this.el = el;
    el.src = url; el.muted = true; el.preload = 'auto'; el.crossOrigin = 'anonymous'; (el as any).playsInline = true; (el as any).disableRemotePlayback = true;
    const anyEl = el as any;
    const tick = (_n: number, meta: any) => { this.presented = meta.mediaTime; this.flush(); if (!el.ended) anyEl.requestVideoFrameCallback(tick); };
    if (typeof anyEl.requestVideoFrameCallback === 'function') anyEl.requestVideoFrameCallback(tick);
    else el.addEventListener('timeupdate', () => { this.presented = el.currentTime; this.flush(); });
  }
  async load() { await new Promise<void>((res, rej) => { this.el.onloadeddata = () => res(); this.el.onerror = () => rej(new Error('cannot decode source')); setTimeout(() => res(), 15000); }); }
  private flush() { this.waiters = this.waiters.filter(w => { if (this.presented >= w.t) { w.res(); return false; } return true; }); }
  /** Make sure the frame for `local` seconds is presented. Seeks for jumps, plays at `rate × speed` for continuous runs. */
  async ensure(local: number, speed: number, frameDur: number): Promise<void> {
    const tol = Math.max(frameDur * 0.5, 0.008);
    const cur = this.presented >= 0 ? this.presented : this.el.currentTime;
    if (Math.abs(cur - local) <= tol) return;
    if (local < cur - tol || local > cur + 1.0 || this.el.paused && Math.abs(local - cur) > tol * 4) {
      // jump: accurate seek (decoder restarts from the previous keyframe)
      this.el.pause();
      await new Promise<void>(res => { const done = () => { this.el.removeEventListener('seeked', done); res(); }; this.el.addEventListener('seeked', done); this.el.currentTime = local; setTimeout(done, 2000); });
      this.presented = this.el.currentTime; return;
    }
    // continuous: play forward at scanRate × clip speed and wait until the needed time was presented.
    // NOTE: dropped *compositor* frames are expected at high rates (240 fps content on a 60 Hz display) — they
    // are NOT a decoder problem, so we only back off when a wait actually times out (decoder can't keep up).
    const want = Math.min(16, Math.max(0.0625, speed * this.rate));
    if (this.el.playbackRate !== want) this.el.playbackRate = want;
    if (this.el.paused) await this.el.play().catch(() => {});
    const ok = await new Promise<boolean>(res => { this.waiters.push({ t: local - tol, res: () => res(true) }); setTimeout(() => res(false), 700); });
    if (!ok) { this.stalls++; if (this.stalls >= 3 && this.rate > 1) { this.rate = Math.max(1, this.rate / 2); this.stalls = 0; this.onLog?.(`decoder stalled → scan rate reduced to ${this.rate}×`); } if (Math.abs((this.presented >= 0 ? this.presented : this.el.currentTime) - local) > 0.5) { this.el.pause(); await new Promise<void>(r => { const d = () => { this.el.removeEventListener('seeked', d); r(); }; this.el.addEventListener('seeked', d); this.el.currentTime = local; setTimeout(d, 1500); }); } }
    else this.stalls = Math.max(0, this.stalls - 1);
  }
  pause() { if (!this.el.paused) this.el.pause(); }
  dispose() { this.el.pause(); this.el.removeAttribute('src'); this.el.load(); }
}

export class WebExporter {
  private cancelled = false;
  private recorder?: MediaRecorder;
  private audioCtx?: AudioContext;
  private encoder?: VideoEncoder;

  constructor(private project: Project, private draw: DrawFn, private opts: WebExportOptions, private onProgress: (p: WebExportProgress) => void, private onLog?: (line: string) => void) {}

  cancel() { this.cancelled = true; try { this.recorder?.stop(); } catch {} }

  /** Range + frame count — the single source of truth for progress and the muxer. */
  private span() {
    const { project, opts } = this;
    const projEnd = Object.values(project.clips).reduce((m, c) => Math.max(m, c.startTicks + c.durationTicks), 0);
    const start = Math.max(0, opts.rangeTicks?.start ?? 0);
    const end = Math.min(opts.rangeTicks?.end ?? projEnd, projEnd);
    const totalTicks = Math.max(1, end - start);
    const totalFrames = Math.max(1, Math.round((totalTicks / TICKS_PER_SECOND) * opts.fps));
    const secs = totalTicks / TICKS_PER_SECOND;
    // Sanity rails: an "export" of many hours is almost always a stray clip / unbounded project end, not intent.
    const refuse = (msg: string) => { const e = new Error(msg); e.name = 'ExportSpanError'; return e; };
    if (!Number.isFinite(secs) || secs <= 0) throw refuse('Nothing to export: empty range');
    if (secs > MAX_EXPORT_SECONDS) throw refuse(`Refusing to export ${(secs / 3600).toFixed(1)} h — check for stray clips far from your content, or export a range / the selection`);
    return { start, end, totalTicks, totalFrames };
  }

  async run(): Promise<WebExportResult> {
    // Validate the span FIRST: a refused/empty span must never fall through to the real-time MediaRecorder path.
    this.span();
    if (hasWebCodecs()) { try { return await this.runWebCodecs(); } catch (e: any) { if (e?.name === 'AbortError' || e?.name === 'ExportSpanError' || this.opts.allowMediaRecorder === false) throw e; this.onLog?.(`WebCodecs path failed (${e?.message ?? e}) — falling back to MediaRecorder`); } }
    if (this.opts.allowMediaRecorder === false) throw new Error('WebCodecs encoder unavailable in this WebView — update the system WebView (Android System WebView / iOS 16.4+)');
    return this.runMediaRecorder();
  }

  /* ================================================================ */
  /* Fast path: WebCodecs                                              */
  /* ================================================================ */
  private async runWebCodecs(): Promise<WebExportResult> {
    const { project, opts } = this; const { start, end, totalTicks, totalFrames } = this.span();
    const fps = opts.fps; const frameTicks = TICKS_PER_SECOND / fps; const frameDur = 1 / fps; const t0 = performance.now();
    this.onLog?.(`span: ${(start / TICKS_PER_SECOND).toFixed(3)} s → ${(end / TICKS_PER_SECOND).toFixed(3)} s = ${(totalTicks / TICKS_PER_SECOND).toFixed(3)} s · ${totalFrames} frames @ ${fps} fps`);
    const mediaUrl = opts.mediaUrl ?? ((p: string) => p);
    const W = opts.width - (opts.width % 2), H = opts.height - (opts.height % 2);

    // ---- pick video codec ----
    const wantMp4 = (opts.container ?? 'mp4') === 'mp4';
    const candidates = wantMp4 ? ['avc1.640028', 'avc1.64002A', 'avc1.4D4028', 'vp09.00.10.08', 'vp8'] : ['vp09.00.10.08', 'vp8', 'avc1.640028'];
    const bitrate = opts.videoBitsPerSecond ?? 8_000_000;
    let codec = ''; let cfg: VideoEncoderConfig | null = null;
    for (const c of candidates) {
      const test: VideoEncoderConfig = { codec: c, width: W, height: H, bitrate, framerate: fps, hardwareAcceleration: 'prefer-hardware', latencyMode: opts.encodeSpeed === 'quality' ? 'quality' : 'realtime', bitrateMode: opts.encodeSpeed === 'quality' ? 'variable' : 'constant', ...(c.startsWith('avc1') ? { avc: { format: 'avc' } } : {}) } as VideoEncoderConfig;
      const r = await VideoEncoder.isConfigSupported(test).catch(() => null);
      if (r?.supported) { codec = c; cfg = r.config ?? test; break; }
      const sw = await VideoEncoder.isConfigSupported({ ...test, hardwareAcceleration: 'no-preference' }).catch(() => null);
      if (sw?.supported) { codec = c; cfg = sw.config ?? { ...test, hardwareAcceleration: 'no-preference' }; break; }
    }
    if (!cfg) throw new Error('no supported VideoEncoder codec');
    const isMp4 = codec.startsWith('avc1'); const mime = isMp4 ? 'video/mp4' : 'video/webm';
    this.onLog?.(`engine: WebCodecs ${codec} (${cfg.hardwareAcceleration === 'prefer-hardware' ? 'hardware' : 'software'}) · ${W}×${H}@${fps} · ${(bitrate / 1e6).toFixed(1)} Mbps · scan ${opts.scanRate ?? 4}× · ${totalFrames} frames (${(totalTicks / TICKS_PER_SECOND).toFixed(2)} s)`);

    // ---- audio (offline, fast) ----
    let audioCodec: 'aac' | 'opus' | null = null; const audioChunks: { chunk: EncodedAudioChunk; meta?: EncodedAudioChunkMetadata }[] = [];
    let rendered: Awaited<ReturnType<typeof renderAudioMix>> = null;
    if (opts.includeAudio !== false) {
      this.onProgress({ percent: 0, frame: 0, totalFrames, fps: 0, speed: 0, outTimeTicks: 0, elapsedMs: 0, stage: 'audio' });
      rendered = await renderAudioMix(project, start, end, mediaUrl, 48000, this.onLog, p => this.onProgress({ percent: 0, frame: 0, totalFrames, fps: 0, speed: 0, outTimeTicks: 0, elapsedMs: performance.now() - t0, stage: `audio ${Math.round(p * 100)}%` }));
      if (this.cancelled) throw new DOMException('Export cancelled', 'AbortError');
      if (rendered) {
        audioCodec = await encodeAudio(rendered, opts.audioBitsPerSecond ?? 192_000, isMp4 ? 'aac' : 'opus', (chunk, meta) => audioChunks.push({ chunk, meta }));
        if (audioCodec === 'aac' && !isMp4) { audioCodec = null; audioChunks.length = 0; this.onLog?.('AAC not allowed in WebM — audio re-encoded as Opus'); audioCodec = await encodeAudio(rendered, opts.audioBitsPerSecond ?? 192_000, 'opus', (chunk, meta) => audioChunks.push({ chunk, meta })); }
        if (audioCodec === 'opus' && isMp4) this.onLog?.('note: Opus-in-MP4 (AAC encoder unavailable on this machine) — plays in Chrome/Edge/VLC');
        this.onLog?.(audioCodec ? `audio: ${audioCodec} ${audioChunks.length} chunks` : 'audio: encoder unavailable — exporting video only');
      }
    }

    // ---- muxer ----
    const videoMeta = { width: W, height: H, frameRate: fps };
    const mp4 = isMp4 ? new Mp4Muxer({ target: new Mp4Target(), video: { codec: 'avc', ...videoMeta }, audio: audioCodec ? { codec: audioCodec, sampleRate: rendered!.sampleRate, numberOfChannels: rendered!.channels } : undefined, fastStart: 'in-memory', firstTimestampBehavior: 'offset' }) : null;
    const webm = !isMp4 ? new WebmMuxer({ target: new WebmTarget(), video: { codec: codec.startsWith('vp09') ? 'V_VP9' : 'V_VP8', ...videoMeta }, audio: audioCodec === 'opus' ? { codec: 'A_OPUS', sampleRate: rendered!.sampleRate, numberOfChannels: rendered!.channels } : undefined, firstTimestampBehavior: 'offset' }) : null;
    for (const a of audioChunks) (mp4 ?? webm)!.addAudioChunk(a.chunk, a.meta as any);

    let encErr: Error | null = null;
    this.encoder = new VideoEncoder({ output: (chunk, meta) => (mp4 ?? webm)!.addVideoChunk(chunk, meta as any), error: e => { encErr = e as Error; } });
    this.encoder.configure(cfg);

    // ---- media elements ----
    const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true })!;
    const media = new Map<string, MediaEl>(); const sources = new Map<string, FrameSource>();
    const clipsInRange = Object.values(project.clips).filter(c => c.startTicks < end && c.startTicks + c.durationTicks > start && c.assetId);
    const anySolo = Object.values(project.tracks).some(t => t.solo);
    for (const asset of new Set(clipsInRange.map(c => project.assets[c.assetId!]).filter(Boolean))) {
      if (asset.kind === 'audio') continue;
      if (asset.kind === 'image') { const img = new Image(); img.crossOrigin = 'anonymous'; img.src = mediaUrl(asset.path); await img.decode().catch(() => {}); media.set(asset.id, img); continue; }
      const url = mediaUrl(asset.proxyPath ?? asset.path);
      // Preferred: demux + VideoDecoder (clock-free, frame-exact, hardware when available). Fallback: <video> scanned at scanRate×.
      let src: FrameSource | null = opts.decoder === false ? null : await DecodedSource.open(url, this.onLog);
      if (!src) { const vs = new VideoSource(url, this.onLog); vs.rate = Math.min(8, Math.max(1, opts.scanRate ?? 4)); await vs.load(); src = vs; }
      sources.set(asset.id, src); media.set(asset.id, src.el);
    }
    this.onLog?.(`video sources: ${[...sources.values()].map(s => s.label).join(', ') || 'none (stills / titles only)'}`);

    // ---- frame loop (deterministic: one iteration = one output frame) ----
    let lastReport = 0; const gop = Math.round(fps * 2);
    for (let n = 0; n < totalFrames; n++) {
      if (this.cancelled) break;
      if (encErr) throw encErr;
      const at = start + n * frameTicks;
      // 1. make every visible video source present the frame for `at`
      const active = new Set<string>();
      for (const c of clipsInRange) {
        if (at < c.startTicks || at >= c.startTicks + c.durationTicks) continue;
        const tr = project.tracks[c.trackId]; if (tr.hidden || tr.kind === 'audio' || (anySolo && !tr.solo)) continue;
        const vs = sources.get(c.assetId!); if (!vs) continue; active.add(c.assetId!);
        await vs.ensure(((at - c.startTicks) * c.speed + c.sourceInTicks) / TICKS_PER_SECOND, c.speed, frameDur);
      }
      for (const [id, vs] of sources) if (!active.has(id)) vs.pause();
      // 2. composite + encode
      ctx.fillStyle = project.settings.backgroundColor; ctx.fillRect(0, 0, W, H);
      this.draw(ctx, project, at, media);
      const frame = new VideoFrame(canvas, { timestamp: Math.round((n / fps) * 1e6), duration: Math.round(1e6 / fps) });
      this.encoder.encode(frame, { keyFrame: n % gop === 0 }); frame.close();
      while (this.encoder.encodeQueueSize > 6) await new Promise(r => setTimeout(r, 1)); // back-pressure
      // 3. progress (≤ 8 Hz)
      const elapsed = performance.now() - t0;
      if (elapsed - lastReport > 120 || n === totalFrames - 1) { lastReport = elapsed; const sec = elapsed / 1000; this.onProgress({ percent: ((n + 1) / totalFrames) * 100, frame: n + 1, totalFrames, fps: (n + 1) / sec, speed: ((n + 1) / fps) / sec, outTimeTicks: (n + 1) * frameTicks, elapsedMs: elapsed }); }
    }
    for (const vs of sources.values()) vs.dispose();
    if (this.cancelled) { try { this.encoder.close(); } catch {} throw new DOMException('Export cancelled', 'AbortError'); }
    this.onProgress({ percent: 99.5, frame: totalFrames, totalFrames, fps: 0, speed: 0, outTimeTicks: totalTicks, elapsedMs: performance.now() - t0, stage: 'finalizing' });
    await this.encoder.flush(); this.encoder.close();
    (mp4 ?? webm)!.finalize();
    const buffer = (mp4 ? mp4.target.buffer : webm!.target.buffer)!;
    const blob = new Blob([buffer], { type: mime }); const elapsedMs = performance.now() - t0;
    this.onLog?.(`done: ${(blob.size / 1048576).toFixed(1)} MB in ${(elapsedMs / 1000).toFixed(1)} s (${(((totalTicks / TICKS_PER_SECOND) / (elapsedMs / 1000))).toFixed(2)}× real time)`);
    this.onProgress({ percent: 100, frame: totalFrames, totalFrames, fps: totalFrames / (elapsedMs / 1000), speed: (totalTicks / TICKS_PER_SECOND) / (elapsedMs / 1000), outTimeTicks: totalTicks, elapsedMs });
    return { blob, mimeType: mime, durationMs: (totalTicks / TICKS_PER_SECOND) * 1000, bytes: blob.size, elapsedMs, width: W, height: H, engine: 'webcodecs', codec };
  }

  /* ================================================================ */
  /* Fallback: MediaRecorder (real-time paced) — kept for old engines  */
  /* ================================================================ */
  private async runMediaRecorder(): Promise<WebExportResult> {
    const { project, opts } = this; const { start, end, totalTicks, totalFrames } = this.span();
    const mime = opts.mimeType ?? pickExportMime();
    const mediaUrl = opts.mediaUrl ?? ((p: string) => p);
    this.onLog?.(`engine: MediaRecorder ${mime} (real-time) · ${opts.width}×${opts.height}@${opts.fps} · ${totalFrames} frames`);
    const canvas = document.createElement('canvas'); canvas.width = opts.width; canvas.height = opts.height;
    const ctx = canvas.getContext('2d', { alpha: false })!;
    const stream = canvas.captureStream(0); const vTrack = stream.getVideoTracks()[0] as any;
    this.audioCtx = new AudioContext({ sampleRate: 48000 }); const dest = this.audioCtx.createMediaStreamDestination();
    const media = new Map<string, MediaEl>(); const gains = new Map<string, GainNode>();
    const clipsInRange = Object.values(project.clips).filter(c => c.startTicks < end && c.startTicks + c.durationTicks > start && c.assetId);
    for (const asset of new Set(clipsInRange.map(c => project.assets[c.assetId!]).filter(Boolean))) {
      if (asset.kind === 'image') { const img = new Image(); img.src = mediaUrl(asset.path); await img.decode().catch(() => {}); media.set(asset.id, img); continue; }
      const el = document.createElement(asset.kind === 'audio' ? 'audio' : 'video') as HTMLVideoElement;
      el.src = mediaUrl(asset.proxyPath ?? asset.path); el.preload = 'auto'; el.crossOrigin = 'anonymous'; (el as any).playsInline = true;
      await new Promise<void>(res => { el.onloadedmetadata = () => res(); el.onerror = () => res(); });
      media.set(asset.id, el);
      if (asset.hasAudio) { try { const src = this.audioCtx.createMediaStreamSource((el as any).captureStream ? (el as any).captureStream() : (el as any).mozCaptureStream()); const g = this.audioCtx.createGain(); g.gain.value = 0; src.connect(g); g.connect(dest); gains.set(asset.id, g); } catch { try { const src = this.audioCtx.createMediaElementSource(el); const g = this.audioCtx.createGain(); g.gain.value = 0; src.connect(g); g.connect(dest); gains.set(asset.id, g); } catch { /* no audio */ } } }
    }
    dest.stream.getAudioTracks().forEach(t => stream.addTrack(t));
    const chunks: Blob[] = [];
    this.recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: opts.videoBitsPerSecond ?? 8_000_000, audioBitsPerSecond: opts.audioBitsPerSecond ?? 192_000 });
    this.recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    const stopped = new Promise<void>(res => { this.recorder!.onstop = () => res(); });
    this.recorder.start(500);
    const t0 = performance.now(); let lastReport = 0; const anySolo = Object.values(project.tracks).some(t => t.solo);
    const syncMedia = (at: number, playing: boolean) => {
      for (const clip of clipsInRange) {
        const asset = project.assets[clip.assetId!]; const el = media.get(asset.id); if (!el || !(el instanceof HTMLVideoElement)) continue;
        const track = project.tracks[clip.trackId];
        const active = at >= clip.startTicks && at < clip.startTicks + clip.durationTicks && !track.hidden && !(anySolo && !track.solo);
        const g = gains.get(asset.id);
        if (active) {
          const local = ((at - clip.startTicks) * clip.speed + clip.sourceInTicks) / TICKS_PER_SECOND;
          if (Math.abs(el.currentTime - local) > 0.12) el.currentTime = local;
          if (el.playbackRate !== clip.speed) el.playbackRate = Math.min(16, Math.max(0.0625, clip.speed));
          (el as any).preservesPitch = clip.preservePitch !== false;
          if (playing && el.paused) el.play().catch(() => {});
          if (g) { const audible = asset.hasAudio && !clip.muted && !track.muted; g.gain.value = audible ? clip.volume * dbToLin(clip.audioFx?.gainDb ?? 0) * fadeEnv(clip, at) : 0; }
        } else { if (!el.paused) el.pause(); if (g) g.gain.value = 0; }
      }
    };
    syncMedia(start, false); await sleep(150); await this.audioCtx.resume();
    let frame = 0;
    while (!this.cancelled) {
      const elapsed = performance.now() - t0; const at = start + Math.min(totalTicks, (elapsed / 1000) * TICKS_PER_SECOND);
      syncMedia(at, true);
      ctx.fillStyle = project.settings.backgroundColor; ctx.fillRect(0, 0, canvas.width, canvas.height);
      this.draw(ctx, project, at, media); vTrack.requestFrame?.();
      frame = Math.min(totalFrames, Math.floor(((at - start) / TICKS_PER_SECOND) * opts.fps));
      if (elapsed - lastReport > 250) { lastReport = elapsed; this.onProgress({ percent: ((at - start) / totalTicks) * 100, frame, totalFrames, fps: frame / (elapsed / 1000) || 0, speed: ((at - start) / TICKS_PER_SECOND) / (elapsed / 1000) || 0, outTimeTicks: at - start, elapsedMs: elapsed }); }
      if (at >= end) break;
      await nextFrame(1000 / opts.fps);
    }
    for (const el of media.values()) if (el instanceof HTMLVideoElement) el.pause();
    if (!this.cancelled) { await sleep(120); this.recorder.stop(); } else { try { this.recorder.stop(); } catch {} }
    await stopped;
    const elapsedMs = performance.now() - t0;
    for (const el of media.values()) if (el instanceof HTMLVideoElement) { el.removeAttribute('src'); el.load(); }
    this.audioCtx.close().catch(() => {});
    if (this.cancelled) throw new DOMException('Export cancelled', 'AbortError');
    const blob = new Blob(chunks, { type: mime });
    this.onProgress({ percent: 100, frame: totalFrames, totalFrames, fps: totalFrames / (elapsedMs / 1000), speed: (totalTicks / TICKS_PER_SECOND) / (elapsedMs / 1000), outTimeTicks: totalTicks, elapsedMs });
    return { blob, mimeType: mime, durationMs: (totalTicks / TICKS_PER_SECOND) * 1000, bytes: blob.size, elapsedMs, width: opts.width, height: opts.height, engine: 'mediarecorder', codec: mime };
  }
}

/* ------------------------------------------------------------------ */
/* Saving                                                              */
/* ------------------------------------------------------------------ */
/** Save via File System Access API (user picks folder + name) or fall back to a download. Returns the final file name. */
export async function saveBlob(blob: Blob, suggestedName: string, handle?: FileSystemFileHandle): Promise<string> {
  const w = window as any;
  try {
    // The picker needs a *live* user activation; after a long encode it has expired (and in headless/automation it
    // never resolves), so only open it when a gesture is active — the Export dialog pre-picks a handle otherwise.
    const canPrompt = typeof w.showSaveFilePicker === 'function' && (navigator as any).userActivation?.isActive === true;
    const h: FileSystemFileHandle | null = handle ?? (canPrompt
      ? await w.showSaveFilePicker({ suggestedName, types: [{ description: 'Video', accept: { [blob.type.split(';')[0] || 'video/webm']: [`.${extensionFor(blob.type)}`] } }] })
      : null);
    if (h) { const ws = await (h as any).createWritable(); await ws.write(blob); await ws.close(); return h.name; }
  } catch (e: any) { if (e?.name === 'AbortError') throw e; /* fall through to download */ }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = suggestedName; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  return suggestedName;
}

/** Share the exported file through the OS share sheet when available. */
export async function shareBlob(blob: Blob, name: string): Promise<boolean> {
  const file = new File([blob], name, { type: blob.type });
  if ((navigator as any).canShare?.({ files: [file] })) { await navigator.share({ files: [file], title: name }); return true; }
  return false;
}

const dbToLin = (db: number) => Math.pow(10, db / 20);
function fadeEnv(clip: Clip, at: number) {
  const local = at - clip.startTicks; let a = 1;
  if (clip.fadeInTicks > 0 && local < clip.fadeInTicks) a = Math.min(a, local / clip.fadeInTicks);
  const toEnd = clip.durationTicks - local; if (clip.fadeOutTicks > 0 && toEnd < clip.fadeOutTicks) a = Math.min(a, toEnd / clip.fadeOutTicks);
  return Math.max(0, Math.min(1, a));
}
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const nextFrame = (ms: number) => new Promise(r => (document.hidden ? setTimeout(r, ms) : requestAnimationFrame(() => r(undefined))));
export type { Track, MediaAsset };
