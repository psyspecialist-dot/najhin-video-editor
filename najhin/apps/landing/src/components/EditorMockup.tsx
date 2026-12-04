/**
 * Animated, self-contained mockup of the Najhin editor (no video asset needed →
 * instant load, crisp on every DPI). Playhead sweeps the timeline, the preview
 * shows a real looping demo clip, waveform and clips are drawn with CSS/SVG.
 */
import { useEffect, useRef, useState } from 'react';

const TRACKS = [
  { name: 'Track 4', kind: 'overlay', clips: [{ x: 22, w: 18, label: 'Callout' }, { x: 62, w: 14, label: 'Title' }] },
  { name: 'Track 3', kind: 'video', clips: [{ x: 6, w: 40, label: 'screen-rec.mp4' }, { x: 48, w: 46, label: 'broll.mp4' }] },
  { name: 'Track 2', kind: 'video', clips: [{ x: 0, w: 30, label: 'intro.mp4' }] },
  { name: 'Track 1', kind: 'audio', clips: [{ x: 0, w: 94, label: 'music.mp3', wave: true }] },
] as const;
const COLOR = { video: 'from-sky-500/70 to-sky-600/50 border-sky-300/30', audio: 'from-emerald-500/60 to-emerald-700/40 border-emerald-300/30', overlay: 'from-violet-500/70 to-fuchsia-600/50 border-violet-300/30' } as const;

export function EditorMockup() {
  const [t, setT] = useState(0); // 0..100 playhead %
  const raf = useRef(0);
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { setT(38); return; }
    let start = performance.now();
    const loop = (now: number) => { setT(((now - start) / 14000 * 100) % 100); raf.current = requestAnimationFrame(loop); };
    raf.current = requestAnimationFrame(loop); return () => cancelAnimationFrame(raf.current);
  }, []);
  const tc = `00:00:${String(Math.floor(t * 0.72)).padStart(2, '0')}:${String(Math.floor((t * 21.6) % 30)).padStart(2, '0')}`;

  return (
    <div className="mockup min-w-0 select-none overflow-hidden rounded-xl border border-white/10 bg-[#141416] text-[10px] text-zinc-300 shadow-2xl" role="img" aria-label="Najhin editor interface: media bin, preview, properties and multi-track timeline">
      {/* menu bar */}
      <div className="flex min-w-0 items-center gap-2 overflow-hidden border-b border-black/60 bg-gradient-to-b from-[#333338] to-[#27272b] px-3 py-1.5 sm:gap-3">
        <div className="flex gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-[#ff5f57]" /><span className="h-2.5 w-2.5 rounded-full bg-[#febc2e]" /><span className="h-2.5 w-2.5 rounded-full bg-[#28c840]" /></div>
        <span className="font-semibold text-white">Najhin</span>
        <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded px-2 py-0.5 hover:bg-white/10"><span className="h-2 w-2 rounded-full bg-red-500 shadow-[0_0_6px_#ef4444]" />Record<span className="hidden sm:inline"> the screen</span> ▾</span>
        <span className="hidden shrink-0 whitespace-nowrap rounded px-2 py-0.5 sm:inline">📂 Import media ▾</span>
        <span className="shrink-0 whitespace-nowrap rounded bg-[#2f6fe0] px-2 py-0.5 text-white">🚀 Produce<span className="hidden sm:inline"> and share</span> ▾</span>
        <span className="ml-auto hidden text-zinc-500 sm:inline">My Project · 1920×1080 · 30.00 fps</span>
      </div>

      {/* workspace */}
      <div className="grid min-w-0 grid-cols-[56px_1fr] sm:grid-cols-[64px_150px_1fr_170px] lg:grid-cols-[72px_190px_1fr_210px]" style={{ height: 'clamp(190px, 28vw, 300px)' }}>
        {/* tab rail */}
        <div className="flex flex-col border-r border-black/60 bg-[#1b1b1e] py-1">
          {[['🗂', 'Media'], ['📚', 'Library'], ['💬', 'Annot.'], ['⧉', 'Transit.'], ['✨', 'Behav.'], ['🎯', 'Anim.'], ['🎚', 'Audio']].map(([i, l], k) => (
            <div key={l} className={`flex flex-col items-center gap-0.5 border-l-2 py-1.5 text-[8px] ${k === 0 ? 'border-indigo-400 bg-[#232326] text-white' : 'border-transparent text-zinc-500'}`}><span className="text-sm">{i}</span>{l}</div>
          ))}
        </div>
        {/* media bin */}
        <div className="hidden flex-col border-r border-black/60 bg-[#232326] sm:flex">
          <div className="border-b border-black/60 bg-[#252528] px-2 py-1 font-semibold text-white">Media Bin</div>
          {['intro.mp4 · 0:08', 'broll.mp4 · 0:10', 'screen-rec.mp4 · 0:12', 'music.mp3 · 0:20', 'voiceover.mp3 · 0:09'].map((n, i) => (
            <div key={n} className="flex items-center gap-2 px-2 py-1.5"><span className={`h-5 w-9 rounded-sm bg-gradient-to-br ${i < 3 ? 'from-sky-700 to-indigo-900' : 'from-emerald-700 to-emerald-900'}`} /><span className="truncate text-zinc-300">{n}</span></div>
          ))}
        </div>
        {/* preview */}
        <div className="relative flex min-w-0 flex-col bg-[#0f0f10]">
          <div className="relative m-2 flex-1 overflow-hidden rounded border border-black bg-black shadow-[0_0_0_1px_#000,0_10px_30px_#000a]">
            <video className="absolute inset-0 h-full w-full object-cover opacity-90" src="/static/demo/broll.mp4" autoPlay muted loop playsInline preload="metadata" />
            {/* callout overlay synced to timeline */}
            <div className={`absolute left-[12%] top-[14%] rounded-lg border-2 border-white/80 bg-sky-500/85 px-2 py-1 text-[9px] font-semibold text-white shadow-lg transition-opacity duration-300 ${t > 22 && t < 40 ? 'opacity-100' : 'opacity-0'}`}>Click “Produce” to export ↓</div>
            <div className={`absolute inset-x-0 bottom-[12%] text-center text-[13px] font-extrabold tracking-wide text-white drop-shadow transition-all duration-500 ${t > 62 && t < 76 ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-2'}`}>MADE WITH NAJHIN</div>
            {/* selection handles */}
            <div className="pointer-events-none absolute inset-[6%] rounded border border-dashed border-amber-300/70"><span className="absolute -left-1 -top-1 h-2 w-2 bg-amber-300" /><span className="absolute -right-1 -top-1 h-2 w-2 bg-amber-300" /><span className="absolute -left-1 -bottom-1 h-2 w-2 bg-amber-300" /><span className="absolute -right-1 -bottom-1 h-2 w-2 bg-amber-300" /></div>
          </div>
          <div className="flex min-w-0 items-center gap-2 overflow-hidden border-t border-black/60 bg-gradient-to-b from-[#2c2c30] to-[#232326] px-2 py-1 text-zinc-400">
            <span className="shrink-0 rounded border border-white/10 bg-white/5 px-1.5 text-white">⬚ Edit</span><span className="hidden sm:inline">⌗ Crop</span><span className="hidden sm:inline">✋ Pan</span>
            <span className="ml-1 hidden shrink-0 rounded border border-white/10 bg-black/40 px-1.5 md:inline">Shrink to fit ▾</span>
            <span className="mx-auto flex shrink-0 items-center gap-1.5 text-white">⏮ ◀︎ <span className="grid h-5 w-5 place-items-center rounded-full bg-[#3b3b42] text-[9px]">▶</span> ▶︎ ⏭</span>
            <span className="shrink-0 rounded-full border border-white/10 bg-black/40 px-2 font-mono text-white">{tc}</span>
          </div>
        </div>
        {/* inspector */}
        <div className="hidden flex-col border-l border-black/60 bg-[#232326] sm:flex">
          <div className="border-b border-black/60 bg-[#252528] px-2 py-1 font-semibold text-white">Properties</div>
          <div className="flex border-b border-black/60 text-[9px]"><span className="flex-1 border-b-2 border-indigo-400 py-1 text-center text-white">▣ Visual</span><span className="flex-1 py-1 text-center text-zinc-500">🔊 Audio</span></div>
          <div className="space-y-1.5 p-2">
            {[['Scale', 62], ['Rotation', 50], ['Opacity', 100], ['Speed', 40]].map(([l, v]) => (
              <div key={l as string}><div className="flex justify-between text-zinc-400"><span>{l}</span><span className="font-mono text-white">{v === 50 ? '0°' : v === 40 ? '1.00×' : `${v}%`}</span></div><div className="mt-0.5 h-1 rounded bg-black/50"><div className="h-full rounded bg-indigo-400" style={{ width: `${v}%` }} /></div></div>
            ))}
          </div>
        </div>
      </div>

      {/* action bar */}
      <div className="flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap border-y border-black/60 bg-gradient-to-b from-[#2c2c30] to-[#252528] px-2 py-1 text-zinc-300 sm:gap-2">
        <span>🔍−</span><span className="hidden h-1 w-16 rounded bg-black/50 sm:block"><span className="block h-full w-1/2 rounded bg-indigo-400" /></span><span>🔍+</span>
        <span className="mx-1 h-3 w-px bg-white/10" /><span>↶</span><span>↷</span><span className="mx-1 h-3 w-px bg-white/10" />
        <span className="rounded px-1 text-white">✂ Split</span><span className="hidden sm:inline">✁ Cut</span><span className="hidden sm:inline">⎘ Copy</span><span className="hidden md:inline">📋 Paste</span><span className="hidden md:inline">🗑 Delete</span>
        <span className="mx-1 hidden h-3 w-px bg-white/10 sm:block" /><span className="hidden rounded border border-indigo-400 bg-indigo-900/60 px-1.5 text-indigo-100 sm:inline">⇆ Ripple</span><span className="hidden rounded border border-indigo-400 bg-indigo-900/60 px-1.5 text-indigo-100 md:inline">🧲 Snap</span>
      </div>

      {/* timeline */}
      <div className="relative grid min-w-0 grid-cols-[64px_1fr] overflow-hidden sm:grid-cols-[110px_1fr]">
        <div className="bg-[#202024]">
          <div className="h-5 border-b border-black/60 bg-[#141416]" />
          {TRACKS.map(tr => (
            <div key={tr.name} className="flex h-9 items-center gap-1.5 border-b border-black/60 px-2 sm:h-10">
              <span className={`text-[9px] ${tr.kind === 'video' ? 'text-sky-400' : tr.kind === 'audio' ? 'text-emerald-400' : 'text-violet-400'}`}>{tr.kind === 'video' ? '🎞' : tr.kind === 'audio' ? '🎵' : '✎'}</span>
              <span className="font-semibold text-zinc-200">{tr.name}</span>
              <span className="ml-auto hidden gap-0.5 text-[8px] text-zinc-500 sm:flex"><span>🔓</span><span>🔈</span><span>👁</span></span>
            </div>
          ))}
        </div>
        <div className="relative min-w-0 overflow-hidden bg-[#1b1b1d]">
          {/* ruler */}
          <div className="relative h-5 border-b border-black/60 bg-[#141416]">
            {Array.from({ length: 13 }).map((_, i) => <span key={i} className="absolute top-1 font-mono text-[8px] text-zinc-500" style={{ left: `${(i / 12) * 100}%` }}>0:{String(i * 6).padStart(2, '0')}</span>)}
          </div>
          {TRACKS.map(tr => (
            <div key={tr.name} className="relative h-9 border-b border-black/60 sm:h-10">
              {tr.clips.map(c => (
                <div key={c.label} className={`absolute inset-y-1 rounded border bg-gradient-to-b ${COLOR[tr.kind]} overflow-hidden`} style={{ left: `${c.x}%`, width: `${c.w}%` }}>
                  <div className="truncate bg-black/40 px-1.5 text-[8px] font-semibold text-white">{c.label}</div>
                  {'wave' in c && c.wave ? <Waveform /> : tr.kind === 'video' ? <div className="flex h-full gap-px opacity-60">{Array.from({ length: 12 }).map((_, i) => <span key={i} className="h-full flex-1 bg-gradient-to-br from-indigo-300/40 to-sky-900/40" />)}</div> : null}
                </div>
              ))}
            </div>
          ))}
          {/* playhead */}
          <div className="pointer-events-none absolute inset-y-0 w-px bg-red-500 shadow-[0_0_8px_#ef4444]" style={{ left: `${t}%` }}><span className="absolute -left-1.5 top-0 h-0 w-0 border-l-[6px] border-r-[6px] border-t-[8px] border-l-transparent border-r-transparent border-t-red-500" /></div>
        </div>
      </div>
    </div>
  );
}

function Waveform() {
  const bars = Array.from({ length: 160 }, (_, i) => 0.25 + 0.75 * Math.abs(Math.sin(i * 0.37) * Math.cos(i * 0.11) + 0.3 * Math.sin(i * 1.7)));
  return <div className="flex h-[calc(100%-12px)] items-center gap-px px-0.5">{bars.map((h, i) => <span key={i} className="flex-1 rounded-sm bg-emerald-300/80" style={{ height: `${Math.min(100, h * 90)}%` }} />)}</div>;
}
