import { readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

import {
  createACP,
  type ACPHarnessSettings,
  type ACPToolCall,
} from "@ai-sdk/harness-acp";
import type { HarnessV1, HarnessV1Bootstrap } from "@ai-sdk/harness";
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
const acpPatchName = `@deepseek-ai__dsh-acp@${AI_HARNESS_VERSIONS.runtimes.dsh}.patch`;
const acpPatch = readFileSync(new URL(`./dsh-bridge/${acpPatchName}`, import.meta.url), "utf8");
const bridgeName = "bridge.mjs";
export const dshCloseReceiptName = "dsh-closed-session";
const sourceBindHost = 'host: "0.0.0.0"';
const sourceStopHook = "onStop: () => session == null ? {} : { sessionId: session.sessionId },";
const sourceStartHook = "await runBridge({\n\tbridgeType,\n\tbridgeStateDir,";
const sourceExitHook = "\t\t\tsession?.dispose();\n\t\t\tconnection?.close();\n\t\t\tchild?.kill();\n\t\t\tprocess.exit(0);";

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
  profile: "acp" | "linksense-text" = "acp",
): HarnessV1<Record<never, never>> {
  const harness = createACP({
    ...settings,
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
  const content = replaceBridgeHook(reapable, sourceExitHook, "\t\t\treapDshChild();");
  return {
    ...recipe,
    files: [
      ...recipe.files.map((file) => file === bridge ? { ...file, content } : file),
      { path: `${recipe.bootstrapDir}/${acpPatchName}`, content: acpPatch },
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
