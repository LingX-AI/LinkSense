# LinkSense AI Adapter

`@linksense/ai-adapter` is a private pnpm workspace package. It provides a
single entry point for the three [pinned runtimes](src/versions.ts), using
Vercel AI SDK's `HarnessV1` session interface:

```ts
import { aiHarnessKindSchema, createHarness, DEFAULT_AI_HARNESS } from "@linksense/ai-adapter";

const kind = aiHarnessKindSchema.parse(process.env.LINKSENSE_AI_HARNESS ?? DEFAULT_AI_HARNESS);
const harness = createHarness(kind);
```

The package's stable SemVer also identifies a separately released Agent
Runtime. The Controller imports `@linksense/ai-adapter/versions` to read the
bundled version without loading the execution SDKs. Each runtime is delivered
as a signed Worker image digest with separately signed downloads for each
Agent and native Linux architecture. The Controller checks the version and pins
before exposing the selected package read-only under `/opt/linksense/agents`.
The release Worker imports only the chosen session entry point. A change to
the turn contract, runtime layout,
tool protocol, or compatible history format requires a matching product
release. See the [release procedure](../../.github/RELEASING.md#独立发布-agent-runtime).

Runtime 0.3.1 retains the 0.3.0 contract and journal format. Its DeepSeek
Harness package [requires a newer Node.js runtime](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.2/docs/upgrade-guide/v0.2.3-alpha.1/node-24-22-3/guide.md).
Use the [Host prerequisites](../../deploy/development/README.md#requirements)
for local development. Before building signed packages, follow the
[baseline maintenance procedure](../../deploy/baselines/README.md) to adopt
the verified Node and Worker images for both architectures.

The factory creates an adapter, not a running session or a sandbox. The caller
owns model credentials, workspace and network isolation, and tool authorization.
Do not run the bridge on a privileged host or use a tool allowlist in place of
process isolation.

In LinkSense, Codex continues through the native `app-server` integration. The
Runner uses `openPiSession` and `openDshSession` for the other two runtimes,
with per-turn access to the existing model gateway and no host credentials.
Each session runs its runtime's own builtin tools (read, write, edit, bash, and
search) against the task workspace; isolation comes from the Worker container,
not from a tool allowlist. Personal Skills and MCP servers stay Codex-only.
LinkSense's core business tools reach both runtimes through their native MCP
support. The Runner launches the same core MCP stdio server Codex uses, with
per-turn endpoints and tokens. `openPiSession` registers it as a Pi MCP server
and `openDshSession` declares it on the ACP session, so DSH mounts its own
`mcp-client` in the session's Agent scope. Native ACP resume applies the new
turn's server environment to the completed DSH journal. Tools keep the shared
`mcp__<server>__<tool>` names. `request_user_form` is not offered to Pi and
DSH, so a confirmation-gated write returns an explicit error instead of
waiting.

Pi runs in-process and reaches the workspace through `createWorkspaceSandbox`.
DSH uses the AI SDK ACP bridge and a frozen package mounted in the Docker
Worker, with the unsandboxed local toolchain mounted and DSH's own permission
and sandbox services left out. The profile uses the native session store,
working directory context and tool registry. Default mode exposes native
`glob`, `grep` and `apply_patch`. The pinned ACP patch streams text before
commit and carries the [standard tool name](https://agentclientprotocol.com/protocol/v1/tool-calls)
so a business tool with the same input shape as `apply_patch` keeps its
identity. Cancellation and checkpointing stay native. See
[installation-time selection](../../Install.md#choose-the-agent-runtime-at-installation)
for supported task types and historical-session behavior.

The [standalone pnpm workspace](src/dsh-bridge/pnpm-workspace.yaml) excludes
unused Web, SDK, inspector, Office, speech, computer control and upstream
skill download components before installation. On a CLI upgrade, review the version-scoped
overrides and regenerate the lock in a temporary directory created by
`writeDshBootstrap`. Run `pnpm install --lockfile-only --no-frozen-lockfile`
there and copy `pnpm-lock.yaml` back as `src/dsh-bridge/pnpm-lockfile.yaml`.
Verify the frozen install and the native session checks below.

### Plan and Goal

Plan mode on Pi uses the native built-in tool filter and read permissions.
DeepSeek Harness registers `plan-mode` and `goal` in the private ACP profile.
The profile removes write and shell tools during planning, guards reads with
the native filesystem's resolved targets and disables model approval. Both
paths use a read-only core MCP registry and turn-scoped credentials. Only a
successfully validated proposal creates an actionable review. The API pins
the exact approved text to the start intent.

The LinkSense API owns admission, accounting and recovery of Goal rounds. The
DeepSeek profile mirrors the admitted objective and result in its journal.
It deliberately omits the autonomous round driver. The Runner withholds draft
text for both structured modes, validates the final response and removes the
control markup. Only an explicit `continue` on a completed turn can reserve
the next round. Missing or ambiguous results, cancellation, user edits,
waiting messages, budget limits and the eight-round guard all stop automatic
progress. Manual resume preserves elapsed time and usage.

Runtime 0.3.0 requires turn contract v31. Upgrade the API, Controller, Worker,
database and Web client together for this change. A v30 installation cannot
gain task modes through a runtime-only update. Existing tasks keep their
original Agent and native histories.

The Runner saves the native Pi history and DSH journal on disk with the
completed turn receipt. It restores that history in the next private runtime
home. When a DSH task moves projects, its restored journal uses the new
working directory and retains the native events.

### Live input and compaction

Pi exposes `submitUserMessage` for a running ordinary turn. The Runner binds
each operation to its exact owner, conversation and turn, then waits for a
native acknowledgement. Neither a delivery retry nor a lost acknowledgement
starts a replacement turn. Plan and Goal turns do not expose live input.

For manual compaction the Runner opens an idle, completed Pi journal and calls
`doCompact` without executing a prompt. It accepts the new checkpoint only if
the final entry contains a non-empty native summary. If the session is too
short or already compacted, the Runner reports `not_needed` and keeps the
previous journal. A missing or invalid summary after inference still fails.
The current DeepSeek ACP adapter exposes neither session control. Queued
follow-ups remain available on all three Agents.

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
checks the Codex pin and opens and destroys real Pi and DSH sessions without
inference, using the same probes as the Worker's Agent availability check.
It also runs a DSH conversation against a loopback model fixture. All checks run as the
unprivileged task user with a read-only runtime and `noexec` temporary
storage. The DSH fixture requires text before the model completes, unique
final output, an upstream disconnect on cancellation, and continuation from
a saved checkpoint.
