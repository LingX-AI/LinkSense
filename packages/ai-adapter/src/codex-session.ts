import { lstat, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { HarnessCapabilityUnsupportedError } from "@ai-sdk/harness";
import type { HarnessV2 } from "@ai-sdk/harness";
import type { Context, ToolSet } from "@ai-sdk/provider-utils";
import { createAiSdkBuiltinTools } from "@ai-sdk/harness-ai-sdk/builtin-tools";
import { HarnessAgent, type BuiltinToolApprovalPolicy } from "@ai-sdk/harness/agent";
import {
  createCodex,
  type CodexHarnessSettings,
} from "@ai-sdk/harness-codex";
import { harnessSessionDataDirectoryPathV2, readWorkDirSkillsV2 } from "@ai-sdk/harness/utils";
import { conversationFormToolTimeoutSeconds, coreMcpServerKey, harnessCapabilityTools, modelAutoCompactTokenLimitFor, organizationMemoryToolNames } from "@linksense/shared";
import type { CoreMcpServer } from "./core-mcp-tools.js";
import { z } from "zod";

import {
  durableSessionUnauthorizedError,
  type DurableHarnessAgent,
  type DurableHarnessSessionContextBase,
  type DurableHarnessWorld,
} from "./durable-agent.js";
import {
  durableBuiltinToolApprovalPolicy,
  mergeHarnessInstructions,
  openHarnessV2Session,
  sessionConfigurationSchema,
  type HarnessTurn,
  type SessionInput,
} from "./harness-v2-session.js";
import {
  createWorkspaceSandbox,
  maxCodexReadableFileBytes,
  nativeWindowsPath,
  readBoundedSandboxFile,
} from "./workspace-sandbox.js";

// Dynamic tools are fixed at thread/start. At thread/resume the adapter
// enables native MCP only for tools absent from the saved thread.
function codexResumeTools(server: CoreMcpServer & { cwd: string } | {
  url: string;
  http_headers: Readonly<Record<string, string>>;
}, planning: boolean, organizationMemoryEnabled: boolean) {
  const capabilities = planning ? [] : Object.values(harnessCapabilityTools);
  const enabledTools = planning ? [] : ["request_user_form", "view_image", ...capabilities];
  if (organizationMemoryEnabled) {
    enabledTools.push(organizationMemoryToolNames.full, organizationMemoryToolNames.entry);
    if (!planning) enabledTools.push(organizationMemoryToolNames.propose);
  }
  if (!enabledTools.length) return {};
  return {
    mcp_servers: {
      [coreMcpServerKey]: {
        ...server,
        enabled_tools: enabledTools,
        // Match host-tool admission on old threads. Only the turn-scoped Worker can authorize a call.
        ...(!planning ? { tools: Object.fromEntries(capabilities.map(name => [name, { approval_mode: "approve" }])) } : {}),
        required: true,
        tool_timeout_sec: conversationFormToolTimeoutSeconds,
      },
    },
  };
}

export type CodexSessionInput = SessionInput & {
  instructions?: string;
  disableBuiltinTools?: true;
  inheritProcessEnvironment?: boolean;
  validateWorkDirSkills?: readonly string[];
  modelAutoCompactTokenLimit?: number;
  toolEnvironment?: { PATH: string; BASH_ENV?: string };
};

const codexConfigurationSchema = sessionConfigurationSchema.extend({
  instructions: z.string().min(1).max(24_000).optional(),
  disableBuiltinTools: z.literal(true).optional(),
  inheritProcessEnvironment: z.boolean().optional(),
  validateWorkDirSkills: z.array(z.string().min(1).max(160)).max(20).optional(),
  modelAutoCompactTokenLimit: z.number().int().positive().safe().optional(),
  toolEnvironment: z.strictObject({
    PATH: z.string().min(1),
    BASH_ENV: z.string().refine(isAbsolute).optional(),
  }).optional(),
});

const readFileInput = z.strictObject({
  path: z.string().min(1).max(4096).refine(value => !value.includes("\0")),
  startLine: z.number().int().positive().safe().optional(),
  lineCount: z.number().int().positive().max(2_000).optional(),
});

function isWithinRoot(relativePath: string): boolean {
  return relativePath !== ".." && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath);
}

async function createCodexFileReader(
  sandbox: ReturnType<typeof createWorkspaceSandbox>,
  workspace: string,
  attachmentPaths: readonly string[],
) {
  if (!(await lstat(workspace)).isDirectory()) throw new Error("Invalid task workspace");
  const realWorkspace = await realpath(workspace);
  const attachments = new Map<string, string>();
  for (const attachmentPath of attachmentPaths) {
    const attachment = resolve(attachmentPath);
    let commonRoot = workspace;
    let suffix = relative(commonRoot, attachment);
    while (!isWithinRoot(suffix)) {
      const parent = dirname(commonRoot);
      if (parent === commonRoot) throw new Error("Invalid task attachment path");
      commonRoot = parent;
      suffix = relative(commonRoot, attachment);
    }
    // The task's configured path may include an operator-owned alias (for example /var on macOS).
    const target = resolve(await realpath(commonRoot), suffix);
    attachments.set(attachment, target);
    attachments.set(target, target);
  }

  const boundedSandbox: typeof sandbox = {
    ...sandbox,
    async readTextFile({ path, abortSignal }) {
      abortSignal?.throwIfAborted();
      const absolute = resolve(workspace, process.platform === "win32" ? nativeWindowsPath(path) : path);
      const fromWorkspace = relative(workspace, absolute);
      let target = attachments.get(absolute);
      if (!target && isWithinRoot(fromWorkspace)) target = resolve(realWorkspace, fromWorkspace);
      if (!target && isWithinRoot(relative(realWorkspace, absolute))) target = absolute;
      if (!target || await realpath(target).catch(() => null) !== target) {
        throw new Error("File is unavailable in this task");
      }
      return (await readBoundedSandboxFile(target, maxCodexReadableFileBytes, abortSignal)).toString("utf8");
    },
  };

  const readFile = createAiSdkBuiltinTools().readFile;
  const execute = readFile.execute;
  if (!execute) throw new Error("Codex file reader is unavailable");
  return {
    ...readFile,
    execute(args, options) {
      readFileInput.parse(args);
      return execute(args, { ...options, experimental_sandbox: boundedSandbox });
    },
  } satisfies typeof readFile;
}

export const DURABLE_CODEX_AGENT_ID = "linksense-codex-v1";

export type DurableCodexSessionContext = DurableHarnessSessionContextBase & {
  readonly instructions?: string | undefined;
  readonly contextWindow?: number | undefined;
  readonly modelAutoCompactTokenLimit?: number | undefined;
};

export type DurableCodexCallOptions = { sessionId: string };
export type DurableCodexAgent = DurableHarnessAgent;

const durableCodexReadFileContextSchema = z.strictObject({
  workspace: z.string().min(1),
  readableAttachmentPaths: z.array(z.string().min(1)),
});

function createDurableCodexReadFileTool() {
  const readFile = createAiSdkBuiltinTools().readFile;
  const execute = readFile.execute;
  if (!execute) throw new Error("Codex file reader is unavailable");
  type Execute = NonNullable<typeof readFile.execute>;
  return {
    ...readFile,
    contextSchema: durableCodexReadFileContextSchema,
    async execute(args: Parameters<Execute>[0], options: Parameters<Execute>[1]) {
      const { path } = readFileInput.parse(args);
      const context = durableCodexReadFileContextSchema.parse(options.context);
      const target = resolve(context.workspace, path);
      if (!isWithinRoot(relative(context.workspace, target)) &&
          !context.readableAttachmentPaths.includes(target)) {
        throw new Error("File is unavailable in this task");
      }
      // Only the Worker can validate links, file identity and size on its filesystem.
      return await execute(args, options);
    },
  } as unknown as typeof readFile;
}

/**
 * Builds the stable Codex durable Agent. Model, gateway lease, approval
 * policy, attachment fence, instructions and context-window settings are all
 * resolved from the persisted session id for every turn.
 */
export function createDurableCodexAgent(options: {
  world: DurableHarnessWorld;
  resolveContext: (
    sessionId: string,
  ) => DurableCodexSessionContext | undefined | Promise<DurableCodexSessionContext | undefined>;
}): DurableCodexAgent {
  const requireContext = async (sessionId: string): Promise<DurableCodexSessionContext> => {
    const context = await options.resolveContext(sessionId);
    if (!context) throw durableSessionUnauthorizedError(sessionId);
    return context;
  };
  const readFileTool = createDurableCodexReadFileTool();
  return new HarnessAgent<HarnessV2, ToolSet, Context, never, DurableCodexCallOptions>({
    id: DURABLE_CODEX_AGENT_ID,
    world: options.world,
    harness: createCodex({
      webSearch: false,
      codexConfig: async ({ sessionId }) => {
        const context = await requireContext(sessionId);
        const limit = context.modelAutoCompactTokenLimit ??
          (context.contextWindow === undefined
            ? undefined
            : modelAutoCompactTokenLimitFor(context.contextWindow));
        const core = context.mcpServers?.[coreMcpServerKey];
        return {
          ...(core && !context.disableBuiltinTools
            ? codexResumeTools({ url: core.url, http_headers: core.headers ?? {} },
                context.collaborationMode === "plan", context.organizationMemoryEnabled === true)
            : {}),
          ...(context.contextWindow === undefined
            ? {}
            : { model_context_window: context.contextWindow }),
          ...(limit === undefined
            ? {}
            : {
                model_auto_compact_token_limit: limit,
                model_auto_compact_token_limit_scope: "total",
              }),
        };
      },
    }),
    getSandboxSession: async ({ sandboxId }) =>
      (await requireContext(sandboxId)).getSandbox(sandboxId),
    callOptionsSchema: z.object({ sessionId: z.uuid() }),
    auth: async ({ sessionId }) => {
      const context = await requireContext(sessionId);
      return {
        mode: "direct" as const,
        provider: "openai",
        env: {
          OPENAI_BASE_URL: context.gatewayBaseUrl,
          OPENAI_API_KEY: context.gatewayToken,
        },
      };
    },
    prepareCall: async ({ options, ...rest }) => {
      const context = await requireContext(options.sessionId);
      if (context.reasoningEffort === "ultra") {
        throw unsupported("Codex does not support the ultra reasoning level");
      }
      const planning = context.collaborationMode === "plan";
      if (planning && context.goal) {
        throw unsupported("A Codex planning turn cannot execute a goal");
      }
      const approvalPolicy = context.approvalPolicy ??
        await durableBuiltinToolApprovalPolicy({
          planning,
          readableAttachmentPaths: context.readableAttachmentPaths,
          denied: context.disableBuiltinTools,
          codex: true,
        });
      const sandbox = await context.getSandbox(context.sandboxId ?? "");
      const defaultWorkDir =
        sandbox !== null && typeof sandbox === "object" && "defaultWorkingDirectory" in sandbox &&
        typeof (sandbox as { defaultWorkingDirectory?: unknown }).defaultWorkingDirectory === "string"
          ? (sandbox as { defaultWorkingDirectory: string }).defaultWorkingDirectory
          : ".";
      const workspace = context.workspace ?? defaultWorkDir;
      const activeTools = context.disableBuiltinTools
        ? []
        : planning
          ? ["readFile"]
          : ["shell", "apply_patch", "readFile"];
      return {
        ...rest,
        model: context.model,
        reasoning: context.reasoningEffort,
        instructions: mergeHarnessInstructions(context.instructions),
        activeTools: activeTools as never,
        toolsContext: {
          readFile: {
            workspace,
            readableAttachmentPaths: [...(context.readableAttachmentPaths ?? [])],
          },
        },
        builtinToolApprovalPolicy: approvalPolicy,
        ...(context.mcpServers === undefined ? {} : { mcpServers: context.mcpServers }),
      };
    },
    tools: { readFile: readFileTool },
    builtinToolApprovalPolicy: { status: "denied" },
    sandboxConfig: { workDir: "." },
  });
}

export async function openCodexSession(
  input: CodexSessionInput,
): Promise<{ session: HarnessTurn; model: string }> {
  input.signal.throwIfAborted();
  const parsed = codexConfigurationSchema.safeParse(input);
  if (!parsed.success) throw new Error("Invalid Codex session configuration");
  const configuration = parsed.data;
  const {
    sessionId,
    workspace,
    runtimeHome,
    gatewayBaseUrl,
    gatewayToken,
    model,
    reasoningEffort,
  } = configuration;
  if (configuration.collaborationMode === "plan" && configuration.goal) {
    throw unsupported("A Codex planning turn cannot execute a goal");
  }
  if (reasoningEffort === "ultra") {
    throw unsupported("Codex does not support the ultra reasoning level");
  }
  const toolEnvironment = configuration.toolEnvironment === undefined
    ? undefined
    : {
        PATH: configuration.toolEnvironment.PATH,
        ...(configuration.toolEnvironment.BASH_ENV === undefined
          ? {}
          : { BASH_ENV: configuration.toolEnvironment.BASH_ENV }),
      };
  const sandbox = createWorkspaceSandbox(
    workspace,
    "Task workspace",
    sessionId,
    {
      ...(configuration.runtimeHome === undefined
        ? {}
        : {
            processEnvironment: {
              ...input.host?.environment,
              HOME: configuration.runtimeHome,
            },
          }),
      ...(configuration.inheritProcessEnvironment === undefined
        ? {}
        : {
            inheritProcessEnvironment:
              configuration.inheritProcessEnvironment,
          }),
      modelGatewayBaseUrl: gatewayBaseUrl,
      bashPath: input.host?.bashPath,
      ...(input.host?.devServer ? { devServer: input.host.devServer } : {}),
      ...(toolEnvironment === undefined ? {} : { toolEnvironment }),
    },
  );
  if (configuration.validateWorkDirSkills !== undefined) {
    const available = await readWorkDirSkillsV2({
      sandboxSession: sandbox,
      directoryPaths: [".agents/skills"],
      abortSignal: input.signal,
    });
    const names = new Set(
      (available[".agents/skills"] ?? []).map((skill) => skill.name),
    );
    if (configuration.validateWorkDirSkills.some((name) => !names.has(name))) {
      throw new Error("Selected harness Skill is unavailable");
    }
  }
  const { contextWindow, modelAutoCompactTokenLimit } = configuration;
  const limit = modelAutoCompactTokenLimit ??
    (contextWindow === undefined ? undefined : modelAutoCompactTokenLimitFor(contextWindow));
  const server = configuration.mcpServers?.[coreMcpServerKey];
  const core = input.resumeFrom !== undefined && !configuration.disableBuiltinTools &&
    !input.host && server && "command" in server && server;
  const codexSettings: CodexHarnessSettings = {
    webSearch: false,
    ...(contextWindow === undefined && limit === undefined && !configuration.disableBuiltinTools && !core ? {} : {
      codexConfig: {
        ...(configuration.disableBuiltinTools && {
          "features.shell_tool": false,
          "features.shell_snapshot": false,
        }),
        ...(core ? codexResumeTools({ ...core, cwd: workspace }, configuration.collaborationMode === "plan",
          core.env.LINKSENSE_ORGANIZATION_MEMORY_ENABLED === "true") : {}),
        ...(contextWindow === undefined ? {} : { model_context_window: contextWindow }),
        ...(limit === undefined ? {} : {
          model_auto_compact_token_limit: limit,
          model_auto_compact_token_limit_scope: "total",
        }),
      },
    }),
  };
  const attachmentPaths = configuration.readableAttachmentPaths ?? [];
  const approvalPolicy: BuiltinToolApprovalPolicy = configuration.disableBuiltinTools || configuration.collaborationMode === "plan"
    ? { status: "denied" }
    : attachmentPaths.length > 0
      // Codex's native shell can modify an attachment through its writable parent directory.
      ? { status: "denied", overrides: { fileEdits: { status: "denied", rules: [{ path: "$WORKDIR/**", status: "approved" }] } } }
      : { status: "approved" };
  // Codex fixes host tools at thread creation. Register the reader before a later turn switches to Plan.
  const readTools = configuration.disableBuiltinTools
    ? {}
    : { readFile: await createCodexFileReader(sandbox, workspace, attachmentPaths) };
  return openHarnessV2Session({
    harnessId: "codex",
    configuration,
    input,
    sandbox,
    approvalPolicy,
    transcriptDir: runtimeHome && join(harnessSessionDataDirectoryPathV2({
      homeDir: runtimeHome, sessionId, relativePath: "codex-home",
    }), "sessions"),
    createAgent(mcpTools, approvalPolicy) {
      return new HarnessAgent<HarnessV2, ToolSet>({
        harness: createCodex(codexSettings),
        auth: {
          mode: "direct",
          provider: "openai",
          env: {
            OPENAI_BASE_URL: gatewayBaseUrl,
            OPENAI_API_KEY: gatewayToken,
          },
        },
        getSandboxSession: async () => sandbox,
        instructions: mergeHarnessInstructions(configuration.instructions),
        model,
        ...(reasoningEffort === undefined ? {} : { reasoning: reasoningEffort }),
        ...(input.host?.skills?.length ? { skills: input.host.skills } : {}),
        tools: { ...mcpTools, ...readTools },
        builtinToolApprovalPolicy: approvalPolicy,
        sandboxConfig: { workDir: ".", ...(input.host && { trustPolicy: {} }) },
      });
    },
  });
}

function unsupported(message: string): HarnessCapabilityUnsupportedError {
  return new HarnessCapabilityUnsupportedError({
    harnessId: "codex",
    message,
  });
}
