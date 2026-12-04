/**
 * In-browser smoke test (dev only): open /app?selftest=1 and read the console.
 * Drives the real UI through the command bus + DOM so dialogs, menus, timeline and store are exercised
 * in the actual runtime. Each line is "[selftest] PASS|FAIL name — detail".
 */
import type { TimelineStore } from '@najhin/timeline-engine';
import { TICKS_PER_SECOND } from '@najhin/shared-types';
import { runCommand } from '../state/shortcuts';

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const q = <T extends Element>(sel: string) => document.querySelector<T>(sel);
const click = (sel: string) => { const el = q<HTMLElement>(sel); if (!el) throw new Error(`missing ${sel}`); el.click(); return el; };
const ctxMenu = (sel: string, x = 10, y = 10) => { const el = q<HTMLElement>(sel); if (!el) throw new Error(`missing ${sel}`); const r = el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + x, clientY: r.top + y, button: 2 })); };
const esc = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

export async function runSelfTest(store: TimelineStore) {
  const results: { name: string; ok: boolean; detail?: string }[] = [];
  // `?selftest=export` runs only the export test (plus the fixtures it needs) so a long encode fits in a short capture window.
  const mode = new URLSearchParams(location.search).get('selftest') ?? '1';
  const exportOnly = mode === 'export';
  const required = ['load sample media', 'add clips to timeline via store', 'TRIM/SPLIT EXPORT BOUNDS', 'REAL EXPORT'];
  const test = async (name: string, fn: () => Promise<void> | void) => {
    if (exportOnly && !required.some(r => name.startsWith(r))) return;
    try { await fn(); results.push({ name, ok: true }); console.log(`[selftest] PASS ${name}`); } catch (e: any) { results.push({ name, ok: false, detail: e?.message ?? String(e) }); console.error(`[selftest] FAIL ${name} — ${e?.message ?? e}`); }
  };
  await wait(500);

  await test('shell renders all regions', () => { for (const s of ['#menu-bar', '#left-panel', '#stage', '#preview-canvas', '#canvas-controls', '#inspector', '#timeline-actionbar', '#track-headers', '#timeline-canvas']) if (!q(s)) throw new Error(`missing ${s}`); });
  await test('menu bar: File/Edit/View/Help dropdowns open & close', async () => {
    for (const m of ['File', 'Edit', 'View', 'Help']) { const btn = [...document.querySelectorAll<HTMLButtonElement>('.menu-top')].find(b => b.textContent === m)!; btn.click(); await wait(30); if (!q('.ctx-menu.dropdown')) throw new Error(`${m} dropdown missing`); const n = document.querySelectorAll('.ctx-menu.dropdown .ctx-item').length; if (n < 4) throw new Error(`${m} has ${n} items`); esc(); await wait(30); if (q('.ctx-menu.dropdown')) throw new Error(`${m} did not close`); }
  });
  await test('left panel: 11 tool tabs switch', async () => { const tabs = document.querySelectorAll<HTMLButtonElement>('.tab-btn'); if (tabs.length !== 11) throw new Error(`${tabs.length} tabs`); for (const t of tabs) { t.click(); await wait(20); if (!q('.tab-content .tab-pane, .tab-content #media-bin')) throw new Error(`no pane for ${t.title}`); } tabs[0].click(); });
  await test('load sample media', async () => { runCommand('help.sample'); for (let i = 0; i < 40 && Object.keys(store.getDocument().assets).length < 3; i++) await wait(100); if (Object.keys(store.getDocument().assets).length < 3) throw new Error('assets not loaded'); });
  await test('add clips to timeline via store', () => {
    const doc = store.getDocument(); const v = doc.trackOrder.map(id => doc.tracks[id]).find(t => t.kind === 'video')!; const a = doc.trackOrder.map(id => doc.tracks[id]).find(t => t.kind === 'audio')!;
    const vids = Object.values(doc.assets).filter(x => x.kind === 'video'); const auds = Object.values(doc.assets).filter(x => x.kind === 'audio');
    const base = { sourceInTicks: 0, speed: 1, transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }, volume: 1, muted: false, fadeInTicks: 0, fadeOutTicks: 0 };
    store.addClip({ ...base, trackId: v.id, assetId: vids[0].id, startTicks: 0, durationTicks: vids[0].durationTicks });
    store.addClip({ ...base, trackId: v.id, assetId: vids[1].id, startTicks: vids[0].durationTicks, durationTicks: vids[1].durationTicks });
    store.addClip({ ...base, trackId: a.id, assetId: auds[0].id, startTicks: 0, durationTicks: auds[0].durationTicks });
    if (Object.keys(store.getDocument().clips).length !== 3) throw new Error('clips not added');
  });
  await test('transport: frame step, home/end, timecode', async () => { runCommand('play.nextFrame'); runCommand('play.nextFrame'); if (store.getTransient().playheadTicks <= 0) throw new Error('no step'); runCommand('play.end'); if (store.getTransient().playheadTicks !== store.durationTicks()) throw new Error('end'); runCommand('play.home'); if (store.getTransient().playheadTicks !== 0) throw new Error('home'); if (!q('.cc-tc .tc-btn')?.textContent?.includes('00:00:00:00')) throw new Error('timecode'); });
  await test('split / undo / redo via commands', () => { store.seek(2 * TICKS_PER_SECOND); store.selectAll(); const n = Object.keys(store.getDocument().clips).length; runCommand('tl.split'); if (Object.keys(store.getDocument().clips).length <= n) throw new Error('split'); runCommand('edit.undo'); if (Object.keys(store.getDocument().clips).length !== n) throw new Error('undo'); runCommand('edit.redo'); if (Object.keys(store.getDocument().clips).length <= n) throw new Error('redo'); runCommand('edit.undo'); store.clearSelection(); });
  await test('copy / paste / delete', () => { const id = Object.keys(store.getDocument().clips)[0]; store.select([id]); runCommand('edit.copy'); store.seek(store.durationTicks()); const n = Object.keys(store.getDocument().clips).length; runCommand('edit.paste'); if (Object.keys(store.getDocument().clips).length !== n + 1) throw new Error('paste'); runCommand('edit.delete'); if (Object.keys(store.getDocument().clips).length !== n) throw new Error('delete'); });
  await test('markers: add / navigate / remove', () => { store.seek(TICKS_PER_SECOND); runCommand('mk.add'); store.seek(3 * TICKS_PER_SECOND); runCommand('mk.add'); if (store.getDocument().markers.length !== 2) throw new Error('add'); store.seek(0); runCommand('mk.next'); if (store.getTransient().playheadTicks !== TICKS_PER_SECOND) throw new Error('next'); runCommand('mk.remove'); if (store.getDocument().markers.length !== 1) throw new Error('remove'); });
  await test('range: in/out, select, loop, clear', async () => { store.seek(TICKS_PER_SECOND); runCommand('tl.rangeIn'); store.seek(4 * TICKS_PER_SECOND); runCommand('tl.rangeOut'); const r = store.getTransient().range; if (!r || r.start !== TICKS_PER_SECOND || r.end !== 4 * TICKS_PER_SECOND) throw new Error('range'); runCommand('tl.rangeSelect'); if (!store.getTransient().selection.clipIds.size) throw new Error('select'); runCommand('play.loop'); if (!store.getTransient().loop) throw new Error('loop'); runCommand('play.loop'); await wait(30); if (!q('.ab-range')) throw new Error('badge'); runCommand('tl.rangeClear'); if (store.getTransient().range) throw new Error('clear'); store.clearSelection(); });
  await test('ripple / snap toggles reflected in action bar', () => { const r0 = store.getTransient().rippleEnabled; runCommand('tl.ripple'); if (store.getTransient().rippleEnabled === r0) throw new Error('ripple'); runCommand('tl.ripple'); const s0 = store.getTransient().snapEnabled; runCommand('tl.snap'); if (store.getTransient().snapEnabled === s0) throw new Error('snap'); runCommand('tl.snap'); if (document.querySelectorAll('#timeline-actionbar .ab-btn.toggle').length < 3) throw new Error('toggle buttons'); });
  await test('timeline context menu on clip & ruler', async () => { const c = Object.values(store.getDocument().clips)[0]; store.seek(c.startTicks + c.durationTicks / 2); const canvas = q<HTMLCanvasElement>('#timeline-canvas')!; const zoom = store.getTransient().zoom; const x = ((c.startTicks + c.durationTicks / 2) - store.getTransient().scrollTicks) * zoom / TICKS_PER_SECOND;
    const doc = store.getDocument(); const topDown = [...doc.trackOrder].reverse(); let y = 26; for (const tid of topDown) { if (tid === c.trackId) { y += doc.tracks[tid].height / 2; break; } y += doc.tracks[tid].height; }
    ctxMenu('#timeline-canvas', x, y); await wait(30); const items = [...document.querySelectorAll('.ctx-menu .ctx-label')].map(e => e.textContent); if (!items.includes('Split at Playhead') || !items.includes('Copy effects') || !items.includes('Separate audio and video')) throw new Error(`clip menu: ${items.join('|')}`); esc(); await wait(30); ctxMenu('#timeline-canvas', 200, 10); await wait(30); const ruler = [...document.querySelectorAll('.ctx-menu .ctx-label')].map(e => e.textContent); if (!ruler.some(t => t?.startsWith('Add marker'))) throw new Error(`ruler menu: ${ruler.join('|')}`); esc(); void canvas; });
  await test('track header context menu + add-track menu', async () => { ctxMenu('.track-header'); await wait(30); const items = [...document.querySelectorAll('.ctx-menu .ctx-label')].map(e => e.textContent); if (!items.some(t => t?.startsWith('Insert video track')) || !items.includes('Duplicate track')) throw new Error(items.join('|')); esc(); await wait(30); click('.th-add'); await wait(30); if (![...document.querySelectorAll('.ctx-menu .ctx-label')].some(e => e.textContent === 'Add audio track')) throw new Error('add menu'); esc(); });
  await test('inspector: visual tab with keyframe buttons; effects & cursor tabs', async () => { const c = Object.values(store.getDocument().clips).find(x => store.getDocument().tracks[x.trackId].kind === 'video')!; store.select([c.id]); await wait(50); if (document.querySelectorAll('#inspector .kf-btn').length < 5) throw new Error('kf buttons'); const tabs = [...document.querySelectorAll<HTMLButtonElement>('#inspector .insp-tab')]; const fx = tabs.find(t => t.textContent?.includes('Effects')); if (!fx) throw new Error('effects tab'); fx.click(); await wait(30); if (![...document.querySelectorAll('#inspector h4')].some(h => h.textContent?.includes('Remove a color'))) throw new Error('effects body'); tabs.find(t => t.textContent?.includes('Cursor'))?.click(); await wait(30); if (![...document.querySelectorAll('#inspector h4')].some(h => h.textContent?.includes('Click effect'))) throw new Error('cursor body'); });
  await test('visual fx card applies & renders', async () => { const c = Object.values(store.getDocument().clips).find(x => store.getDocument().tracks[x.trackId].kind === 'video')!; store.select([c.id]); window.dispatchEvent(new CustomEvent('najhin:open-tab', { detail: { tab: 'visualfx' } })); await wait(50); const card = [...document.querySelectorAll<HTMLButtonElement>('.preset-card')].find(b => b.textContent?.includes('Border'))!; card.click(); await wait(50); if (!store.getDocument().clips[c.id].visualFx?.border?.enabled) throw new Error('border not applied'); store.updateClip(c.id, { visualFx: undefined }); });
  await test('annotations: sketch + keystroke + pixelate added', async () => { window.dispatchEvent(new CustomEvent('najhin:open-tab', { detail: { tab: 'annotations' } })); await wait(50); const n = Object.keys(store.getDocument().clips).length; for (const lbl of ['Draw rectangle', 'Ctrl+S', 'Pixelate']) { const b = [...document.querySelectorAll<HTMLButtonElement>('.preset-card')].find(x => x.textContent?.includes(lbl)); if (!b) throw new Error(`card ${lbl}`); b.click(); await wait(20); } if (Object.keys(store.getDocument().clips).length !== n + 3) throw new Error('not added'); });
  await test('captions tab: add, split, style', async () => { window.dispatchEvent(new CustomEvent('najhin:open-tab', { detail: { tab: 'captions' } })); await wait(50); store.seek(TICKS_PER_SECOND); const id = store.addCaption(TICKS_PER_SECOND, 4 * TICKS_PER_SECOND, 'hello world from najhin'); await wait(30); if (!q(`#cap-${id}`)) throw new Error('row'); store.seek(2 * TICKS_PER_SECOND); store.splitCaption(id, 2 * TICKS_PER_SECOND); if ((store.getDocument().captions?.length ?? 0) < 2) throw new Error('split'); });
  await test('project settings dialog applies fps/canvas', async () => { runCommand('file.projectSettings'); await wait(50); if (!q('#project-settings-apply')) throw new Error('dialog'); const w = q<HTMLInputElement>('.modal input[type=number]')!; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!; set.call(w, '1280'); w.dispatchEvent(new Event('input', { bubbles: true })); await wait(20); click('#project-settings-apply'); await wait(30); if (store.getDocument().settings.width !== 1280) throw new Error(`width ${store.getDocument().settings.width}`); store.undo(); });
  await test('preferences dialog: tabs + theme switch', async () => { runCommand('file.preferences'); await wait(50); const nav = document.querySelectorAll<HTMLButtonElement>('.prefs-nav button'); if (nav.length !== 8) throw new Error(`${nav.length} tabs`); for (const b of nav) { b.click(); await wait(15); if (!q('.prefs-body h4')) throw new Error(`empty ${b.textContent}`); } nav[0].click(); await wait(15); const light = [...document.querySelectorAll<HTMLButtonElement>('.prefs-body .seg button')].find(b => b.textContent?.includes('Light'))!; light.click(); await wait(15); if (document.documentElement.dataset.theme !== 'light') throw new Error('theme'); const dark = [...document.querySelectorAll<HTMLButtonElement>('.prefs-body .seg button')].find(b => b.textContent?.includes('Dark'))!; dark.click(); esc(); await wait(30); if (q('.prefs-modal')) throw new Error('did not close'); });
  await test('shortcuts cheat sheet', async () => { runCommand('view.shortcuts'); await wait(40); if (document.querySelectorAll('.cheat-row').length < 40) throw new Error('rows'); esc(); await wait(20); });
  await test('export dialog: fields, path validation, browse button', async () => { runCommand('file.export'); await wait(80); for (const s of ['#export-path', '#export-browse', '#export-start']) if (!q(s)) throw new Error(`missing ${s}`); const selects = document.querySelectorAll('.export-modal select'); if (selects.length < 4) throw new Error(`${selects.length} selects`); if (!q('.rate-box')) throw new Error('rate box'); const start = q<HTMLButtonElement>('#export-start')!; if (start.disabled) throw new Error('start disabled'); const path = q<HTMLInputElement>('#export-path')!; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!; set.call(path, 'bad'); path.dispatchEvent(new Event('input', { bubbles: true })); await wait(20); if (!q('.path-err')) throw new Error('no validation'); esc(); await wait(20); });
  await test('recorder dialog: modes + options', async () => { runCommand('file.record'); await wait(80); if (!q('.rec-modal')) throw new Error('dialog'); const modes = document.querySelectorAll('.rec-modal .seg.wide button'); if (modes.length !== 3) throw new Error('modes'); (modes[1] as HTMLButtonElement).click(); await wait(20); if (!q('.rec-opts')) throw new Error('camera opts'); esc(); await wait(20); });
  await test('save / new / dirty flag', async () => { const dirtyBefore = store.isDirty; if (!dirtyBefore) throw new Error('should be dirty'); store.markSaved('selftest.najhin'); if (store.isDirty) throw new Error('markSaved'); await wait(50); if (!document.title.startsWith('Najhin')) throw new Error(`title ${document.title}`); store.addMarker(0); await wait(50); if (!document.title.startsWith('• ')) throw new Error(`dirty title ${document.title}`); store.undo(); });
  await test('canvas: scale handle hit-test & drag', async () => { const canvas = q<HTMLCanvasElement>('#preview-canvas')!; const c = Object.values(store.getDocument().clips).find(x => store.getDocument().tracks[x.trackId].kind === 'video')!; store.seek(c.startTicks + TICKS_PER_SECOND / 2); store.select([c.id]); await wait(300); const r = canvas.getBoundingClientRect(); const s0 = store.getDocument().clips[c.id].transform.scale; const cx = r.left + r.width / 2, cy = r.top + r.height / 2; const ev = (type: string, x: number, y: number) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: y, pointerId: 1, button: 0, isPrimary: true })); ev('pointerdown', cx, cy); ev('pointermove', cx + 40, cy + 10); ev('pointerup', cx + 40, cy + 10); const t = store.getDocument().clips[c.id].transform; if (t.x === 0 && t.y === 0) throw new Error('move did not apply'); store.updateClip(c.id, { transform: { ...t, x: 0, y: 0, scale: s0 } }); });

  /* ---------- v7: speed / flip / colour swap / real export timing ---------- */
  await test('clip speed: 1.5× shortens the clip, ripple shifts next, pitch flag, undo', () => {
    const doc = store.getDocument(); const vt = doc.trackOrder.map(id => doc.tracks[id]).find(t => t.kind === 'video')!;
    const vids = Object.values(doc.clips).filter(c => c.trackId === vt.id && c.assetId).sort((a, b) => a.startTicks - b.startTicks); if (vids.length < 2) throw new Error('need 2 clips');
    const [a, b] = vids; const d0 = a.durationTicks, b0 = b.startTicks;
    store.setClipSpeed(a.id, 1.5, { ripple: true });
    const a1 = store.getDocument().clips[a.id], b1 = store.getDocument().clips[b.id];
    if (Math.abs(a1.durationTicks - d0 / 1.5) > TICKS_PER_SECOND / 30) throw new Error(`dur ${a1.durationTicks} vs ${d0 / 1.5}`);
    if (Math.abs(a1.speed - 1.5) > 0.01) throw new Error(`speed ${a1.speed}`);
    if (b1.startTicks !== b0 - (d0 - a1.durationTicks)) throw new Error('ripple');
    store.updateClip(a.id, { preservePitch: false }); if (store.getDocument().clips[a.id].preservePitch !== false) throw new Error('pitch flag');
    store.undo(); store.undo(); if (store.getDocument().clips[a.id].speed !== 1 || store.getDocument().clips[b.id].startTicks !== b0) throw new Error('undo');
  });
  await test('inspector shows Clip speed section with presets + target duration', async () => {
    const c = Object.values(store.getDocument().clips).find(x => x.assetId && store.getDocument().tracks[x.trackId].kind === 'video')!; store.select([c.id]); await wait(40);
    const tabs = [...document.querySelectorAll<HTMLButtonElement>('#inspector .insp-tab')]; tabs.find(t => t.textContent?.includes('Visual'))?.click(); await wait(30);
    if (![...document.querySelectorAll('#inspector h4')].some(h => h.textContent?.includes('Clip speed'))) throw new Error('section');
    const btn = [...document.querySelectorAll<HTMLButtonElement>('#inspector .seg button')].find(b => b.textContent === '2×'); if (!btn) throw new Error('preset'); btn.click(); await wait(30);
    if (Math.abs(store.getDocument().clips[c.id].speed - 2) > 0.01) throw new Error('2× not applied'); store.undo();
  });
  await test('flip H/V: store + inspector buttons + context menu entries', async () => {
    const c = Object.values(store.getDocument().clips).find(x => x.assetId && store.getDocument().tracks[x.trackId].kind === 'video')!; store.select([c.id]); await wait(40);
    const fh = [...document.querySelectorAll<HTMLButtonElement>('#inspector .btn')].find(b => b.textContent?.includes('Flip H')); if (!fh) throw new Error('flip btn'); fh.click(); await wait(20);
    if (!store.getDocument().clips[c.id].transform.flipH) throw new Error('flipH'); runCommand('clip.flipV'); if (!store.getDocument().clips[c.id].transform.flipV) throw new Error('flipV cmd');
    store.toggleFlip([c.id], 'h'); store.toggleFlip([c.id], 'v');
  });
  await test('replace colour + remove colour render through colorPass', async () => {
    const c = Object.values(store.getDocument().clips).find(x => x.assetId && store.getDocument().tracks[x.trackId].kind === 'video')!; store.select([c.id]); store.seek(c.startTicks + TICKS_PER_SECOND);
    store.updateClip(c.id, { visualFx: { replaceColor: { enabled: true, from: '#0000ff', to: '#22c55e', tolerance: 0.4, smoothness: 0.3 } } }); await wait(200);
    const { colorPass } = await import('../components/Preview/compositor');
    const src = document.createElement('canvas'); src.width = 64; src.height = 64; const sc = src.getContext('2d')!; sc.fillStyle = '#0000ff'; sc.fillRect(0, 0, 32, 64); sc.fillStyle = '#ff0000'; sc.fillRect(32, 0, 32, 64);
    const out = colorPass(src, 0, 0, 64, 64, { replaceColor: { enabled: true, from: '#0000ff', to: '#00ff00', tolerance: 0.3, smoothness: 0.2 } })!; const d = out.getContext('2d')!.getImageData(8, 32, 1, 1).data; const r = out.getContext('2d')!.getImageData(56, 32, 1, 1).data;
    if (!(d[1] > 150 && d[2] < 100)) throw new Error(`blue not swapped to green: ${[...d]}`); if (!(r[0] > 200 && r[1] < 50)) throw new Error(`red was altered: ${[...r]}`);
    const keyed = colorPass(src, 0, 0, 64, 64, { removeColor: { enabled: true, color: '#0000ff', tolerance: 0.3, softness: 0.1, defringe: false } })!; const k = keyed.getContext('2d')!.getImageData(8, 32, 1, 1).data; if (k[3] !== 0) throw new Error('blue not keyed out');
    const tabs = [...document.querySelectorAll<HTMLButtonElement>('#inspector .insp-tab')]; tabs.find(t => t.textContent?.includes('Effects'))?.click(); await wait(30);
    if (![...document.querySelectorAll('#inspector h4')].some(h => h.textContent?.includes('Replace a color'))) throw new Error('inspector section');
    store.updateClip(c.id, { visualFx: undefined });
  });
  await test('TRIM/SPLIT EXPORT BOUNDS: 2-min cut from a long source exports 2 min, stray leftover flagged', async () => {
    const { exportSpan } = await import('@najhin/timeline-engine');
    const doc = store.getDocument(); const vt = doc.trackOrder.map(id => doc.tracks[id]).find(t => t.kind === 'video')!;
    const H = 3600 * TICKS_PER_SECOND; const step = (m: string) => console.log('[selftest][bounds]', m);
    // register a fake 1-hour asset (metadata only — export span math never touches pixels)
    store.addAsset({ id: 'selftest-hour', path: '/static/demo/intro.mp4', name: 'hour.mp4', kind: 'video', durationTicks: H, hasAudio: false, width: 1280, height: 720, fps: { num: 30, den: 1 } } as any);
    const before = Object.keys(store.getDocument().clips);
    const id = store.addClip({ trackId: vt.id, assetId: 'selftest-hour', startTicks: store.durationTicks() + 10 * TICKS_PER_SECOND, durationTicks: H, sourceInTicks: 0, speed: 1, transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }, volume: 1, muted: false, fadeInTicks: 0, fadeOutTicks: 0 });
    step('hour clip added'); const c = store.getDocument().clips[id];
    // user: split at +2 min and delete the right part (keep a 2-minute cut)
    const parts = store.splitClip(id, c.startTicks + 120 * TICKS_PER_SECOND)!; store.removeClips([parts[1]]);
    step('split+delete done'); const kept = store.getDocument().clips[parts[0]]; if (kept.durationTicks !== 120 * TICKS_PER_SECOND) throw new Error(`kept ${kept.durationTicks}`);
    // selection scope: exactly 2 min, 3600 frames @30
    const sel = exportSpan(store.getDocument(), { scope: 'selection', selection: [parts[0]], fps: { num: 30, den: 1 } });
    if (sel.totalTicks !== 120 * TICKS_PER_SECOND || sel.totalFrames !== 3600) throw new Error(`selection span ${sel.totalTicks / TICKS_PER_SECOND}s / ${sel.totalFrames}f`);
    // whole timeline: content-bounded (never the 1 h source, never an unbounded project end)
    const all = exportSpan(store.getDocument(), { fps: { num: 30, den: 1 } });
    if (all.totalTicks >= H / 4) throw new Error(`timeline span too long: ${(all.totalTicks / TICKS_PER_SECOND / 60).toFixed(1)} min`);
    // move the kept cut 3 h away → the stray detector must flag it and the dialog must warn
    step('spans ok'); store.moveClip(parts[0], 3 * H, vt.id); step('moved 3h');
    const stray = exportSpan(store.getDocument()); if (!stray.strayClips.length || !stray.warnings.length) throw new Error('stray clip not flagged');
    step('stray flagged'); runCommand('file.export'); await wait(120); step('dialog open');
    if (!q('#export-warnings')) throw new Error('export dialog shows no warning for a stray clip');
    const durEl = q<HTMLElement>('#export-summary b[data-ticks]'); if (!durEl) throw new Error('no duration in summary');
    esc(); await wait(30); step('dialog closed');
    // the exporter itself refuses absurd spans
    const { WebExporter } = await import('@najhin/web-media/export');
    // (3 h is below the 6 h absolute rail — that case is handled by the dialog warning above; 7 h must be refused outright)
    store.moveClip(parts[0], 7 * H, vt.id);
    const ex = new WebExporter(store.getDocument(), () => {}, { width: 320, height: 180, fps: 30, includeAudio: false }, () => {});
    let refused = false;
    try { await Promise.race([ex.run(), wait(3000).then(() => { ex.cancel(); throw new Error('timeout'); })]); } catch (e: any) { refused = /Refusing to export/.test(e?.message ?? ''); }
    if (!refused) throw new Error('exporter did not refuse a 7 h span');
    // cleanup
    store.removeClips(Object.keys(store.getDocument().clips).filter(k => !before.includes(k))); store.removeAsset('selftest-hour');
  });

  await test('runtime gate: browser tier detected, native-only paths disabled, bridge exposes runtimeInfo', async () => {
    const rt = await import('../runtime'); const { native } = await import('../bridge/native');
    if (rt.runtimeKind !== 'web' || rt.isNative) throw new Error(`kind ${rt.runtimeKind}`);
    if (!rt.webOnly.serviceWorker || !rt.webOnly.installBanner) throw new Error('web-only switches off in web tier');
    const info = await native.runtimeInfo(); if (info.platform !== 'web' || info.native) throw new Error(JSON.stringify(info));
    if (native.runtimeLabel !== rt.runtimeLabel) throw new Error(`label ${native.runtimeLabel}`);
  });

  await test('REAL EXPORT: exact frame count, finishes, faster than real time', async () => {
    const { native } = await import('../bridge/native');
    const doc = store.getDocument(); const fullDur = store.durationTicks(); const fps = 30;
    // Export the first 8 s only so the test fits a short capture window; the frame-count check still uses the exact span formula.
    const dur = Math.min(fullDur, 8 * TICKS_PER_SECOND); const expectFrames = Math.round((dur / TICKS_PER_SECOND) * fps);
    const events: any[] = []; let lastP = 0; const un = await native.onExportEvent(e => { events.push(e); if (e.type === 'log') console.log('[selftest][export-log]', e.line); else if (e.type === 'progress' && performance.now() - lastP > 2000) { lastP = performance.now(); console.log(`[selftest][export-progress] ${e.frame} @ ${(e.speed ?? 0).toFixed(2)}×`); } });
    const jobId = 'selftest-' + Date.now(); const t0 = performance.now();
    // environment probe (helps interpret results on machines without proprietary codecs)
    try {
      const v = document.createElement('video'); const dec = typeof VideoDecoder !== 'undefined' ? await VideoDecoder.isConfigSupported({ codec: 'avc1.64001f', codedWidth: 1280, codedHeight: 720 }).catch(() => null) : null;
      const decVp9 = typeof VideoDecoder !== 'undefined' ? await VideoDecoder.isConfigSupported({ codec: 'vp09.00.10.08', codedWidth: 1280, codedHeight: 720 }).catch(() => null) : null;
      console.log(`[selftest] env: canPlay h264="${v.canPlayType('video/mp4; codecs="avc1.64001f"')}" vp9="${v.canPlayType('video/webm; codecs="vp9"')}" · VideoDecoder h264=${dec?.supported} vp9=${decVp9?.supported} · UA=${navigator.userAgent.slice(0, 80)}`);
    } catch (e) { console.log('[selftest] env probe failed', e); }
    // Pre-picked save handle (what the Export dialog does on the user's click) — a sink so no OS picker / download appears.
    let written = 0; (window as any).__najhinSaveHandle = { name: 'selftest.mp4', createWritable: async () => ({ write: async (b: Blob) => { written += b.size; }, close: async () => {} }) };
    const origCreate = document.createElement.bind(document);
    // swallow the download <a> click so the test doesn't pop a file
    const anchors: HTMLAnchorElement[] = []; (document as any).createElement = (tag: string) => { const el = origCreate(tag); if (tag === 'a') { anchors.push(el as HTMLAnchorElement); (el as HTMLAnchorElement).click = () => {}; } return el; };
    try {
      await native.startExport(jobId, { ...doc, captions: [] }, { container: 'mp4', videoCodec: 'h264', width: 640, height: 360, fps: { num: fps, den: 1 }, rateControl: { mode: 'crf', crf: 23 }, audioCodec: 'aac', audioKbps: 128, hw: 'auto', encodeSpeed: 'fast', rangeTicks: { start: 0, end: dur } }, '~/Videos/selftest.mp4');
      for (let i = 0; i < 1200 && !events.some(e => e.jobId === jobId && ['completed', 'failed', 'cancelled'].includes(e.type)); i++) await wait(100);
    } finally { (document as any).createElement = origCreate; un(); }
    const started = events.find(e => e.jobId === jobId && e.type === 'started'); const done = events.find(e => e.jobId === jobId && e.type === 'completed'); const failed = events.find(e => e.jobId === jobId && e.type === 'failed');
    if (failed) throw new Error(`export failed: ${failed.error}`); if (!done) throw new Error('export did not complete in 120 s');
    if (!started || started.totalFrames !== expectFrames) throw new Error(`totalFrames ${started?.totalFrames} ≠ ${expectFrames} (duration ${(dur / TICKS_PER_SECOND).toFixed(2)} s)`);
    const prog = events.filter(e => e.jobId === jobId && e.type === 'progress'); const last = prog[prog.length - 1]; if (!last || last.frame !== expectFrames) throw new Error(`last frame ${last?.frame} ≠ ${expectFrames}`);
    const wall = (performance.now() - t0) / 1000; const real = dur / TICKS_PER_SECOND; const speed = real / wall;
    const { lastExport } = await import('../bridge/native'); if (!lastExport || lastExport.blob.size < 10_000) throw new Error(`blob ${lastExport?.blob.size}`); if (written !== lastExport.blob.size) throw new Error(`written ${written} ≠ blob ${lastExport.blob.size}`);
    const log = events.filter(e => e.jobId === jobId && e.type === 'log').map(e => e.line).join(' | ');
    const stages = events.filter(e => e.jobId === jobId && e.type === 'progress').map(e => `${e.frame}@${(e.speed ?? 0).toFixed(2)}×`); console.log(`[selftest] export progress: ${stages.filter((_, i) => i % Math.ceil(stages.length / 8) === 0).join(' ')} · log: ${log}`);
    console.log(`[selftest] export: ${real.toFixed(2)} s of video in ${wall.toFixed(2)} s wall = ${speed.toFixed(2)}× real time · ${expectFrames} frames · ${(lastExport.blob.size / 1048576).toFixed(2)} MB · ${lastExport.blob.type} · ${log.slice(0, 220)}`);
    (window as any).__najhinExportSpeed = speed;
    if (speed < 1.2 && started.encoder === 'WebCodecs') throw new Error(`too slow: ${speed.toFixed(2)}× real time`);
  });

  const pass = results.filter(r => r.ok).length;
  console.log(`[selftest] DONE ${pass}/${results.length} passed`);
  (window as any).__najhinSelftest = results;
  return results;
}
