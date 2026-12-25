# LinkSense Agent Installation Guide

This guide is for coding agents helping a user install and run LinkSense. Follow
the user's requested deployment target. Default to **Core with released Docker
images** for evaluation; use Full when document processing and Knowledge retrieval
are needed. Use source development only when the user asks to work on the code.

The workflow is inspired by [DeerFlow's agent setup guide](https://github.com/bytedance/deer-flow/blob/main/Install.md).
Commands, resource requirements, and verification below are specific to LinkSense.

## Operating rules

- Read an existing checkout's `AGENTS.md` and preserve its branch, changes, and
  configuration. Do not clone over an existing directory, switch/reset branches,
  prune Docker resources, delete volumes, or reset a database.
- Do not print or read secret-bearing `.env` files, stored initialization
  credentials, or provider keys. Check file existence and use the management tools.
  Configure model credentials through the administration UI.
- An installation request includes starting the selected application. Explain
  elevated Linux installation, image downloads, database initialization, and
  local development certificate trust before invoking the existing workflow.
  Follow the execution environment's authorization rules; if elevation or a
  system prompt cannot be completed, report the exact next command.
- Installers generate production secrets. Never deploy `.env.example` as public
  production configuration. Do not install/reconfigure Docker, system packages,
  proxies, or mirrors without the user's authorization for that change.
- Report observed results. A downloaded script, prepared dependency tree, or
  healthy API does not establish that a provider-backed tool task works.

## 1. Check the host and choose the path

Check OS/architecture, Docker CLI and `docker info`, local disk availability, and
the [deployment sizing table](https://linksense.org/doc/deploy/). On macOS, start
Docker Desktop and use the current account **without sudo**. Docker Engine must
report at least 8 GiB of total memory for Core or 10 GiB for Full. A fresh
install also checks currently available RAM inside Linux or the Docker VM.
With default limits, leave at least 3,392 MiB available for Core or 6,144 MiB
for Full. Full's aggregate service budget is about 21 GiB, so plan for roughly
24 GiB and leave overhead. A 16 GiB Mac should start with Core.

The installer [estimates staging space](deploy/release/HOST-ADAPTATION.md#storage-and-kernel-settings)
from the images missing on this host. Keep the recommended SSD capacity for
ongoing use, including user files, logs and backups. If a check fails, review
the reported path and shortfall before retrying. Preserve existing volumes.

Linux x86_64/ARM64 and macOS Intel/Apple Silicon are supported. Mirror-enabled
installers also require `script` (included in macOS; util-linux on Linux).
The released installer requires a local Docker Unix socket, Engine API 1.45+, and Compose
2.24.4+ (private client/Compose adaptation is described in the host guide).
If Docker is absent, stopped, or inaccessible, report that prerequisite rather
than claiming installation succeeded. For unsupported hosts, report the limit.

Use the following decision table:

| User intent / detected state | Action |
| --- | --- |
| Evaluate or deploy, no existing installation | Released Core by default; Full if requested and adequately sized. No source clone needed. |
| Existing `/opt/linksense/install-state.env` (Linux), `~/.linksense/install-state.env` (macOS), or a user-specified installation | Run `linksense status` and `linksense doctor`; preserve it. Repair/upgrade only when requested. |
| Interrupted installation with `install.pending` | Rerun the same edition's installer at the same path; it validates pending state and reuses verified downloads/images. |
| Work on LinkSense source | Use the Docker development workflow in section 3. |

For an existing installation, use `linksense address` for its actual address.
Do not infer that the default port or path is still in use.

## 2. Released Docker images

Choose `install-core.sh` or `install-full.sh`, then download it to a temporary
directory. The example uses Core:

```sh
setup_dir=$(mktemp -d)
curl --http1.1 --retry 3 --retry-delay 2 --connect-timeout 15 --max-time 300 --speed-limit 1024 --speed-time 30 \
  -fsSL -o "$setup_dir/install-core.sh" \
  https://linksense.org/raw/LingX-AI/linksense/main/deploy/install/install-core.sh
```

Execute the script only after curl succeeds. A bootstrap download failure must
be resolved before installation; an incomplete local file is not a valid installer.

Check both network channels with the downloaded script:

```sh
sh "$setup_dir/install-core.sh" --check-network
```

This also works with older releases such as v0.3.8. When the downloaded release
installer lacks diagnostics, the bootstrap downloads the shared diagnostic
helper from a fixed source revision and checks the selected release without
executing its installer. If a previously downloaded bootstrap rejects the flag with exit code
64, download the bootstrap from `main` again. Old self-contained release installers
remain unchanged; use the current bootstrap for this check. See the
[network guide](deploy/release/HOST-ADAPTATION.md#network-and-proxies) for manual checks.
Linux diagnostics can run without root when the account can access Docker.
Release installers with lightweight diagnostics verify the manifest checksum and
pull BusyBox from Docker Hub and Gateway from GHCR by default (about 32 MB total,
with digest verification). Older installers and manifests without a Gateway
image use BusyBox and API. On installers that support `--pull`, the flag selects
BusyBox and the API image to validate the API image layers end to end.

```sh
sh "$setup_dir/install-core.sh" --check-network --pull
```

These are representative checks, not a test of every Core or Full dependency.
If metadata validation fails, only a Docker Hub probe continues and the overall
check still fails. The checks do not
start containers or create installation state. Image pulls may populate a sizeable
local cache. Terminal curl and Docker Engine
proxies are configured separately. Never infer one channel works from the other.

### If downloads or image pulls are slow or blocked

- Check from the **installation host**, not from another machine. Check whether
  `https_proxy` / `HTTPS_PROXY`, `ALL_PROXY` and `NO_PROXY` are already set without
  printing their values. Check the existing system proxy and loopback listeners
  (`lsof` on macOS, `ss` on Linux), including common ports such as 7890, 10809 or
  10808. Confirm the listener and protocol with a short HTTPS request to the
  official source before using it. Use `http://` for an HTTP proxy or `socks5h://`
  for SOCKS5 with remote DNS. Scope the proxy to the download command.
- If GitHub files download but Docker pulls fail, check Docker Engine's own proxy
  and run `--check-network`. The installer tries the exact digest in the company
  Shenzhen ACR repository first, then falls back to the original GHCR or Docker
  Hub registry if that pull fails. Both sources are pulled by the same digest,
  so the image bytes are identical. No third-party registry mirror is used by
  default. A registry response is not proof that the image layers can be
  downloaded; confirm actual Docker pull success.
- If your organization has a nearby [digest mirror](deploy/release/HOST-ADAPTATION.md#registry-mirrors-for-release-images),
  set `LINKSENSE_IMAGE_MIRROR=registry.example.org/team/linksense` for both the
  network check and the installation. Use a trusted repository containing all
  release images by digest. Omit the protocol, credentials, tag and digest.
  On Linux, pass `env LINKSENSE_IMAGE_MIRROR=registry.example.org/team/linksense`
  between the `sudo` options and `sh` in the installation command below.
  The installer falls back to the original registry for any missing image.
- If the mirror and the origin both fail, verify the exact release digest
  with an actual pull, or pre-pull the images with Docker. Set
  `LINKSENSE_IMAGE_MIRROR=off` to use only the original registries. Never
  substitute `latest`, change the manifest digest, disable TLS, or send upstream
  credentials to a mirror.
- Older released installers do not gain mirror support by downloading a new
  bootstrap. For those releases use an existing working Docker Engine proxy or
  request approval for proxy configuration. Do not change global Docker settings
  or restart Docker without approval. If every trusted route fails, report the
  failed image, registry, and whether the problem is the terminal or Docker
  Engine. Ask the user for a working proxy or trusted mirror repository.

- If linksense.org itself is unreachable, the same bootstrap files are published
  on GitHub at `https://raw.githubusercontent.com/LingX-AI/linksense/main/deploy/install/`.

After prerequisites pass, execute the selected installer:

```sh
# Linux
sudo --preserve-env=http_proxy,https_proxy,HTTP_PROXY,HTTPS_PROXY,ALL_PROXY,all_proxy,NO_PROXY,no_proxy sh "$setup_dir/install-core.sh"
# macOS: run this instead, without sudo
sh "$setup_dir/install-core.sh"
```

The installer shows elapsed time, Docker pull progress, startup, health checks
and the stability window. The target on a Docker-ready host is **5 minutes for
Core** and **10 minutes for Full**. Network throughput and unpacking speed
matter. For v0.3.16, the unique compressed image layers total about 1.7 GB
for Core and 4.5–4.8 GB for Full depending on CPU architecture. At 50 Mbps,
downloading Full alone takes at least 12 minutes. See the
[installer guide](deploy/release/HOST-ADAPTATION.md#downloads-and-resumable-installation)
for cache reuse, network checks and interrupted installs.

Run only the command for the current OS. For a custom install directory or port,
pass the documented `LINKSENSE_INSTALL_DIR` / `LINKSENSE_HTTP_PORT` explicitly
through `env` after `sudo` on Linux. Do not replace an existing deployment's values.
The Linux command preserves only named proxy variables; it does not preserve the
whole user environment. If sudo policy refuses this, report the blocker and have
the host administrator configure the elevated environment's proxy. Updated Linux
management launchers use the same proxy allowlist for diagnostics and upgrades.

### Choose the default Agent after installation

For a new Core or Full installation, open the site and create the first
administrator. Installation and system initialization default to the durable
Codex harness: LinkSense saves Codex as the default Agent and does not require
a manual selection decision. Initial setup preselects Codex; when the Codex
package is already available it goes straight to configuring and testing a
default chat model, and when the package still needs downloading it opens the
Agent picker with Codex preselected and continues to model setup once the
download finishes. The setup resumes from saved settings if interrupted. You
can still switch to Pi, DeepSeek Harness, Claude Agent, or AI SDK (or use
**Back to Agent selection** from model setup) before completing setup; new
tasks cannot run until a working default model has been tested and saved. Release
installers also enable the managed Postgres World that backs durable harness
sessions by default; see the
[World setup and session diagnostics guide](docs/development/ai-agent-durable-sessions-operations.md)
for configuration, external World, and opt-out details.

The release Worker contains the shared execution service. On first use, the
Controller downloads only the selected Agent's package for its Linux
architecture. Codex, Pi, DeepSeek Harness, and Claude Agent use signed
packages. AI SDK is included with the Runner and passes its startup probe
without a separate download.
Allow outbound HTTPS to the CDN hostname in the Controller image's
`LINKSENSE_AGENT_PACKAGE_CDN_DOMAIN` and to `github.com`,
`release-assets.githubusercontent.com` and `objects.githubusercontent.com`.
If the CDN is unavailable or verification fails, the Controller discards
partial files and retries from GitHub Releases. Images without a CDN hostname
use GitHub directly. Both sources require the same signature, version, archive
size and SHA-256 checks. The Controller mounts the verified
package read-only and tests startup before saving your choice. If preparation
fails, restore connectivity and retry in the same screen. Cached packages are
reused across restarts. No CLI or package manager setup is required on the host.

All five Agents stream replies, accept follow-up messages, and can be
cancelled. Pi, DeepSeek Harness, and AI SDK can read and write task files and
run commands. Claude Code can read, search, edit, and write task files.
Codex supports shell commands on ordinary turns without external attachments.
With external attachments, it can read the permitted files and edit the task workspace. All
five receive the permitted LinkSense core tools for attachments, knowledge
selection, file delivery, sites, and application development. Personal MCP
servers are not passed into the Vercel Harness sessions. Scheduled automations
and side chats use ordinary task context. Native thread forking and message
regeneration are unavailable after the Codex V2 migration. DeepSeek Harness is
a preview.

Codex, Claude Code, Pi, and AI SDK accept text guidance during an ordinary
running task. A new attachment or knowledge-base selection requires a queued
turn. Manual compaction is unavailable. With a known context window, AI SDK
can automatically summarize older history using the selected model. This
requires an additional model call.

For ordinary tasks all five Agents offer **Plan mode** and **Goal** in the
composer. Codex, Pi, Claude Agent, and AI SDK use LinkSense-managed Plan tool
restrictions and Goal rounds. DeepSeek Harness uses its native Plan and Goal
behavior. Plans can use the permitted read-only LinkSense tools. Review the
proposal, suggest changes, or explicitly approve implementation. Skipping a
proposal keeps Plan mode on. Exiting returns to ordinary chat without
executing it. Goal budgets are checked between rounds, so a single round can
exceed the budget. Edit the Goal
to raise or remove its token budget. Pause, edit, and clear request
interruption of any active Goal round. An ambiguous result requires attention
before another round can start.

Upgrades retain an explicitly saved default Agent. If an upgraded instance has
no saved `default_ai_harness` (including releases that previously prompted for
an Agent selection), startup system initialization automatically enables the
durable Codex default and clears the selection requirement without overwriting
an existing `pi`, `claude`, or other saved choice. Upgrades and repairs also
enable the managed Postgres World automatically unless `.env` explicitly opts
out with `WORKFLOW_POSTGRES_MANAGED=false` and empty `WORKFLOW_POSTGRES_URL` and
`WORKFLOW_POSTGRES_ENCRYPTION_KEYS` (`MANAGED=false` with an external URL means
an externally managed World and keeps it enabled). When upgrading through an
older installed CLI whose bundled `upgrade.sh` rewrites `.env` from its legacy
template, the newly installed CLI also fills in those managed World defaults on
its next `start` or `restart` (and immediately after upgrades run with the new
CLI), runs `world-db-init`/`world-init`, and recreates services so the Runner
uses them. The Controller prepares the
selected Agent automatically. Rerunning the installer preserves the saved
selection. Switch under **Settings → Administration → Default Agent**. New
tasks use the new default. Existing tasks keep their original Agent and
download its package if needed.

### Update the Agent runtime

On a Docker installation with a trusted runtime signing key, open **Settings →
Administration → Default Agent** to review component changes, install a verified
runtime or return to the previous compatible version. The Controller checks for
updates every six hours by default. Automatic installation is opt-in. Before a
change or rollback it verifies the target packages for previously installed Agents. New
workers use the verified image while existing workspaces finish their tasks
before switching. A rollback also turns off automatic installation.

Repairing the same product image restores the selected runtime. A product
upgrade with a new bundled Worker digest starts with that product's runtime
and retains the update preferences. Older installations need a product upgrade
to gain this feature. Host development and installations without a verification
key display the bundled versions in read-only mode.

Host development (`pnpm dev:host`) offers the same five Agents. On first start
it installs the pinned DeepSeek Harness version under
`LINKSENSE_USER_DATA_ROOT/.dsh-runtime` and reuses it while the pin is unchanged.
That runtime runs as your own user without container isolation, like every
other host worker.

The installer pulls pinned images, initializes the selected deployment, starts
services, runs readiness checks, and prints the real address and initialization
credential. Direct the user to that private output instead of copying the
credential into a public report. Verify `linksense status` and `linksense doctor`.
After installation, run `linksense diagnose` if support needs the host environment.
Add `--logs` only when sharing recent service logs is authorized.

If a first Full installation stops before the CLI is available, run
`sh "$setup_dir/install-full.sh" --diagnose` with the original installation
directory (`LINKSENSE_INSTALL_DIR`) and privileges. Use `sudo` on Linux and
your regular account on macOS. When available, the installer prints
`FAILED_STAGE`, `ELAPSED_SECONDS` and `EXIT_CODE` from `install-failure.env`.
Full probe failures can also include a `FAILED_REASON_CODE` such as
`KNOWLEDGE_EXTERNAL_SERVICE_UNAVAILABLE`.

Stage 6 runs the Full capability probe, which loads and warms Docling OCR
and chunker models on first run. On hosts near memory limits this warm-up
can take several minutes and swap heavily. The probe retries transient
status-poll timeouts within its overall budget. Prefer a host with
about 24 GiB of memory (the 10 GiB preflight floor only covers minimum startup
capacity), and allow extra time for first-run warm-up on smaller hosts.
On macOS, add `$HOME/.local/bin` to the current PATH if necessary to locate
`linksense`. Remove only the temporary files this setup created when finished.

## 3. Docker source development

If a checkout is already open, use it. Otherwise clone
`https://github.com/LingX-AI/linksense.git` into a new directory and enter it.
Confirm `package.json`, `pnpm-lock.yaml`, `deploy/compose/docker-compose.dev.yml`, and `AGENTS.md`
exist; read the repository instructions before continuing.

Required host tools: Node.js 24+, pnpm 12.25.1, working Docker Engine/Compose,
rsync, and mkcert. Report missing tools; do not substitute npm/yarn or change the
project stack. Follow any checkout-specific Node path instructions.

From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm dev:prepare
```

`pnpm dev:prepare` **starts services**, builds images and the help center,
initializes the development database, checks readiness, and warms runtime caches.
It may request system trust for mkcert's local CA. The launcher creates missing
development configuration from the repository examples and preserves existing
files. Do not manually overwrite `.env` or run a database reset.

The default Web addresses are `http://localhost:18172` and
`https://localhost:18173`; the launcher's output is authoritative. Use `pnpm dev`
to attach source watching/logs and `pnpm dev:stop` to stop the development stack.
This path is for development; production uses verified release images.

## 4. First use and completion report

The user creates the first administrator with the initialization credential,
reviews the preselected Codex default Agent (or switches Agent) in initial setup,
and configures at least one model channel in the administration UI. Link to the
[first task guide](apps/docs/docs/user-guide/getting-started/first-task.md).
Provider validation should cover a short chat and a follow-up; for Codex, also
run a task with tools. Only run provider-backed requests when authorized, as
they can incur charges.

Return a concise report with:

1. Selected path/edition and the installation or checkout directory.
2. Checks actually completed, services started, and the observed access address.
3. Any blocker or remaining administrator/model configuration.
4. The exact next command (`linksense status`, `linksense logs runner`, or
   `pnpm dev`, depending on the achieved state).

If startup failed, say so and include a redacted error plus the smallest recovery
step. Leave model/tool compatibility unverified until those tasks actually pass.
