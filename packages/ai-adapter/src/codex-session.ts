import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { HarnessCapabilityUnsupportedError } from "@ai-sdk/harness";
import type { HarnessV2 } from "@ai-sdk/harness";
import type { ToolSet } from "@ai-sdk/provider-utils";
import { createAiSdkBuiltinTools } from "@ai-sdk/harness-ai-sdk/builtin-tools";
import { HarnessAgent, type BuiltinToolApprovalPolicy } from "@ai-sdk/harness/agent";
import {
  createCodex,
  type CodexHarnessSettings,
} from "@ai-sdk/harness-codex";
import { harnessSessionDataDirectoryPathV2, readWorkDirSkillsV2 } from "@ai-sdk/harness/utils";
import { modelAutoCompactTokenLimitFor } from "@linksense/shared";
import { z } from "zod";

import {
  openHarnessV2Session,
  sessionConfigurationSchema,
  type HarnessTurn,
  type SessionInput,
} from "./harness-v2-session.js";
import { createWorkspaceSandbox } from "./workspace-sandbox.js";
import { fromWindowsSandboxPath } from "./desktop-sandbox-path.js";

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

// The official reader loads the source before it applies its line limits.
const maxReadableFileBytes = 512 * 1024;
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
      const absolute = resolve(workspace, process.platform === "win32" ? fromWindowsSandboxPath(path) : path);
      const fromWorkspace = relative(workspace, absolute);
      let target = attachments.get(absolute);
      if (!target && isWithinRoot(fromWorkspace)) target = resolve(realWorkspace, fromWorkspace);
      if (!target && isWithinRoot(relative(realWorkspace, absolute))) target = absolute;
      if (!target || await realpath(target).catch(() => null) !== target) {
        throw new Error("File is unavailable in this task");
      }
      const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const [info, current, canonical] = await Promise.all([file.stat(), lstat(target), realpath(target)]);
        if (!info.isFile() || info.nlink !== 1 || !current.isFile() || current.nlink !== 1 ||
          canonical !== target || info.dev !== current.dev || info.ino !== current.ino) {
          throw new Error("File is unavailable in this task");
        }
        if (info.size > maxReadableFileBytes) throw new Error("File exceeds the Codex read limit");
        const chunks: Buffer[] = [];
        for await (const chunk of file.createReadStream({
          autoClose: false,
          end: maxReadableFileBytes,
          ...(abortSignal === undefined ? {} : { signal: abortSignal }),
        })) chunks.push(chunk);
        const bytes = Buffer.concat(chunks);
        if (bytes.length > maxReadableFileBytes) throw new Error("File exceeds the Codex read limit");
        return bytes.toString("utf8");
      } finally {
        await file.close();
      }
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
  const codexSettings: CodexHarnessSettings = {
    webSearch: false,
    ...(contextWindow === undefined && limit === undefined && !configuration.disableBuiltinTools ? {} : {
      codexConfig: {
        ...(configuration.disableBuiltinTools && {
          "features.shell_tool": false,
          "features.shell_snapshot": false,
        }),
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
        ...(configuration.instructions && { instructions: configuration.instructions }),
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
