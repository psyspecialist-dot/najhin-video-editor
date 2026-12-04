#!/usr/bin/env node
/**
 * TS ↔ Rust contract check for the screen recorder.
 * Parses the field names of the shared recording structs in packages/shared-types (TS) and
 * src-tauri/src/recorder/mod.rs (Rust, serde camelCase) and fails if they diverge, and checks that every
 * `native.*` recorder call in native.tauri.ts has a registered #[tauri::command] in lib.rs.
 */
import { readFileSync } from 'node:fs';
const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const ts = read('najhin/packages/shared-types/src/index.ts');
const rs = read('najhin/apps/desktop/src-tauri/src/recorder/mod.rs');
const lib = read('najhin/apps/desktop/src-tauri/src/lib.rs');
const bridge = read('najhin/apps/desktop/src/bridge/native.tauri.ts');
const camel = s => s.replace(/_([a-z])/g, (_, c) => c.toUpperCase());

/** Body between the braces that follow `header` (brace-matched, works for one-line and multi-line declarations). */
function body(src, header) { const i = src.indexOf(header); if (i < 0) throw new Error(`${header} not found`); let j = src.indexOf('{', i), depth = 0; for (let k = j; k < src.length; k++) { if (src[k] === '{') depth++; else if (src[k] === '}' && --depth === 0) return src.slice(j + 1, k); } throw new Error(`unbalanced ${header}`); }
function tsFields(name) { let b = body(ts, `export interface ${name} `).replace(/\/\*\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''); b = b.replace(/\{[^{}]*\}/g, '{}'); /* nested object types (e.g. webcam: {…}) are opaque serde_json::Value on the Rust side */ return [...b.matchAll(/(?:^|[;{\s])([a-zA-Z]+)\??:/g)].map(x => x[1]).filter((v, i, a) => a.indexOf(v) === i); }
function rsFields(name) { const b = body(rs, `pub struct ${name} `); return [...b.matchAll(/pub ([a-z_]+):/g)].map(x => camel(x[1])); }

let failed = 0;
for (const name of ['CaptureSource', 'AudioDevice', 'CaptureRegion', 'RecordingConfig', 'RecordingResult', 'RecorderStatus', 'CapturePermissions']) {
  const a = tsFields(name).sort(), b = rsFields(name).sort();
  const onlyTs = a.filter(x => !b.includes(x)), onlyRs = b.filter(x => !a.includes(x));
  if (onlyTs.length || onlyRs.length) { failed++; console.log(`✗ ${name}: TS-only [${onlyTs}] Rust-only [${onlyRs}]`); } else console.log(`✓ ${name}: ${a.length} fields match`);
}
// RecordingEvent variants
const tsEv = [...ts.matchAll(/\{ type: '([a-z]+)'/g)].map(m => m[1]).filter((v, i, a) => a.indexOf(v) === i && ['started','stats','paused','resumed','finalizing','stopped','error'].includes(v)).sort();
const rsEv = [...body(rs, 'pub enum RecordingEvent ').matchAll(/^\s*([A-Z][a-zA-Z]+) \{/gm)].map(m => m[1][0].toLowerCase() + m[1].slice(1)).sort();
if (JSON.stringify(tsEv) !== JSON.stringify(rsEv)) { failed++; console.log(`✗ RecordingEvent variants differ: TS ${tsEv} vs Rust ${rsEv}`); } else console.log(`✓ RecordingEvent: ${rsEv.length} variants match`);
// invoke() names ↔ generate_handler!
const invoked = [...bridge.matchAll(/invoke<[^>]*>\('([a-z_]+)'/g)].map(m => m[1]).filter((v, i, a) => a.indexOf(v) === i);
const registered = [...lib.matchAll(/commands::([a-z_]+)/g)].map(m => m[1]);
const missing = invoked.filter(i => !registered.includes(i));
if (missing.length) { failed++; console.log(`✗ invoked but not registered in lib.rs: ${missing}`); } else console.log(`✓ ${invoked.length} invoke() commands are registered`);
console.log(failed ? `FAILED (${failed})` : 'OK — recorder contract in sync');
process.exit(failed ? 1 : 0);
