# LinkSense Desktop

The LinkSense Electron/React desktop app, derived from OpenYak's Apache-2.0
application and core. It does not wrap LinkSense Web and is the only desktop
implementation; the earlier Go app in `apps/desktop` was removed on 2026-12-11.

The desktop owns local navigation and runs local agents through the shared Agent Adapter.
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

The opt-in chat renderer benchmark builds the long-transcript fixture in
`test/chat-benchmark.html` and prints initial, earlier-page and streaming
Profiler/long-task metrics as JSON. Compare runs on the same machine; it is not
a CI timing gate.

```bash
pnpm --filter @linksense/desktop-next benchmark:chat
```

The isolated native quit regression holds a local Browser Use turn while
checking cancellation and normal exit. Run it after building.

```bash
pnpm --filter @linksense/desktop-next exec node scripts/quit-browser-gui-smoke.mjs
```

GUI smoke scripts drive Electron with Playwright. Set `LINKSENSE_BACKGROUND_LAUNCH=1`
in the launch environment so the window is shown inactively (`showInactive`) and
never steals keyboard focus from the machine running the smoke. Menu, second-instance
and activate paths honour the same flag.

See `AGENTS.md` for workspace rules and `STYLEGUIDE.md` for UI and copy conventions.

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
the Harness worker, the DSH runtime, Computer Use, and the OPPO Sans font and notice.
Install [Git for Windows](https://git-scm.com/download/win) with Git Bash for
local agents, then restart LinkSense. Use a workspace with a local drive letter.
The installer registers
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

The desktop shares the server's [Agent Adapter](../../packages/ai-adapter).
Codex, Claude Code, Pi and AI SDK use the Vercel Harness V2 session API.
DeepSeek Harness (DSH) uses the LinkSense ACP adapter. Pi, AI SDK and DSH
are built in. The build verifies and bundles a pinned Node runtime for DSH's
native modules. Build a macOS or Windows client on a supported host.

For Codex and Claude Code, LinkSense checks for compatible local executables.
Select a missing agent in a draft or **Device & permissions** to review its
version, size and download source. LinkSense verifies the pinned SHA-256 of
the official archive before enabling a private installation. Cancelling keeps
your draft and previous installations intact.

Desktop download targets follow the [Agent Adapter runtime versions](../../packages/ai-adapter/src/versions.ts).
Update the platform archive pins in [runtime-catalog.ts](src/main/runtime-catalog.ts)
when a download target changes. The local CLI compatibility minimums are
independent of these targets and previously installed compatible CLIs can be reused.
The pinned Codex development dependency exercises the managed target version.

Set `LINKSENSE_AGENT_PACKAGE_CDN_DOMAIN` to a bare host name at build time to
try HTTPS `/linksense/agent-packages/desktop/<darwin-arm64|win32-x64>/<agent>/v<version>/<upstream-filename>`
first. Missing files or connection failures fall back to the official sources.
Size or digest mismatches stop installation. Desktop builds never upload CLI files.

Enable Codex, Claude Code, DeepSeek Harness, Pi or AI SDK and choose the default agent
in **Settings → Device & permissions**. Rescan detects executables and versions.
The desktop runs agents with private runtime directories. It leaves personal CLI
settings and credentials untouched. Project settings and explicitly linked tools
remain available. Personal Claude and Pi profiles are not imported automatically.

In **Settings → Models**, configure a provider once with a base URL, protocol,
API key (when required) and model selection. The local gateway accepts agent
requests and speaks OpenAI Responses, Chat Completions or Anthropic Messages
to the upstream. It keeps provider credentials in the desktop main process.
A signed-in instance with configured models appears as a read-only LinkSense
provider for all five agents. It uses the existing account-scoped grant relay.

Select a model in a draft. Changing agent keeps the selected provider and model.
With no available provider, add one or sign in to a configured instance.
The first message binds the conversation to its provider. Later model changes
stay within that provider. Start a new chat to change providers. If a bound
provider is unavailable, restore it or sign in to the matching account.
When switching to a text-only model, the gateway substitutes placeholders for
images from completed turns. The original attachments stay in the local history.
Remove any new images or choose a vision model before sending.

Earlier personal-account chats keep their local history. Select a model once
before continuing. The next prompt includes the prior conversation through
the normal transcript handoff. Old multi-endpoint entries use their primary
protocol and URL. To change either, edit the provider and re-enter its key.
The old additional URLs are used only to open an existing encrypted key.

- [Local Magpie](https://usemagpie.ai/docs/integrate) in **Settings → Models**
  checks the loopback gateway and lists enabled chat models. Pick models and a
  default, then save. Each new session using Magpie checks the live catalog against that
  selection. If the default disappears, edit Magpie and choose a new one.
  LinkSense uses the public caller ID `magpie-linksense` and stores no Magpie key.
- **DeepSeek API** in the same section uses an API key and the official
  [model listing](https://api-docs.deepseek.com/api/list-models/) with a Chat
  Completions upstream. The local provider gateway makes that provider available
  to every local agent.

After a build, run `node scripts/model-picker-gui-smoke.mjs` for the empty
state, catalog and effort controls, or `node scripts/deepseek-account-gui-smoke.mjs`
for the bundled DSH. Run `node scripts/shared-provider-gui-smoke.mjs` with
a local Claude Code binary to exercise all five agents. The default loopback
Chat Completions fixture checks tool calls, cancellation, legacy history
and restart. Set `LINKSENSE_FIXTURE_PROTOCOL` to `responses`,
`anthropic-messages` or `server` to check other upstreams or a simulated
signed-in server. Set `LINKSENSE_PACKAGED_EXECUTABLE` to test an installed build.

### Local skills and MCP

In **Settings → Device & permissions**, filter by source or search for a skill or
MCP server. Discovery is read-only. Managing compatible MCP servers works
without Codex installed. Listing skills and apps requires a compatible Codex
installation. The four V2 agents can use enabled links
and project skills from `.agents/skills`. DSH supports compatible MCP servers
through ACP. It skips servers with tool filters or unsupported launch options.
Side chats have a separate tool list.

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
  confirmed diffs and development servers beside the conversation or in a compact
  popover. Expand tool activity in the chat to inspect individual steps.
- Click a conversation title to rename it. Double-click or press F2 on the title
  in the sidebar to do the same.
- Use the plus beside a line in a recorded diff to leave a comment. Add several
  comments to the chat draft together with Cmd/Ctrl+Enter, then send from chat.
  When a patch is unavailable, review shows the recorded paths and any available line counts.
- The task review panel can browse a local task's attached folder one directory at a time.
  Hidden files, links and build directories are excluded. Each listing scans
  up to 1,024 entries and displays up to 200. Cloud tasks only show their own
  output files and changes. Previewing a file does not attach it to a prompt.
- Cmd/Ctrl+K finds tasks, projects and destinations even with the sidebar hidden.
  Choosing a project starts a new local chat there and makes it the default project.
  Cmd/Ctrl+Shift+I opens models, Cmd/Ctrl+Shift+E focuses effort when supported, and Cmd/Ctrl+/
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
- Assistant messages render the shared `json-render` rich-output contract with
  panels, grids, tabs, disclosures, checklists, comparisons, metrics, tables,
  charts, evidence, image galleries and resource lists. Markdown citations,
  HTML previews, generated cloud images and safe native cloud activities are
  preserved in reopened conversations and live streams.
- A single recent task list spans both locations. Choose the execution location
  before sending the first message. Switching locations moves draft text only.
  After relaunch, reselect attachments before sending. Cloud drafts are scoped
  to the signed-in account and instance. Local history stays on this computer.
- Model, effort and changes into or out of read-only mode take effect on the
  next local turn. In a writable turn, Ask for approval and Full access can
  change immediately. The composer shows the effective mode and the selected
  mode for the next turn. Codex, Claude Code, Pi, AI SDK and DeepSeek Harness
  offer all three modes. Built-in browser tools run without extra approval in
  Full access. Computer Use and linked MCP tools keep their own authorization
  checks. Approve commands only in trusted workspaces. Local tools run as the
  desktop user.
- The composer shows controls supported by the selected agent. Usage appears
  when the runtime reports it. The context indicator uses the model from the
  measured request. If the context window is unknown it shows only the token
  count. Estimates are labeled. Manual compaction is unavailable in Harness V2.
  Completed checkpoints are encrypted in the desktop data directory and
  removed with their task. Sessions without a compatible checkpoint use the
  stored conversation for the next turn.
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
- New cloud conversations use the instance default (Codex, Pi, AI SDK, DeepSeek
  Harness or Claude Agent). Claude requires the matching server, Runner package
  and a compatible model. A change during creation requires a draft review before upload.
  Existing conversations retain their assigned agent. Older records without
  an agent use Codex.
- Codex, Claude Agent, Pi and AI SDK support text guidance during eligible turns.
  Local read-only turns and DSH accept follow-ups in the queue.
  General settings let Enter guide the current turn or queue a follow-up.
  Ctrl+Enter guides an eligible turn and Escape stops the selected task.
  If the cloud connection drops during submission, the desktop checks for a
  receipt. A manual retry of the same message and attachments uses the same
  request ID within that account and conversation.
- Cloud Codex tasks can use enabled skills. Cloud conversations support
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
- Privacy-safe native notifications for a pending approval and a completed
  local task. They are silent, never contain task content, and clicking one
  brings the app forward and opens the matching local task.
- Signing out or changing accounts revokes access to the previous managed
  provider without restarting sessions that use custom providers.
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

Desktop login, the account model relay and Web handoff require a matching API,
Web app and Runner. Apply the server migrations, including
`20261201193000_add_desktop_local_model_usage` and `20261212100000_add_desktop_handoff`,
before starting the updated services. The public `/api/v1/system/desktop-instance`
endpoint must be reachable at the configured server address. If it is missing,
custom providers remain available locally. Device authorization uses HTTPS
for server connections and accepts local HTTP loopback for development.
Managed and fixed-instance packaging is still pending. The Go migration history
is recorded in [desktop parity](../../docs/development/linksense-desktop-parity-2026-12-11.md).

`scripts/cloud-acceptance.mjs` covers real PKCE authorization, completion,
relaunch recovery, interruption, attachment upload/restore/preview, artifact
preview, a submitted cloud form, and a plan review decision against an
initialized LinkSense instance.

For a local end-to-end test, use a disposable initialized loopback instance
with a working server model and an organization that enables personal rules
(rules or hybrid mode). Set `LINKSENSE_ACCEPTANCE_ORIGIN` and point
`LINKSENSE_ACCEPTANCE_CREDENTIAL_FILE` to a private test fixture containing
the email and password fields. Run `node scripts/web-handoff-smoke.mjs` from
this directory after building. It uses an isolated Electron profile, exercises
Web consent and two text follow-ups, then revokes the test device.

The desktop update check recognizes published stable `desktop-vX.Y.Z` tags
with a matching `LinkSense-X.Y.Z-arm64.dmg` or `.zip` for Apple Silicon,
or `LinkSense-X.Y.Z-x64.exe` for Windows x64 in GitHub Releases.

On macOS Apple Silicon, when the release includes the DMG, Settings → About &
updates offers a semi-automatic flow: download the DMG from the pinned GitHub
release URL, verify its exact size and SHA-256 digest (or run `hdiutil verify`
when GitHub does not expose a digest), then open the verified DMG for the user
to drag LinkSense into Applications. The update does not silently replace or
restart the running app. Zip-only releases and Windows continue to open the
GitHub release page for manual download.

Acceptance builds use ad hoc signing on macOS and an unsigned installer on
Windows. Developer ID signing, notarization and automatic installation of
updates remain out of scope. Cloud harness selection remains server-owned.

## Upstream

OpenYak: https://github.com/openyak/openyak

The upstream Apache-2.0 license and attribution are preserved in `LICENSE` and
`NOTICE`.
