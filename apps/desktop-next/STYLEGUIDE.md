# LinkSense Desktop Style Guide

The desktop client should feel like a calm, native work surface: the conversation is the center, evidence (files, diffs, artifacts, browser) opens beside it, and chrome stays out of the way. These conventions describe how existing styles in `src/renderer/src/styles.css` are used.

## Visual System

- **Tokens first.** Colors come from the CSS variables defined in `styles.css` (`--bg`, `--bg-sidebar`, `--bg-elevated`, `--bg-hover`, `--bg-selected`, `--border`, `--text`, `--text-secondary`, `--text-tertiary`, `--accent`, `--danger`, `--success`, `--warn`). They alias the shared LinkSense palette (`linksense-tokens.css`) and desktop density variables. Do not introduce raw hex values when a token expresses the role.
- **Themes.** Support light and dark through `:root[data-theme='light'|'dark']`; never assume one background color. New surfaces must be checked in both themes.
- **Density.** Respect the compact desktop scale from `shared/desktop-density.css`; spacing steps come from existing patterns rather than one-off pixel values.
- **Type.** System UI stack with Inter for Latin; sizes stay in the established 12 / 13 / 14 px range for chrome and body. Truncate single-line labels; do not add hover tooltips.

## Tailwind

- Tailwind CSS v4 is configured for the desktop renderer through `@tailwindcss/vite` and `src/renderer/src/tailwind.css`; preflight is disabled so it does not reset the existing stylesheet.
- Use utility classes in JSX for new or changed styles. Prefer the semantic theme utilities (`bg-canvas`, `bg-elevated`, `bg-hover`, `text-ink`, `text-muted`, `text-subtle`, `border-edge`, `text-brand`, `text-danger`) over arbitrary values, and remove the matching legacy rule from the CSS file when migrating an element.
- Keep `styles.css` and component stylesheets for existing rules and complex state selectors. Layout utilities load after the legacy CSS without a cascade layer so they can override legacy element defaults; do not add `@layer` wrappers to the legacy stylesheet.
- Markdown prose uses `@tailwindcss/typography`; container classes come from `markdownProse.ts` (`MARKDOWN_PROSE`, `MESSAGE_PROSE`, `NARRATIVE_PROSE`). Keep custom Markdown blocks (code, Mermaid, HTML preview, tables, rich output) marked `not-prose`; adjust prose typography with `prose-*` utilities rather than adding `.md` element rules.

## Layout

- Three regions: sidebar (tasks/projects), conversation stage, and workbench panel on the right. Settings and secondary pages replace the stage inside the same shell frame.
- The workbench is non-destructive: switching tabs or hiding the panel never discards drafts, scroll position or running streams. Keep the panel mounted with `[hidden]`.
- The workbench header carries tabs, document metadata and actions; Escape hides the panel when nothing else handles it.
- All interactive surfaces need a visible keyboard focus state. Use real `<button>`/`role="tabpanel"` semantics and `aria-label`s instead of clickable `<div>`s.

## States

- **Empty:** one sentence explaining what will appear here and, when useful, the action that creates it (`preview-empty`).
- **Loading:** inline, non-blocking. Routed screens use a centered quiet label (`page-loading`); the workbench stays hidden while its lazy chunk loads so the conversation does not jump.
- **Error:** name what survived and offer one concrete recovery action. Window-level crash: *“LinkSense hit an error — your conversations and files are still here. Reload the window to continue.”* Panel/tab crash: *“This panel couldn’t be shown — the rest of the app is still running. Close this panel to keep going.”* Never show dead-end alerts or raw stack traces.
- **Uncertain delivery:** if a send reply is lost, check the transcript before asking the user to retry; when the outcome cannot be verified, say the delivery status is unknown rather than claiming it failed.

## Copy & Localization

- The desktop client ships two locales: `en-US` and `zh-CN` (`src/renderer/src/i18n`). Keys are grouped by surface (`workbench.*`, `renderError.*`, `start.*`).
- English copy is concise and specific: action labels name the outcome (*Close this panel*, *Reload window*), not *OK* or *Submit*.
- Avoid exclamation marks, anthropomorphizing, and claims the UI cannot verify. Error copy explains state and next step in one short sentence each.
- Use interpolation (`{{count}}`) instead of concatenated fragments so translators keep word order.

## Motion

- Transitions are short (roughly 120–200 ms, ease-out) and never delay input. Animate opacity/transform rather than layout properties.
- Honor `prefers-reduced-motion: reduce`; decorative motion is removed there, state changes remain instant and clear.
- Streaming and background work should look steady: no layout-shifting banners or bouncing toasts. Reuse the existing subtle working indicators.
- Use Motion (`motion/react`) through the shared presets in `src/renderer/src/lib/motion.ts` (`motionEase`, `motionTransition`, `messageEnterVariants`, `floatingControlVariants`, `cardEnterVariants`). `main.tsx` wraps the renderer in `<MotionConfig reducedMotion="user">`; do not add a second provider or bypass it with unguarded infinite animations.
- Keep the footprint small and purposeful:
  - **Allowed:** message entry, floating controls, decision cards, attachment chips/notices, send/stop icon swaps, drag overlays, slash-command preview crossfade, workbench active-tab indicator (`layoutId`) and tab content fade, workbench toolbar, side-chat turns, welcome greeting/actions, settings header/panels, context ring progress and disclosure groups, file-tree children, and the `scroll-fade-*` / `shimmer` utilities.
  - **Avoid:** animating every list row or nav item, animating height/layout on large surfaces, animating streaming tokens, loops outside short indeterminate indicators, and motion that blocks or delays focus, clicks, or typing.
- Use the official shadcn utilities already wired in `tailwind.css`: `scroll-fade-x/y` on scrollable panes (code blocks, diffs, long command/diff previews, model lists, side-chat transcript, tree/review lists) and `shimmer` only on short pending labels/running trace titles (never on a whole button surface).
- CSS keyframes are reserved for small ambient indicators (for example `.nav-working-spinner` and `.cloud-spinner`); their `prefers-reduced-motion` handling must live next to the rule.

## Components

- Shared primitives live in `src/renderer/src/components/ui` and follow shadcn/ui `base-rhea` (Base UI + Tailwind), imported through the `@/` alias with `cn` from `@/lib/utils`.
- Use `@/components/ui/*` for buttons, icon buttons, popovers, dropdown menus, tooltips, dialogs, inputs, textareas, selects, checkboxes, radios, switches, tabs, badges, progress bars and separators. Do not add new `.btn`/`.icon-btn` rules or native `<dialog>` elements; use `bare` `Input` styling only for custom chrome such as inline rename fields and search-within-a-label controls.
- Render actions with `Button` / `IconButton` from `@/components/ui/button` instead of native `<button>` (the only exceptions are Base UI `render={<button type="button" />}` placeholders). Use the variant presets for standard actions; pass `bare` to keep caller-supplied utilities for one-off chrome where no preset applies.
- Popover surfaces share `POPOVER_SURFACE_CLASS` from `@/components/ui/popover` for sizing, scrolling, radius, border, padding, shadow and typography. Open state is driven by `data-popup-open` (with container-query variants such as `[@container_composer-area_(max-width:700px)]:`), not legacy `.pill`/`.pill-open`/`.popover` state classes. Keep semantic marker classes (e.g. `pill-label`, `popover-item-icon`, `session-review`) only as test hooks.
- Show transient status with `Toast` / `ToastText` from `@/components/ui/toast` (`tone="error"` for fatal states) instead of hand-rolled toast markup.
- `tailwind.css` maps shadcn semantic colors (`background`, `foreground`, `popover`, `primary`, `border`, `ring`, etc.) to desktop tokens. `muted` and `accent` keep their existing desktop meanings, so use `bg-hover` or `bg-selected` for hover surfaces instead of `bg-muted` or `bg-accent`.
- Tailwind preflight stays disabled. Components must carry their own resets (`border`, `bg-*`, `p-0`, etc.) rather than relying on Tailwind base styles.

## Engineering Conventions

- Pure decision logic (persistence validation, delivery reconciliation, retry policy, window show mode) is extracted into small modules tested with `node:test`.
- New user preferences use namespaced `linksense.*` keys, validated reads and hydration-gated writes; schema changes bump a version and discard unreadable data without blocking boot.
- Heavy screens are code-split with `lazyNamed` (retrying dynamic import) behind `Suspense`; errors are contained per surface/tab with `ErrorBoundary`.