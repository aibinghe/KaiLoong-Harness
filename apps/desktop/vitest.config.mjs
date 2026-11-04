import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  test: {
    environment: 'node',
    testTimeout: process.platform === 'win32' ? 15_000 : 5_000,
    maxWorkers: 2,
    include: ['**/*.{test,spec}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'],
    // Exclude dependencies and generated artifacts, never source feature
    // directories. In particular build/ contains maintained signing helpers.
    exclude: ['**/node_modules/**', '**/{generated,dist,dist-desktop,release,coverage,.git}/**'],
  },
})
