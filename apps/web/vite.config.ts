import path from "path"
import { globSync, readFileSync, readdirSync } from "node:fs"
import { createRequire } from "node:module"
import { fileViewerRenderers } from "@file-viewer/vite-plugin"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import type { Plugin } from "vite"
import { defineConfig } from "vitest/config"
import type CiTestSequencer from "./ci-test-sequencer.ts"
import { sharedDomTests } from "./src/test/shared-dom-files.ts"
import { applicationBuildId } from "../../scripts/application-build.mjs"
// Config is bundled before Vite applies development export conditions; Docker
// development has shared sources only, so do not depend on shared/dist here.
import { htmlPreviewShellDocument } from "../../packages/shared/src/html-preview-shell-document.ts"

const embedStylesheetFileName = "assets/embed-app.css"
const applicationTests = ["src/App.test.tsx", "src/test/application/*.test.tsx"]
const ciDomHookTimeout = process.env.CI ? 30_000 : 10_000
const ciApplicationTestTimeout = process.env.CI ? 30_000 : 10_000
const ciComponentTestTimeout = process.env.CI ? 30_000 : 5_000
// Load the sequencer through Node so development and build can load this config on its own.
const ciSequencer: typeof CiTestSequencer | undefined =
  process.env.VITEST === "true" &&
  process.env.LINKSENSE_BALANCED_WEB_SHARDS === "1"
    ? (await import(new URL("./ci-test-sequencer.ts", import.meta.url).href))
        .default
    : undefined
const nodeTests = globSync("src/**/*.test.ts", {
  cwd: import.meta.dirname,
}).filter((file) =>
  readFileSync(path.join(import.meta.dirname, file), "utf8").startsWith(
    "// @vitest-environment node"
  )
)

function emitEmbedStylesheet(): Plugin {
  return {
    name: "linksense-embed-stylesheet",
    apply: "build",
    enforce: "post",
    generateBundle(_options, bundle) {
      const stylesheets = Object.values(bundle).filter(
        (output) =>
          output.type === "asset" &&
          output.fileName.endsWith(".css") &&
          output.fileName !== embedStylesheetFileName
      )
      if (stylesheets.length !== 1) {
        this.error(
          `Expected one application stylesheet, received ${stylesheets.length}`
        )
      }
      const stylesheet = stylesheets[0]
      if (!stylesheet || stylesheet.type !== "asset") {
        this.error("Expected the application stylesheet to be an asset")
      }
      this.emitFile({
        type: "asset",
        fileName: embedStylesheetFileName,
        source: stylesheet.source,
      })
    },
  }
}

function emitBuildInfo(): Plugin {
  let buildId: string | null = null
  return {
    name: "linksense-build-info",
    apply: "build",
    config() {
      buildId = applicationBuildId()
      return {
        define: {
          "import.meta.env.VITE_LINKSENSE_BUILD_ID": JSON.stringify(buildId),
        },
      }
    },
    generateBundle() {
      if (!buildId) this.error("Application build identity was not initialized")
      this.emitFile({
        type: "asset",
        fileName: "build-info.json",
        source: JSON.stringify({ build_id: buildId }),
      })
    },
  }
}

function pdfDecoderAssets(): Plugin {
  const require = createRequire(import.meta.url)
  const manifest = require.resolve("pdfjs-dist/package.json")
  const version: string = require(manifest).version
  const sourceDirectory = path.join(path.dirname(manifest), "wasm")
  // The file-viewer plugin's vendor files use a different PDF.js runtime.
  // Keep these assets paired with the version used by the conversation worker.
  const assetDirectory = `assets/pdfjs-${version}/wasm/`
  const fileNames = readdirSync(sourceDirectory)

  return {
    name: "linksense-pdf-decoder-assets",
    configureServer(server) {
      const files = new Map(
        fileNames.map((name) => [
          `${server.config.base}${assetDirectory}${name}`,
          name,
        ])
      )
      server.middlewares.use((request, response, next) => {
        if (request.method !== "GET" && request.method !== "HEAD") return next()
        const name = files.get(request.url?.split("?")[0] ?? "")
        if (!name) return next()
        const contentType = name.endsWith(".wasm")
          ? "application/wasm"
          : name.endsWith(".js")
            ? "application/javascript"
            : "text/plain"
        response.setHeader("Content-Type", contentType)
        response.end(
          request.method === "HEAD"
            ? undefined
            : readFileSync(path.join(sourceDirectory, name))
        )
      })
    },
    generateBundle() {
      for (const fileName of fileNames) {
        this.emitFile({
          type: "asset",
          fileName: `${assetDirectory}${fileName}`,
          source: readFileSync(path.join(sourceDirectory, fileName)),
        })
      }
    },
  }
}

function desktopDocumentPolicy(): Plugin {
  return {
    name: "linksense-desktop-document-policy",
    transformIndexHtml() {
      if (process.env.LINKSENSE_DESKTOP_BUILD !== "1") return []
      const nginx = readFileSync(
        path.resolve(
          import.meta.dirname,
          "../../deploy/nginx/default.conf.template"
        ),
        "utf8"
      )
      const policy = nginx.match(
        /add_header Content-Security-Policy "([^"]+)"/u
      )?.[1]
      if (!policy)
        throw new Error("The shared Web content security policy is missing")
      return [
        {
          tag: "meta",
          attrs: {
            "http-equiv": "Content-Security-Policy",
            // frame-ancestors is response-only; the native window controls navigation.
          content: `${policy.replace(/;\s*frame-ancestors[^;]*/u, "")}; frame-src 'self' https: http:`,
          },
          injectTo: "head-prepend",
        },
      ]
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    desktopDocumentPolicy(),
    {
      name: "linksense-protected-release-proxy-logging",
      apply: "serve",
      configResolved({ logger }) {
        const logError = logger.error.bind(logger)
        logger.error = (message, options) =>
          logError(
            message.replace(
              /^.*?http proxy error: \/web\/_protected\/[^\r\n]*/u,
              "http proxy error: /web/_protected/[redacted]"
            ),
            options
          )
      },
    },
    {
      name: "linksense-html-preview-shell",
      configureServer(server) {
        server.middlewares.use((request, response, next) => {
          if (
            request.url?.split("?")[0] !== "/assistant-html-preview-shell.html"
          )
            return next()
          response.setHeader("Content-Type", "text/html; charset=utf-8")
          response.setHeader("Cache-Control", "no-store")
          response.end(htmlPreviewShellDocument)
        })
      },
      generateBundle() {
        this.emitFile({
          type: "asset",
          fileName: "assistant-html-preview-shell.html",
          source: htmlPreviewShellDocument,
        })
      },
    },
    emitBuildInfo(),
    pdfDecoderAssets(),
    fileViewerRenderers({
      autoPresets: ["lite", "office"],
      // Keep Flyfish code behind the lazy knowledge routes instead of
      // preloading it for the conversation / "Ask LinkSense" entrypoint.
      chunkStrategy: "none",
      copyAssets: process.env.VITEST !== "true",
      inject: false,
    }),
    react(),
    tailwindcss(),
    emitEmbedStylesheet(),
  ],
  server: {
    proxy: {
      "/html-preview": {
        target:
          process.env.LINKSENSE_DEV_API_PROXY_TARGET ?? "http://localhost:4000",
      },
      "/web": {
        target:
          process.env.LINKSENSE_DEV_API_PROXY_TARGET ?? "http://localhost:4000",
      },
      "/app": {
        target:
          process.env.LINKSENSE_DEV_API_PROXY_TARGET ?? "http://localhost:4000",
      },
      "/help": {
        target:
          process.env.LINKSENSE_DEV_DOCS_PROXY_TARGET ??
          "http://localhost:3001",
      },
      // Azure redirects to the API callback; keep the same public origin in development.
      "/api": {
        ws: true,
        target:
          process.env.LINKSENSE_DEV_API_PROXY_TARGET ?? "http://localhost:4000",
      },
    },
  },
  resolve: {
    alias: [
      { find: "@", replacement: path.resolve(import.meta.dirname, "./src") },
      // PDF.js 6's modern build needs newer browser APIs than the web app.
      // Use the upstream compatibility build together with its matching worker.
      { find: /^pdfjs-dist$/u, replacement: "pdfjs-dist/legacy/build/pdf.mjs" },
      {
        find: /^pdfjs-dist\/web\/pdf_viewer\.mjs$/u,
        replacement: "pdfjs-dist/legacy/web/pdf_viewer.mjs",
      },
    ],
  },
  optimizeDeps: {
    // This package is patched locally; pre-bundling can keep an older, unpatched loader alive.
    exclude: ["pptx-react-viewer"],
    // These preview dependencies are first reached through lazy modules or a
    // Web Worker. Pre-bundle them during startup so Vite does not discover a
    // new dependency on the first preview and force a full-page reload.
    include: ["pptx-react-viewer > jszip", "@zip.js/zip.js"],
  },
  build: {
    cssCodeSplit: false,
    rollupOptions: {
      input: {
        main: path.resolve(import.meta.dirname, "index.html"),
        embed: path.resolve(import.meta.dirname, "src/embed-main.tsx"),
        publicKnowledge: path.resolve(
          import.meta.dirname,
          "src/public-knowledge-main.tsx"
        ),
      },
      output: {
        entryFileNames: (chunk) =>
          chunk.name === "embed"
            ? "assets/embed-app.js"
            : chunk.name === "publicKnowledge"
              ? "assets/public-knowledge-app.js"
              : "assets/[name]-[hash].js",
        chunkFileNames: "assets/[name]-[hash].js",
        assetFileNames: (asset) =>
          asset.names.some((name) => name.endsWith(".css"))
            ? "assets/app-[hash][extname]"
            : "assets/[name]-[hash][extname]",
      },
    },
  },
  test: {
    environment: "jsdom",
    sequence: { sequencer: ciSequencer },
    // Keep the vitest 4 default; vitest 5 clears mocks inside concurrent suites.
    clearMocks: false,
    pool: "threads",
    environmentOptions: { jsdom: { url: "http://localhost/" } },
    css: true,
    testTimeout: process.env.CI ? 20_000 : 5_000,
    projects: [
      {
        extends: true,
        test: {
          name: "application",
          include: applicationTests,
          // Real routes retain module state; do not share it across test files.
          isolate: true,
          // These flows navigate through multiple real pages while E2E shares
          // the machine. Keep their deadline separate from small unit tests.
          testTimeout: ciApplicationTestTimeout,
          hookTimeout: ciDomHookTimeout,
          setupFiles: [
            "./src/test/setup.ts",
            "./src/test/application/mocks.tsx",
          ],
          sequence: { setupFiles: "list" },
        },
      },
      {
        extends: true,
        test: {
          name: "components",
          include: ["src/**/*.test.{ts,tsx}"],
          exclude: [...applicationTests, ...nodeTests, ...sharedDomTests],
          testTimeout: ciComponentTestTimeout,
          hookTimeout: ciDomHookTimeout,
          setupFiles: "./src/test/setup.ts",
        },
      },
      {
        extends: true,
        test: {
          name: "shared-components",
          include: sharedDomTests,
          // DOM libraries and fake timers require a fresh module graph per file.
          isolate: true,
          testTimeout: ciComponentTestTimeout,
          hookTimeout: ciDomHookTimeout,
          setupFiles: ["./src/test/setup.ts", "./src/test/shared-dom-setup.ts"],
          sequence: { setupFiles: "list" },
        },
      },
      {
        extends: true,
        test: {
          name: "node",
          include: nodeTests,
          environment: "node",
          isolate: true,
        },
      },
    ],
  },
})
