/**
 * Native mobile export (Android / iOS Tauri shell).
 *
 * There is no FFmpeg sidecar on phones, so the render runs in the native WebView through the same deterministic
 * WebCodecs pipeline as the desktop fallback — but with NO browser constraints:
 *   • sources are read straight from the device through the asset protocol (no upload, no CORS, no IndexedDB copy)
 *   • the encoder is the platform hardware encoder (MediaCodec on Android, VideoToolbox on iOS) exposed via WebCodecs
 *   • the result is written to the user-chosen path with the Tauri fs plugin (no <a download>, no share-sheet detour)
 * Progress/cancel/completion are emitted on the same `ExportEvent` channel the Export dialog already listens to.
 */
import { writeFile } from '@tauri-apps/plugin-fs';
import type { ExportEvent, ExportPreset, Project } from '@najhin/shared-types';
import { TICKS_PER_SECOND } from '@najhin/shared-types';
import { WebExporter, extensionFor } from '@najhin/web-media/export';
import { convertFileSrc } from '@tauri-apps/api/core';
import { drawComposition } from '../components/Preview/compositor';

const running = new Map<string, WebExporter>();
const emit = (e: ExportEvent) => window.dispatchEvent(new CustomEvent('najhin:export-event', { detail: e }));

export async function startMobileExport(jobId: string, project: Project, preset: ExportPreset, outputPath: string): Promise<void> {
  const fps = preset.fps.num / preset.fps.den;
  const bitrate = preset.rateControl.mode === 'bitrate' ? preset.rateControl.kbps * 1000 : Math.round(Math.max(1.5, 16 - preset.rateControl.crf * 0.35) * 1e6 * (preset.width * preset.height) / (1920 * 1080));
  const mediaUrl = (p: string) => (/^(blob:|data:|https?:|asset:)/.test(p) ? p : convertFileSrc(p));
  const exporter = new WebExporter(project, (ctx, proj, at, media) => drawComposition(ctx, proj, at, media, { captions: preset.burnCaptions !== false }),
    { width: preset.width, height: preset.height, fps, container: preset.container === 'webm' ? 'webm' : 'mp4', videoBitsPerSecond: bitrate, audioBitsPerSecond: Math.max(64, preset.audioKbps || 192) * 1000,
      rangeTicks: preset.rangeTicks, encodeSpeed: preset.encodeSpeed ?? 'fast', includeAudio: preset.audioCodec !== 'none', scanRate: 8, mediaUrl, allowMediaRecorder: false },
    p => emit({ type: 'progress', jobId, frame: p.frame, fps: p.fps, speed: p.speed, outTimeTicks: p.outTimeTicks, percent: p.percent }),
    line => emit({ type: 'log', jobId, line }));
  running.set(jobId, exporter);
  const projEnd = Object.values(project.clips).reduce((m, c) => Math.max(m, c.startTicks + c.durationTicks), 0);
  const rs = Math.max(0, preset.rangeTicks?.start ?? 0), re = Math.min(preset.rangeTicks?.end ?? projEnd, projEnd);
  emit({ type: 'started', jobId, totalFrames: Math.max(1, Math.round(((re - rs) / TICKS_PER_SECOND) * fps)), encoder: 'WebCodecs (native WebView · hardware)' });
  (async () => {
    try {
      const res = await exporter.run();
      const path = outputPath.replace(/\.[a-z0-9]+$/i, '') + '.' + extensionFor(res.mimeType);
      emit({ type: 'log', jobId, line: `${res.engine}/${res.codec}: ${(res.bytes / 1048576).toFixed(1)} MB in ${(res.elapsedMs / 1000).toFixed(1)} s → ${path}` });
      await writeFile(path, new Uint8Array(await res.blob.arrayBuffer()));
      emit({ type: 'completed', jobId, outputPath: path, elapsedMs: Math.round(res.elapsedMs) });
    } catch (e: any) {
      if (e?.name === 'AbortError') emit({ type: 'cancelled', jobId });
      else emit({ type: 'failed', jobId, error: e?.message ?? String(e), stderrTail: '' });
    } finally { running.delete(jobId); }
  })();
}

export async function cancelMobileExport(jobId: string): Promise<void> { running.get(jobId)?.cancel(); }
