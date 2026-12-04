/**
 * Caption import/export (SRT / WebVTT) with tick-accurate timing. Shared by the web app and the desktop
 * build (the Rust exporter burns captions in via `subtitles=` from the same .srt text).
 */
import { TICKS_PER_SECOND, type Caption, type Ticks } from '@najhin/shared-types';

const uid = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : Math.random().toString(36).slice(2));

const parseTime = (s: string): Ticks => {
  const m = s.trim().match(/^(\d+):(\d{2}):(\d{2})[,.](\d{1,3})$/) ?? s.trim().match(/^(\d{1,2}):(\d{2})[,.](\d{1,3})$/);
  if (!m) return 0;
  const [h, mi, se, ms] = m.length === 5 ? [+m[1], +m[2], +m[3], +m[4].padEnd(3, '0')] : [0, +m[1], +m[2], +m[3].padEnd(3, '0')];
  return Math.round(((h * 3600 + mi * 60 + se) + ms / 1000) * TICKS_PER_SECOND);
};
const fmtTime = (t: Ticks, sep: ',' | '.'): string => {
  const ms = Math.round((t / TICKS_PER_SECOND) * 1000); const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), s = Math.floor((ms % 60000) / 1000), r = ms % 1000;
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(h)}:${p(m)}:${p(s)}${sep}${p(r, 3)}`;
};

/** Parses SRT or WebVTT text. Tolerates missing indices, CRLF, BOM and inline tags. */
export function parseCaptions(text: string): Caption[] {
  const clean = text.replace(/^\uFEFF/, '').replace(/\r/g, '');
  const blocks = clean.split(/\n{2,}/).map(b => b.trim()).filter(Boolean);
  const out: Caption[] = [];
  for (const b of blocks) {
    const lines = b.split('\n'); if (/^WEBVTT/i.test(lines[0])) continue;
    const ti = lines.findIndex(l => l.includes('-->')); if (ti < 0) continue;
    const [a, bb] = lines[ti].split('-->'); const body = lines.slice(ti + 1).join('\n').replace(/<[^>]+>/g, '').trim();
    if (!body) continue;
    const speaker = body.match(/^([A-Z][\w ]{0,24}):\s/)?.[1];
    out.push({ id: uid(), startTicks: parseTime(a), endTicks: parseTime(bb.trim().split(/\s+/)[0]), text: speaker ? body.slice(speaker.length + 1).trim() : body, speaker });
  }
  return out.sort((x, y) => x.startTicks - y.startTicks);
}
export function toSrt(captions: Caption[]): string {
  return [...captions].sort((a, b) => a.startTicks - b.startTicks).map((c, i) => `${i + 1}\n${fmtTime(c.startTicks, ',')} --> ${fmtTime(c.endTicks, ',')}\n${c.speaker ? c.speaker + ': ' : ''}${c.text}`).join('\n\n') + '\n';
}
export function toVtt(captions: Caption[]): string {
  return 'WEBVTT\n\n' + [...captions].sort((a, b) => a.startTicks - b.startTicks).map(c => `${fmtTime(c.startTicks, '.')} --> ${fmtTime(c.endTicks, '.')}\n${c.speaker ? '<v ' + c.speaker + '>' : ''}${c.text}`).join('\n\n') + '\n';
}
/** Split a long transcript into readable captions (~`maxChars` per cue) across `durationTicks`. */
export function autoChunk(text: string, startTicks: Ticks, durationTicks: Ticks, maxChars = 42): Caption[] {
  const words = text.split(/\s+/).filter(Boolean); if (!words.length) return [];
  const cues: string[] = []; let cur = '';
  for (const w of words) { if ((cur + ' ' + w).trim().length > maxChars && cur) { cues.push(cur.trim()); cur = w; } else cur = (cur + ' ' + w).trim(); }
  if (cur) cues.push(cur.trim());
  const total = cues.reduce((a, c) => a + c.length, 0) || 1; let t = startTicks;
  return cues.map(c => { const d = Math.round((c.length / total) * durationTicks); const cap = { id: uid(), startTicks: t, endTicks: t + d, text: c }; t += d; return cap; });
}
