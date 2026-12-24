import { defineConfig } from 'electron-vite'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { agentCdnDomain } from './src/shared/local-agents'

export default defineConfig(({ mode }) => {
  const targetPlatform = mode === 'win32' ? 'win32' : process.platform
  const fontDirectory = targetPlatform === 'win32' ? resolve('resources/fonts') : undefined
  const domain = process.env.LINKSENSE_AGENT_PACKAGE_CDN_DOMAIN?.trim()
  const agentCdn = JSON.stringify(domain ? agentCdnDomain.parse(domain) : '')

  return {
    main: { define: { __AGENT_CDN__: agentCdn }, build: { externalizeDeps: { exclude: ['@linksense/shared'] }, minify: 'esbuild', rollupOptions: { input: {
      index: resolve('src/main/index.ts'),
    } } } },
    preload: { build: { externalizeDeps: { exclude: ['@linksense/shared'] }, minify: 'esbuild', rollupOptions: { input: {
      index: resolve('src/preload/index.ts'),
      'inline-editor': resolve('src/preload/inline-editor.ts'),
      'in-app-browser': resolve('src/preload/in-app-browser.ts'),
    } } } },
    renderer: {
      plugins: [react(), tailwindcss()],
      resolve: { alias: { '@': resolve('src/renderer/src') } },
      build: { minify: 'esbuild' },
      // Keep the original font and its notice together in out/renderer on Windows only.
      publicDir: fontDirectory,
      define: {
        __AGENT_CDN__: agentCdn,
        __OPPO_SANS_LICENSE__: JSON.stringify(fontDirectory
          ? readFileSync(resolve(fontDirectory, 'OPPO Sans 4.0 License Notice.txt'), 'utf8')
          : null),
      },
    },
  }
})
