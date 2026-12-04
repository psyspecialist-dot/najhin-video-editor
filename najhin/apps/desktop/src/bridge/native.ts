/**
 * Runtime switch: inside Tauri → Rust/FFmpeg backend (native.tauri.ts);
 * otherwise → the web runtime (`createWebRuntime`): real browser engines — WebCodecs hardware encoding,
 * OfflineAudioContext mixing, File System Access, MediaRecorder capture. Same contracts (events, progress).
 * `isMock` is kept as a *compatibility alias* for `isWeb` (there is no simulated path anymore).
 */
import type {
  AudioDevice, CapturePermissions, CaptureSource, ExportEvent, ExportPreset, HwCapabilities,
  MediaAsset, Project, RecorderStatus, RecordingConfig, RecordingEvent, RecordingResult, Ticks,
} from '@najhin/shared-types';
import { TICKS_PER_SECOND } from '@najhin/shared-types';
import { importFile, persistFile } from '@najhin/web-media';
import { WebExporter, extensionFor, saveBlob, shareBlob, probeEncoders, hasWebCodecs } from '@najhin/web-media/export';
import { drawComposition } from '../components/Preview/compositor';
export const isMobileUA = () => /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
export let lastExport: { blob: Blob; name: string } | null = null;

export type { RecordingResult } from '@najhin/shared-types';

export interface NativeBridge {
  /** true = web runtime (browser/PWA engines), false = desktop (Rust + FFmpeg sidecar). */
  isWeb: boolean;
  /** @deprecated alias of isWeb */
  isMock: boolean;
  /** Human-readable runtime label for the UI. */
  runtimeLabel: string;
  /** Resolve a MediaAsset.path (absolute file path on desktop, blob/http URL on web) to something <video>/<img>/fetch can load. */
  mediaUrl(path: string): string;
  getHwCapabilities(): Promise<HwCapabilities>;
  importMedia(path: string): Promise<MediaAsset>;
  /** Import real File objects (browser file picker / drag-drop / mobile share). Metadata immediately; waveform & thumbnails arrive via onMediaReady. */
  importFiles(files: File[], onProgress?: (file: File, p: { stage: string; percent: number }) => void): Promise<MediaAsset[]>;
  onMediaReady(cb: (a: MediaAsset) => void): Promise<() => void>;
  extractFrame(path: string, ticks: Ticks, maxWidth?: number): Promise<string>;
  readBinary(path: string): Promise<Uint8Array>;
  startExport(jobId: string, project: Project, preset: ExportPreset, outputPath: string): Promise<void>;
  cancelExport(jobId: string): Promise<void>;
  onExportEvent(cb: (e: ExportEvent) => void): Promise<() => void>;
  /* ---- native desktop screen recorder (Rust: WGC / ScreenCaptureKit → FFmpeg). Web runtime: see @najhin/web-recorder ---- */
  /** true when `startRecording` drives a native OS capture pipeline (desktop app); false in a browser tab. */
  hasNativeRecorder: boolean;
  listCaptureSources(): Promise<CaptureSource[]>;
  /** Cameras seen by the native capture layer (ffmpeg AVFoundation / DirectShow). Web runtime: [] (uses getUserMedia). */
  listCameras(): Promise<CaptureSource[]>;
  listAudioDevices(): Promise<AudioDevice[]>;
  startRecording(config: RecordingConfig): Promise<string>;
  pauseRecording(): Promise<void>;
  resumeRecording(): Promise<void>;
  stopRecording(): Promise<RecordingResult>;
  recordingStatus(): Promise<RecorderStatus>;
  onRecordingEvent(cb: (e: RecordingEvent) => void): Promise<() => void>;
  /** Global F9 (pause/resume) / F10 (stop) presses while another app has focus. */
  onRecordingHotkey(cb: (action: 'pauseResume' | 'stop') => void): Promise<() => void>;
  capturePermissions(): Promise<CapturePermissions>;
  requestCapturePermissions(): Promise<CapturePermissions>;
  /** `~/Videos/Najhin/Recordings` (Windows) / `~/Movies/Najhin/Recordings` (macOS), created on demand. */
  defaultRecordingDir(): Promise<string>;
  /** Minimise / restore the editor window (so it is not part of its own recording). */
  setWindowHidden(hidden: boolean): Promise<void>;
  /** Native OS file drop (absolute paths) — Tauri delivers paths, not File objects. Web runtime: never fires. */
  onNativeFileDrop(cb: (paths: string[]) => void): Promise<() => void>;
  saveProject(path: string, json: string): Promise<void>;
  loadProject(path: string): Promise<string>;
  /* native dialogs */
  /** OS "Save File As…" dialog. Resolves to the chosen absolute path, or null if cancelled. */
  pickSavePath(opts: { defaultName: string; extension: string; title?: string }): Promise<string | null>;
  /** OS "Open file(s)" dialog filtered to media. Resolves to absolute paths (empty if cancelled). */
  pickMediaFiles(): Promise<string[]>;
  /** Default export folder (~/Videos on both OS). */
  defaultExportDir(): Promise<string>;
  /** Reveal a file in Explorer / Finder. */
  revealInFolder(path: string): Promise<void>;
  /** Project file dialogs (.najhin). */
  pickProjectSavePath(opts: { defaultName: string }): Promise<string | null>;
  pickProjectOpenPath(): Promise<string | null>;
  /** Folder picker (Preferences → default folders). */
  pickFolder(title?: string): Promise<string | null>;
  /** Cameras / microphones available to the recorder (browser: enumerateDevices after permission). */
  listMediaDevices(): Promise<{ cameras: { id: string; label: string }[]; microphones: { id: string; label: string }[] }>;
  /** Render a text file (SRT, project JSON, …) to a user-chosen location. */
  saveTextFile(defaultName: string, text: string, mime?: string): Promise<string | null>;
  /** Identity of the runtime: platform, whether the FFmpeg sidecar is present (desktop) or exports run in-WebView (mobile/browser). */
  runtimeInfo(): Promise<RuntimeInfo>;
}
export interface RuntimeInfo { platform: 'windows' | 'macos' | 'linux' | 'android' | 'ios' | 'web'; native: boolean; ffmpegSidecar: boolean; arch: string; appVersion: string }

import { isTauri, webOnly, runtimeLabel as gateLabel } from '../runtime';

/* ------------------------------------------------------------------ */
/* Web runtime — real browser engines (no simulation)                  */
/* ------------------------------------------------------------------ */
type Listener<T> = (e: T) => void;
class Emitter<T> {
  private ls = new Set<Listener<T>>();
  on(l: Listener<T>) { this.ls.add(l); return () => { this.ls.delete(l); }; }
  emit(e: T) { this.ls.forEach(l => l(e)); }
}

/** Demo catalogue served from /static/demo (generated with ffmpeg at build time). */
export const DEMO_MEDIA: Record<string, Omit<MediaAsset, 'id'>> = {
  '/static/demo/intro.mp4':  { path: '/static/demo/intro.mp4',  name: 'intro.mp4',  kind: 'video', durationTicks: 8 * TICKS_PER_SECOND,  width: 1280, height: 720, fps: { num: 30, den: 1 }, hasAudio: true,  audioSampleRate: 48000, audioChannels: 2, codec: 'h264', waveformPath: '/static/demo/intro.peaks', thumbnailSpritePath: '/static/demo/intro.sprite.jpg' },
  '/static/demo/broll.mp4':  { path: '/static/demo/broll.mp4',  name: 'broll.mp4',  kind: 'video', durationTicks: 10 * TICKS_PER_SECOND, width: 1280, height: 720, fps: { num: 30, den: 1 }, hasAudio: true,  audioSampleRate: 48000, audioChannels: 2, codec: 'h264', waveformPath: '/static/demo/broll.peaks', thumbnailSpritePath: '/static/demo/broll.sprite.jpg' },
  '/static/demo/screen.mp4': { path: '/static/demo/screen.mp4', name: 'screen-rec.mp4', kind: 'video', durationTicks: 12 * TICKS_PER_SECOND, width: 1280, height: 720, fps: { num: 30, den: 1 }, hasAudio: false, codec: 'h264', thumbnailSpritePath: '/static/demo/screen.sprite.jpg' },
  '/static/demo/music.mp3':  { path: '/static/demo/music.mp3',  name: 'music.mp3',  kind: 'audio', durationTicks: 20 * TICKS_PER_SECOND, hasAudio: true, audioSampleRate: 48000, audioChannels: 2, codec: 'mp3', waveformPath: '/static/demo/music.peaks' },
  '/static/demo/voice.mp3':  { path: '/static/demo/voice.mp3',  name: 'voiceover.mp3', kind: 'audio', durationTicks: 9 * TICKS_PER_SECOND, hasAudio: true, audioSampleRate: 48000, audioChannels: 1, codec: 'mp3', waveformPath: '/static/demo/voice.peaks' },
};

function createWebRuntime(): NativeBridge {
  const exportEvents = new Emitter<ExportEvent>();
  const mediaReady = new Emitter<MediaAsset>();
  const runningExports = new Map<string, WebExporter>();
  const projects = new Map<string, string>();

  return {
    isWeb: true, isMock: true,
    runtimeLabel: hasWebCodecs() ? gateLabel : `${gateLabel} (MediaRecorder, real-time)`,
    mediaUrl: p => p,
    async getHwCapabilities() {
      // Probed, not assumed: which codecs VideoEncoder can really open on this machine.
      const p = await probeEncoders();
      const gpu = (() => { try { const c = document.createElement('canvas'); const gl = c.getContext('webgl'); const dbg = gl?.getExtension('WEBGL_debug_renderer_info'); return dbg ? String(gl!.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : undefined; } catch { return undefined; } })();
      return { encoders: p.engine === 'webcodecs' ? (p.hardware ? ['auto', 'software'] : ['software']) : ['software'], decoders: p.engine === 'webcodecs' ? ['webcodecs'] : [], ffmpegVersion: p.engine === 'webcodecs' ? `WebCodecs (${p.codecs.join(', ') || 'no codec'})${p.hardware ? ' · hardware accelerated' : ' · software'}` : `MediaRecorder ${p.codecs[0]}`, gpuName: gpu, engine: p.engine, codecs: p.codecs };
    },
    async importMedia(path) {
      const meta = DEMO_MEDIA[path];
      if (meta) { // bundled sample: metadata is known, enrichment files are pre-generated
        const asset: MediaAsset = { id: crypto.randomUUID(), ...meta, waveformPath: undefined, thumbnailSpritePath: undefined };
        setTimeout(() => mediaReady.emit({ ...asset, waveformPath: meta.waveformPath, thumbnailSpritePath: meta.thumbnailSpritePath }), 300);
        return asset;
      }
      // any other URL (http(s), blob:) → fetch and probe for real
      const known = fileRegistry.get(path); if (known) { const [a] = await this.importFiles([known]); return a; }
      const res = await fetch(path); if (!res.ok) throw new Error(`Cannot fetch ${path}: ${res.status}`);
      const blob = await res.blob();
      const file = new File([blob], decodeURIComponent(path.split('#').pop() ?? path.split('/').pop() ?? 'media'), { type: blob.type });
      const [a] = await this.importFiles([file]); return a;
    },
    async importFiles(files, onProgress) {
      const out: MediaAsset[] = [];
      for (const f of files) {
        const asset = await importFile(f, enriched => mediaReady.emit(enriched), p => onProgress?.(f, p));
        if (webOnly.indexedDbFilePersistence) persistFile(asset.id, f).catch(() => {}); // browser tier only: survive tab reloads
        out.push(asset);
      }
      return out;
    },
    onMediaReady: async cb => mediaReady.on(cb),
    async extractFrame(path, ticks, maxWidth = 1280) {
      // Use the browser decoder for a frame-exact still
      const video = document.createElement('video'); video.src = path; video.muted = true; video.preload = 'auto';
      await new Promise<void>((res, rej) => { video.onloadedmetadata = () => res(); video.onerror = () => rej(new Error('load')); });
      video.currentTime = ticks / TICKS_PER_SECOND;
      await new Promise<void>(res => { video.onseeked = () => res(); });
      const scale = Math.min(1, maxWidth / video.videoWidth);
      const c = document.createElement('canvas'); c.width = video.videoWidth * scale; c.height = video.videoHeight * scale;
      c.getContext('2d')!.drawImage(video, 0, 0, c.width, c.height);
      return c.toDataURL('image/jpeg', 0.9);
    },
    async readBinary(path) { const r = await fetch(path); if (!r.ok) throw new Error(`${r.status} ${path}`); return new Uint8Array(await r.arrayBuffer()); },

    async startExport(jobId, project, preset, outputPath) {
      // Web export: WebCodecs (hardware H.264/VP9 + AAC/Opus, faster than real time) with MediaRecorder as the last-resort fallback.
      const fps = preset.fps.num / preset.fps.den;
      const bitrate = preset.rateControl.mode === 'bitrate' ? preset.rateControl.kbps * 1000 : Math.round(Math.max(1.5, 16 - preset.rateControl.crf * 0.35) * 1e6 * (preset.width * preset.height) / (1920 * 1080));
      const exporter = new WebExporter(project, (ctx, proj, at, media) => drawComposition(ctx, proj, at, media, { captions: preset.burnCaptions !== false }),
        { width: preset.width, height: preset.height, fps, container: preset.container === 'webm' ? 'webm' : 'mp4', videoBitsPerSecond: bitrate, audioBitsPerSecond: Math.max(64, preset.audioKbps || 192) * 1000, rangeTicks: preset.rangeTicks, encodeSpeed: preset.encodeSpeed ?? 'balanced', includeAudio: preset.audioCodec !== 'none', scanRate: preset.encodeSpeed === 'quality' ? 2 : preset.encodeSpeed === 'fast' ? 8 : 4, mediaUrl: p => p },
        p => exportEvents.emit({ type: 'progress', jobId, frame: p.frame, fps: p.fps, speed: p.speed, outTimeTicks: p.outTimeTicks, percent: p.percent }),
        line => exportEvents.emit({ type: 'log', jobId, line }));
      runningExports.set(jobId, exporter);
      // Exact frame count from the actual project / range duration — same formula as the exporter's span().
      const projEnd = Object.values(project.clips).reduce((m, c) => Math.max(m, c.startTicks + c.durationTicks), 0);
      const rs = Math.max(0, preset.rangeTicks?.start ?? 0), re = Math.min(preset.rangeTicks?.end ?? projEnd, projEnd);
      const totalTicks = Math.max(1, re - rs);
      if (!preset.rangeTicks) exportEvents.emit({ type: 'log', jobId, line: 'note: no explicit range received — rendering the whole project span' });
      exportEvents.emit({ type: 'started', jobId, totalFrames: Math.max(1, Math.round((totalTicks / TICKS_PER_SECOND) * fps)), encoder: hasWebCodecs() ? 'WebCodecs' : 'MediaRecorder' });
      exportEvents.emit({ type: 'log', jobId, line: `${Object.keys(project.clips).length} clips · ${project.trackOrder.length} tracks · ${(totalTicks / TICKS_PER_SECOND).toFixed(2)} s @ ${fps} fps` });
      (async () => {
        try {
          const res = await exporter.run();
          const name = (outputPath.split(/[\\/]/).pop() || 'najhin-export').replace(/\.[a-z0-9]+$/i, '') + '.' + extensionFor(res.mimeType);
          exportEvents.emit({ type: 'log', jobId, line: `${res.engine}/${res.codec}: ${(res.bytes / 1048576).toFixed(1)} MB in ${(res.elapsedMs / 1000).toFixed(1)} s` });
          // Save: File System Access handle picked in the dialog (if any) → native "Save As" location; else download / share sheet
          const handle = (window as any).__najhinSaveHandle as FileSystemFileHandle | undefined; (window as any).__najhinSaveHandle = undefined;
          let saved = name;
          if (isMobileUA() && !handle) { const shared = await shareBlob(res.blob, name).catch(() => false); if (!shared) saved = await saveBlob(res.blob, name); }
          else saved = await saveBlob(res.blob, name, handle);
          lastExport = { blob: res.blob, name: saved };
          exportEvents.emit({ type: 'completed', jobId, outputPath: handle ? outputPath : saved, elapsedMs: Math.round(res.elapsedMs) });
        } catch (e: any) {
          if (e?.name === 'AbortError') exportEvents.emit({ type: 'cancelled', jobId });
          else exportEvents.emit({ type: 'failed', jobId, error: e?.message ?? String(e), stderrTail: '' });
        } finally { runningExports.delete(jobId); }
      })();
    },
    async cancelExport(jobId) { runningExports.get(jobId)?.cancel(); },
    onExportEvent: async cb => exportEvents.on(cb),

    // Web runtime: capture goes through getDisplayMedia/getUserMedia (RecorderDialog); the browser's own picker lists the sources.
    hasNativeRecorder: false,
    async listCameras() { return []; },
    async onNativeFileDrop() { return () => {}; },
    async listCaptureSources() { return [{ id: 'browser-picker', kind: 'display', name: 'Screen / window / tab (browser picker)', width: screen.width, height: screen.height, scaleFactor: devicePixelRatio, isPrimary: true }]; },
    async listAudioDevices() { const d = await this.listMediaDevices(); return d.microphones.map((m, i) => ({ id: m.id, name: m.label, kind: 'input' as const, isDefault: i === 0 })); },
    async startRecording() { throw new Error('Native screen capture (WGC / ScreenCaptureKit) runs in the desktop app. In a browser the Record dialog uses getDisplayMedia instead.'); },
    async pauseRecording() { throw new Error('not recording'); },
    async resumeRecording() { throw new Error('not recording'); },
    async stopRecording() { throw new Error('not recording'); },
    async recordingStatus() { return { phase: 'idle' as const, elapsedMs: 0, recordedMs: 0 }; },
    async onRecordingEvent() { return () => {}; },
    async onRecordingHotkey() { return () => {}; },
    async capturePermissions(): Promise<CapturePermissions> { const ok = !!(navigator.mediaDevices && 'getDisplayMedia' in navigator.mediaDevices); return { screen: ok ? 'prompt' : 'denied', microphone: 'prompt', apiAvailable: ok, platform: 'web', hint: 'The browser shows its own picker and permission prompts.' }; },
    async requestCapturePermissions() { return this.capturePermissions(); },
    async defaultRecordingDir() { return isMobileUA() ? 'Downloads' : '~/Videos/Najhin/Recordings'; },
    async setWindowHidden() { /* a browser tab cannot minimise itself */ },
    async saveProject(path, json) { projects.set(path, json); localStorage.setItem(`najhin:${path}`, json); },

    /* ---- dialogs (browser fallbacks) ---- */
    async pickSavePath({ defaultName, extension, title }) {
      // Chromium/Edge: real native "Save As" via File System Access API
      const w = window as any;
      if (typeof w.showSaveFilePicker === 'function') {
        try {
          const handle = await w.showSaveFilePicker({ suggestedName: defaultName, types: [{ description: `${extension.toUpperCase()} video`, accept: { 'video/*': [`.${extension}`] } }] });
          // Browsers never expose absolute paths; keep the handle so the exporter can write straight into the chosen file.
          (window as any).__najhinSaveHandle = handle;
          return `~/Videos/${handle.name}`;
        } catch (e: any) { if (e?.name === 'AbortError') return null; }
      }
      // Firefox/Safari: fall back to a prompt
      const name = window.prompt(title ?? 'Save as', defaultName);
      return name ? `~/Videos/${name.endsWith(`.${extension}`) ? name : `${name}.${extension}`}` : null;
    },
    async pickMediaFiles() {
      const files = await pickFilesBrowser();
      // Return object URLs; importMedia() resolves them to real probes. Prefer importFiles() directly when you have Files.
      return files.map(f => { const u = URL.createObjectURL(f); fileRegistry.set(u, f); return u; });
    },
    async defaultExportDir() { return '~/Videos'; },
    async revealInFolder(path) { if (lastExport) { await saveBlob(lastExport.blob, lastExport.name); } else flashMock(`Saved as ${path.split(/[\\/]/).pop()}`); },
    async loadProject(path) { const j = projects.get(path) ?? localStorage.getItem(`najhin:${path}`); if (!j) throw new Error('not found'); return j; },
    async pickProjectSavePath({ defaultName }) { return window.prompt('Save project as', defaultName); },
    async pickProjectOpenPath() { return null; },
    async pickFolder(title) {
      const w = window as any;
      if (typeof w.showDirectoryPicker === 'function') { try { const h = await w.showDirectoryPicker({ mode: 'readwrite' }); return h.name; } catch (e: any) { if (e?.name === 'AbortError') return null; } }
      return window.prompt(title ?? 'Folder path', '~/Videos');
    },
    async listMediaDevices() {
      try {
        let devs = await navigator.mediaDevices.enumerateDevices();
        if (!devs.some(d => d.label)) { // labels hidden until a permission is granted
          try { const s = await navigator.mediaDevices.getUserMedia({ audio: true, video: true }); s.getTracks().forEach(t => t.stop()); devs = await navigator.mediaDevices.enumerateDevices(); }
          catch { try { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); s.getTracks().forEach(t => t.stop()); devs = await navigator.mediaDevices.enumerateDevices(); } catch { /* no permission */ } }
        }
        return { cameras: devs.filter(d => d.kind === 'videoinput').map((d, i) => ({ id: d.deviceId, label: d.label || `Camera ${i + 1}` })), microphones: devs.filter(d => d.kind === 'audioinput').map((d, i) => ({ id: d.deviceId, label: d.label || `Microphone ${i + 1}` })) };
      } catch { return { cameras: [], microphones: [] }; }
    },
    async runtimeInfo() { return { platform: 'web', native: false, ffmpegSidecar: false, arch: (navigator as any).userAgentData?.architecture ?? 'unknown', appVersion: 'web' }; },
    async saveTextFile(defaultName, text, mime = 'text/plain') { return saveBlob(new Blob([text], { type: mime }), defaultName); },
  };
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
void sleep;
/** Object-URL → File map so importMedia(url) can reuse the original File without re-fetching. */
const fileRegistry = new Map<string, File>();
export function pickFilesBrowser(accept = 'video/*,audio/*,image/*,.mkv,.mov,.m4a,.flac'): Promise<File[]> {
  return new Promise(resolve => {
    const input = document.createElement('input'); input.type = 'file'; input.multiple = true; input.accept = accept; input.style.display = 'none';
    document.body.appendChild(input);
    const done = (files: File[]) => { input.remove(); resolve(files); };
    input.onchange = () => done(Array.from(input.files ?? []));
    input.addEventListener('cancel', () => done([]));
    input.click();
  });
}
function flashMock(msg: string) { const el = document.createElement('div'); el.className = 'toast'; el.textContent = msg; document.body.appendChild(el); setTimeout(() => el.classList.add('show')); setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.remove(), 300); }, 2200); }

export const native: NativeBridge = isTauri
  ? (await import('./native.tauri')).native
  : createWebRuntime();
