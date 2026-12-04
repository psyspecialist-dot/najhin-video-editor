import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

// Tauri expects a fixed port and no HMR over the network
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: { port: 1420, strictPort: true, watch: { ignored: ['**/src-tauri/**'] } },
  resolve: { alias: {
    '@najhin/shared-types': path.resolve(__dirname, '../../packages/shared-types/src/index.ts'),
    '@najhin/timeline-engine': path.resolve(__dirname, '../../packages/timeline-engine/src/index.ts'),
    '@najhin/web-media/export': path.resolve(__dirname, '../../packages/web-media/src/export.ts'),
    '@najhin/web-media': path.resolve(__dirname, '../../packages/web-media/src/index.ts'),
    '@najhin/web-recorder': path.resolve(__dirname, '../../packages/web-recorder/src/index.ts'),
  } },
  // Native builds: the WebView loads from tauri://localhost — relative asset URLs keep the bundle origin-agnostic.
  base: './',
  build: { target: ['es2022', 'chrome105', 'safari15'], minify: 'esbuild', sourcemap: false, outDir: 'dist', emptyOutDir: true },
  define: { 'import.meta.env.NAJHIN_NATIVE': JSON.stringify(true) },
});
