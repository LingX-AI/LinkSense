# LinkSense Desktop

LinkSense Desktop embeds the shared React workbench in a Go and MyGo host. It
can run tasks on macOS and Windows with the installed Codex CLI, or on the
selected LinkSense server through its existing Runner. LinkSense manages model
policy, provider credentials, authentication, and usage accounting.

## Product boundary

- The workbench uses the Codex CLI installed by the user. The application
  package excludes Codex. The compatibility list includes `0.174.0` and
  `0.175.0`. Each new entry requires real protocol probes.
- Codex App Server runs as a private stdio child process with an isolated
  `CODEX_HOME` for the selected instance ID, origin, and account.
- Model requests pass through the LinkSense local-model gateway. Provider
  credentials remain on the server.
- Choose **This computer** or **Cloud** when starting a task. Cloud tasks use the
  same conversation ID in Desktop and Web on the same instance and account.
  Local task history stays in the device's Codex home.
- Computer Use is available on macOS through the checksum-pinned
  `agent-desktop` runtime. Windows reports this capability as unavailable while
  retaining local files, terminal tasks, history, approvals, and model access.
- The application supports one active server and one signed-in account.

The minimum supported Codex version is `0.174.0`. Readiness also requires the
real App Server initialize, history, turn, approval, and interrupt probes. The
Computer Use MCP contract remains pinned to `2025-11-25` until Codex changes its
supported protocol.

## Server discovery

Startup resolves the server in this order.

1. A fixed origin compiled into an internal or enterprise package
2. The managed configuration interface
3. The saved public `ServerProfile`
4. The native first-connection window

The first managed configuration implementation is an empty interface boundary.
A future plist, Registry, or managed-file reader can implement that interface
without changing the startup order.

A generic package is built without `--server-url` and without
`LINKSENSE_DESKTOP_SERVER_URL`. The first connection window accepts a normalized
HTTP or HTTPS origin. Credentials, paths, query parameters, fragments, control
characters, and opaque URLs are rejected. HTTP remains available for explicit
trusted intranet deployments and requires a second confirmation.

The client validates the origin with the public instance descriptor through the
same-origin API gateway.

```http
GET /api/v1/system/desktop-instance
Accept: application/json
```

```json
{
  "instance_id": "64 lowercase hexadecimal characters",
  "display_name": "Example LinkSense",
  "desktop_login_path": "/desktop/authorize",
  "minimum_desktop_version": "0.1.0"
}
```

Descriptor requests have a 10 second timeout, a 64 KiB body limit, a required
JSON content type, and redirect refusal. Production packages enforce
`minimum_desktop_version`. Development builds skip the version comparison.
After validation, the native page shows the complete normalized origin and
instance name before saving the profile. Online bootstrap and session requests
recheck the saved instance ID and live minimum version before sending
credentials. If the instance at a saved address changes, confirm the connection
again to use the new instance. Its local task history uses a separate directory.

`linksense-desktop://connect?origin=...` only prefills the native connection
window. Network validation begins after the user selects the connection action.
The link carries only the instance origin.

Passing `--server-url` or `LINKSENSE_DESKTOP_SERVER_URL` builds a fixed-origin
package. On first launch it fetches and saves the verified descriptor. Later
offline launches can reuse the matching saved profile, subject to its minimum
version. If verification rejects the saved instance, the recovery screen
lets the user verify and confirm a replacement at the compiled origin. The
address stays locked, and the replacement requires a new sign-in. Offline
history access for the rejected instance stays disabled until that instance
passes verification again.

## Authentication and stored data

Sign-in opens the selected instance in the system browser. The authorization
flow uses a random state value and S256 PKCE. The browser returns a one-time code
to `linksense-desktop://auth/callback`, and Go exchanges it through
`POST /api/v1/auth/desktop/exchange`.

LinkSense stores the refresh credential and offline account proof in an
encrypted file scoped to the server instance and origin. A random encryption
key lives in the app's private data directory. Sign-in and session restoration
require no access to macOS Keychain or Windows Credential Manager. The WebView
keeps its access token in memory. A program running as the same OS user can
read both the key and the encrypted session, so keep the private directory
out of shared folders and backups distributed to others.

The first launch after upgrading from a system credential store requires
signing in again. Sign in to the same instance and account to reopen existing
local task history. The `ServerProfile` contains only the instance ID, origin,
display name, desktop login path, and minimum Desktop version.

In a generic package, **Change Server Address…** opens the native connection
window from the LinkSense menu on macOS, the File menu on Windows, the tray
menu, or Desktop settings. When the saved address is unreachable before
sign-in, the recovery screen shows it with **Change server address** and
**Retry**. Confirming a verified address signs out on this device and stops
the local Codex runtime without contacting the previous server. The active
profile changes only after confirmation. Local history stays associated with
its original server and account.

A bounded offline proof can reopen the same account's local history for up to
24 hours after the last successful refresh. Offline mode is read-only and ends
when the proof, refresh session, or account lease expires.

## Cloud tasks

Choose **Cloud** in the new-task composer or the sidebar to create a task or
open an existing cloud conversation. Replies, execution status, and downloads
come from the server. Use **Open in Web** for workflows that need the full Web
interface. The cloud entry uses the `desktop_cloud_tasks` capability from the
server bootstrap. It offers the Web entry when connected to an older server.

## Browser control

Open **Desktop control** from the workbench or Desktop settings and choose one
local folder to allow browser requests. The app can start the local Codex
runtime after folder selection, including when you open control from a cloud
task. Open the control page in your browser or scan the QR code with your
phone. Sign in with the same account on the same HTTPS instance. The browser
can start a task, continue the most recent remote task, stop its active turn,
and view its status. Keep the desktop app running while using browser control.

Remote tasks use the selected folder and the **Sandbox only** policy. The Web
page shows the folder name and the remote task status. It has no access to the
local transcript, files, or other local tasks. Disconnect in the desktop app to
stop accepting browser requests. A turn the app already accepted can finish
locally or be stopped from the workbench.

## Desktop settings

Settings open in a searchable dialog over the current task. Search for a
section or browse connection, models, Desktop control, Codex, appearance, and
updates. Closing settings returns you to the task and its draft. On a server
with Desktop cloud tasks enabled, the default model and reasoning effort use
the existing account preference shared with the Web app.

## Renderer boundary

The MyGo fetch plugin admits the main-window renderer for the exact configured
origin, HTTP method, and [allowed API path](http.go). The allowlist covers
bootstrap, session, model preference, and the cloud conversation operations
used in the workbench. The API still checks the account and resource for each
operation. Desktop negotiates a versioned API contract for these routes and the
one-time code exchange. The system browser requests the authorization code
through the Web API. Native session transport serves the local model relay.

## Local Codex runtime

Desktop discovers official Codex executables and npm launchers on macOS and
Windows. Discovery resolves symlinks, canonicalizes the executable and Node
paths, rejects unsafe writable parent directories, checks the exact version,
and starts App Server with a minimal environment.

Each task uses one selected local folder. Codex receives `workspace-write`
access for that folder and a deny rule for LinkSense private data. Network
access stays disabled in the Codex sandbox. The local relay grants one model
request at a time through these authenticated server routes.

- `POST /api/v1/desktop/local-model/grant`
- `POST /api/v1/desktop/local-model/responses`

The composer exposes two approval modes for the next turn. **Ask when needed**
surfaces eligible Codex approvals. **Sandbox only** blocks actions that would
require approval, including Computer Use. Each mode uses the same folder and
sandbox restrictions. Choices stay in the signed-in desktop session. A fresh
app launch defaults to **Ask when needed**.

On Windows, local tasks require the installed Codex CLI's native MXC sandbox
and a Windows 11 device that supports it. MXC was introduced in Windows 11
24H2 build `26100.9278` and 25H2 build `26200.9278`. Device capability and
managed policy can still affect availability. LinkSense verifies that a
sandboxed command starts before enabling local tasks. See the
[official Windows sandbox compatibility guide](https://learn.chatgpt.com/docs/windows/windows-sandbox#mxc-compatibility).

The renderer receives stable projections of native Codex threads, turns, plans,
questions, approvals, command output, file changes, token usage, reviews, and
errors. It can search, rename, and delete local history through native App
Server methods. Active turns support native steering. Submitted messages carry
a correlation ID, and uncertain responses are reconciled against native history
before the user can retry.

Open a changed file or its Codex diff from the task or the Changes panel.
**Browse task folder** keeps the selected directory visible while opening files.
Use **Recently opened files** to switch among files from the current task.
**Task files** (`⌘P` or `Ctrl+P`) also searches by file name or relative path.
Use **File contents** (`⌘⇧F` or `Ctrl+Shift+F`) to search supported text files
on the device and open a matching source line.
Content search skips hidden and generated folders and reports partial results
when it reaches a scan limit. **Open file** in Changes uses the system picker.
Source view supports syntax highlighting, find, and go to line. Markdown also
has a rendered preview. **Insert file path into message** adds the task-relative
path to the draft.

Edit supported UTF-8 files up to 256 KiB and save with `⌘S` or `Ctrl+S`.
Diff shows Codex's reported changes and the changes you just saved separately.
If another app changed the file, compare with disk, copy your draft, or
confirm a reload. Only supported regular files within the selected folder
can be edited. Offline previews are read-only.

Image input supports the native file picker, drag and drop, and clipboard
screenshots. Attach up to four images per message, up to 5 MiB each and 8 MiB
combined. Crop or resize an image to 1,600 × 1,600 pixels or less if its
dimensions exceed the limit. The host verifies image contents and keeps the
files in the account's private directory before passing them to Codex. GIFs
contribute one frame. Codex may include earlier images when continuing a task.
If the full request is too large, the workbench explains how to continue with
less data or start a new task. Draft text and pending image state remain in
renderer memory.

App Server exit clears in-memory approvals, questions, and Computer Use tickets.
The replacement runtime reads native thread history. A persisted in-progress
turn without a live runtime turn is projected as interrupted so the task can
continue.

## Computer Use and power lifecycle

Computer Use runs inside the active local Codex turn on macOS. A native picker
selects one user-visible window. Accessibility text, screenshots, web content,
and window content are treated as untrusted tool output. Secure fields are
redacted, password entry is refused, and higher-impact actions require explicit
approval. Each action is followed by a new observation.

Active turns, approvals, and Computer Use hold `mygo.Power.KeepRunning`. The
last active item releases the hold. System suspend and lock events revoke the
Computer Use target while preserving the native Codex turn. Resume and unlock
refresh Codex, permission, and capability state.

Closing the main window can keep the app in the menu bar. A real Quit with an
active turn, pending approval, or active Computer Use session opens the native
confirmation dialog. Confirmed update restarts and system shutdown use their
existing lifecycle paths.

## Notifications

MyGo notifications support macOS and Windows. Desktop emits two privacy-safe
local notifications.

- An approval is waiting
- A local task completed

Notification text contains only localized status. It excludes task content,
commands, paths, file names, model output, server data, and account data. An
approval notification stays quiet while the matching approval card is visible
in the focused main window. Clicking a notification focuses the main window and
opens the matching local thread after the instance and account checks pass.

## Diagnostics

The native diagnostics export writes `linksense-diagnostics.json` through a
private temporary file and atomic rename. Its fixed fields cover the following
state.

- App version, platform, and architecture
- Codex state, version, minimum version, and App Server handshake
- Computer Use capability, agent-desktop version, and permission state
- Update state and channel
- One allowlisted stable error code
- Content-free launch, runtime, turn, renderer, output, and memory counters

The report omits prompts, model output, commands, typed text, screenshots,
accessibility trees, paths, URLs, file names, credentials, tokens, account IDs,
thread IDs, session IDs, timestamps, and raw logs.

## Development

Use the repository Node and pnpm versions. The Desktop Go module pins Go
`1.27.3` and MyGo `1.0.0-beta.9`. The Web package uses matching MyGo runtime packages.

```sh
pnpm desktop:generate
pnpm desktop:prepare
pnpm desktop:dev -- --server-url http://localhost:18173
pnpm desktop:test
pnpm desktop:whitebox
pnpm desktop:whitebox:os
pnpm desktop:whitebox:engine
pnpm desktop:acceptance
pnpm desktop:build
pnpm desktop:build -- --platform windows/amd64
pnpm desktop:build -- --server-url https://linksense.example.com
```

`desktop:generate` refreshes the checked-in MyGo TypeScript binding from the
exported Go host surface and regenerates the native Go locale accessors. The
unused TypeScript locale accessors stay untracked.

`desktop:test` runs script contracts, Desktop Go tests, and selected Web suites.
`desktop:whitebox` builds the shared Web UI and runs the native WebView suite.
`desktop:acceptance` also requires installed-Codex integration, including
workspace configuration and account isolation on macOS and Windows. A missing
or skipped required test fails the gate.

The native whitebox uses an in-memory credential store. The macOS OS whitebox
uses an isolated browser session and the app's encrypted credential store.
The engine whitebox checks the prepared agent-desktop runtime in an unlocked
macOS login.

## Packaging and release boundary

An x64 Windows build produces `build/windows-amd64/LinkSense.exe` and the MyGo
NSIS installer `linksense-desktop-setup-<version>-amd64.exe`. The Windows
workbench keeps local tasks running when the window hides to the notification
area and uses Windows labels and shortcuts.

Treat ad hoc macOS builds and unsigned Windows installers as development or
internal validation artifacts. External macOS distribution requires the
Developer ID, notarization, stapling, Gatekeeper, browser callback, Codex,
restart, and TCC checks in the Desktop release runbook. External Windows
distribution requires Authenticode plus a real installed-app pass for first
launch, browser callback, Codex discovery, task creation and continuation,
history after restart, sign-out, server switch, uninstall, and WebView2.

The update build accepts the following public configuration.

| Variable | Purpose |
| --- | --- |
| `LINKSENSE_DESKTOP_VERSION` | Strict SemVer bundle and update version |
| `LINKSENSE_DESKTOP_UPDATE_URL` | macOS stable update directory |
| `LINKSENSE_DESKTOP_UPDATE_BETA_URL` | macOS beta update directory |
| `LINKSENSE_DESKTOP_UPDATE_PUBLIC_KEY` | Base64 Ed25519 verification key |
| `LINKSENSE_DESKTOP_UPDATE_PRIVATE_KEY_FILE` | Private signing-key file path used by the build |
| `LINKSENSE_DESKTOP_UPDATE_INSTALLER_URL` | Manual installer or support page |
| `LINKSENSE_DESKTOP_UPDATE_FEED` | Legacy check-only manifest URL |
| `LINKSENSE_DESKTOP_MACOS_SIGNING_IDENTITY` | Developer ID Application identity for `--macos-release` |

A release build with an update directory requires signed update artifacts and a
manual installer URL. The build verifies staged resources, package manifests,
runtime checksums, signatures, notarization tickets, update archives, and
manifests before exposing the candidate.

Follow the
[Desktop release runbook](../../docs/development/linksense-desktop-release-runbook-2026-11-26.md)
for clean-machine evidence and distribution checks.
