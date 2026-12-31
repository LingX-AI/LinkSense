# Desktop Next Agent Rules

These rules are specific to `apps/desktop-next` and narrow the repository-level `AGENTS.md` for this workspace.

## Layout

- `src/main` — Electron main process: window/menu lifecycle, core process client, filesystem/shell access, cloud and local capabilities.
- `src/preload` — the only bridge exposed to the renderer as `window.linksense`.
- `src/shared` — protocol types, schemas and pure helpers shared by main, preload and renderer.
- `src/renderer/src` — React UI. Pure logic lives in plain `.ts` modules beside the components so `node:test` can import it without a DOM.
- `core` — the Rust task/message store and RPC server. `test` — `node:test` suites for pure modules. `scripts` — Playwright Electron smokes and release tooling.

## Verification Before Commit

Run from `apps/desktop-next` (prepend `$HOME/Library/pnpm` to `PATH` on macOS if needed):

```bash
pnpm typecheck
pnpm test
pnpm exec electron-vite build   # when touching renderer/main bundles
```

GUI smokes launch the packaged/dev Electron app through Playwright. Set `LINKSENSE_BACKGROUND_LAUNCH=1` so the app window shows without stealing keyboard focus from the machine running the smoke. Do not claim a check passed unless it was actually run in this worktree.

## Renderer Boundaries

- The renderer never reads files, spawns processes or talks to the Rust core directly. It goes through `window.linksense` (typed requests/events); main owns filesystem, shell and core lifecycle.
- Heavy screens (`Settings`, workbench, secondary pages) load through `lazyNamed` + `Suspense`, never static imports in `App.tsx`.
- Every top-level surface and every workbench tab has an `ErrorBoundary`; a broken preview must not take down the shell or sibling tabs. Fallbacks state what survived and offer one concrete recovery action.
- Unknown local send outcomes must be reconciled against `chat.history` (`localSendOutcome.ts`) before restoring a draft or showing an error. Never let a dropped IPC reply invite a duplicate send.

## Persistence

- New persisted UI state goes through a versioned module in the `workbenchPersistence.ts` style: validate every parsed field, drop bad records silently, cap sizes, and bump/ migrate on shape changes.
- Reads and writes funnel through the hydration gate (`hydrationGate.ts`). Pre-hydration writes are queued, never written over stored data; never persist defaults before hydration finishes.
- Persist descriptors (ids, paths, sizes), not preview payloads; re-probe files/artifacts asynchronously after boot and drop entries that no longer resolve.
- Keep new `localStorage` keys namespaced under `linksense.`. Do not add ad-hoc `localStorage.getItem/setItem` calls in components.

## UI & Copy

- Follow `STYLEGUIDE.md`. Reuse CSS tokens and existing classes before adding new colors or spacing values.
- Every user-facing string lives in all six locale files under `src/renderer/src/i18n` (`en-US`, `zh-CN`, `es-ES`, `fr-FR`, `ja-JP`, `pt-BR`). Add the key to all six in the same change.
- Keep hidden workbench panes mounted with `hidden` (except the single global browser guest view) so scroll position, drafts and streams survive tab switches.

## Never Rules

- Never overwrite unhydrated persisted state with component defaults.
- Never store rendered HTML, file bodies or blobs in localStorage-backed workbench state.
- Never import Electron or Node built-ins from `src/renderer`.
- Never add a dependency for logic a small tested module can own; if one is proposed, justify size, license and maintenance cost first.
- Never edit unrelated files, reformat broadly, or revert concurrent work in the worktree.