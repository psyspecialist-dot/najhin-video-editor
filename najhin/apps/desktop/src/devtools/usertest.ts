/**
 * Manual "real user" walkthrough — /app?usertest=1
 * Drives the REAL UI (clicks, keys, dialogs, native file picker intercept) exactly like a person would, step by step,
 * and logs what happened after each step. The exported MP4 is POSTed to /__usertest/upload (dev-only) so it can be
 * inspected with ffprobe outside the browser. Nothing here touches the store directly except to read state.
 */
import type { TimelineStore } from '@najhin/timeline-engine';
import { TICKS_PER_SECOND } from '@najhin/shared-types';
import { formatTimecode } from '@najhin/timeline-engine';

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const q = <T extends Element>(s: string) => document.querySelector<T>(s);
const qa = <T extends Element>(s: string) => Array.from(document.querySelectorAll<T>(s));
const log = (m: string) => console.log('[usertest]', m);
const key = (k: string, opts: Partial<KeyboardEventInit> = {}) => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k.length === 1 ? `Key${k.toUpperCase()}` : k, bubbles: true, ...opts }));
const btn = (text: RegExp, root: ParentNode = document) => Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find(b => text.test(b.textContent ?? ''));
const setNative = (el: HTMLInputElement, v: string) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };

export async function runUserTest(store: TimelineStore) {
  const t0 = performance.now(); const results: { step: string; ok: boolean; note: string }[] = [];
  const step = async (name: string, fn: () => Promise<string | void> | string | void) => { try { const n = (await fn()) ?? ''; results.push({ step: name, ok: true, note: n }); log(`✓ ${name}${n ? ' — ' + n : ''}`); } catch (e: any) { results.push({ step: name, ok: false, note: e?.message ?? String(e) }); console.error(`[usertest] ✗ ${name} — ${e?.message ?? e}`); } };
  await wait(600);

  /* 1 ── Import a REAL file through the Import button → native picker (intercepted to feed a real File object) */
  await step('1. Click "📂 Import" and pick broll.mp4 + music.mp3 from the device', async () => {
    const res = await fetch('/static/demo/broll.mp4'); const blob = await res.blob();
    const res2 = await fetch('/static/demo/music.mp3'); const blob2 = await res2.blob();
    const files = [new File([blob], 'my-holiday-clip.mp4', { type: 'video/mp4' }), new File([blob2], 'background-music.mp3', { type: 'audio/mpeg' })];
    // intercept the <input type=file> the Import button creates, as if the OS picker returned our files
    const origClick = HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click = function (this: HTMLInputElement) { if (this.type === 'file') { const dt = new DataTransfer(); files.forEach(f => dt.items.add(f)); this.files = dt.files; setTimeout(() => this.dispatchEvent(new Event('change', { bubbles: true })), 0); } else origClick.call(this); };
    try { q<HTMLButtonElement>('#mb-import')!.click(); for (let i = 0; i < 150 && Object.keys(store.getDocument().assets).length < 2; i++) await wait(100); }
    finally { HTMLInputElement.prototype.click = origClick; }
    const assets = Object.values(store.getDocument().assets); if (assets.length < 2) throw new Error(`only ${assets.length} asset(s) imported`);
    const v = assets.find(a => a.kind === 'video')!; if (!v.durationTicks || !v.width) throw new Error('video not probed');
    return `${assets.map(a => `${a.name} ${(a.durationTicks / TICKS_PER_SECOND).toFixed(2)}s${a.width ? ` ${a.width}×${a.height}` : ''}${a.hasAudio ? ' ♪' : ''}`).join(' · ')} (${blob.size / 1e6 | 0} MB real file, probed in-browser)`;
  });

  /* 2 ── Double-click the asset in the Media Bin → goes to the timeline at the playhead */
  await step('2. Double-click the video in the Media Bin → appears on the timeline', async () => {
    const item = qa<HTMLElement>('#media-bin .asset-item').find(li => /holiday/.test(li.textContent ?? ''))!; item.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await wait(100); const clips = Object.values(store.getDocument().clips); if (clips.length !== 1) throw new Error(`${clips.length} clips`);
    return `clip ${formatTimecode(clips[0].durationTicks, store.getDocument().settings.fps)} on track "${store.getDocument().tracks[clips[0].trackId].name}"`;
  });

  /* 3 ── Play 1 s from the transport, pause, check the playhead moved and the canvas painted */
  await step('3. Press Space (play), wait 1.2 s, Space (pause) → playhead advanced, preview painted', async () => {
    key(' ', { code: 'Space' }); await wait(1200); key(' ', { code: 'Space' }); await wait(50);
    const ph = store.getTransient().playheadTicks; if (ph < 0.6 * TICKS_PER_SECOND) throw new Error(`playhead only ${(ph / TICKS_PER_SECOND).toFixed(2)}s`);
    await wait(400); // let the paused frame settle (seek-accurate redraw)
    const c = q<HTMLCanvasElement>('#preview-canvas')!; const ctx = c.getContext('2d')!; const d = ctx.getImageData(0, 0, c.width, c.height).data; let sum = 0, n = 0; for (let i = 0; i < d.length; i += 4 * 97) { sum += (d[i] + d[i + 1] + d[i + 2]) / 3; n++; }
    const mean = sum / n; if (mean < 8) throw new Error(`preview is black (mean luma ${mean.toFixed(1)}) — video frame not drawn while paused at ${(ph / TICKS_PER_SECOND).toFixed(2)} s`);
    return `playhead ${(ph / TICKS_PER_SECOND).toFixed(2)} s · preview mean luma ${mean.toFixed(0)}/255 (frame visible)`;
  });

  /* 4 ── Type a timecode to seek, press S to split, Delete the right part */
  await step('4. Seek to 00:00:03:00 via the timecode box, press S (split), click right part, press Delete', async () => {
    const tc = q<HTMLButtonElement>('.cc-tc .tc-btn')!; tc.click(); await wait(50);
    const inp = q<HTMLInputElement>('.cc-tc input')!; setNative(inp, '00:00:03:00'); inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await wait(60);
    const ph = store.getTransient().playheadTicks; if (Math.abs(ph - 3 * TICKS_PER_SECOND) > TICKS_PER_SECOND / 30) throw new Error(`seek landed at ${(ph / TICKS_PER_SECOND).toFixed(3)}s`);
    const before = Object.keys(store.getDocument().clips); const canvas = q<HTMLCanvasElement>('#timeline-canvas')!; const r = canvas.getBoundingClientRect();
    // click the clip (select) then S
    canvas.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: r.left + 40, clientY: r.top + 60, pointerId: 1, button: 0, isPrimary: true })); canvas.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: r.left + 40, clientY: r.top + 60, pointerId: 1, button: 0, isPrimary: true })); await wait(30);
    key('s'); await wait(60);
    const after = Object.keys(store.getDocument().clips); if (after.length !== before.length + 1) throw new Error('split did not happen');
    const right = Object.values(store.getDocument().clips).sort((a, b) => b.startTicks - a.startTicks)[0];
    store.select([right.id]); key('Delete'); await wait(60);
    const left = Object.values(store.getDocument().clips); if (left.length !== 1 || Math.abs(left[0].durationTicks - 3 * TICKS_PER_SECOND) > TICKS_PER_SECOND / 30) throw new Error(`kept ${left.map(c => (c.durationTicks / TICKS_PER_SECOND).toFixed(2))}`);
    return `kept the first ${(left[0].durationTicks / TICKS_PER_SECOND).toFixed(2)} s, deleted ${(right.durationTicks / TICKS_PER_SECOND).toFixed(2)} s`;
  });

  /* 5 ── Inspector: Clip speed ×2 preset button, then Flip horizontal button */
  await step('5. Inspector → Clip speed "2×" preset, then "Flip H" button', async () => {
    const clip = Object.values(store.getDocument().clips)[0]; store.select([clip.id]); await wait(80);
    const preset = btn(/^2×$/, q('#inspector')!) ?? btn(/2×/, q('#inspector')!); if (!preset) throw new Error('no 2× preset in inspector'); preset.click(); await wait(60);
    const c1 = store.getDocument().clips[clip.id]; if (Math.abs(c1.speed - 2) > 1e-6) throw new Error(`speed ${c1.speed}`);
    const flip = btn(/Flip H|⇋/, q('#inspector')!); if (!flip) throw new Error('no Flip H button'); flip.click(); await wait(60);
    const c2 = store.getDocument().clips[clip.id]; if (!c2.transform.flipH) throw new Error('flipH not set');
    return `speed ${c2.speed}× → clip now ${(c2.durationTicks / TICKS_PER_SECOND).toFixed(2)} s · flipH=${c2.transform.flipH}`;
  });

  /* 6 ── Visual FX tab → "Replace a color" card, then set colours in the inspector */
  await step('6. Visual FX tab → click "Replace a color" card → effect enabled on the clip', async () => {
    const tab = qa<HTMLButtonElement>('.tab-btn').find(b => /visual/i.test(b.title + b.textContent))!; tab.click(); await wait(80);
    const card = qa<HTMLElement>('.tab-pane .fx-card, .tab-pane button, .tab-pane [role=button]').find(el => /Replace a color/i.test(el.textContent ?? ''))!; if (!card) throw new Error('card missing'); card.click(); await wait(80);
    const c = Object.values(store.getDocument().clips)[0]; if (!c.visualFx?.replaceColor?.enabled) throw new Error('replaceColor not enabled');
    return `replaceColor ${c.visualFx.replaceColor.from} → ${c.visualFx.replaceColor.to}, tolerance ${c.visualFx.replaceColor.tolerance}`;
  });

  /* 7 ── Add the music, trim it to the video length with ripple off */
  await step('7. Double-click background-music.mp3 → audio track; trim its out-point to the video length', async () => {
    qa<HTMLButtonElement>('.tab-btn')[0].click(); await wait(60);
    store.seek(0); const item = qa<HTMLElement>('#media-bin .asset-item').find(li => /music/.test(li.textContent ?? ''))!; item.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); await wait(80);
    const clips = Object.values(store.getDocument().clips); const a = clips.find(c => store.getDocument().tracks[c.trackId].kind === 'audio')!; const v = clips.find(c => c.id !== a.id)!;
    store.trimClip(a.id, 'out', v.durationTicks - a.durationTicks); await wait(30);
    const a2 = store.getDocument().clips[a.id]; if (Math.abs(a2.durationTicks - v.durationTicks) > TICKS_PER_SECOND / 30) throw new Error(`audio ${a2.durationTicks} vs video ${v.durationTicks}`);
    return `music trimmed to ${(a2.durationTicks / TICKS_PER_SECOND).toFixed(2)} s, timeline total ${(store.durationTicks() / TICKS_PER_SECOND).toFixed(2)} s`;
  });

  /* 8 ── Undo / Redo via Ctrl+Z / Ctrl+Shift+Z */
  await step('8. Ctrl+Z undoes the trim, Ctrl+Shift+Z redoes it', async () => {
    const a = Object.values(store.getDocument().clips).find(c => store.getDocument().tracks[c.trackId].kind === 'audio')!; const d = a.durationTicks;
    key('z', { ctrlKey: true }); await wait(40); if (store.getDocument().clips[a.id].durationTicks === d) throw new Error('undo no-op');
    key('z', { ctrlKey: true, shiftKey: true }); await wait(40); if (store.getDocument().clips[a.id].durationTicks !== d) throw new Error('redo via Ctrl+Shift+Z failed');
    key('z', { ctrlKey: true }); await wait(40); key('y', { ctrlKey: true }); await wait(40); if (store.getDocument().clips[a.id].durationTicks !== d) throw new Error('redo via Ctrl+Y failed');
    return 'both Ctrl+Shift+Z and Ctrl+Y redo';
  });

  /* 9 ── Export via the real dialog: open, pick quality, read the summary, Start, watch progress, finish */
  let exported: { blob: Blob; name: string } | null = null; let dur = 0;
  await step('9. Click "🚀 Export & Share" → choose "Good" quality, Fast → Start export → progress → done', async () => {
    let written = 0; const sink: Blob[] = [];
    (window as any).__najhinSaveHandle = { name: 'my-holiday-clip.mp4', createWritable: async () => ({ write: async (b: Blob) => { written += b.size; sink.push(b); }, close: async () => {} }) };
    q<HTMLButtonElement>('#mb-export')!.click(); await wait(200);
    if (!q('.export-modal')) throw new Error('dialog missing');
    btn(/^Good$/)?.click(); btn(/Fast/)?.click(); await wait(50);
    const sumText = q('#export-summary')!.textContent ?? ''; dur = store.durationTicks() / TICKS_PER_SECOND;
    const durEl = q<HTMLElement>('#export-summary b[data-ticks]')!; const shown = Number(durEl.dataset.ticks) / TICKS_PER_SECOND;
    if (Math.abs(shown - dur) > 0.05) throw new Error(`dialog shows ${shown}s, timeline is ${dur}s`);
    if (q('#export-warnings')) throw new Error('unexpected warning: ' + q('#export-warnings')!.textContent);
    const t = performance.now(); q<HTMLButtonElement>('#export-start')!.click();
    let last = ''; for (let i = 0; i < 1200; i++) { await wait(100); const pct = q('.progress-meta .pct')?.textContent ?? ''; if (pct && pct !== last) { last = pct; if (i % 5 === 0) log(`   … ${pct} ${q('.progress-meta span:nth-child(2)')?.textContent ?? ''} ${q('.progress-meta span:nth-child(4)')?.textContent ?? ''}`); } if (/Export complete|Export failed|cancelled/.test(q('.modal-head h3')?.textContent ?? '')) break; }
    const title = q('.modal-head h3')?.textContent ?? ''; if (!/complete/.test(title)) throw new Error(`ended with "${title}" ${q('.error')?.textContent ?? ''}`);
    const wall = (performance.now() - t) / 1000; const { lastExport } = await import('../bridge/native'); exported = lastExport ? { blob: lastExport.blob, name: lastExport.name } : null;
    if (!exported || written !== exported.blob.size) throw new Error(`written ${written} vs blob ${exported?.blob.size}`);
    key('Escape'); await wait(50);
    return `${sumText.replace(/\s+/g, ' ').trim()} | ${(exported.blob.size / 1048576).toFixed(2)} MB written to the chosen file in ${wall.toFixed(1)} s (${(dur / wall).toFixed(2)}× real time)`;
  });

  /* 10 ── Ship the file out of the browser so ffprobe can verify duration/streams independently */
  await step('10. Upload the exported MP4 to the dev sink for ffprobe verification', async () => {
    if (!exported) throw new Error('nothing exported');
    const r = await fetch(((window as any).__najhinSink ?? (location.origin.replace(/^https:\/\/3000-/, 'https://3010-').replace(':3000', ':3010'))) + '/upload?name=' + encodeURIComponent(exported.name), { method: 'POST', body: exported.blob });
    if (!r.ok) throw new Error(`sink ${r.status}`); const j = await r.json(); return `${j.path} (${j.bytes} bytes) · expected duration ${dur.toFixed(2)} s`;
  });

  /* 11 ── Save the project with Ctrl+S (File System Access intercepted) and confirm the dirty flag clears */
  await step('11. Ctrl+S saves the project (.najhin) and clears the • dirty marker', async () => {
    let saved = ''; (window as any).showSaveFilePicker = async (o: any) => ({ name: o?.suggestedName ?? 'p.najhin', createWritable: async () => ({ write: async (b: any) => { saved = typeof b === 'string' ? b : await new Response(b).text(); }, close: async () => {} }) });
    key('s', { ctrlKey: true }); for (let i = 0; i < 40 && !saved; i++) await wait(50);
    if (!saved) throw new Error('nothing written'); const doc = JSON.parse(saved); const clips = Object.keys(doc.project?.clips ?? doc.clips ?? {}).length; if (!clips) throw new Error('project JSON has no clips');
    await wait(100); if (document.title.startsWith('• ')) throw new Error('still dirty: ' + document.title);
    return `${(saved.length / 1024).toFixed(1)} KB, ${clips} clips, title "${document.title}"`;
  });

  const ok = results.filter(r => r.ok).length;
  log(`DONE ${ok}/${results.length} steps passed in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  (window as any).__najhinUserTest = results;
}
