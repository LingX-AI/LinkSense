# LinkSense AI Adapter

`@linksense/ai-adapter` is a private pnpm workspace package. It provides a
single entry point for the five [pinned runtimes](src/versions.ts), using
the official Vercel Harness V2 adapters for Codex, Claude Code, Pi and AI SDK.
Only the custom DeepSeek Harness uses ACP V1 internally.

```ts
import { aiHarnessKindSchema, createHarness } from "@linksense/ai-adapter";

const kind = aiHarnessKindSchema.parse(configuredHarness);
const harness = createHarness(kind);
```

The package's stable SemVer also identifies a separately released Agent
Runtime. The Controller imports `@linksense/ai-adapter/versions` to read the
bundled version without loading the execution SDKs. Each runtime is delivered
as a signed Worker image digest with separately signed archive downloads for
Codex, Pi, DeepSeek Harness, and Claude Agent on each native Linux
architecture. AI SDK ships inside the Runner package. The Controller checks
the version and pins before exposing the selected package read-only under
`/opt/linksense/agents`. A change to
the turn contract, runtime layout,
tool protocol, or compatible history format requires a matching product
release. See the [release procedure](../../.github/RELEASING.md#独立发布-agent-runtime).

History format 2 requires a matching product release. Worker upgrades and
rollbacks must match both the turn contract and the history format. The DeepSeek
Harness package [requires a newer Node.js runtime](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.2/docs/upgrade-guide/v0.2.3-alpha.1/node-24-22-3/guide.md).
Use the [Host prerequisites](../../deploy/development/README.md#requirements)
for local development. Before building signed packages, follow the
[baseline maintenance procedure](../../deploy/baselines/README.md) to adopt
the verified Node and Worker images for both architectures.

The factory creates an adapter, not a running session or a sandbox. The caller
owns model credentials, workspace and network isolation, and tool authorization.
Do not run the bridge on a privileged host or use a tool allowlist in place of
process isolation.

In LinkSense, all five runtimes use this package. The Runner opens Codex with
`openCodexSession`, whose official `@ai-sdk/harness-codex` adapter runs the
packaged Codex binary in the task workspace. The Runner uses
`openPiSession`, `openDshTurn`, `openClaudeSession`, and
`openAiSdkSession` for the other four runtimes, with per-turn access to the
existing model gateway and no host credentials. Each session runs its
runtime's permitted builtin tools against the task workspace; isolation comes
from the Worker container, not from a tool allowlist. LinkSense's core
business tools reach every harness with per-turn endpoints and tokens. AI
SDK, Pi, Claude Agent, and Codex use a host-side stdio MCP bridge;
`openDshSession` declares the same server on the ACP session so DSH mounts its
own `mcp-client` in Agent scope. Native ACP resume applies the new turn's
server environment to the completed DSH journal. Tools keep the shared
`mcp__<server>__<tool>` names.

Pi runs in-process and reaches the workspace through `createWorkspaceSandbox`.
DSH uses the AI SDK ACP bridge and a frozen package mounted in the Docker
Worker, with the unsandboxed local toolchain mounted and DSH's own permission
and sandbox services left out. The profile uses the native session store,
working directory context and tool registry. Default mode exposes native
`glob`, `grep` and `apply_patch`. The pinned ACP patch streams text before
commit and carries the [standard tool name](https://agentclientprotocol.com/protocol/v1/tool-calls)
so a business tool with the same input shape as `apply_patch` keeps its
identity. Cancellation and checkpointing stay native. See
[installation-time selection](../../Install.md#choose-the-default-agent-after-installation)
for supported task types and historical-session behavior.

The [standalone pnpm workspace](src/dsh-bridge/pnpm-workspace.yaml) excludes
unused Web, SDK, inspector, Office, speech, computer control and upstream
skill download components before installation. On a CLI upgrade, review the version-scoped
overrides and regenerate the lock in a temporary directory created by
`writeDshBootstrap`. Run `pnpm install --lockfile-only --no-frozen-lockfile`
there and copy `pnpm-lock.yaml` back as `src/dsh-bridge/pnpm-lockfile.yaml`.
Verify the frozen install and the native session checks below.

### Plan and Goal

Codex, Pi, Claude Agent, and AI SDK use LinkSense-managed Plan tool
restrictions and Goal rounds. DeepSeek Harness registers `plan-mode` and
`goal` in the private
ACP profile. The profile removes write and shell tools during planning, guards
reads with the native filesystem's resolved targets and disables model
approval. For the Vercel-managed harnesses, Plan exposes only the read tool and
permitted read-only core tools; file reads allow the task workspace and named
attachments while resolving symlinks. Unrestricted search tools are omitted
because the official path policy does not cover them. All alternative runtimes
use a read-only core MCP registry and
turn-scoped credentials during planning. Only a successfully validated
proposal creates an actionable review. The API pins the exact approved text to
the start intent.

The LinkSense API owns admission, accounting and recovery of managed Goal
rounds. The DeepSeek profile mirrors the admitted objective and result in its
journal. The Runner withholds draft text for both structured modes, validates
the final response and removes the control markup. Only an explicit `continue`
on a completed turn can reserve the next round. Missing or ambiguous results,
cancellation, user edits, waiting messages, budget limits and the eight-round
guard all stop automatic progress. Manual resume preserves elapsed time and
usage. Existing tasks keep their Agent. Older Codex and Pi conversations seed a
new V2 session from saved messages. Pending native turns and forms cannot resume.

The Runner saves native runtime history on disk with the completed-turn
receipt: the Codex, Pi, AI SDK, and Claude Agent V2 checkpoints, the DSH
journal, and the Codex and Claude Code transcripts. It restores that history
in the next private runtime home. When a DSH task moves projects, its restored
journal uses the new working directory and retains the native events.

### Live input and compaction

Codex, Claude Code, Pi, and AI SDK expose `HarnessAgent.steer` for ordinary
running turns. The Runner binds each operation to its owner, conversation and
turn, then waits for a native acknowledgement. A delivery retry or lost
acknowledgement never starts a replacement turn. DeepSeek Harness, Plan and
Goal turns accept queued follow-ups only.

Manual compaction is unavailable. When the context window is known, AI SDK
can summarize older history at 85% usage. The summary uses the session's
model and credentials and stays in the private checkpoint. See the
[adapter notes](../../docs/research/codex-app-server-adapter-workarounds-2026-12-14.md)
for the upstream patch and regression tests.

The design borrows ordered stream events from AG-UI and explicit approval
boundaries from CopilotKit. It does not add either SDK or expose an AG-UI
endpoint. The LinkSense API still owns authorization, persistence, and its
existing event contract.

Build and test from the workspace root:

```sh
pnpm --filter '@linksense/ai-adapter...' build
pnpm --filter @linksense/ai-adapter test
```

For a release Worker, export `LINKSENSE_SMOKE_AGENTS` from
`bash scripts/stage-agent-packages.sh "$WORKER_IMAGE" "$ARCHIVE_DIR"` on a
native Linux runner with `RUNNER_TEMP` set. Source builds use `worker-dev`
with the packages already installed. The command
`pnpm test:runtime:worker-isolation "$WORKER_IMAGE"`
checks the Codex pin and opens and destroys real Pi, DSH, and Claude sessions
without inference, using the same probes as the Worker's Agent availability
check.
It also runs a DSH conversation against a loopback model fixture. All checks run as the
unprivileged task user with a read-only runtime and `noexec` temporary
storage. The DSH fixture requires text before the model completes, unique
final output, an upstream disconnect on cancellation, and continuation from
a saved checkpoint.
