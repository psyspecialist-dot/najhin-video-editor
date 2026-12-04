/**
 * DesktopScreenRecorder — TypeScript driver for the native recorder (Rust: recorder/mod.rs).
 *
 * Same observable contract as `WebScreenRecorder` (phase + stats listeners, start/pause/resume/stop/cancel)
 * so the Recorder UI is engine-agnostic. All heavy lifting (capture, encoding, audio, muxing, hotkeys) happens
 * in the Rust process; this class only:
 *   • forwards commands through `native.*`
 *   • turns `recording://event` payloads into phase/stats updates
 *   • maps global hotkeys (F9 / F10) to pause-resume / stop
 *   • keeps a local elapsed clock between stats ticks so the HUD timer is smooth
 */
import type { RecordingConfig, RecordingEvent, RecordingResult } from '@najhin/shared-types';
import type { RecorderPhase } from '@najhin/web-recorder';
import { native } from '../bridge/native';

export interface NativeRecorderStats {
  elapsedMs: number; recordedMs: number; frames: number; duplicated: number; dropped: number;
  micDb: number; systemDb: number; bytes: number; width: number; height: number; fps: number; encoder: string;
}
type Listener = (phase: RecorderPhase, stats: NativeRecorderStats, error?: string) => void;

export class DesktopScreenRecorder {
  phase: RecorderPhase = 'idle';
  stats: NativeRecorderStats = { elapsedMs: 0, recordedMs: 0, frames: 0, duplicated: 0, dropped: 0, micDb: -96, systemDb: -96, bytes: 0, width: 0, height: 0, fps: 30, encoder: '' };
  sessionDir = '';
  result: RecordingResult | null = null;
  private listeners = new Set<Listener>();
  private unlisten: (() => void)[] = [];
  private timer?: number;
  private lastTick = 0;
  private warnings: string[] = [];

  constructor(private readonly config: RecordingConfig) {}

  on(l: Listener) { this.listeners.add(l); return () => { this.listeners.delete(l); }; }
  get lastWarning() { return this.warnings[this.warnings.length - 1]; }

  async start(): Promise<void> {
    if (this.phase !== 'idle') throw new Error('recorder already started');
    this.phase = 'requesting'; this.emit();
    try {
      this.unlisten.push(await native.onRecordingEvent(e => this.onEvent(e)));
      this.unlisten.push(await native.onRecordingHotkey(a => { if (a === 'stop') void this.stop(); else if (this.phase === 'paused') void this.resume(); else if (this.phase === 'recording') void this.pause(); }));
      this.sessionDir = await native.startRecording(this.config);
      // `started` normally arrives first; if the event raced the invoke, enter recording now
      if (this.phase === 'requesting') { this.phase = 'recording'; this.lastTick = performance.now(); this.emit(); }
      this.timer = window.setInterval(() => { // smooth HUD clock between 250 ms stats
        if (this.phase === 'recording') { const now = performance.now(); const d = now - this.lastTick; this.lastTick = now; this.stats.elapsedMs += d; this.stats.recordedMs += d; this.emit(); }
        else if (this.phase === 'paused') { const now = performance.now(); this.stats.elapsedMs += now - this.lastTick; this.lastTick = now; this.emit(); }
      }, 100);
    } catch (e: any) {
      this.cleanup(); this.phase = 'error'; this.emit(friendly(e)); throw e;
    }
  }
  async pause() { if (this.phase !== 'recording') return; await native.pauseRecording(); this.phase = 'paused'; this.lastTick = performance.now(); this.emit(); }
  async resume() { if (this.phase !== 'paused') return; await native.resumeRecording(); this.phase = 'recording'; this.lastTick = performance.now(); this.emit(); }
  async stop(): Promise<RecordingResult> {
    if (this.phase !== 'recording' && this.phase !== 'paused') throw new Error('not recording');
    this.phase = 'stopping'; this.emit();
    try {
      const r = await native.stopRecording();
      this.result = r; this.stats = { ...this.stats, elapsedMs: r.durationMs, recordedMs: r.recordedMs, frames: r.frames, duplicated: r.duplicated, dropped: r.dropped, width: r.width, height: r.height, fps: r.fps, encoder: r.encoder };
      this.phase = 'done'; this.emit(); return r;
    } catch (e: any) { this.phase = 'error'; this.emit(friendly(e)); throw e; }
    finally { this.cleanup(); }
  }
  /** Stop and throw the files away (the session folder is removed by the UI after confirmation). */
  async cancel() { if (this.phase === 'recording' || this.phase === 'paused') { try { await native.stopRecording(); } catch { /* ignore */ } } this.cleanup(); this.phase = 'idle'; this.emit(); }

  private onEvent(e: RecordingEvent) {
    switch (e.type) {
      case 'started': this.sessionDir = e.sessionDir; this.stats = { ...this.stats, width: e.width, height: e.height, fps: e.fps, encoder: e.encoder }; if (this.phase === 'requesting') { this.phase = 'recording'; this.lastTick = performance.now(); } break;
      case 'stats': this.stats = { ...this.stats, elapsedMs: e.elapsedMs, recordedMs: e.recordedMs, frames: e.frames, duplicated: e.duplicated, dropped: e.dropped, micDb: e.micLevelDb, systemDb: e.sysLevelDb, bytes: e.bytes }; this.lastTick = performance.now(); break;
      case 'paused': if (this.phase === 'recording') this.phase = 'paused'; this.stats.recordedMs = e.recordedMs; break;
      case 'resumed': if (this.phase === 'paused') this.phase = 'recording'; this.lastTick = performance.now(); break;
      case 'finalizing': this.phase = 'stopping'; break;
      case 'stopped': this.result = e.result; break;
      case 'error': this.warnings.push(e.message); this.emit(e.message); return; // non-fatal (e.g. mic unavailable) — surfaced as a warning
    }
    this.emit();
  }
  private emit(err?: string) { this.listeners.forEach(l => l(this.phase, { ...this.stats }, err)); }
  private cleanup() { window.clearInterval(this.timer); this.unlisten.forEach(u => u()); this.unlisten = []; }
}

export function friendly(e: any): string {
  const m = String(e?.message ?? e ?? 'Unknown error');
  if (/permission|TCC|Screen Recording/i.test(m)) return m;
  if (/sidecar|ffmpeg/i.test(m)) return `${m} — the FFmpeg sidecar is missing from this build (see docs/NATIVE_BUILDS.md).`;
  if (/already recording/i.test(m)) return 'A recording is already running — stop it first (F10).';
  return m;
}
