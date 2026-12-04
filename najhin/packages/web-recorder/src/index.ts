/**
 * @najhin/web-recorder — browser screen-capture engine.
 *
 * Mirrors the desktop recorder's contract (recorder/mod.rs) so the SAME UI and
 * timeline hand-off work in both environments:
 *
 *   desktop  : WGC / ScreenCaptureKit  → FrameSink → ffmpeg (h264_nvenc / videotoolbox)
 *   browser  : getDisplayMedia(+system audio) + getUserMedia(mic) → WebAudio mix → MediaRecorder
 *
 * Pipeline
 *   1. acquire display stream  (video + optional tab/system audio)
 *   2. acquire mic stream      (echoCancellation / noiseSuppression on)
 *   3. mix all audio tracks in an AudioContext (keeps the recording single-track,
 *      exposes real-time dB meters for the UI)
 *   4. MediaRecorder with the best supported codec (VP9/Opus → VP8 → H.264)
 *   5. on stop → Blob + metadata (duration, resolution, fps, dropped-frame estimate)
 *   6. caller imports the Blob as a MediaAsset into the timeline
 */

export type RecorderPhase = 'idle' | 'requesting' | 'ready' | 'recording' | 'paused' | 'stopping' | 'done' | 'error';

export interface WebRecorderConfig {
  /** Prefer the current tab / window / monitor (browser still shows its own picker). */
  displaySurface?: 'monitor' | 'window' | 'browser';
  fps?: 30 | 60;
  /** Ask the browser for tab/system audio (Chrome: tab or whole screen on Windows). */
  systemAudio?: boolean;
  microphone?: boolean | { deviceId: string };
  cursor?: 'always' | 'motion' | 'never';
  /** Target video bitrate (bps). 8 Mbps ≈ 1080p60 screen content at good quality. */
  videoBitsPerSecond?: number;
  /** MediaRecorder timeslice (ms); smaller = more frequent chunks = safer against crashes. */
  timesliceMs?: number;
  /**
   * Crop rectangle in SOURCE pixels (the captured track's width/height). When set, frames are drawn through a
   * Canvas (`drawImage` with a source rect) and the recorder encodes `canvas.captureStream(fps)` instead of the
   * raw display track — the file contains only what is inside the frame. Can be set/changed up to `start()`.
   */
  crop?: CropRect;
}

export interface CropRect { x: number; y: number; width: number; height: number }

export interface RecorderStats {
  elapsedMs: number;
  bytes: number;
  micDb: number;
  systemDb: number;
  width: number;
  height: number;
  fps: number;
  codec: string;
}

export interface RecordingResult {
  blob: Blob;
  url: string;
  mimeType: string;
  durationMs: number;
  width: number;
  height: number;
  fps: number;
  bytes: number;
  hasMic: boolean;
  hasSystemAudio: boolean;
  startedAt: number;
}

type Listener = (phase: RecorderPhase, stats: RecorderStats, error?: string) => void;

const CODEC_PREFS = [
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm;codecs=h264,opus',
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/webm',
];

export function pickMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  return CODEC_PREFS.find(m => MediaRecorder.isTypeSupported(m)) ?? '';
}

export function isScreenCaptureSupported(): boolean {
  return typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getDisplayMedia && typeof MediaRecorder !== 'undefined' && !!pickMimeType();
}

export class WebScreenRecorder {
  phase: RecorderPhase = 'idle';
  private cfg: Required<WebRecorderConfig>;
  private display?: MediaStream;
  private mic?: MediaStream;
  private mixed?: MediaStream;
  private audioCtx?: AudioContext;
  private analysers: { mic?: AnalyserNode; sys?: AnalyserNode } = {};
  private recorder?: MediaRecorder;
  private chunks: Blob[] = [];
  private startedAt = 0;
  private pausedAccum = 0;
  private pausedAt = 0;
  private bytes = 0;
  private listeners = new Set<Listener>();
  private statsTimer?: number;
  private videoSettings: MediaTrackSettings = {};
  private mimeType = '';
  private cropper?: CanvasCropper;

  constructor(cfg: WebRecorderConfig = {}) {
    this.cfg = { displaySurface: 'monitor', fps: 30, systemAudio: true, microphone: true, cursor: 'always', videoBitsPerSecond: 8_000_000, timesliceMs: 1000, crop: undefined as unknown as CropRect, ...cfg };
  }

  on(l: Listener) { this.listeners.add(l); return () => { this.listeners.delete(l); }; }
  private emit(error?: string) { const s = this.stats(); this.listeners.forEach(l => l(this.phase, s, error)); }
  private setPhase(p: RecorderPhase, error?: string) { this.phase = p; this.emit(error); }

  /** Step 1–3: permissions + streams. Resolves when the user has picked a source. */
  async prepare(): Promise<void> {
    if (!isScreenCaptureSupported()) { this.setPhase('error', 'Screen capture is not supported in this browser.'); throw new Error('unsupported'); }
    this.setPhase('requesting');
    try {
      // 1. Display (video + optional system/tab audio)
      this.display = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: this.cfg.fps, max: 60 }, displaySurface: this.cfg.displaySurface, cursor: this.cfg.cursor } as MediaTrackConstraints,
        audio: this.cfg.systemAudio ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false, sampleRate: 48000 } : false,
        // Chrome-only hints (ignored elsewhere)
        ...( { selfBrowserSurface: 'exclude', surfaceSwitching: 'include', systemAudio: this.cfg.systemAudio ? 'include' : 'exclude', preferCurrentTab: this.cfg.displaySurface === 'browser' } as any ),
      });
      this.videoSettings = this.display.getVideoTracks()[0]?.getSettings() ?? {};
      // user pressed the browser's "Stop sharing" → finish gracefully
      this.display.getVideoTracks()[0]?.addEventListener('ended', () => { if (this.phase === 'recording' || this.phase === 'paused') void this.stop(); });

      // 2. Microphone
      if (this.cfg.microphone) {
        const deviceId = typeof this.cfg.microphone === 'object' ? this.cfg.microphone.deviceId : undefined;
        try {
          this.mic = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: deviceId ? { exact: deviceId } : undefined, echoCancellation: true, noiseSuppression: true, autoGainControl: true, sampleRate: 48000, channelCount: 1 } });
        } catch (e) { console.warn('[najhin] microphone unavailable:', e); }
      }

      // 3. Audio mix (system + mic → one stereo track) + meters
      this.mixed = new MediaStream(this.display.getVideoTracks());
      const sysTrack = this.display.getAudioTracks()[0];
      const micTrack = this.mic?.getAudioTracks()[0];
      if (sysTrack || micTrack) {
        this.audioCtx = new AudioContext({ sampleRate: 48000 });
        const dest = this.audioCtx.createMediaStreamDestination();
        if (sysTrack) { const src = this.audioCtx.createMediaStreamSource(new MediaStream([sysTrack])); const an = this.audioCtx.createAnalyser(); an.fftSize = 512; src.connect(an); an.connect(dest); this.analysers.sys = an; }
        if (micTrack) { const src = this.audioCtx.createMediaStreamSource(new MediaStream([micTrack])); const an = this.audioCtx.createAnalyser(); an.fftSize = 512; const gain = this.audioCtx.createGain(); gain.gain.value = 1.0; src.connect(gain); gain.connect(an); an.connect(dest); this.analysers.mic = an; }
        dest.stream.getAudioTracks().forEach(t => this.mixed!.addTrack(t));
      }
      this.mimeType = pickMimeType();
      this.setPhase('ready');
    } catch (e: any) {
      this.cleanupStreams();
      const msg = e?.name === 'NotAllowedError' ? 'Permission denied — allow screen sharing to record.' : e?.message ?? String(e);
      this.setPhase('error', msg);
      throw e;
    }
  }

  /** Step 4: start MediaRecorder. Calls prepare() if needed. */
  /** Natural size of the captured surface (source pixels) — known after prepare(). */
  get sourceSize(): { width: number; height: number } { return { width: this.videoSettings.width ?? 0, height: this.videoSettings.height ?? 0 }; }
  /** Set / replace the crop frame (source px). Allowed until start(); afterwards the frame is fixed for the file. */
  setCrop(crop?: CropRect) { if (this.phase === 'recording' || this.phase === 'paused') throw new Error('crop is fixed once recording'); this.cfg.crop = crop as CropRect; }

  async start(): Promise<void> {
    if (this.phase !== 'ready') await this.prepare();
    if (!this.mixed || !this.display) throw new Error('no stream');
    this.chunks = []; this.bytes = 0; this.pausedAccum = 0;
    // Optional software crop: display track → <video> → canvas.drawImage(srcRect) → captureStream
    const src = this.sourceSize;
    const crop = this.cfg.crop && src.width && src.height ? normalizeCrop(this.cfg.crop, src) : undefined;
    let recStream = this.mixed;
    if (crop && !(crop.x === 0 && crop.y === 0 && crop.width === src.width && crop.height === src.height)) {
      this.cropper = await CanvasCropper.create(this.display, crop, this.cfg.fps);
      recStream = new MediaStream([...this.cropper.stream.getVideoTracks(), ...this.mixed.getAudioTracks()]);
      this.videoSettings = { ...this.videoSettings, width: crop.width, height: crop.height };
    }
    this.recorder = new MediaRecorder(recStream, { mimeType: this.mimeType || undefined, videoBitsPerSecond: this.cfg.videoBitsPerSecond, audioBitsPerSecond: 192_000 });
    this.recorder.ondataavailable = ev => { if (ev.data.size) { this.chunks.push(ev.data); this.bytes += ev.data.size; } };
    this.recorder.onerror = (ev: any) => this.setPhase('error', ev?.error?.message ?? 'MediaRecorder error');
    this.recorder.start(this.cfg.timesliceMs);
    this.startedAt = performance.now();
    this.setPhase('recording');
    this.statsTimer = window.setInterval(() => this.emit(), 250);
  }

  pause() { if (this.recorder?.state === 'recording') { this.recorder.pause(); this.cropper?.pause(); this.pausedAt = performance.now(); this.setPhase('paused'); } }
  resume() { if (this.recorder?.state === 'paused') { this.recorder.resume(); this.cropper?.resume(); this.pausedAccum += performance.now() - this.pausedAt; this.setPhase('recording'); } }

  /** Step 5: stop → Blob. Also releases all devices (camera light / sharing bar go off). */
  async stop(): Promise<RecordingResult> {
    if (!this.recorder || this.recorder.state === 'inactive') throw new Error('not recording');
    this.setPhase('stopping');
    const durationMs = this.elapsedMs();
    const result = await new Promise<RecordingResult>((resolve, reject) => {
      this.recorder!.onstop = () => {
        const mimeType = this.recorder!.mimeType || this.mimeType || 'video/webm';
        const blob = new Blob(this.chunks, { type: mimeType });
        resolve({
          blob, url: URL.createObjectURL(blob), mimeType, durationMs, bytes: blob.size,
          width: this.videoSettings.width ?? 0, height: this.videoSettings.height ?? 0, fps: Math.round(this.videoSettings.frameRate ?? this.cfg.fps),
          hasMic: !!this.analysers.mic, hasSystemAudio: !!this.analysers.sys, startedAt: Date.now() - durationMs,
        });
      };
      this.recorder!.onerror = (e: any) => reject(e?.error ?? e);
      this.recorder!.stop();
    });
    window.clearInterval(this.statsTimer);
    this.cleanupStreams();
    this.setPhase('done');
    return result;
  }

  /** Abort without producing a file. */
  cancel() { try { if (this.recorder && this.recorder.state !== 'inactive') { this.recorder.ondataavailable = null; this.recorder.stop(); } } catch {} window.clearInterval(this.statsTimer); this.cleanupStreams(); this.chunks = []; this.setPhase('idle'); }

  private elapsedMs() { if (!this.startedAt) return 0; const pausedNow = this.phase === 'paused' ? performance.now() - this.pausedAt : 0; return performance.now() - this.startedAt - this.pausedAccum - pausedNow; }

  stats(): RecorderStats {
    return { elapsedMs: this.elapsedMs(), bytes: this.bytes, micDb: dbOf(this.analysers.mic), systemDb: dbOf(this.analysers.sys),
      width: this.videoSettings.width ?? 0, height: this.videoSettings.height ?? 0, fps: Math.round(this.videoSettings.frameRate ?? 0), codec: this.mimeType };
  }

  /** Live preview stream (video only) for a <video> element while recording. */
  get previewStream(): MediaStream | undefined { return this.display ? new MediaStream(this.display.getVideoTracks()) : undefined; }

  private cleanupStreams() {
    this.cropper?.dispose(); this.cropper = undefined;
    this.display?.getTracks().forEach(t => t.stop()); this.mic?.getTracks().forEach(t => t.stop()); this.mixed?.getTracks().forEach(t => t.stop());
    this.audioCtx?.close().catch(() => {});
    this.display = this.mic = this.mixed = this.audioCtx = undefined; this.analysers = {};
  }
}

/** Clamp a crop rect to the source and make it even-sized (encoders want even dimensions). */
export function normalizeCrop(c: CropRect, src: { width: number; height: number }): CropRect {
  const even = (v: number) => Math.max(2, Math.floor(v) & ~1);
  const x = Math.min(Math.max(0, Math.round(c.x)), Math.max(0, src.width - 2));
  const y = Math.min(Math.max(0, Math.round(c.y)), Math.max(0, src.height - 2));
  const width = even(Math.min(c.width, src.width - x));
  const height = even(Math.min(c.height, src.height - y));
  return { x: x & ~1, y: y & ~1, width, height };
}

/**
 * Software crop: paints the sub-rect of the live display track onto an offscreen canvas at `fps` and exposes
 * `canvas.captureStream()`. Uses `requestVideoFrameCallback` when available (one draw per real frame, no
 * duplicates) and falls back to a setInterval pacer. Paused = no draws → the captured track simply stalls.
 */
export class CanvasCropper {
  readonly canvas: HTMLCanvasElement;
  readonly stream: MediaStream;
  private video: HTMLVideoElement;
  private ctx: CanvasRenderingContext2D;
  private rvfc = 0; private timer = 0; private paused = false; private disposed = false;
  frames = 0;
  private constructor(video: HTMLVideoElement, public crop: CropRect, private fps: number) {
    this.video = video;
    this.canvas = document.createElement('canvas'); this.canvas.width = crop.width; this.canvas.height = crop.height;
    this.ctx = this.canvas.getContext('2d', { alpha: false, desynchronized: true })!;
    this.stream = this.canvas.captureStream(fps);
    this.loop();
  }
  static async create(display: MediaStream, crop: CropRect, fps: number): Promise<CanvasCropper> {
    const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.srcObject = new MediaStream(display.getVideoTracks());
    await v.play().catch(() => {}); // autoplay is allowed for muted media
    if (!v.videoWidth) await new Promise<void>(r => { v.onloadedmetadata = () => r(); setTimeout(r, 500); });
    return new CanvasCropper(v, crop, fps);
  }
  private draw = () => {
    if (this.disposed) return;
    if (!this.paused && this.video.readyState >= 2) { const c = this.crop; this.ctx.drawImage(this.video, c.x, c.y, c.width, c.height, 0, 0, c.width, c.height); this.frames++; }
  };
  private loop() {
    const v = this.video as any;
    if (typeof v.requestVideoFrameCallback === 'function') { const tick = () => { if (this.disposed) return; this.draw(); this.rvfc = v.requestVideoFrameCallback(tick); }; this.rvfc = v.requestVideoFrameCallback(tick); }
    else this.timer = window.setInterval(this.draw, 1000 / this.fps);
  }
  pause() { this.paused = true; }
  resume() { this.paused = false; }
  dispose() { this.disposed = true; const v = this.video as any; if (this.rvfc && v.cancelVideoFrameCallback) v.cancelVideoFrameCallback(this.rvfc); window.clearInterval(this.timer); this.stream.getTracks().forEach(t => t.stop()); this.video.srcObject = null; }
}

function dbOf(an?: AnalyserNode): number {
  if (!an) return -96;
  const buf = new Float32Array(an.fftSize); an.getFloatTimeDomainData(buf);
  let s = 0; for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
  const rms = Math.sqrt(s / buf.length);
  return Math.max(-96, 20 * Math.log10(rms || 1e-6));
}

/* ------------------------------------------------------------------ */
/* Timeline hand-off                                                   */
/* ------------------------------------------------------------------ */
/**
 * Convert a RecordingResult into the editor's MediaAsset shape and stash it so
 * `/app` can pick it up (same-origin). In the desktop build the Rust recorder
 * writes screen.mp4 / mic.wav / system.wav and `import_media` probes them.
 */
export const HANDOFF_KEY = 'najhin:pending-recording';

export interface PendingRecording { name: string; mimeType: string; durationMs: number; width: number; height: number; fps: number; bytes: number; createdAt: number }

export async function handOffToEditor(rec: RecordingResult, name = `Screen Recording ${new Date().toLocaleTimeString()}`): Promise<void> {
  // Store the blob in the Cache API (survives navigation, no size limit of localStorage)
  const cache = await caches.open('najhin-recordings');
  await cache.put(new Request(`/recordings/${rec.startedAt}.webm`), new Response(rec.blob, { headers: { 'Content-Type': rec.mimeType } }));
  const meta: PendingRecording & { cacheUrl: string } = { name, mimeType: rec.mimeType, durationMs: rec.durationMs, width: rec.width, height: rec.height, fps: rec.fps, bytes: rec.bytes, createdAt: Date.now(), cacheUrl: `/recordings/${rec.startedAt}.webm` };
  sessionStorage.setItem(HANDOFF_KEY, JSON.stringify(meta));
}

export async function takePendingRecording(): Promise<{ meta: PendingRecording; blob: Blob; url: string } | null> {
  const raw = sessionStorage.getItem(HANDOFF_KEY); if (!raw) return null;
  sessionStorage.removeItem(HANDOFF_KEY);
  const meta = JSON.parse(raw) as PendingRecording & { cacheUrl: string };
  const cache = await caches.open('najhin-recordings');
  const res = await cache.match(meta.cacheUrl); if (!res) return null;
  const blob = await res.blob();
  return { meta, blob, url: URL.createObjectURL(blob) };
}

export const fmtBytes = (b: number) => b < 1024 ** 2 ? `${(b / 1024).toFixed(0)} KB` : b < 1024 ** 3 ? `${(b / 1024 ** 2).toFixed(1)} MB` : `${(b / 1024 ** 3).toFixed(2)} GB`;
export const fmtClock = (ms: number) => { const s = Math.floor(ms / 1000); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
