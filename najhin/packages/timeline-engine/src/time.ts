import { TICKS_PER_SECOND, type FrameRate, type Ticks } from '@najhin/shared-types';

/** Exact integer conversions — never use floats for timeline positions. */
export const secondsToTicks = (s: number): Ticks => Math.round(s * TICKS_PER_SECOND);
export const ticksToSeconds = (t: Ticks): number => t / TICKS_PER_SECOND;

/** Duration of one frame in ticks (exact integer for all standard rates). */
export const frameDurationTicks = (fps: FrameRate): Ticks => (TICKS_PER_SECOND * fps.den) / fps.num;

/** Snap an arbitrary tick to the nearest frame boundary (frame-accurate seeking). */
export const snapToFrame = (t: Ticks, fps: FrameRate): Ticks => {
  const fd = frameDurationTicks(fps);
  return Math.round(t / fd) * fd;
};

export const ticksToFrame = (t: Ticks, fps: FrameRate): number => Math.floor(t / frameDurationTicks(fps));
export const frameToTicks = (frame: number, fps: FrameRate): Ticks => frame * frameDurationTicks(fps);

/** HH:MM:SS:FF timecode (non-drop-frame). */
export function formatTimecode(t: Ticks, fps: FrameRate): string {
  const totalFrames = ticksToFrame(t, fps);
  const fpsInt = Math.round(fps.num / fps.den);
  const ff = totalFrames % fpsInt;
  const totalSec = Math.floor(totalFrames / fpsInt);
  const ss = totalSec % 60, mm = Math.floor(totalSec / 60) % 60, hh = Math.floor(totalSec / 3600);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(hh)}:${p(mm)}:${p(ss)}:${p(ff)}`;
}

/** FFmpeg-compatible seconds string with microsecond precision. */
export const ticksToFfmpegTime = (t: Ticks): string => (t / TICKS_PER_SECOND).toFixed(6);
