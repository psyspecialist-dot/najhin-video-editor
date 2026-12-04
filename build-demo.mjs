// Builds both web bundles with esbuild:
//   apps/landing  → public/static/landing/{main.js,main.css}   (Tailwind compiled via tailwindcss CLI)
//   apps/desktop  → public/static/app/{main.js,main.css}       (editor browser demo, mock backend)
import { build } from 'esbuild';
import { execSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';

const root = path.resolve('najhin');
const alias = {
  '@najhin/shared-types': path.join(root, 'packages/shared-types/src/index.ts'),
  '@najhin/timeline-engine': path.join(root, 'packages/timeline-engine/src/index.ts'),
  '@najhin/web-recorder': path.join(root, 'packages/web-recorder/src/index.ts'),
  '@najhin/web-media/export': path.join(root, 'packages/web-media/src/export.ts'),
  '@najhin/web-media': path.join(root, 'packages/web-media/src/index.ts'),
};
const common = { bundle: true, format: 'esm', target: ['es2022'], jsx: 'automatic', jsxImportSource: 'react', minify: true, sourcemap: false, splitting: true, logLevel: 'info', alias, define: { 'process.env.NODE_ENV': '"production"' } };

// 1. Tailwind for the landing page (CLI → single CSS file)
fs.mkdirSync('public/static/landing', { recursive: true });
execSync(`npx tailwindcss -c najhin/apps/landing/tailwind.config.cjs -i najhin/apps/landing/src/styles.css -o public/static/landing/main.css --minify`, { stdio: 'inherit', cwd: process.cwd() });

// 2. Landing JS (styles.css import is stripped — CSS is emitted by Tailwind above)
await build({ ...common, entryPoints: [path.join(root, 'apps/landing/src/main.tsx')], outdir: 'public/static/landing', entryNames: 'main', chunkNames: '[name]-[hash]',
  plugins: [{ name: 'drop-css', setup(b) { b.onResolve({ filter: /styles\.css$/ }, () => ({ path: 'empty-css', namespace: 'drop' })); b.onLoad({ filter: /.*/, namespace: 'drop' }, () => ({ contents: '', loader: 'js' })); } }] });

// 3. Editor demo
await build({ ...common, entryPoints: [path.join(root, 'apps/desktop/src/main.tsx')], outdir: 'public/static/app', entryNames: 'main', chunkNames: '[name]-[hash]' });
