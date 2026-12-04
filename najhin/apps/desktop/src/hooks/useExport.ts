/**
 * Export orchestration hook. One job at a time per UI (concurrent HW encodes
 * compete for the same NVENC / VideoToolbox session slots).
 *
 * ETA: exponential moving average of the *recent* encode rate (frames / s) so a
 * slow start (encoder init) or a burst doesn't make the estimate jump around.
 * `elapsedSeconds` ticks every 500 ms while running so the UI stays alive even
 * when ffmpeg is between progress blocks.
 */
import { useEffect, useRef, useState, useCallback } from 'react';
import type { ExportEvent, ExportPreset, Project } from '@najhin/shared-types';
import { native } from '../bridge/native';

export interface ExportState {
  status: 'idle' | 'running' | 'done' | 'failed' | 'cancelled';
  jobId?: string;
  percent: number; frame: number; totalFrames: number;
  fps: number; speed: number; encoder?: string;
  elapsedSeconds: number; etaSeconds?: number;
  outputPath?: string; error?: string; log: string[];
}

const IDLE: ExportState = { status: 'idle', percent: 0, frame: 0, totalFrames: 0, fps: 0, speed: 0, elapsedSeconds: 0, log: [] };

export const PRESETS: Record<string, Omit<ExportPreset, 'width' | 'height' | 'fps'>> = {
  'MP4 — YouTube / Web (H.264)': { container: 'mp4', videoCodec: 'h264', rateControl: { mode: 'crf', crf: 18 }, audioCodec: 'aac', audioKbps: 192, hw: 'auto' },
  'MP4 — HEVC smaller file':     { container: 'mp4', videoCodec: 'hevc', rateControl: { mode: 'crf', crf: 24 }, audioCodec: 'aac', audioKbps: 160, hw: 'auto' },
  'MOV — ProRes 422 (editing)':  { container: 'mov', videoCodec: 'prores', rateControl: { mode: 'crf', crf: 0 }, audioCodec: 'pcm', audioKbps: 0, hw: 'auto' },
  'WebM — VP9 + Opus':           { container: 'webm', videoCodec: 'vp9', rateControl: { mode: 'bitrate', kbps: 6000 }, audioCodec: 'opus', audioKbps: 128, hw: 'software' },
  'GIF — animated':              { container: 'gif', videoCodec: 'h264', rateControl: { mode: 'crf', crf: 0 }, audioCodec: 'none', audioKbps: 0, hw: 'software' },
};

export function useExport() {
  const [state, setState] = useState<ExportState>(IDLE);
  const startedAt = useRef(0);
  const rate = useRef<{ t: number; frame: number; ema: number } | null>(null);

  // elapsed ticker
  useEffect(() => {
    if (state.status !== 'running') return;
    const id = setInterval(() => setState(s => (s.status === 'running' ? { ...s, elapsedSeconds: (Date.now() - startedAt.current) / 1000 } : s)), 500);
    return () => clearInterval(id);
  }, [state.status]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    native.onExportEvent((e: ExportEvent) => {
      setState(s => {
        if (s.jobId && e.jobId !== s.jobId) return s;
        switch (e.type) {
          case 'started':
            startedAt.current = Date.now(); rate.current = null;
            return { ...s, status: 'running', encoder: e.encoder, totalFrames: e.totalFrames, percent: 0, frame: 0, elapsedSeconds: 0, etaSeconds: undefined };
          case 'progress': {
            const now = Date.now();
            let eta = s.etaSeconds;
            if (rate.current) {
              const dt = (now - rate.current.t) / 1000, df = e.frame - rate.current.frame;
              if (dt > 0.2 && df >= 0) {
                const inst = df / dt;
                const ema = rate.current.ema ? rate.current.ema * 0.7 + inst * 0.3 : inst;
                rate.current = { t: now, frame: e.frame, ema };
                if (ema > 0.01 && s.totalFrames > 0) eta = Math.max(0, (s.totalFrames - e.frame) / ema);
              }
            } else rate.current = { t: now, frame: e.frame, ema: 0 };
            return { ...s, percent: e.percent, frame: e.frame, fps: e.fps, speed: e.speed, etaSeconds: eta, elapsedSeconds: (now - startedAt.current) / 1000 };
          }
          case 'log': return { ...s, log: [...s.log.slice(-299), e.line] };
          case 'completed': return { ...s, status: 'done', percent: 100, frame: s.totalFrames, etaSeconds: 0, outputPath: e.outputPath, elapsedSeconds: e.elapsedMs / 1000 };
          case 'failed': return { ...s, status: 'failed', error: `${e.error}\n${e.stderrTail}`.trim() };
          case 'cancelled': return { ...s, status: 'cancelled', etaSeconds: undefined };
        }
      });
    }).then(u => { unlisten = u; });
    return () => unlisten?.();
  }, []);

  const start = useCallback(async (project: Project, preset: ExportPreset, outputPath: string) => {
    const jobId = crypto.randomUUID();
    startedAt.current = Date.now();
    setState({ ...IDLE, status: 'running', jobId, outputPath, log: [`→ ${outputPath}`] });
    try { await native.startExport(jobId, project, preset, outputPath); }
    catch (err) { setState(s => ({ ...s, status: 'failed', error: String(err) })); }
  }, []);

  /** Sends cancel to Rust; the UI flips to 'cancelled' when the backend confirms (child killed, partial file removed). */
  const cancel = useCallback(() => {
    if (!state.jobId) return;
    setState(s => ({ ...s, log: [...s.log, '… cancel requested'] }));
    native.cancelExport(state.jobId).catch(err => setState(s => ({ ...s, log: [...s.log, `cancel failed: ${err}`] })));
  }, [state.jobId]);

  const reset = useCallback(() => setState(IDLE), []);

  return { state, start, cancel, reset };
}
