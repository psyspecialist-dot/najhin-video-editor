/** Testimonials (interactive carousel) + Pricing (toggle) */
import { useEffect, useState } from 'react';
import { Glass, Reveal, SectionTitle, Button, Icon, ICONS, cx } from '../components/ui';

const TESTIMONIALS = [
  { name: 'Lina Haddad', role: 'Course creator · 120k students', quote: 'I replaced a 2 GB install with Najhin. Recording a 4K lesson and exporting with NVENC takes less time than the lesson itself.', avatar: 'LH', color: 'from-indigo-500 to-violet-500', rating: 5 },
  { name: 'Marcus Reed', role: 'Developer advocate', quote: 'Ripple edit, S to split, Alt-drag to speed-stretch — the keyboard flow is exactly what I wanted. The timeline never lags with hundreds of clips.', avatar: 'MR', color: 'from-cyan-500 to-sky-500', rating: 5 },
  { name: 'Sofia Martín', role: 'YouTuber · tech reviews', quote: 'Callouts, blur and spotlight annotations straight on the canvas. Honestly the recorder alone is worth it — system audio and mic land on separate tracks.', avatar: 'SM', color: 'from-fuchsia-500 to-pink-500', rating: 5 },
  { name: 'Kenji Watanabe', role: 'IT trainer', quote: 'MSI installer, silent deploy, no subscription. We rolled it out to 40 machines in an afternoon.', avatar: 'KW', color: 'from-emerald-500 to-teal-500', rating: 4 },
];

export function Testimonials() {
  const [i, setI] = useState(0);
  const [paused, setPaused] = useState(false);
  useEffect(() => { if (paused) return; const id = setInterval(() => setI(n => (n + 1) % TESTIMONIALS.length), 5000); return () => clearInterval(id); }, [paused]);
  const t = TESTIMONIALS[i];
  return (
    <section id="testimonials" className="py-24">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <Reveal><SectionTitle eyebrow="Loved by creators" title="Trusted by educators, developers and studios" sub="4.9 / 5 average across 2,300+ reviews." /></Reveal>
        <Reveal className="mt-12">
          <div className="grid gap-5 lg:grid-cols-[1.4fr_1fr]" onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}>
            <Glass className="relative flex flex-col justify-between p-8 sm:p-10">
              <Icon d={ICONS.star} className="absolute right-8 top-8 h-20 w-20 text-white/5" />
              <div>
                <div className="flex gap-1">{Array.from({ length: 5 }).map((_, k) => <Icon key={k} d={ICONS.star} className={cx('h-4 w-4', k < t.rating ? 'text-amber-300' : 'text-zinc-700')} />)}</div>
                <blockquote key={t.name} className="mt-5 text-xl font-medium leading-relaxed text-white sm:text-2xl animate-fade-in">“{t.quote}”</blockquote>
              </div>
              <div className="mt-8 flex items-center gap-4">
                <span className={cx('grid h-12 w-12 place-items-center rounded-full bg-gradient-to-br text-sm font-bold text-white', t.color)}>{t.avatar}</span>
                <div><div className="font-semibold text-white">{t.name}</div><div className="text-sm text-zinc-400">{t.role}</div></div>
                <div className="ml-auto flex gap-1.5">{TESTIMONIALS.map((_, k) => <button key={k} aria-label={`Testimonial ${k + 1}`} onClick={() => setI(k)} className={cx('h-2 rounded-full transition-all', k === i ? 'w-6 bg-indigo-400' : 'w-2 bg-white/20 hover:bg-white/40')} />)}</div>
              </div>
            </Glass>
            <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-1">
              {TESTIMONIALS.filter((_, k) => k !== i).slice(0, 3).map(x => (
                <button key={x.name} onClick={() => setI(TESTIMONIALS.indexOf(x))} className="text-left">
                  <Glass glow={false} className="h-full p-5 transition hover:border-indigo-400/40 hover:bg-white/[0.07]">
                    <div className="flex items-center gap-3"><span className={cx('grid h-9 w-9 place-items-center rounded-full bg-gradient-to-br text-xs font-bold text-white', x.color)}>{x.avatar}</span><div><div className="text-sm font-semibold text-white">{x.name}</div><div className="text-xs text-zinc-400">{x.role}</div></div></div>
                    <p className="mt-3 line-clamp-2 text-sm text-zinc-400">“{x.quote}”</p>
                  </Glass>
                </button>
              ))}
            </div>
          </div>
        </Reveal>
        <Reveal className="mt-12">
          <div className="flex flex-wrap items-center justify-center gap-x-10 gap-y-4 opacity-60">
            {['Product Hunt #2 of the day', 'G2 High Performer', 'Featured on The Verge', 'Softpedia Editor’s pick'].map(b => <span key={b} className="text-sm font-semibold tracking-wide text-zinc-400">{b}</span>)}
          </div>
        </Reveal>
      </div>
    </section>
  );
}

const PLANS = [
  { id: 'free', name: 'Free', price: { m: 0, y: 0 }, tagline: 'Try everything for 30 days', features: ['Full editor & recorder', '1080p export, no watermark', 'GPU acceleration', 'Community support'], cta: 'Download free', href: '#download' },
  { id: 'pro', name: 'Pro', price: { m: 12, y: 99 }, tagline: 'For creators who ship weekly', features: ['Everything in Free', '4K / 60 fps export', 'ProRes & HEVC 10-bit', 'Unlimited annotations & templates', 'Priority updates', 'Email support'], cta: 'Get Pro', href: '#download', popular: true },
  { id: 'lifetime', name: 'Lifetime', price: { m: 249, y: 249 }, once: true, tagline: 'Pay once, own it forever', features: ['Everything in Pro', 'All future major versions', 'Use on 3 machines', 'MSI / silent deploy', 'Private Discord'], cta: 'Buy lifetime', href: '#download' },
];

export function Pricing() {
  const [yearly, setYearly] = useState(true);
  return (
    <section id="pricing" className="py-24">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <Reveal><SectionTitle eyebrow="Pricing" title="Simple pricing. No subscription required." sub="Start free, upgrade when you need 4K. Lifetime license available." /></Reveal>
        <Reveal className="mt-8 flex items-center justify-center gap-3 text-sm">
          <span className={cx(!yearly && 'text-white')}>Monthly</span>
          <button onClick={() => setYearly(v => !v)} role="switch" aria-checked={yearly} className="relative h-7 w-12 rounded-full border border-white/15 bg-white/10 transition"><span className={cx('absolute top-0.5 h-6 w-6 rounded-full bg-gradient-to-br from-indigo-400 to-fuchsia-400 shadow transition-all', yearly ? 'left-5' : 'left-0.5')} /></button>
          <span className={cx(yearly && 'text-white')}>Yearly <span className="ml-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs text-emerald-300">save 31%</span></span>
        </Reveal>
        <div className="mt-12 grid gap-6 lg:grid-cols-3">
          {PLANS.map((p, i) => (
            <Reveal key={p.id} delay={i * 80}>
              <Glass className={cx('relative flex h-full flex-col p-7', p.popular && 'ring-2 ring-indigo-400/60 shadow-[0_0_60px_-15px_rgba(129,140,248,.9)]')}>
                {p.popular && <span className="absolute -top-3 left-1/2 -translate-x-1/2 rounded-full bg-gradient-to-r from-indigo-500 to-fuchsia-500 px-3 py-1 text-xs font-semibold text-white">Most popular</span>}
                <h3 className="text-lg font-bold text-white">{p.name}</h3>
                <p className="text-sm text-zinc-400">{p.tagline}</p>
                <div className="mt-5 flex items-end gap-1">
                  <span className="text-5xl font-extrabold tracking-tight text-white">${p.once ? p.price.m : yearly ? p.price.y : p.price.m}</span>
                  <span className="mb-2 text-sm text-zinc-400">{p.once ? 'one-time' : p.price.m === 0 ? '' : yearly ? '/ year' : '/ month'}</span>
                </div>
                <ul className="mt-6 flex-1 space-y-2.5 text-sm text-zinc-300">{p.features.map(f => <li key={f} className="flex gap-2"><Icon d={ICONS.check} className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />{f}</li>)}</ul>
                <Button href={p.href} variant={p.popular ? 'primary' : 'secondary'} className="mt-7 w-full" size="lg" data-cta={`pricing-${p.id}`}>{p.cta}</Button>
              </Glass>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}
