# LinkSense Desktop

The LinkSense Electron/React desktop app, derived from OpenYak's Apache-2.0
application and core. It does not wrap LinkSense Web and is the only desktop
implementation; the earlier Go app in `apps/desktop` was removed on 2026-12-11.

The desktop owns local navigation and the native Codex App Server runtime.
LinkSense API/Runner remains the authority for identity, cloud conversations,
cloud harness selection, model credentials, and audit.

## Local development

```bash
pnpm install
pnpm desktop-next:dev
```

Checks:

```bash
pnpm desktop-next:check
pnpm desktop-next:test
pnpm desktop-next:build
```

## Implemented slice

- Isolated `CODEX_HOME` and runtime home under the desktop userData directory.
- LinkSense instance validation, minimum desktop version check, PKCE login, and
  encrypted refresh-session storage in the Electron main process.
- Cloud conversation list/create/open/send/interrupt, authenticated SSE with
  reconnect and cancellation, and incremental transcript updates.
- Cloud `request_user_form` questions and approvals, plus plan review
  implement/revise/skip/exit, rendered as native desktop attention cards.
- Staged cloud attachments, streamed upload, persisted attachment restore,
  authenticated preview/download, and artifact preview in the task workbench.
- Native local/cloud workspace switching. Cloud conversations never enter the
  local SQLite transcript.
- A shared task browser with real navigation, snapshots, clicks, typing,
  user takeover, multiple tabs, and packaged Playwright MCP access.
- Computer Use through the checksum-pinned `agent-desktop 1.4.0` runtime,
  injected into local Codex sessions as the `linksense_computer` MCP server.
  Accessibility, Screen Recording, and Automation state are visible in
  Settings; write actions use the native approval card and a stable
  `org.linksense.desktop` permission identity.
- Bootstrap capability gating for unavailable cloud tasks and required
  administrator harness selection.
- A loopback OpenAI Responses relay in the main process, so a signed-in local
  Codex session can use the model configured on the LinkSense server without
  exposing the account access token or server provider credentials to the
  renderer.
- Privacy-safe native notifications for a pending approval and a completed
  local task. They are silent, never contain task content, and clicking one
  brings the app forward and opens the matching local task.
- When a server model relay is in use, signing in, signing out, or switching
  instances restarts the local core so a previous account's turn cannot keep
  using the new account's server model. Pure-local tasks are not restarted.
- **Help → Export Diagnostics…** writes a fixed, content-free JSON report
  (versions, platform, relay/model shape, Computer Use permissions, notification
  support, update source) with no URLs, IDs, paths, prompts, commands, output or
  credentials.
- An active local task holds one Electron app-suspension blocker. Locking the
  screen or suspending the machine stops browser frame capture; explicit
  Computer Use revocation on those events is still pending.
- Packaged macOS ARM64 application with the LinkSense core, Codex runtime,
  Browser Use dependencies, and Computer Use runtime bundled.

Local tasks are device-scoped by decision: the Codex home and core database
belong to this computer and do not switch with the signed-in account. Remote
control (starting, continuing, or stopping a local task from a phone or browser)
is not part of v1 and was not ported. Managed and fixed-instance packaging is
still pending. The capability decisions are recorded in
[`docs/development/linksense-desktop-parity-2026-12-11.md`](../../docs/development/linksense-desktop-parity-2026-12-11.md).

`scripts/cloud-acceptance.mjs` covers real PKCE authorization, completion,
relaunch recovery, interruption, attachment upload/restore/preview, artifact
preview, a submitted cloud form, and a plan review decision against an
initialized LinkSense instance.

The current package is an ad-hoc signed local build. It is not Developer ID
signed or notarized, has no auto-update channel, and has not been validated on
Windows or Intel Macs. Cloud harness selection remains server-owned.

## Upstream

OpenYak: https://github.com/openyak/openyak

The upstream Apache-2.0 license and attribution are preserved in `LICENSE` and
`NOTICE`.
