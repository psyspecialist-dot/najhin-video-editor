#!/usr/bin/env node
/**
 * Link audit — fails (exit 1) if any download / release / nav target dead-ends.
 * Rules: internal routes must answer 200 or 302→internal; /download/* must NEVER 302 to a URL that answers 404;
 * external 302 targets are HEAD-checked. Usage: node scripts/check-links.mjs [origin]
 */
const origin = process.argv[2] ?? 'http://localhost:3000';
const uas = { desktop: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile', ios: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari' };
const paths = ['/', '/app', '/app?install=1', '/install', '/releases', '/releases/notes', '/download', '/download/auto', '/download/mac', '/download/windows', '/download/windowsMsi', '/download/macArm', '/download/macIntel', '/download/macArmZip', '/download/macIntelZip', '/download/android', '/download/androidAab', '/download/pwa', '/download/ios', '/download/unknown', '/api/releases?check=0', '/manifest.webmanifest', '/sw.js', '/static/icons/icon-192.png', '/static/icons/icon-512.png', '/static/icons/icon-512-maskable.png'];
let bad = 0;
const head = async (u) => { try { const r = await fetch(u, { method: 'HEAD', redirect: 'manual' }); return r.status; } catch { return 0; } };
for (const [name, ua] of Object.entries(uas)) {
  for (const p of paths) {
    const r = await fetch(origin + p, { redirect: 'manual', headers: { 'user-agent': ua } });
    let verdict = 'ok';
    if (r.status === 404) verdict = 'DEAD 404';
    else if (r.status >= 300 && r.status < 400) {
      const loc = r.headers.get('location') ?? '';
      if (loc.startsWith('http') && !loc.startsWith(origin)) { const s = await head(loc); if (s === 404 || s === 0) verdict = `DEAD external ${loc} → ${s}`; }
    } else if (r.status >= 400) verdict = `HTTP ${r.status}`;
    if (verdict !== 'ok') bad++;
    console.log(`${verdict === 'ok' ? '✓' : '✗'} [${name}] ${p} → ${r.status} ${r.headers.get('location') ?? ''} ${verdict !== 'ok' ? verdict : ''}`);
  }
}
const m = await (await fetch(origin + '/api/releases?check=0')).json();
// Stale-deployment guard: an old worker (no `handler` field) still 302s blindly to GitHub → treat as failure.
if (!m.handler) { bad++; console.log(`✗ ${origin} runs an OLD download handler (no manifest.handler) — redeploy required`); } else console.log(`✓ handler ${m.handler}`);
// Mobile end-to-end: follow redirects like a phone would and assert the FINAL page is not a 404.
for (const [name, ua] of Object.entries(uas)) for (const p of ['/download/auto', '/download/android', '/download/pwa', '/download/ios']) {
  const r = await fetch(origin + p, { redirect: 'follow', headers: { 'user-agent': ua } });
  const ok = r.status === 200; if (!ok) bad++;
  console.log(`${ok ? '✓' : '✗'} [${name}] follow ${p} → ${r.status} ${r.url}`);
}
for (const a of Object.values(m.assets)) { const r = await fetch(origin + a.href, { redirect: 'manual' }); if (r.status === 404) { bad++; console.log(`✗ manifest href ${a.href} → 404`); } }
console.log(bad ? `\n${bad} dead link(s)` : '\nAll links resolve — no dead ends.');
process.exit(bad ? 1 : 0);
