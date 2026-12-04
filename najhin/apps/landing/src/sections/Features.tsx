import { useState } from 'react';
import { Glass, Reveal, SectionTitle, Icon, ICONS, cx } from '../components/ui';

const FEATURES = [
  { icon: ICONS.timeline, title: 'Multi-track timeline', text: 'Unlimited video, audio and annotation tracks. Lock, mute, solo and resize tracks. Marquee-select across tracks and move groups of clips together.', tag: 'Editing' },
  { icon: ICONS.scissors, title: 'Frame-accurate cut & split', text: 'Split at the playhead with one key, ripple-delete to close gaps, trim by dragging edges or Alt-drag to speed-stretch. Integer tick clock — zero drift on 10-hour timelines.', tag: 'Editing' },
  { icon: ICONS.record, title: 'Built-in 60 fps screen recorder', text: 'Capture any display or window with system audio and microphone on separate tracks. Hardware-encoded while recording, so nothing is dropped.', tag: 'Recording', accent: true },
  { icon: ICONS.audio, title: 'Pro audio controls', text: 'Gain, fades, noise removal, loudness normalisation, compressor and pitch — rendered by FFmpeg filters on export, previewed live.', tag: 'Audio' },
  { icon: ICONS.motion, title: 'Animations & behaviors', text: 'Zoom-n-Pan keyframes with easing, pop/fly/fade behaviors, callouts, arrows, blur and spotlight annotations drawn right on the canvas.', tag: 'Motion' },
  { icon: ICONS.gpu, title: 'GPU-accelerated export', text: 'NVENC, QuickSync, AMF and Apple VideoToolbox detected automatically, with instant software fallback. H.264, HEVC, ProRes, VP9, GIF.', tag: 'Export' },
];

const SHOWCASE = [
  { id: 'timeline', label: 'Timeline', video: '/static/demo/screen.mp4', title: 'Edit at the speed of thought', bullets: ['S to split, Del to remove, R to toggle ripple', 'Snap to clip edges, markers and playhead', 'Undo groups a whole drag into one step'] },
  { id: 'recorder', label: 'Recorder', video: '/static/demo/screen.mp4', title: 'Record, then edit instantly', bullets: ['Display + system audio + mic in one click', 'Pause / resume, live level meters', 'Lands on three aligned tracks when you stop'] },
  { id: 'annotations', label: 'Annotations', video: '/static/demo/intro.mp4', title: 'Explain with callouts & arrows', bullets: ['Speech bubbles with pointer tails', 'Blur sensitive regions, spotlight the rest', 'Everything keyframable'] },
  { id: 'export', label: 'Export', video: '/static/demo/broll.mp4', title: 'Produce in minutes, not hours', bullets: ['Hardware encoders auto-detected', 'Real-time progress, ETA and cancel', 'Native Save As… dialog, reveal in folder'] },
];

export function Features() {
  const [active, setActive] = useState(SHOWCASE[0]);
  return (
    <section id="features" className="relative py-24">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <Reveal><SectionTitle eyebrow="Everything you expect from Camtasia — faster" title={<>A complete studio, <span className="text-gradient">without the bloat</span></>} sub="Najhin ships as a single ~85 MB installer and idles at under 100 MB of RAM thanks to its Rust core — yet it covers the whole workflow from capture to publish." /></Reveal>

        <div className="mt-14 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map((f, i) => (
            <Reveal key={f.title} delay={i * 70}>
              <Glass className={cx('group h-full p-6 transition-transform duration-300 hover:-translate-y-1', f.accent && 'ring-1 ring-fuchsia-400/30')}>
                <div className="flex items-start justify-between">
                  <span className={cx('grid h-11 w-11 place-items-center rounded-xl border border-white/10 bg-gradient-to-br text-white shadow-inner', f.accent ? 'from-fuchsia-500/30 to-indigo-500/30' : 'from-indigo-500/20 to-cyan-500/20')}><Icon d={f.icon} /></span>
                  <span className="rounded-full border border-white/10 px-2 py-0.5 text-[10px] uppercase tracking-wider text-zinc-400">{f.tag}</span>
                </div>
                <h3 className="mt-4 text-lg font-bold text-white">{f.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-zinc-400">{f.text}</p>
              </Glass>
            </Reveal>
          ))}
        </div>

        {/* Interactive showcase */}
        <Reveal className="mt-20">
          <Glass className="overflow-hidden p-0">
            <div className="grid min-w-0 lg:grid-cols-[320px_1fr]">
              <div className="border-b border-white/10 p-6 lg:border-b-0 lg:border-r">
                <p className="text-xs font-semibold uppercase tracking-wider text-indigo-300">Interactive tour</p>
                <ul className="mt-4 space-y-1">
                  {SHOWCASE.map(s => (
                    <li key={s.id}>
                      <button onClick={() => setActive(s)} className={cx('w-full rounded-xl px-4 py-3 text-left text-sm font-medium transition', active.id === s.id ? 'bg-gradient-to-r from-indigo-500/30 to-fuchsia-500/20 text-white ring-1 ring-indigo-400/40' : 'text-zinc-400 hover:bg-white/5 hover:text-white')}>{s.label}</button>
                    </li>
                  ))}
                </ul>
                <h3 className="mt-8 text-xl font-bold text-white">{active.title}</h3>
                <ul className="mt-3 space-y-2 text-sm text-zinc-400">{active.bullets.map(b => <li key={b} className="flex gap-2"><Icon d={ICONS.check} className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />{b}</li>)}</ul>
              </div>
              <div className="relative aspect-video bg-black">
                <video key={active.video} className="h-full w-full object-cover" src={active.video} autoPlay muted loop playsInline />
                <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/60 via-transparent" />
                <div className="absolute bottom-4 left-4 flex items-center gap-2 rounded-full border border-white/10 bg-black/50 px-3 py-1 text-xs text-white backdrop-blur"><span className="h-2 w-2 rounded-full bg-emerald-400" /> Live preview · {active.label}</div>
              </div>
            </div>
          </Glass>
        </Reveal>
      </div>
    </section>
  );
}
