import { readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

import {
  createACP,
  type ACPHarnessSettings,
  type ACPToolCall,
} from "@ai-sdk/harness-acp";
import { commonTool, type HarnessV1, type HarnessV1Bootstrap } from "@ai-sdk/harness";
import { isRecord, tool } from "@ai-sdk/provider-utils";
import { z } from "zod";

import { AI_HARNESS_VERSIONS } from "./versions.js";

const packageJson = readFileSync(
  new URL("./dsh-bridge/package.json", import.meta.url),
  "utf8",
);
const pnpmLockYaml = readFileSync(
  new URL("./dsh-bridge/pnpm-lockfile.yaml", import.meta.url),
  "utf8",
);
const pnpmWorkspaceYaml = readFileSync(
  new URL("./dsh-bridge/pnpm-workspace.yaml", import.meta.url),
  "utf8",
);
const runtimePatches = ["dsh-acp", "dsh-mcp-client"].map(component => {
  const name = `@deepseek-ai__${component}@${AI_HARNESS_VERSIONS.runtimes.dsh}.patch`;
  return { name, content: readFileSync(new URL(`./dsh-bridge/${name}`, import.meta.url), "utf8") };
});
const bridgeName = "bridge.mjs";
export const dshCloseReceiptName = "dsh-closed-session";
export const dshCompletedSessionEnvironment = "LINKSENSE_DSH_COMPLETED_SESSION_ID";
const sourceBindHost = 'host: "0.0.0.0"';
const sourceStopHook = "onStop: () => session == null ? {} : { sessionId: session.sessionId },";
const sourceRelayShutdownHook = "await mcpEndpoint?.close();\n\t\t\t\tawait closeServer({ server });";
const sourceStartHook = "await runBridge({\n\tbridgeType,\n\tbridgeStateDir,";
const sourceExitHook = "\t\t\tsession?.dispose();\n\t\t\tconnection?.close();\n\t\t\tchild?.kill();\n\t\t\tprocess.exit(0);";
const sourceColdRestoreHook = '} else if (start.recoveryMode?.type === "cold-restore") {\n\t\trecoveredSessionId = start.recoveryMode.acpSessionId;';

/**
 * The ACP bridge maps native calls to shared tool names where available.
 * DSH's multi-file patch has its own input format and keeps its native name.
 */
const dshBuiltinTools = {
  read: commonTool("read", {
    nativeName: "read",
    toolUseKind: "readonly",
    inputSchema: z.object({ file_path: z.string() }),
  }),
  write: commonTool("write", {
    nativeName: "write",
    toolUseKind: "edit",
    inputSchema: z.object({ file_path: z.string(), content: z.string() }),
  }),
  edit: commonTool("edit", {
    nativeName: "edit",
    toolUseKind: "edit",
    inputSchema: z.object({
      file_path: z.string(),
      old_string: z.string(),
      new_string: z.string(),
      replace_all: z.boolean().optional(),
    }),
  }),
  apply_patch: {
    ...tool({ inputSchema: z.object({ input: z.string() }), outputSchema: z.unknown() }),
    toolUseKind: "edit",
  },
  bash: commonTool("bash", {
    nativeName: "bash",
    toolUseKind: "bash",
    inputSchema: z.object({ command: z.string() }),
  }),
  grep: commonTool("grep", {
    nativeName: "grep",
    toolUseKind: "readonly",
    inputSchema: z.object({ pattern: z.string() }),
  }),
  glob: commonTool("glob", {
    nativeName: "glob",
    toolUseKind: "readonly",
    inputSchema: z.object({ pattern: z.string() }),
  }),
} as const;

type FixedDshSettings =
  | "args"
  | "executable"
  | "harnessId"
  | "isMcpToolCall"
  | "modelMapping"
  | "resolveHostToolCall"
  | "source";

export type DshHarnessSettings = Omit<
  ACPHarnessSettings,
  FixedDshSettings
>;

export function createDsh(
  settings: DshHarnessSettings = {},
  profile: "acp" | "linksense" = "acp",
): HarnessV1<Record<never, never>> {
  const harness = createACP({
    ...settings,
    builtinTools: dshBuiltinTools,
    harnessId: "dsh",
    source: {
      type: "npm-locked",
      packageJson,
      pnpmLockYaml,
      pnpmWorkspaceYaml,
    },
    executable: "dsh",
    args: ["--profile", profile],
    modelMapping: {
      type: "session-config-option",
      path: "model",
    },
    isMcpToolCall: isDshMcpToolCall,
    resolveHostToolCall: ({ toolCall, serverName, toolNames }) => {
      const publicName = toolCall.name ?? toolCall.title;
      const prefix = `mcp__${serverName}__`;
      if (!publicName.startsWith(prefix)) return undefined;
      const toolName = publicName.slice(prefix.length);
      if (!toolNames.includes(toolName) || !isRecord(toolCall.rawInput)) {
        return undefined;
      }
      return { toolName, input: toolCall.rawInput };
    },
  });
  return {
    ...harness,
    async getBootstrap(options) {
      const recipe = await harness.getBootstrap?.(options);
      if (!recipe) throw new Error("DSH bootstrap is missing");
      return configureBridge(recipe);
    },
  };
}

function configureBridge(recipe: HarnessV1Bootstrap): HarnessV1Bootstrap {
  const bridge = recipe.files.find(({ path }) => basename(path) === bridgeName);
  if (!bridge) throw new Error("DSH bridge asset is missing");
  const local = replaceBridgeHook(bridge.content, sourceBindHost, 'host: "127.0.0.1"');
  // HarnessV1 doStop only waits for bridge exit. Explicitly acknowledge DSH's native log flush.
  const durable = replaceBridgeHook(local, sourceStopHook, `onStop: async () => {
    if (!session || !connection) return {};
    const { sessionId } = session;
    try {
      await connection.agent.request(acp.methods.agent.session.close, { sessionId });
      await writeFile(path.join(bridgeStateDir, "${dshCloseReceiptName}"), sessionId, { mode: 0o600, flag: "wx" });
    } catch {
      // Without a receipt, LinkSense must not replace the preceding checkpoint.
    }
    return { sessionId };
  },`);
  // Keep DSH in the Runner's process group, but reap the direct child before bridge exit.
  const reapable = replaceBridgeHook(durable, sourceStartHook, `let reaping = false;
function reapDshChild() {
  if (reaping) return;
  reaping = true;
  session?.dispose();
  connection?.close();
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) process.exit(0);
  child.once("close", () => process.exit(0));
  setTimeout(() => child.kill("SIGKILL"), 250).unref();
  child.kill("SIGTERM");
}
process.once("SIGTERM", reapDshChild);
${sourceStartHook}`);
  const stopped = replaceBridgeHook(reapable, sourceExitHook, "\t\t\treapDshChild();");
  // On bridge exit the private tool relay has finished serving MCP, but its
  // client can reconnect before server.close(). Stop listening first, then
  // release those sockets so exit need not wait for the native one-second timer.
  const closed = replaceBridgeHook(stopped, sourceRelayShutdownHook, `await mcpEndpoint?.close();
        const relayClosed = closeServer({ server });
        server.closeAllConnections();
        await relayClosed;`);
  const desktop = replaceBridgeHook(closed,
    "child = spawn(bridgeConfiguration.agent.command, [...bridgeConfiguration.agent.args], {",
    `const desktop = env.LINKSENSE_DSH_DESKTOP === "1";
    const executable = desktop ? process.execPath : bridgeConfiguration.agent.command;
    const args = desktop
      ? [fileURLToPath(new URL("./node_modules/@deepseek-ai/dsh/lib/bin.js", import.meta.url)), ...bridgeConfiguration.agent.args]
      : bridgeConfiguration.agent.args;
    child = spawn(executable, [...args], {`);
  // A completed private journal can resume through native ACP with freshly
  // authorized MCP servers. It has no Vercel host tools or in-flight turn.
  const content = replaceBridgeHook(desktop, sourceColdRestoreHook, `} else if (start.recoveryMode?.type === "cold-restore" || env.${dshCompletedSessionEnvironment} != null) {
    recoveredSessionId = start.recoveryMode?.type === "cold-restore"
      ? start.recoveryMode.acpSessionId
      : env.${dshCompletedSessionEnvironment};`);
  return {
    ...recipe,
    files: [
      ...recipe.files.map((file) => file === bridge ? { ...file, content } : file),
      ...runtimePatches.map(patch => ({ path: `${recipe.bootstrapDir}/${patch.name}`, content: patch.content })),
    ],
  };
}

function replaceBridgeHook(content: string, binding: string, replacement: string): string {
  const index = content.indexOf(binding);
  if (index < 0 || index !== content.lastIndexOf(binding)) {
    throw new Error("DSH ACP bridge asset changed; verify the pinned adapter");
  }
  return content.replace(binding, replacement);
}

/** Materialize locked source at image build time, never from a turn. */
export async function writeDshBootstrap(bootstrapDir: string): Promise<void> {
  const recipe = await createDsh().getBootstrap?.({});
  if (!recipe) throw new Error("DSH bootstrap is missing");
  await mkdir(bootstrapDir, { recursive: true });
  await Promise.all(recipe.files.map(({ path, content }) =>
    writeFile(join(bootstrapDir, basename(path)), content),
  ));
}

export async function assertDshRuntime(bootstrapDir: string): Promise<void> {
  const recipe = await createDsh().getBootstrap?.({});
  const bridge = recipe?.files.find(({ path }) => basename(path) === bridgeName);
  const installed = z.object({ version: z.literal(AI_HARNESS_VERSIONS.runtimes.dsh) });
  const [bridgeContent, manifest] = await Promise.all([
    readFile(join(bootstrapDir, bridgeName), "utf8"),
    readFile(join(bootstrapDir, "node_modules/@deepseek-ai/dsh/package.json"), "utf8"),
  ]);
  if (!bridge || bridgeContent !== bridge.content || !installed.safeParse(JSON.parse(manifest)).success) {
    throw new Error("DSH runtime does not match the pinned bootstrap");
  }
}

function isDshMcpToolCall(toolCall: ACPToolCall): boolean {
  return (toolCall.name ?? toolCall.title).startsWith("mcp__");
}
