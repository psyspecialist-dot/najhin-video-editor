import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

const pkg = (p: string) => fileURLToPath(new URL(`../${p}/src/index.ts`, import.meta.url))

export default defineConfig({
  resolve: {
    alias: {
      '@najhin/shared-types': pkg('shared-types'),
      '@najhin/timeline-engine': pkg('timeline-engine'),
    },
  },
  test: { include: ['src/**/*.test.ts'] },
})
