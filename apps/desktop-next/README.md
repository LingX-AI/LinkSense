# LinkSense Desktop

The LinkSense Electron/React desktop app, derived from OpenYak's Apache-2.0
application and core. It does not wrap LinkSense Web and is the only desktop
implementation; the earlier Go app in `apps/desktop` was removed on 2026-12-11.

The desktop owns local navigation and launches compatible local agent CLIs.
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

The isolated native quit regression holds a local Browser Use turn while
checking cancellation and normal exit. Run it after building.

```bash
pnpm --filter @linksense/desktop-next exec node scripts/quit-browser-gui-smoke.mjs
```

### Windows x64

`pnpm desktop-next:package:win` builds the per-user NSIS installer. It can run
on x64 Windows or cross-build from macOS/Linux. From the repository root, after
installing dependencies:

```bash
pnpm desktop-next:package:win
```

Native Windows builds need Node 24, the workspace pnpm version, rustup with the
toolchain pinned in `rust-toolchain.toml`, Visual Studio C++ Build Tools and a
Windows SDK. Cross-builds also need `cargo install cargo-xwin` and
`rustup target add x86_64-pc-windows-msvc`.

The Windows target prepares its own OPPO Sans files, Computer Use runtime,
x64 Rust Core and Windows Electron. `electron-builder.win.yml` clears the host
`electronDist` so packaging never places the macOS Electron binary inside the
Windows app.

The per-user NSIS installer in `apps/desktop-next/dist` includes the Rust Core,
Computer Use, and the original OPPO Sans font and notice. It registers
the browser sign-in callback for the current user. Uninstalling leaves local
tasks, downloaded tools and settings intact.
Press Alt to access the Windows application menu.

**Settings → Device & permissions** reads Codex's Windows sandbox readiness.
When setup or an update is needed, review the system changes and start the
native setup explicitly. Windows may request administrator approval. New
tasks use the updated configuration. Setup never changes a running task's
permissions or silently falls back to full access.

Computer Use checks UI Automation and screen capture in the current Windows
session. Each action still requires task approval. Unlock the desktop and
use **Check again** if a capability is unavailable. The macOS permission
helper is only included in Mac builds.

The Windows desktop workflow installs the EXE on a clean runner, verifies
the callback registration and on-demand Codex installation, then uninstalls it.
To exercise either installed client from this directory, run
`node scripts/packaged-smoke.mjs "<path to LinkSense executable>"`. The test
needs network access for the pinned CLI. It uses a temporary profile, a project with a Unicode path and a loopback
Responses fixture to check real Codex turns across a restart.

### Desktop typography

macOS uses the system UI fonts, including PingFang SC for Simplified Chinese.
On Windows, the development and build scripts prepare the original
[OPPO Sans 4.0](https://www.coloros.com/article/A00000074/) variable font and
license in the ignored `resources/fonts/` directory. For an offline build, set
`LINKSENSE_OPPO_SANS_ARCHIVE` to the original ZIP. The preparation step checks
the archive and both files against pinned SHA-256 digests before bundling.
The app loads the font locally for Simplified Chinese and shows the notice in
Settings → About & updates. Leave the original font and notice together.

### macOS Computer Use permissions

macOS development and packaging require Swift 6.1 or later. On macOS,
`pnpm prepare:permission-guide` builds the small Swift helper with the pinned
[PermissionFlow v2.11.4](https://github.com/jaywcjlove/PermissionFlow/tree/v2.11.4)
revision. Both dev and build run this step. The binary, resource bundle and
MIT license ship together in `Contents/Resources/permission-guide`. The
packaged application targets macOS 13 or later.

Use **Settings → Device & permissions → Computer Use** to grant Accessibility
or Screen Recording separately. Local Codex and Claude tool approvals also
offer the missing permission in place. Automation is only needed on demand.
The main process selects the enclosing app bundle, so test the installed
LinkSense.app when verifying the macOS identity. A development launch uses
Electron.app.

Only `agent-desktop status` determines access. LinkSense checks when the
window regains focus, when the guide closes and every two seconds while
guiding, with a five-minute limit. The original operation still needs an
explicit decision. Rejecting it, leaving the view or locking the device
ends the guide. No operation is replayed.

After building, run `node scripts/permission-guide-gui-smoke.mjs` from this
directory on macOS to exercise the real UI, IPC and Core with isolated status
and panel fixtures. The smoke test does not change system permissions.
With Xcode, run `swift test --package-path native/permission-guide` for the
native tests. With only Command Line Tools, run

```sh
frameworks="$(xcode-select -p)/Library/Developer/Frameworks"
swift test --package-path native/permission-guide --disable-xctest --force-resolved-versions \
  -Xswiftc "-F$frameworks" -Xlinker -rpath -Xlinker "$frameworks" \
  -Xswiftc -Xfrontend -Xswiftc -disable-cross-import-overlays
```

### Local model sources

No agent CLI is inside the installer. The desktop checks local commands first.
Choose a missing or incompatible agent in a new draft or **Device & permissions**
to review the version, source and size. Approval downloads Codex or Pi from
GitHub Releases (Codex can also use the identical npm archive), or Claude Code
from Anthropic. LinkSense verifies pinned SHA-256 digests before activating a
private copy under the desktop data directory. Cancellation leaves the draft
and existing installations intact. Use DeepSeek Harness Desktop to install
its account command as described below. Cloud tasks need no local CLI.

Desktop download targets follow the [Agent Adapter runtime versions](../../packages/ai-adapter/src/versions.ts).
Update the platform archive pins in [runtime-catalog.ts](src/main/runtime-catalog.ts)
when a download target changes. The local CLI compatibility minimums are
independent of these targets and previously installed compatible CLIs can be reused.
The pinned Codex development dependency exercises the minimum supported app-server.

Set `LINKSENSE_AGENT_PACKAGE_CDN_DOMAIN` to a bare host name at build time to
try HTTPS `/linksense/agent-packages/desktop/<darwin-arm64|win32-x64>/<agent>/v<version>/<upstream-filename>`
first. Missing files or connection failures fall back to the official sources.
Size or digest mismatches stop installation. Desktop builds never upload CLI files.

Enable Codex, Claude Code, DeepSeek Harness or Pi in **Settings → Device & permissions**.
Choose the default agent and default shared model provider independently in
**Settings → Models**. Configure a provider once with its API key, model
catalog and supported API endpoints. The model picker in a new local draft
offers shared models alongside the agent's own model source and explains
protocol mismatches. A provider selection belongs to that conversation,
including after a restart. Change providers in an unsent draft; an existing
conversation can select another model advertised by its current provider.
**Rescan providers** reloads local configuration and refreshes prepared
drafts without sending messages.

- Codex uses the LinkSense server model when enabled and available, followed
  by the default shared provider with a Responses API endpoint. Selecting a
  shared model in the draft overrides that default. Without a configured
  source, the desktop reads
  the user CLI's model, reasoning effort, catalog path and compatible endpoint
  from `$CODEX_HOME/config.toml` (by default `~/.codex/config.toml`).
  The selected app server lists visible models. Its private home stays separate
  from CLI credentials, sessions, approvals, hooks and MCP configuration.
- Claude Code can use a shared provider with an Anthropic Messages endpoint,
  including its saved credential and model catalog. Its own model source
  continues to use the CLI's `CLAUDE_CONFIG_DIR` (by default `~/.claude`).
  The picker groups native aliases that resolve to the same model. An effort
  chosen in LinkSense applies to that task, including after reopening it.
- Pi is off by default. Choose a compatible local or downloaded CLI, then
  enable Pi. Shared providers can use Responses, Chat Completions or
  Anthropic Messages through Pi's provider registration. The bundled [pi-acp](https://github.com/svkozak/pi-acp)
  adapter connects to that CLI for model selection and session resume. Pi can
  run commands without asking for confirmation. Use it only in trusted projects.
- [Local Magpie](https://usemagpie.ai/docs/integrate) in **Settings → Models**
  checks the loopback gateway and lists enabled chat models. Pick models and a
  default, then save. Each new session using Magpie checks the live catalog against that
  selection. If the default disappears, edit Magpie and choose a new one.
  LinkSense uses the public caller ID `magpie-linksense` and stores no Magpie key.
- **DeepSeek API** in the same section uses an API key and the official
  [model listing](https://api-docs.deepseek.com/api/list-models/) and Chat Completions
  and Anthropic Messages endpoints. A Codex-compatible gateway needs a
  Responses endpoint as well.
- **DeepSeek account** uses the separate [DeepSeek Harness desktop command](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/desktop/README.md).
  Sign in there and install the command through **Manage dsh Command…**.
  Rescan and enable DeepSeek Harness in **Device & permissions**, then select
  DeepSeek Harness as the agent and its own model source. LinkSense starts
  `dsh --profile acp` and offers the models in the
  [account catalog](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/llm/llm-deepseek-account/README.md).
  Harness manages sign-in and quota. LinkSense never imports session cookies or
  falls back to the paid API for account sessions. For a shared provider,
  LinkSense creates a private task-specific Harness home and uses a native
  ACP provider patch with the configured endpoint. Responses, Chat
  Completions and Anthropic Messages with API-key authentication are supported.
  Existing tasks require ACP session resume.
  After a build, run `node scripts/deepseek-account-gui-smoke.mjs` on macOS
  or Linux to exercise the picker and session lifecycle using an isolated fixture.

After building, run `node scripts/shared-provider-gui-smoke.mjs` using local
Claude Code and Pi CLIs to exercise shared provider selection, streaming and
tool calls against an isolated gateway fixture. Set `LINKSENSE_DSH_BIN` to a
compatible DSH CLI to exercise that runtime as well.

### Global skills and MCP

In **Settings → Device & permissions**, filter by source or search for a skill or
MCP server. Discovery is read-only. Import applies to new local Codex sessions,
including empty drafts. Existing sessions retain their current connections.

- Skills are discovered in user skill folders, including `~/.agents/skills`,
  `~/.codex/skills` and `~/.claude/skills`. LinkSense groups aliases by real
  directory and creates a symbolic link (a junction on Windows) in its private
  Codex home. Changes to the original skill are shared.
- MCP sources include `~/.mcp.json`, Codex `config.toml`, Claude Code
  `~/.claude.json`, Cursor `mcp.json` and Gemini CLI `settings.json`. Only
  approved user-level stdio and Streamable HTTP entries are loaded. LinkSense
  stores a reference and fingerprint per server. Changes to that entry pause
  loading until you unlink and import it again. OAuth sessions stay with the
  original client.

Use the switch to pause an import or unlink to remove it from LinkSense. Both
leave the source intact. Run `node scripts/local-capabilities-gui-smoke.mjs`
after building to exercise this flow with an isolated home and local MCP fixture.

## Implemented slice

- New tasks use one composer for documents, knowledge, deliverables and code.
  The project selector sets the local folder. Coding prompts fill the draft for
  review before sending. The task review button and Cmd/Ctrl+Shift+D open outputs,
  confirmed diffs and tool activity beside the conversation or in a compact popover.
- Click a conversation title to rename it. Double-click or press F2 on the title
  in the sidebar to do the same.
- Use the plus beside a line in a recorded diff to leave a comment. Add several
  comments to the chat draft together with Cmd/Ctrl+Enter, then send from chat.
  When a patch is unavailable, review shows the recorded paths and any available line counts.
- The task review panel can browse a local task's attached folder one directory at a time.
  Hidden files, links and build directories are excluded. Each listing scans
  up to 1,024 entries and displays up to 200. Cloud tasks only show their own
  output files and activity. Previewing a file does not attach it to a prompt.
- Cmd/Ctrl+K finds tasks, projects and destinations even with the sidebar hidden.
  Selecting a project in a new local draft sets its folder. Cmd/Ctrl+Shift+I
  opens models, Cmd/Ctrl+Shift+E focuses effort when supported, and Cmd/Ctrl+/
  shows the shortcuts.
- Isolated `CODEX_HOME` and runtime home under the desktop userData directory.
- LinkSense instance validation, minimum desktop version check, PKCE login, and
  encrypted refresh-session storage in the Electron main process. Custom model
  API keys and handoff grants also use the installation's AES-GCM key under the
  app data directory.
- Cloud conversation list/create/open/send/interrupt, authenticated SSE with
  reconnect and cancellation, and incremental transcript updates.
- Cloud `request_user_form` questions and approvals, plus plan review
  implement/revise/skip/exit, rendered as native desktop attention cards.
- Staged cloud attachments, streamed upload, persisted attachment restore,
  authenticated preview/download, and artifact preview in the task workbench.
- A single recent task list spans both locations. Choose the execution location
  before sending the first message. Switching locations moves draft text only.
  After relaunch, reselect attachments before sending. Cloud drafts are scoped
  to the signed-in account and instance. Local history stays on this computer.
- During a local run, you can change the model, effort and the permission modes
  exposed by that Agent. Claude applies model changes from the next model call
  and may apply effort from the next turn. Codex switches supported models and
  effort at its next inference step, or uses the selection on the next turn
  when the current model lacks compatible metadata. Codex permissions apply
  from the next turn.
- The composer shows the project, execution location, Agent, and available
  model and permission controls. The Context ring opens a compact breakdown
  with native categories, free space and deferred tools when the runtime
  provides them. Local Claude Code also exposes expandable skills, memory and
  MCP details, the session auto-compact window and the last compaction time.
  Each reply shows the output count reported for that turn.
- Type `@` in the main or side composer to browse the root, or `@name` to search
  across folders. Click a folder’s chevron, press →, or type `@folder/` to see
  its direct children. Click the path above the list or press ← after the
  slash to go up one level. Clicking a name or pressing Enter or Tab inserts
  a reference. Backspace at its edge removes it in one step. All local agents
  browse the task directory. Cloud suggestions use only known attachment,
  output and changed-file paths in that conversation.
  Local side chats receive only explicitly picked UTF-8 text (up to 12 KiB
  per file) or one directory level (up to 200 entries). Each question can
  include up to 20 selections and 48 KiB of reference data in total.
  Typing a path by hand does not attach file contents.
- Activity Panel opens from the title bar with collapsible environment,
  outputs, file changes, and activity. Local file changes open a workbench
  tab alongside previews.
- Select conversation text to quote it or ask a side question. Quotes and
  their notes can be edited in the draft. Native local Codex and Claude side
  chats use a separate, temporary runtime. A local side chat can send an
  explicit message to the main chat through `send_to_main_chat`; replies can
  also be brought into the main composer without closing the side chat. Local
  and cloud side chats receive a fresh snapshot of the main conversation for
  each question, and messages forwarded to the main chat are marked as coming
  from side chat. Cloud Codex side chats use the LinkSense server's related
  conversations.
- New cloud conversations use the instance default (Codex, Pi, DeepSeek
  Harness or Claude Agent). Claude requires the matching server, Runner package
  and a compatible model. A change during creation requires a draft review before upload.
  Existing conversations retain their assigned agent. Older records without
  an agent use Codex.
- Running Codex tasks and ordinary cloud Pi turns accept text guidance.
  General settings let Enter guide the current turn or queue a follow-up.
  Ctrl+Enter guides an eligible turn and Escape stops the selected task.
- Cloud Codex tasks can use enabled skills. All four cloud agents support
  knowledge bases. Standard apps open cloud conversations. Interactive apps
  open in the current workspace.
- The preview panel renders CSV, TSV and XLSX in a worker on demand. Reviews
  can include a selection or a cell address. For local files, requesting a
  revision keeps the latest supported preview per file and task, up to eight
  reviewed files on this computer. Deleting a task removes its previews.
  Spreadsheets show stored values. No formulas are executed.
- Personal settings open directly beside the desktop sidebar. Server connection,
  models, device permissions and updates remain local controls. The optional
  provider check sends one short Responses request only when requested.
  Cmd/Ctrl+K focuses settings search even from an embedded form. Before a
  settings switch or return to the workspace, a modified form can ask to keep
  or discard the draft. Only the decision crosses the view boundary.
- Apps & Tools, Websites, Automations and Knowledge open advanced editors in
  the same workspace. Back returns to the filtered list. These editors and
  account forms use a sandboxed view with a temporary sign-in scoped to the
  selected account and instance. Leaving the view closes its session.
- Web links in chat open in a docked right-side workbench panel beside the
  conversation, sharing the column with Side chat and file previews. The
  title-bar browser toggle opens or hides it, and View → In-app Browser or
  Cmd/Ctrl+L enters an address or returns to open tabs. Outside chat the same
  browser opens over the current view. The browser uses the Chromium engine
  bundled with Electron and an isolated browser profile for the current app
  run. The toolbar can also open the page in the system browser. Account
  sign-in keeps using the system browser.
- In the in-app browser, enter annotation mode to select page elements or draw
  with the pen, shapes and text tools. Each annotation gets a numbered pin,
  an optional note and a cropped screenshot. Annotation drafts appear as
  removable cards above the active local or cloud composer; sending includes
  the notes, element metadata and screenshots with the message.
- Local Codex, Claude and Pi sessions use the Browser Use tool set against the
  docked built-in browser, including `open_in_app_browser`, navigation,
  snapshots, find, clicks, typing, form filling and tabs. The desktop client
  does not open a separate host Chrome or Edge automation window for Browser
  Use; browser actions stay in the app's isolated built-in browser. File
  previews stay in the chat sidebar.
- Computer Use through the checksum-pinned `agent-desktop 1.4.0` runtime,
  exposed to local Codex and Claude sessions as `linksense_computer`.
  See [macOS Computer Use permissions](#macos-computer-use-permissions).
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
  screen or suspending the machine cancels pending browser actions, revokes
  computer approvals and closes the task's computer tool process.
  Quitting while local tasks are running requires confirmation.
- Packaged macOS ARM64 and Windows x64 applications with the LinkSense core
  and Computer Use runtime bundled. Browser Use runs in Electron's Chromium.

Local tasks use this computer's Codex home and Core database. To continue them
from Web, connect to a LinkSense server, then open **Settings → Device &
permissions → Allow Web handoff**. New local tasks share recent message text and
progress with the authorized account on that instance. Files and approvals stay
on the original computer. In **Web → Local tasks**, an online device accepts
text follow-ups and an offline device shows the last synced history. While the
original computer is running a turn, Web keeps the draft editable and waits
before enabling Send. Approval requests stay on the original computer.
Disabling handoff removes the device's synced copies.

Profiles upgrading from OS-backed credential storage keep their LinkSense
login, model settings and local tasks. Enter a previously saved provider API
key again if Settings marks it for re-entry. Enable Web handoff again if
prompted. Old Web copies stay with the previous offline device.

The server needs the desktop handoff migration. Device authorization uses HTTPS
for server connections and accepts local HTTP loopback for development.
Managed and fixed-instance packaging is still pending. The Go migration history
is recorded in [desktop parity](../../docs/development/linksense-desktop-parity-2026-12-11.md).

`scripts/cloud-acceptance.mjs` covers real PKCE authorization, completion,
relaunch recovery, interruption, attachment upload/restore/preview, artifact
preview, a submitted cloud form, and a plan review decision against an
initialized LinkSense instance.

For a local end-to-end test, use a disposable initialized loopback instance
with a working server model. Set `LINKSENSE_ACCEPTANCE_ORIGIN` and point
`LINKSENSE_ACCEPTANCE_CREDENTIAL_FILE` to a private test fixture containing
the email and password fields. Run `node scripts/web-handoff-smoke.mjs` from
this directory after building. It uses an isolated Electron profile, exercises
Web consent and two text follow-ups, then revokes the test device.

The desktop update check recognizes published stable `desktop-vX.Y.Z` tags
with a matching `LinkSense-X.Y.Z-arm64.dmg` or `.zip` for Apple Silicon,
or `LinkSense-X.Y.Z-x64.exe` for Windows x64 in GitHub Releases.
It opens the release page for manual download.

Acceptance builds use ad hoc signing on macOS and an unsigned installer on
Windows. Developer ID signing, notarization and automatic installation of
updates remain out of scope. Cloud harness selection remains server-owned.

## Upstream

OpenYak: https://github.com/openyak/openyak

The upstream Apache-2.0 license and attribution are preserved in `LICENSE` and
`NOTICE`.
