import { lstat, readFile, realpath, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import {
  commonTool, HarnessCapabilityUnsupportedError, type HarnessV1, type HarnessV1PromptTurnOptions,
  type HarnessV1ResumeSessionState, type HarnessV1Session, type HarnessV1StartOptions,
} from "@ai-sdk/harness";
import {
  query, type HookCallback, type Query, type SDKResultSuccess, type SDKUserMessage,
  type SessionStore, type SessionStoreEntry,
} from "@anthropic-ai/claude-agent-sdk";
import { coreMcpServerKey, modelIdentifierSchema, reasoningEffortSchema } from "@linksense/shared";
import { z } from "zod";

import { AI_HARNESS_VERSIONS } from "./versions.js";
import { createWorkspaceSandbox } from "./workspace-sandbox.js";

const pathSchema = z.string().refine(path => isAbsolute(path) && !path.includes("\0"));
const settingsSchema = z.object({
  runtimeHome: pathSchema,
  nativeHistoryPath: pathSchema.optional(),
  readableAttachmentPaths: z.array(pathSchema).optional(),
  planToolNames: z.array(z.string().min(1)).optional(),
  collaborationMode: z.enum(["default", "plan"]).optional(),
  goal: z.strictObject({
    objective: z.string().trim().min(1).max(4_000),
    tokenBudget: z.number().int().positive().safe().nullable().optional(),
  }).optional(),
  gatewayBaseUrl: z.string().regex(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/v1$/u).refine(url => URL.canParse(url)),
  gatewayToken: z.string().regex(/^[\w-]{43}$/u),
  model: modelIdentifierSchema,
  reasoningEffort: reasoningEffortSchema,
  mcpServers: z.strictObject({
    [coreMcpServerKey]: z.strictObject({
      command: pathSchema, args: z.array(z.string()), env: z.record(z.string().min(1), z.string()),
    }),
  }).optional(),
});
export type ClaudeHarnessSettings = z.infer<typeof settingsSchema>;
type OpenClaudeSessionInput = ClaudeHarnessSettings & {
  sessionId: string;
  workspace: string;
  resumeFrom?: HarnessV1ResumeSessionState;
  signal: AbortSignal;
};

const receiptSchema = z.strictObject({
  type: z.literal("resume-session"),
  harnessId: z.literal("claude"),
  specificationVersion: z.literal("harness-v1"),
  data: z.strictObject({ sessionId: z.uuid(), historyOnDisk: z.literal(true) }),
});
const entrySchema = z.looseObject({
  type: z.string().min(1), sessionId: z.uuid(),
});

const file = z.object({ file_path: z.string() });
const search = z.object({ pattern: z.string(), path: z.string().optional(), glob: z.string().optional() });
const builtinTools = {
  read: commonTool("read", { nativeName: "Read", toolUseKind: "readonly", inputSchema: file }),
  write: commonTool("write", {
    nativeName: "Write", toolUseKind: "edit", inputSchema: file.extend({ content: z.string() }),
  }),
  edit: commonTool("edit", {
    nativeName: "Edit", toolUseKind: "edit", inputSchema: file.extend({ old_string: z.string(), new_string: z.string() }),
  }),
  glob: commonTool("glob", { nativeName: "Glob", toolUseKind: "readonly", inputSchema: search }),
  grep: commonTool("grep", { nativeName: "Grep", toolUseKind: "readonly", inputSchema: search }),
};
const mcpPrefix = `mcp__${coreMcpServerKey}__`;

// Claude may auto-approve reads before canUseTool. Check every native file
// operation in PreToolUse, including searches and the parents of new files.
async function permittedPath(
  workspace: string, name: string, input: unknown, attachments: readonly string[],
): Promise<boolean> {
  const searchTool = name === "Grep" || name === "Glob";
  const args = searchTool ? search.parse(input) : null;
  const glob = name === "Glob" ? args?.pattern : args?.glob;
  if (glob && (isAbsolute(glob) || glob.includes("..") || glob.includes("\\") || glob.startsWith("~"))) return false;
  const path = args ? args.path ?? "." : file.parse(input).file_path;
  if (!path || path.startsWith("~") || path.includes("\0")) return false;
  const target = resolve(workspace, path);
  const local = relative(workspace, target);
  if (local === ".." || local.startsWith(`..${sep}`) || isAbsolute(local)) {
    if (name !== "Read" || !attachments.includes(target)) return false;
    const info = await lstat(target);
    return info.isFile() && info.nlink === 1 && await realpath(target) === resolve(await realpath(workspace), local);
  }
  if (!local) return searchTool;
  let current = workspace;
  for (const component of local.split(sep)) {
    current = join(current, component);
    try {
      const info = await lstat(current);
      if (current === target) {
        return (searchTool && info.isDirectory()) || (info.isFile() && info.nlink === 1);
      }
      if (!info.isDirectory()) return false;
    } catch (error) {
      return name === "Write" && error instanceof Error && "code" in error && error.code === "ENOENT";
    }
  }
  return false;
}

function toolPolicy(workspace: string, tools: string[], settings: ClaudeHarnessSettings): HookCallback {
  return async input => {
    let permitted = false;
    if (input.hook_event_name === "PreToolUse") {
      const name = input.tool_name;
      if (settings.mcpServers && name.startsWith(mcpPrefix)) {
        permitted = settings.collaborationMode !== "plan" || settings.planToolNames?.includes(name) === true;
      } else if (tools.includes(name)) {
        permitted = await permittedPath(workspace, name, input.tool_input, settings.readableAttachmentPaths ?? [])
          .catch(() => false);
      }
    }
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: permitted ? "allow" : "deny" } };
  };
}

async function unsupported(): Promise<never> {
  throw new HarnessCapabilityUnsupportedError({ harnessId: "claude", message: "Unsupported Claude session operation" });
}

export function createClaude(settings?: ClaudeHarnessSettings): HarnessV1<typeof builtinTools> {
  return {
    specificationVersion: "harness-v1", harnessId: "claude", builtinTools,
    async doStart(start) {
      const parsed = settingsSchema.safeParse(settings);
      if (!parsed.success || parsed.data.model !== settings?.model) throw new Error("Invalid Claude session configuration");
      return startClaude(start, parsed.data);
    },
  };
}

export async function openClaudeSession(input: OpenClaudeSessionInput): Promise<{ session: HarnessV1Session; model: string }> {
  const session = await createClaude(input).doStart({
    sessionId: input.sessionId, sessionWorkDir: input.workspace,
    sandboxSession: createWorkspaceSandbox(input.workspace), abortSignal: input.signal,
    ...(input.resumeFrom ? { resumeFrom: input.resumeFrom } : {}),
  });
  return { session, model: input.model };
}

async function startClaude(start: HarnessV1StartOptions, settings: ClaudeHarnessSettings): Promise<HarnessV1Session> {
  const { sessionId, sessionWorkDir: workspace, abortSignal, resumeFrom } = start;
  abortSignal?.throwIfAborted();
  const { model, reasoningEffort, runtimeHome, nativeHistoryPath, mcpServers } = settings;
  const planning = settings.collaborationMode === "plan";
  if (start.continueFrom || start.permissionMode || start.builtinToolFiltering || start.headers ||
      (planning && settings.goal) || reasoningEffort === "minimal" || reasoningEffort === "ultra") return unsupported();
  if (!z.uuid().safeParse(sessionId).success || !pathSchema.safeParse(workspace).success ||
      (nativeHistoryPath && dirname(nativeHistoryPath) !== runtimeHome)) throw new Error("Invalid Claude session paths");

  // The SDK mirrors its opaque native entries. Keep a completed checkpoint
  // only after the CLI has exited and all mirror writes succeeded.
  const entries: SessionStoreEntry[] = [];
  if (resumeFrom) {
    const receipt = receiptSchema.safeParse(resumeFrom);
    if (!receipt.success || receipt.data.data.sessionId !== sessionId || !nativeHistoryPath) {
      throw new Error("Invalid Claude resume state");
    }
    const saved = z.array(entrySchema).parse(JSON.parse(await readFile(nativeHistoryPath, "utf8")));
    if (saved.some(entry => entry.sessionId !== sessionId) || !saved.some(entry => entry.type === "assistant")) {
      throw new Error("Invalid Claude transcript");
    }
    for (const entry of saved) entries.push(entry);
  }
  const initialLength = entries.length;
  const store: SessionStore = {
    async load(key) {
      if (!resumeFrom || key.sessionId !== sessionId || key.subpath) throw new Error("Invalid Claude transcript key");
      return entries;
    },
    async append(key, batch) {
      if (key.sessionId !== sessionId || key.subpath || batch.some(entry => entry.sessionId !== sessionId)) {
        throw new Error("Unexpected Claude transcript key");
      }
      for (const entry of batch) entries.push(entry);
    },
  };
  const tools = Object.values(builtinTools).flatMap(tool =>
    tool.nativeName && (!planning || tool.toolUseKind === "readonly") ? [tool.nativeName] : []);
  const controller = new AbortController();
  let send: (text?: string) => void = () => undefined;
  const prompt = new Promise<string | undefined>(resolve => { send = resolve; });
  async function* input(): AsyncGenerator<SDKUserMessage> {
    const text = await prompt;
    if (!text) return;
    // The CLI expands @file references before PreToolUse, even outside cwd.
    // Keep the exact text in adjacent blocks without enabling implicit reads.
    const content = text.split(/(?<=@)/u).map(text => ({ type: "text" as const, text }));
    yield { type: "user", message: { role: "user", content }, parent_tool_use_id: null };
  }
  abortSignal?.throwIfAborted();
  // Only the SDK's pinned optional dependency may run, never an executable
  // discovered through a user's PATH or home directory.
  const sdk = createRequire(import.meta.resolve("@anthropic-ai/claude-agent-sdk"));
  const executable = sdk.resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/claude`);
  const runtime = query({
    prompt: input(),
    options: {
      pathToClaudeCodeExecutable: executable,
      cwd: workspace, model, effort: reasoningEffort, abortController: controller,
      ...(resumeFrom ? { resume: sessionId } : { sessionId }),
      sessionStore: store, includePartialMessages: true, promptSuggestions: false,
      tools, permissionMode: "dontAsk", strictMcpConfig: true, settingSources: [], skills: [],
      extraArgs: { "disable-slash-commands": null },
      hooks: { PreToolUse: [{ hooks: [toolPolicy(workspace, tools, settings)] }] },
      env: {
        HOME: runtimeHome, TMPDIR: runtimeHome, CLAUDE_CONFIG_DIR: join(runtimeHome, ".claude"),
        PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
        ANTHROPIC_BASE_URL: new URL(settings.gatewayBaseUrl).origin,
        ANTHROPIC_AUTH_TOKEN: settings.gatewayToken, ANTHROPIC_MODEL: model,
        ANTHROPIC_DEFAULT_HAIKU_MODEL: model, ANTHROPIC_DEFAULT_SONNET_MODEL: model, ANTHROPIC_DEFAULT_OPUS_MODEL: model,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
        CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1", ENABLE_TOOL_SEARCH: "false", DISABLE_AUTOUPDATER: "1",
      },
    },
  });
  const cancel = () => { send(); controller.abort(); };
  const destroy = async () => {
    abortSignal?.removeEventListener("abort", cancel);
    cancel();
    runtime.close();
  };
  abortSignal?.addEventListener("abort", cancel, { once: true });
  try {
    await runtime.initializationResult();
    if (mcpServers) {
      // Send scoped server credentials over the SDK control pipe. Passing
      // mcpServers in query options would serialize them into CLI arguments.
      const result = await runtime.setMcpServers({ [coreMcpServerKey]: { ...mcpServers[coreMcpServerKey], type: "stdio" } });
      if (!result.added.includes(coreMcpServerKey) || Object.keys(result.errors).length) {
        throw new Error("Claude failed to install core MCP");
      }
    }
    abortSignal?.throwIfAborted();
  } catch (error) {
    await destroy();
    throw error;
  }
  let started = false;
  let completed = false;
  return {
    sessionId, isResume: !!resumeFrom,
    async doPromptTurn(options) {
      if (started || !nativeHistoryPath || typeof options.prompt !== "string" || !options.prompt ||
          (options.model !== undefined && options.model !== model) || options.tools.length || options.skills.length ||
          options.instructions || options.responseFormat?.type === "json") return unsupported();
      controller.signal.throwIfAborted();
      options.abortSignal?.throwIfAborted();
      started = true;
      options.abortSignal?.addEventListener("abort", cancel, { once: true });
      send(options.prompt);
      const done = consume(runtime, sessionId, options, controller.signal).then(() => {
        completed = entries.slice(initialLength).some(entry => entry.type === "assistant");
        if (!completed) throw new Error("Claude transcript was not saved");
      }).finally(() => options.abortSignal?.removeEventListener("abort", cancel));
      return { done, submitToolResult: unsupported };
    },
    async doStop() {
      controller.signal.throwIfAborted();
      if (!completed || !nativeHistoryPath) throw new Error("No completed Claude turn");
      await writeFile(nativeHistoryPath, JSON.stringify(entries), { mode: 0o600 });
      await destroy();
      return { type: "resume-session", harnessId: "claude", specificationVersion: "harness-v1",
        data: { sessionId, historyOnDisk: true } };
    },
    doContinueTurn: unsupported, doSuspendTurn: unsupported, doCompact: unsupported, doDetach: unsupported,
    doDestroy: destroy,
  };
}

async function consume(runtime: Query, sessionId: string, { emit }: HarnessV1PromptTurnOptions, signal: AbortSignal): Promise<void> {
  const calls = new Map<string, string>();
  let result: SDKResultSuccess | undefined;
  let textId: string | undefined;
  let index = 0;
  for await (const message of runtime) {
    signal.throwIfAborted();
    if ("session_id" in message && message.session_id !== sessionId) throw new Error("Unexpected Claude session");
    if (message.type === "system") {
      if (message.subtype === "mirror_error") throw new Error("Claude transcript failed");
      if (message.subtype === "init") {
        if (message.claude_code_version !== AI_HARNESS_VERSIONS.runtimes.claude) throw new Error("Unexpected Claude version");
        emit({ type: "stream-start", modelId: message.model });
      }
    } else if (message.type === "stream_event") {
      const event = message.event;
      if (event.type === "content_block_start" && event.content_block.type === "text") {
        textId = String(index++);
        emit({ type: "text-start", id: textId });
      } else if (event.type === "content_block_delta" && event.delta.type === "text_delta" && textId) {
        emit({ type: "text-delta", id: textId, delta: event.delta.text });
      } else if (event.type === "content_block_stop" && textId) {
        emit({ type: "text-end", id: textId });
        textId = undefined;
      }
    } else if (message.type === "assistant") {
      if (message.error || message.aborted) throw new Error("Claude assistant failed");
      for (const block of message.message.content) {
        if (block.type !== "tool_use") continue;
        const toolName = block.name.startsWith(mcpPrefix) ? "mcp" : block.name.toLowerCase();
        calls.set(block.id, toolName);
        emit({ type: "tool-call", toolName, toolCallId: block.id, providerExecuted: true, input: "{}" });
      }
    } else if (message.type === "user" && Array.isArray(message.message.content)) {
      for (const block of message.message.content) {
        if (block.type !== "tool_result") continue;
        const toolName = calls.get(block.tool_use_id);
        if (!toolName) throw new Error("Claude tool result has no matching call");
        calls.delete(block.tool_use_id);
        emit({ type: "tool-result", toolName, toolCallId: block.tool_use_id, result: {}, isError: !!block.is_error });
      }
    } else if (message.type === "result") {
      if (message.subtype !== "success" || message.is_error || result) throw new Error("Claude turn failed");
      result = message;
    }
  }
  signal.throwIfAborted();
  if (!result || calls.size || !["end_turn", "stop_sequence", "max_tokens"].includes(result.stop_reason ?? "")) {
    throw new Error("Incomplete Claude turn");
  }
  const { input_tokens: noCache, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheWrite, output_tokens } = result.usage;
  emit({
    type: "finish", finishReason: { unified: result.stop_reason === "max_tokens" ? "length" : "stop", raw: result.stop_reason ?? undefined },
    totalUsage: {
      inputTokens: { total: noCache + cacheRead + cacheWrite, noCache, cacheRead, cacheWrite },
      outputTokens: { total: output_tokens, reasoning: undefined, text: undefined },
    },
  });
}
