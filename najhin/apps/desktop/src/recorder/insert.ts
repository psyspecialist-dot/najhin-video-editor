/**
 * Hand-off from a finished recording to the editor: Media Bin assets + aligned clips on dedicated tracks,
 * selected and ready for trim/split, speed, colour remove/replace, flip and export.
 *
 * Native sessions (desktop): screen.mp4 (+ mic.wav, system.wav) are probed with ffprobe through
 * `native.importMedia(path)`; each layer lands on its own track at the playhead so they can be muted,
 * trimmed or replaced independently. `recording.mp4` (muxed) is added to the Media Bin only (share-ready).
 * Web sessions (browser): a single Blob is imported with `native.importFiles`.
 */
import { TICKS_PER_SECOND, type CursorSample, type MediaAsset, type RecordingResult } from '@najhin/shared-types';
import type { TimelineStore } from '@najhin/timeline-engine';
import { native } from '../bridge/native';

const sec = (ms: number) => Math.round((ms / 1000) * TICKS_PER_SECOND);
const stamp = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

function trackFor(store: TimelineStore, kind: 'recording' | 'audio', name: string) {
  const doc = store.getDocument();
  return doc.trackOrder.map(t => doc.tracks[t]).find(t => t.kind === kind && t.name === name)?.id ?? store.addTrack(kind, name);
}
function clipAt(store: TimelineStore, trackId: string, asset: MediaAsset, startTicks: number, durationTicks: number, label: string, cursorData?: CursorSample[]) {
  return store.addClip({ trackId, assetId: asset.id, startTicks, durationTicks, sourceInTicks: 0, speed: 1, transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }, volume: 1, muted: false, fadeInTicks: 0, fadeOutTicks: 0, label, cursorData });
}

export interface InsertOutcome { clipIds: string[]; assets: MediaAsset[]; label: string }

/** Native (Rust) session → Media Bin + tracks "Screen Recording" / "Microphone" / "System audio". */
export async function insertNativeRecording(store: TimelineStore, r: RecordingResult, opts: { cursorData?: CursorSample[]; name?: string } = {}): Promise<InsertOutcome> {
  const kind = r.kind ?? 'screen';
  const label = opts.name ?? `${kind === 'camera' ? 'Camera' : kind === 'audio' ? 'Voice' : 'Screen'} ${stamp()}`;
  const durationTicks = Math.max(1, sec(r.recordedMs || r.durationMs));
  if (kind === 'audio') { // voice-over: mic.wav (+ system.wav) only
    const mic = r.micPath ? fix(await native.importMedia(r.micPath), { name: `${label}.wav`, durationTicks, kind: 'audio' }) : null;
    const sys = r.systemAudioPath ? fix(await native.importMedia(r.systemAudioPath).catch(() => null), { name: `${label} — system.wav`, durationTicks, kind: 'audio' }) : null;
    if (!mic && !sys) throw new Error('No audio file was produced');
    const at = store.getTransient().playheadTicks;
    store.beginBatch('Insert voice-over');
    const assets = [mic, sys].filter((a): a is MediaAsset => !!a); assets.forEach(a => store.addAsset(a));
    const clipIds: string[] = [];
    if (mic) clipIds.push(clipAt(store, trackFor(store, 'audio', 'Voice-over'), mic, at, mic.durationTicks || durationTicks, label));
    if (sys) clipIds.push(clipAt(store, trackFor(store, 'audio', 'System audio'), sys, at, sys.durationTicks || durationTicks, `${label} — system`));
    store.endBatch(); store.select(clipIds);
    return { clipIds, assets, label };
  }
  const screen = fix(await native.importMedia(r.screenPath), { name: `${label}.mp4`, durationTicks, kind: 'video', width: r.width, height: r.height, fps: r.fps });
  const mic = r.micPath ? fix(await native.importMedia(r.micPath).catch(() => null), { name: `${label} — mic.wav`, durationTicks, kind: 'audio' }) : null;
  const sys = r.systemAudioPath ? fix(await native.importMedia(r.systemAudioPath).catch(() => null), { name: `${label} — system.wav`, durationTicks, kind: 'audio' }) : null;
  const muxed = r.muxedPath ? fix(await native.importMedia(r.muxedPath).catch(() => null), { name: `${label} (with audio).mp4`, durationTicks, kind: 'video', width: r.width, height: r.height, fps: r.fps }) : null;

  const at = store.getTransient().playheadTicks;
  store.beginBatch(kind === 'camera' ? 'Insert camera recording' : 'Insert screen recording');
  const assets = [screen, mic, sys, muxed].filter((a): a is MediaAsset => !!a);
  assets.forEach(a => store.addAsset(a));
  const clipIds = [clipAt(store, trackFor(store, 'recording', kind === 'camera' ? 'Camera' : 'Screen Recording'), screen, at, durationTicks, label, kind === 'screen' ? opts.cursorData : undefined)];
  if (mic) clipIds.push(clipAt(store, trackFor(store, 'audio', 'Microphone'), mic, at, Math.min(durationTicks, mic.durationTicks || durationTicks), `${label} — mic`));
  if (sys) clipIds.push(clipAt(store, trackFor(store, 'audio', 'System audio'), sys, at, Math.min(durationTicks, sys.durationTicks || durationTicks), `${label} — system`));
  store.endBatch(); store.select(clipIds);
  return { clipIds, assets, label };
}

/** Browser session (MediaRecorder Blob) → one clip on "Screen Recording" / "Camera" / "Voice-over". */
export async function insertBlobRecording(store: TimelineStore, blob: Blob, meta: { mimeType: string; durationMs: number; mode: 'screen' | 'camera' | 'mic' }, cursorData?: CursorSample[]): Promise<InsertOutcome> {
  const label = `${meta.mode === 'screen' ? 'Screen' : meta.mode === 'camera' ? 'Camera' : 'Voice'} ${stamp()}`;
  const file = new File([blob], `${label.replace(/[: ]/g, '-')}.${meta.mimeType.includes('mp4') ? 'mp4' : 'webm'}`, { type: meta.mimeType });
  const [asset] = await native.importFiles([file]);
  const durationTicks = asset.durationTicks > TICKS_PER_SECOND / 10 ? asset.durationTicks : sec(meta.durationMs);
  const fixed = { ...asset, durationTicks, name: label };
  store.beginBatch('Insert recording');
  store.addAsset(fixed);
  const kind = meta.mode === 'mic' ? 'audio' : 'recording';
  const trackId = trackFor(store, kind, meta.mode === 'mic' ? 'Voice-over' : meta.mode === 'camera' ? 'Camera' : 'Screen Recording');
  const clipId = clipAt(store, trackId, fixed, store.getTransient().playheadTicks, durationTicks, label, meta.mode === 'screen' ? cursorData : undefined);
  store.endBatch(); store.select([clipId]);
  return { clipIds: [clipId], assets: [fixed], label };
}

/** ffprobe may report 0/odd durations for files that were being finalised; trust the recorder's own counters. */
function fix<T extends MediaAsset | null>(a: T, over: { name: string; durationTicks: number; kind: MediaAsset['kind']; width?: number; height?: number; fps?: number }): T {
  if (!a) return a;
  const dur = a.durationTicks > TICKS_PER_SECOND / 10 ? a.durationTicks : over.durationTicks;
  return { ...a, name: over.name, durationTicks: dur, kind: a.kind ?? over.kind, width: a.width ?? over.width, height: a.height ?? over.height, fps: a.fps ?? (over.fps ? { num: over.fps, den: 1 } : undefined), hasAudio: over.kind === 'audio' ? true : a.hasAudio } as T;
}
