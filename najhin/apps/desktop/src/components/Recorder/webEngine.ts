/**
 * Browser engines used when there is no native recorder (web runtime / mobile shells):
 *   CameraRecorder  — camera + mic or mic-only via getUserMedia → MediaRecorder
 *   WebScreenRecorder (from @najhin/web-recorder) — getDisplayMedia + mic mix → MediaRecorder
 * Both expose the same phase/stats contract as DesktopScreenRecorder so the dialog is engine-agnostic.
 */
import type { RecorderPhase, RecorderStats, RecordingResult } from '@najhin/web-recorder';
export { WebScreenRecorder, isScreenCaptureSupported } from '@najhin/web-recorder';

/** Camera/mic recorder with the same contract as WebScreenRecorder (subset). */
export class CameraRecorder {
  phase: RecorderPhase = 'idle'; private stream?: MediaStream; private rec?: MediaRecorder; private chunks: Blob[] = []; private t0 = 0; private timer?: number; private w = 0; private h = 0; private ctx?: AudioContext; private an?: AnalyserNode;
  constructor(private video: false | { deviceId?: string; facing: 'user' | 'environment' }, private micId: string | undefined, private kbps: number, private onUpdate: (p: RecorderPhase, s: RecorderStats, err?: string) => void) {}
  get previewStream() { return this.stream; }
  async start() {
    this.phase = 'requesting'; this.emit();
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: this.video ? { deviceId: this.video.deviceId ? { exact: this.video.deviceId } : undefined, facingMode: this.video.deviceId ? undefined : this.video.facing, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } } : false,
        audio: { deviceId: this.micId ? { exact: this.micId } : undefined, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      const vs = this.stream.getVideoTracks()[0]?.getSettings(); this.w = vs?.width ?? 0; this.h = vs?.height ?? 0;
      try { this.ctx = new AudioContext(); this.an = this.ctx.createAnalyser(); this.an.fftSize = 1024; this.ctx.createMediaStreamSource(this.stream).connect(this.an); } catch { /* no meter */ }
      const mime = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'audio/webm', 'audio/mp4'].find(m => MediaRecorder.isTypeSupported(m));
      this.rec = new MediaRecorder(this.stream, { mimeType: mime, videoBitsPerSecond: this.kbps * 1000, audioBitsPerSecond: 128_000 });
      this.rec.ondataavailable = e => { if (e.data.size) this.chunks.push(e.data); };
      this.rec.start(1000); this.t0 = performance.now(); this.phase = 'recording'; this.emit();
      this.timer = window.setInterval(() => this.emit(), 250);
    } catch (e: any) { this.phase = 'error'; this.emit(e?.name === 'NotAllowedError' ? 'Permission denied — allow camera/microphone access.' : e?.name === 'NotFoundError' ? 'No camera/microphone found.' : e?.message ?? String(e)); throw e; }
  }
  pause() { if (this.rec?.state === 'recording') { this.rec.pause(); this.phase = 'paused'; this.emit(); } }
  resume() { if (this.rec?.state === 'paused') { this.rec.resume(); this.phase = 'recording'; this.emit(); } }
  async stop(): Promise<RecordingResult> {
    const dur = performance.now() - this.t0;
    const r = await new Promise<RecordingResult>(res => { this.rec!.onstop = () => { const blob = new Blob(this.chunks, { type: this.rec!.mimeType }); res({ blob, url: URL.createObjectURL(blob), mimeType: this.rec!.mimeType, durationMs: dur, width: this.w, height: this.h, fps: 30, bytes: blob.size, hasMic: true, hasSystemAudio: false, startedAt: Date.now() - dur }); }; this.rec!.stop(); });
    this.cleanup(); this.phase = 'done'; this.emit(); return r;
  }
  cancel() { try { this.rec?.stop(); } catch {} this.cleanup(); this.phase = 'idle'; this.emit(); }
  private cleanup() { window.clearInterval(this.timer); this.stream?.getTracks().forEach(t => t.stop()); this.ctx?.close().catch(() => {}); }
  private db() { if (!this.an) return -60; const b = new Float32Array(this.an.fftSize); this.an.getFloatTimeDomainData(b); let s = 0; for (let i = 0; i < b.length; i++) s += b[i] * b[i]; return Math.max(-96, 20 * Math.log10(Math.sqrt(s / b.length) || 1e-6)); }
  private emit(err?: string) { this.onUpdate(this.phase, { elapsedMs: this.t0 ? performance.now() - this.t0 : 0, bytes: this.chunks.reduce((a, b) => a + b.size, 0), micDb: this.db(), systemDb: -96, width: this.w, height: this.h, fps: 30, codec: this.rec?.mimeType ?? '' }, err); }
}

