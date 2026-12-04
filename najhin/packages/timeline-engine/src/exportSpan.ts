/**
 * Export span — THE single source of truth for "what gets rendered".
 *
 * Both runtimes (WebCodecs exporter and the Rust/FFmpeg sidecar) receive an explicit `rangeTicks`
 * computed here, so a 2-minute edit cut out of a 1-hour source always exports as 2 minutes:
 *
 *  - `timeline`  → bounds of the *visible content* (first visible clip start → last visible clip end).
 *                  Leading / trailing black is never rendered unless `trimGaps === false`.
 *  - `range`     → the user's In/Out range, clamped to the content bounds.
 *  - `selection` → bounds of the selected clips (Camtasia "Produce selection").
 *
 * The result also carries diagnostics (content vs. gap time, stray clips far away from the main
 * content, clip count) so the Export dialog can warn *before* rendering hours of black frames.
 */
import { TICKS_PER_SECOND, type FrameRate, type Project, type Ticks } from '@najhin/shared-types';

export type ExportScope = 'timeline' | 'range' | 'selection';

export interface ExportSpanOptions {
  scope?: ExportScope;
  range?: { start: Ticks; end: Ticks } | null;
  selection?: Iterable<string> | null;
  /** Drop leading/trailing gaps (default true). */
  trimGaps?: boolean;
  fps?: FrameRate;
}

export interface ExportSpan {
  start: Ticks; end: Ticks; totalTicks: Ticks;
  /** Exact output frame count for `fps` (round, not ceil — same formula everywhere). */
  totalFrames: number;
  /** Union of visible clip intervals inside [start,end) — what actually shows a picture. */
  contentTicks: Ticks;
  /** Black time inside the span (gaps between / around clips). */
  gapTicks: Ticks;
  /** Visible clips intersecting the span. */
  clipCount: number;
  /** Clips whose start is ≥ 10 min after the previous content block ends — usually leftovers of a split or a stray drop. */
  strayClips: { id: string; startTicks: Ticks; durationTicks: Ticks }[];
  /** Human-facing hints (empty = all good). */
  warnings: string[];
  scope: ExportScope;
}

const STRAY_GAP = 10 * 60 * TICKS_PER_SECOND;

/** Visible clips (not hidden track, honours solo). Audio-only clips count as content too (they are audible). */
function visibleClips(project: Project) {
  const anySolo = Object.values(project.tracks).some(t => t.solo);
  return Object.values(project.clips).filter(c => {
    const t = project.tracks[c.trackId]; if (!t) return false;
    if (t.kind === 'audio' || (c.assetId && project.assets[c.assetId]?.kind === 'audio')) return !t.muted && !c.muted && !(anySolo && !t.solo);
    return !t.hidden && !(anySolo && !t.solo);
  });
}

function unionLength(intervals: [Ticks, Ticks][]): Ticks {
  if (!intervals.length) return 0;
  const s = intervals.slice().sort((a, b) => a[0] - b[0]);
  let total = 0; let [cs, ce] = s[0];
  for (let i = 1; i < s.length; i++) { const [a, b] = s[i]; if (a > ce) { total += ce - cs; cs = a; ce = b; } else ce = Math.max(ce, b); }
  return total + (ce - cs);
}

export const framesFor = (ticks: Ticks, fps: FrameRate) => Math.max(1, Math.round((ticks / TICKS_PER_SECOND) * (fps.num / fps.den)));

export function exportSpan(project: Project, opts: ExportSpanOptions = {}): ExportSpan {
  const fps = opts.fps ?? project.settings.fps;
  const trimGaps = opts.trimGaps !== false;
  const clips = visibleClips(project);
  const projEnd = Object.values(project.clips).reduce((m, c) => Math.max(m, c.startTicks + c.durationTicks), 0);
  const contentStart = clips.reduce((m, c) => Math.min(m, c.startTicks), clips.length ? Infinity : 0);
  const contentEnd = clips.reduce((m, c) => Math.max(m, c.startTicks + c.durationTicks), 0);

  let scope: ExportScope = opts.scope ?? 'timeline';
  let start = 0, end = projEnd;
  if (scope === 'selection') {
    const ids = new Set(opts.selection ?? []); const sel = clips.filter(c => ids.has(c.id));
    if (sel.length) { start = Math.min(...sel.map(c => c.startTicks)); end = Math.max(...sel.map(c => c.startTicks + c.durationTicks)); }
    else scope = 'timeline';
  }
  if (scope === 'range' && opts.range && opts.range.end > opts.range.start) { start = Math.max(0, opts.range.start); end = Math.min(opts.range.end, projEnd || opts.range.end); }
  else if (scope === 'range') scope = 'timeline';
  if (scope === 'timeline') { start = trimGaps && clips.length ? contentStart : 0; end = trimGaps && clips.length ? contentEnd : projEnd; }
  // range clamps to content when trimming gaps (no point rendering black beyond the last clip)
  if (scope === 'range' && trimGaps && clips.length) { start = Math.max(start, Math.min(contentStart, end)); end = Math.min(end, Math.max(contentEnd, start)); }
  if (end <= start) { start = Math.max(0, start); end = start + Math.round(TICKS_PER_SECOND / (fps.num / fps.den)); }

  const inSpan = clips.filter(c => c.startTicks < end && c.startTicks + c.durationTicks > start);
  const contentTicks = unionLength(inSpan.map(c => [Math.max(start, c.startTicks), Math.min(end, c.startTicks + c.durationTicks)] as [Ticks, Ticks]));
  const totalTicks = end - start;
  const gapTicks = Math.max(0, totalTicks - contentTicks);

  // stray detection: sort content blocks, flag a clip that starts ≥ 10 min after everything before it ended
  const sorted = inSpan.slice().sort((a, b) => a.startTicks - b.startTicks);
  const strayClips: ExportSpan['strayClips'] = []; let blockEnd = sorted.length ? sorted[0].startTicks + sorted[0].durationTicks : 0;
  for (let i = 1; i < sorted.length; i++) { const c = sorted[i]; if (c.startTicks - blockEnd >= STRAY_GAP) strayClips.push({ id: c.id, startTicks: c.startTicks, durationTicks: c.durationTicks }); blockEnd = Math.max(blockEnd, c.startTicks + c.durationTicks); }

  const warnings: string[] = [];
  const fmt = (t: Ticks) => { const s = Math.round(t / TICKS_PER_SECOND); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60; return h ? `${h}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${m}:${String(ss).padStart(2, '0')}`; };
  if (!clips.length) warnings.push('No visible clips — the export would be black/silent.');
  if (gapTicks > 0 && gapTicks >= contentTicks * 0.5 && gapTicks > 5 * TICKS_PER_SECOND) warnings.push(`${fmt(gapTicks)} of the ${fmt(totalTicks)} span is empty (black). Clips cover only ${fmt(contentTicks)}.`);
  // Audio-only tail: picture ends, sound keeps going → the rest of the file is black video. Very common after trimming video but not music.
  const visual = inSpan.filter(c => { const t = project.tracks[c.trackId]; const a = c.assetId ? project.assets[c.assetId] : undefined; return t.kind !== 'audio' && a?.kind !== 'audio'; });
  const visualEnd = visual.reduce((m, c) => Math.max(m, Math.min(end, c.startTicks + c.durationTicks)), start);
  const blackTail = end - visualEnd;
  if (visual.length && blackTail > 2 * TICKS_PER_SECOND && blackTail > (visualEnd - start) * 0.25) warnings.push(`Picture ends at ${fmt(visualEnd - start)} but audio continues to ${fmt(totalTicks)} — the last ${fmt(blackTail)} will be black video. Trim the audio clip or export the selection.`);
  if (strayClips.length) warnings.push(`${strayClips.length} clip${strayClips.length > 1 ? 's' : ''} sit${strayClips.length > 1 ? '' : 's'} far from the rest of the content (e.g. at ${fmt(strayClips[0].startTicks)}) — leftovers of a split? Delete them or export the selection.`);
  if (!trimGaps && contentStart > 5 * TICKS_PER_SECOND && scope === 'timeline') warnings.push(`${fmt(contentStart)} of leading black before the first clip.`);

  return { start, end, totalTicks, totalFrames: framesFor(totalTicks, fps), contentTicks, gapTicks, clipCount: inSpan.length, strayClips, warnings, scope };
}
