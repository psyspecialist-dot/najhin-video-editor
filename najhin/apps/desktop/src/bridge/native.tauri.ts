/**
 * Typed bridge to the Rust backend. The ONLY file allowed to import @tauri-apps/api.
 * Everything else talks to `native.*`, which makes the UI testable in a plain browser
 * (swap this module for a mock in Vitest/Storybook).
 */
import { invoke, convertFileSrc } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { readFile } from '@tauri-apps/plugin-fs';
import { save, open } from '@tauri-apps/plugin-dialog';
import { videoDir, join } from '@tauri-apps/api/path';
import type {
  AudioDevice, CapturePermissions, CaptureSource, ExportEvent, ExportPreset, HwCapabilities,
  MediaAsset, Project, RecorderStatus, RecordingConfig, RecordingEvent, RecordingResult, Ticks,
} from '@najhin/shared-types';
import type { NativeBridge, RuntimeInfo } from './native';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { importFile } from '@najhin/web-media';
import { isNativeMobile, runtimeLabel } from '../runtime';

export const native: NativeBridge = {
  isWeb: false, isMock: false,
  runtimeLabel,
  /** Absolute paths are served through Tauri's asset protocol so <video>/<img> can decode them directly. */
  mediaUrl: (p: string) => (/^(blob:|data:|https?:|asset:)/.test(p) ? p : convertFileSrc(p)),
  readBinary: (path: string) => readFile(path),
  /* capabilities */
  getHwCapabilities: async () => {
    if (isNativeMobile) { const { probeEncoders } = await import('@najhin/web-media/export'); const p = await probeEncoders(); return { encoders: ['software'], decoders: [], ffmpegVersion: 'in-app WebCodecs (MediaCodec / VideoToolbox)', engine: p.engine, codecs: p.codecs, gpuName: p.hardware ? 'hardware encoder' : undefined }; }
    const c = await invoke<HwCapabilities>('get_hw_capabilities'); return { ...c, engine: 'ffmpeg' };
  },
  runtimeInfo: () => invoke<RuntimeInfo>('runtime_info'),

  /* media */
  importMedia: (path: string) => invoke<MediaAsset>('import_media', { path }),
  async importFiles(files, onProgress) {
    // Files dragged from the OS carry a real path in Tauri (webkitRelativePath / path); probe with ffprobe when we have it,
    // otherwise fall back to the in-webview probe (works for blobs / mobile share targets too).
    const out: MediaAsset[] = [];
    for (const f of files) {
      const p = (f as any).path as string | undefined;
      if (p) out.push(await invoke<MediaAsset>('import_media', { path: p }));
      else { const a = await importFile(f, enriched => window.dispatchEvent(new CustomEvent('najhin:media-ready', { detail: enriched })), pr => onProgress?.(f, pr)); out.push(a); }
    }
    return out;
  },
  onMediaReady: async (cb: (asset: MediaAsset) => void): Promise<UnlistenFn> => {
    const un = await listen<MediaAsset>('media://ready', e => cb(e.payload));
    const h = (e: Event) => cb((e as CustomEvent).detail); window.addEventListener('najhin:media-ready', h);
    return () => { un(); window.removeEventListener('najhin:media-ready', h); };
  },

  /** Frame-exact still at `ticks` (source time). Returns a Blob URL — caller must revokeObjectURL. */
  async extractFrame(path: string, ticks: Ticks, maxWidth = 1920): Promise<string> {
    const bytes = await invoke<ArrayBuffer>('extract_frame', { path, ticks, maxWidth });
    return URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
  },

  /* export */
  startExport: async (jobId: string, project: Project, preset: ExportPreset, outputPath: string) => {
    if (isNativeMobile) { const { startMobileExport } = await import('./native.mobile'); return startMobileExport(jobId, project, preset, outputPath); }
    return invoke<void>('start_export', { jobId, project, preset, outputPath });
  },
  cancelExport: async (jobId: string) => { if (isNativeMobile) { const { cancelMobileExport } = await import('./native.mobile'); return cancelMobileExport(jobId); } return invoke<void>('cancel_export', { jobId }); },
  onExportEvent: async (cb: (e: ExportEvent) => void): Promise<UnlistenFn> => {
    const un = await listen<ExportEvent>('export://event', e => cb(e.payload));
    const h = (e: Event) => cb((e as CustomEvent).detail); window.addEventListener('najhin:export-event', h);
    return () => { un(); window.removeEventListener('najhin:export-event', h); };
  },

  /* recording — native desktop pipeline (recorder/mod.rs). Mobile shells have no screen capture API → hasNativeRecorder=false. */
  hasNativeRecorder: !isNativeMobile,
  listCaptureSources: () => invoke<CaptureSource[]>('list_capture_sources'),
  listCameras: () => invoke<CaptureSource[]>('list_cameras'),
  onNativeFileDrop: async (cb: (paths: string[]) => void) => { const w = getCurrentWindow(); return w.onDragDropEvent(e => { if (e.payload.type === 'drop' && e.payload.paths?.length) cb(e.payload.paths); }); },
  listAudioDevices: () => invoke<AudioDevice[]>('list_audio_devices'),
  startRecording: (config: RecordingConfig) => invoke<string>('start_recording', { config }),
  pauseRecording: () => invoke<void>('pause_recording'),
  resumeRecording: () => invoke<void>('resume_recording'),
  stopRecording: () => invoke<RecordingResult>('stop_recording'),
  recordingStatus: () => invoke<RecorderStatus>('recording_status'),
  onRecordingEvent: (cb: (e: RecordingEvent) => void) => listen<RecordingEvent>('recording://event', e => cb(e.payload)),
  onRecordingHotkey: (cb: (a: 'pauseResume' | 'stop') => void) => listen<'pauseResume' | 'stop'>('recording://hotkey', e => cb(e.payload)),
  capturePermissions: () => invoke<CapturePermissions>('capture_permissions'),
  requestCapturePermissions: () => invoke<CapturePermissions>('request_capture_permissions'),
  defaultRecordingDir: () => invoke<string>('default_recording_dir'),
  setWindowHidden: async (hidden: boolean) => { try { await invoke<void>('set_window_hidden', { hidden }); } catch { const w = getCurrentWindow(); if (hidden) await w.minimize(); else { await w.unminimize(); await w.setFocus(); } } },

  /* persistence */
  saveProject: (path: string, json: string) => invoke<void>('save_project', { path, json }),
  loadProject: (path: string) => invoke<string>('load_project', { path }),

  /* dialogs — native OS sheets on Windows (IFileSaveDialog) and macOS (NSSavePanel) */
  async pickSavePath({ defaultName, extension, title }) {
    const dir = await videoDir().catch(() => undefined);
    const path = await save({
      title: title ?? 'Export video',
      defaultPath: dir ? await join(dir, defaultName) : defaultName,
      filters: [{ name: `${extension.toUpperCase()} video`, extensions: [extension] }],
      canCreateDirectories: true,
    });
    if (!path) return null;
    return path.toLowerCase().endsWith(`.${extension}`) ? path : `${path}.${extension}`;
  },
  async pickMediaFiles() {
    const res = await open({ multiple: true, directory: false, title: 'Import media',
      filters: [{ name: 'Media', extensions: ['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v', 'mp3', 'wav', 'aac', 'm4a', 'flac', 'ogg', 'png', 'jpg', 'jpeg', 'gif', 'webp'] }] });
    if (!res) return []; return Array.isArray(res) ? res : [res];
  },
  defaultExportDir: () => videoDir(),
  revealInFolder: (path: string) => invoke<void>('reveal_in_folder', { path }),
  async pickProjectSavePath({ defaultName }) {
    const path = await save({ title: 'Save project', defaultPath: defaultName, filters: [{ name: 'Najhin project', extensions: ['najhin'] }], canCreateDirectories: true });
    if (!path) return null; return path.toLowerCase().endsWith('.najhin') ? path : `${path}.najhin`;
  },
  async pickProjectOpenPath() { const r = await open({ multiple: false, directory: false, title: 'Open project', filters: [{ name: 'Najhin project', extensions: ['najhin', 'json'] }] }); return (Array.isArray(r) ? r[0] : r) ?? null; },
  async pickFolder(title) { const r = await open({ directory: true, multiple: false, title: title ?? 'Choose folder' }); return (Array.isArray(r) ? r[0] : r) ?? null; },
  async listMediaDevices() {
    // WebView2 / WKWebView expose the same WebRTC device list as a browser; the Rust side lists loopback devices separately.
    try { const devs = await navigator.mediaDevices.enumerateDevices(); return { cameras: devs.filter(d => d.kind === 'videoinput').map((d, i) => ({ id: d.deviceId, label: d.label || `Camera ${i + 1}` })), microphones: devs.filter(d => d.kind === 'audioinput').map((d, i) => ({ id: d.deviceId, label: d.label || `Microphone ${i + 1}` })) }; }
    catch { return { cameras: [], microphones: [] }; }
  },
  async saveTextFile(defaultName, text) {
    const ext = defaultName.split('.').pop() ?? 'txt';
    const path = await save({ defaultPath: defaultName, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] }); if (!path) return null;
    await invoke<void>('save_project', { path, json: text }); return path; // save_project = atomic UTF-8 write
  },
};
