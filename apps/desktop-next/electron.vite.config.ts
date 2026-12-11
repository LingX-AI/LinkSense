import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'

export default defineConfig({
  main: { plugins: [externalizeDepsPlugin({ exclude: ['@linksense/shared'] })], build: { rollupOptions: { input: {
    index: resolve('src/main/index.ts'),
    'runtime-worker': resolve('src/main/runtime/worker.ts'),
  } } } },
  preload: { plugins: [externalizeDepsPlugin({ exclude: ['@linksense/shared'] })] },
  renderer: { plugins: [react()] },
})
