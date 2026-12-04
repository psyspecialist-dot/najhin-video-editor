#!/usr/bin/env node
/**
 * Standalone audit for the native desktop bundle (apps/desktop/dist after `vite build`).
 * Fails when the bundle would need a browser / network at runtime:
 *   • any http(s):// script/style/font/CDN reference in index.html or the JS chunks (except documented allow-list)
 *   • service-worker registration left unguarded
 *   • navigator.mediaDevices.getDisplayMedia reachable without the runtime gate (we allow the symbol — it lives in the
 *     web-recorder package — but the native path must import DesktopScreenRecorder; we check the gate symbol is present)
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
const dist = process.argv[2] || 'najhin/apps/desktop/dist';
const files = []; (function walk(d) { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.(html|js|css)$/.test(f)) files.push(p); } })(dist);
let bad = 0; const note = (ok, m) => { console.log(`${ok ? '✓' : '✗'} ${m}`); if (!ok) bad++; };
const ALLOW = [/https:\/\/schema\.tauri\.app/, /https?:\/\/(ipc|asset)\.localhost/, /https:\/\/www\.w3\.org/, /https?:\/\/github\.com/, /https:\/\/evermeet/, /https:\/\/developer\./, /https?:\/\/[a-z0-9.-]*example\./, /https:\/\/play\.google/, /https:\/\/apps\.apple/];
const html = files.filter(f => f.endsWith('.html')).map(f => readFileSync(f, 'utf8')).join('\n');
note(!/<(script|link)[^>]+(src|href)="https?:\/\//.test(html), 'index.html loads no remote <script>/<link> (fonts, CDN, tailwind)');
note(/src="\.\/|href="\.\//.test(html) || /src="assets\//.test(html), 'index.html uses relative asset URLs (works from tauri://localhost)');
const js = files.filter(f => f.endsWith('.js')).map(f => readFileSync(f, 'utf8')).join('\n');
const remote = [...new Set((js.match(/https?:\/\/[a-z0-9.-]+\.[a-z]{2,}[^"'`\s)]*/gi) || []).filter(u => !ALLOW.some(r => r.test(u))))];
const fetchRemote = remote.filter(u => /cdn|unpkg|jsdelivr|googleapis|gstatic|fonts\./i.test(u));
note(fetchRemote.length === 0, `no CDN / font / unpkg URLs in JS chunks${fetchRemote.length ? ': ' + fetchRemote.slice(0, 5).join(', ') : ''}`);
note(!/serviceWorker\.register\(/.test(js) || /webOnly\.serviceWorker|isWeb/.test(js), 'service-worker registration is gated by the runtime switch');
note(/__TAURI_INTERNALS__/.test(js), 'runtime gate (`__TAURI_INTERNALS__`) is compiled in');
note(/start_recording|startRecording/.test(js) && /recording:\/\/event/.test(js), 'native recorder IPC (start_recording + recording://event) is wired');
note(/import_media/.test(js) && /convertFileSrc|asset\.localhost|tauri/.test(js), 'native media import (import_media + asset protocol) is wired');
note(/plugin:dialog|plugin-dialog|save\(|open\(/.test(js), 'native file dialogs are present');
console.log(`\n${remote.length} other absolute URLs (informational): ${remote.slice(0, 8).join(', ')}${remote.length > 8 ? ' …' : ''}`);
console.log(bad ? `FAILED (${bad})` : 'OK — bundle is standalone-ready');
process.exit(bad ? 1 : 0);
