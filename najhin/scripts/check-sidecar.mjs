#!/usr/bin/env node
// Fails the native build early when the FFmpeg/ffprobe sidecars for the host triple are missing (Tauri would otherwise
// bundle an app whose exports fail at runtime). Run `pnpm fetch:ffmpeg` to download them.
import { existsSync } from 'node:fs'; import { execSync } from 'node:child_process'; import path from 'node:path';
const triple = execSync('rustc -vV').toString().match(/^host: (.+)$/m)[1];
const ext = triple.includes('windows') ? '.exe' : '';
const dir = path.resolve(new URL('.', import.meta.url).pathname, '../apps/desktop/src-tauri/binaries');
let ok = true;
for (const b of ['ffmpeg', 'ffprobe']) { const f = path.join(dir, `${b}-${triple}${ext}`); const has = existsSync(f); console.log(`${has ? '✓' : '✗'} ${f}`); ok &&= has; }
if (!ok) { console.error('\nSidecars missing → run: pnpm fetch:ffmpeg'); process.exit(1); }
console.log(`\n✓ FFmpeg sidecars present for ${triple}`);
