import { describe, expect, it, vi } from "vitest";

import {
  assistantTodoReadCoreMcpModule,
  assistantTodoWriteCoreMcpModule,
} from "../src/mcp/core-services/assistant-service.js";
import {
  coreMcpToolNamesFor,
  createCoreMcpRegistry,
} from "../src/mcp/core-service-registry.js";

const id = "10000000-0000-4000-8000-000000000001";
const token = "assistant-test-token-".repeat(3);

function environment(mode: "default" | "plan" = "default") {
  return {
    LINKSENSE_PERSONAL_ASSISTANT_ENABLED: "true",
    LINKSENSE_ASSISTANT_ENDPOINT: "https://runner.example.test/mcp-assistant/task/execute",
    LINKSENSE_ASSISTANT_TOKEN: token,
    LINKSENSE_COLLABORATION_MODE: mode,
    LINKSENSE_CONVERSATION_ID: id,
    LINKSENSE_FILE_SERVICE_ENDPOINT: "http://127.0.0.1:4000/register-artifact",
    LINKSENSE_FILE_SERVICE_TOKEN: token,
    LINKSENSE_FORM_SERVICE_ENDPOINT: "http://127.0.0.1:4000/form",
    LINKSENSE_FORM_SERVICE_TOKEN: token,
    LINKSENSE_IMAGE_GENERATION_ENDPOINT: "http://127.0.0.1:4000/generate",
    LINKSENSE_IMAGE_GENERATION_TOKEN: token,
    LINKSENSE_KNOWLEDGE_SEARCH_ENDPOINT: "http://127.0.0.1:4000/search",
    LINKSENSE_KNOWLEDGE_SEARCH_TIMEOUT_MS: "200000",
    LINKSENSE_KNOWLEDGE_SERVICE_TOKEN: token,
    LINKSENSE_SKILL_CREATOR_ENDPOINT: "http://127.0.0.1:4000/skill",
    LINKSENSE_SKILL_CREATOR_TOKEN: token,
    LINKSENSE_WEB_SEARCH_ENDPOINT: "http://127.0.0.1:4000/web-search",
    LINKSENSE_WEB_SEARCH_TOKEN: token,
    LINKSENSE_CURRENT_USER_ENDPOINT: "http://127.0.0.1:4000/current-user",
    LINKSENSE_CURRENT_USER_TOKEN: token,
  };
}

function fixture(response: unknown, status = 200) {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
    new Response(JSON.stringify(response), { status }),
  );
  const modules = [assistantTodoReadCoreMcpModule, assistantTodoWriteCoreMcpModule].map(
    (definition) => definition.create({
      workspaceRoot: "/unused",
      environment: environment(),
      fetch,
    }),
  );
  const call = (toolName: string, argumentsValue: unknown) => {
    const module = modules.find((candidate) => candidate.tools.some((tool) => tool.name === toolName));
    if (!module) throw new Error(`missing test tool ${toolName}`);
    return module.callTool({ toolName, argumentsValue, signal: new AbortController().signal });
  };
  return { fetch, call, modules };
}

describe("Core personal assistant todo tools", () => {
  it("registers four tools and exposes writes only in Default mode", () => {
    expect(coreMcpToolNamesFor("default", environment())).toEqual(expect.arrayContaining([
      "assistant_todo_list",
      "assistant_todo_create",
      "assistant_todo_update",
      "assistant_todo_complete",
    ]));
    expect(coreMcpToolNamesFor("plan", environment("plan"))).toContain("assistant_todo_list");
    expect(coreMcpToolNamesFor("plan", environment("plan"))).not.toContain("assistant_todo_create");
    expect(coreMcpToolNamesFor("default", {
      ...environment(),
      LINKSENSE_PERSONAL_ASSISTANT_ENABLED: "false",
    })).not.toContain("assistant_todo_list");
  });

  it("maps tool calls to explicit operations and preserves caller cancellation", async () => {
    const f = fixture({ operation: "list", items: [] });
    const controller = new AbortController();
    const module = f.modules[0]!;
    await module.callTool({
      toolName: "assistant_todo_list",
      argumentsValue: { status: "pending", limit: 20 },
      signal: controller.signal,
    });
    const [, options] = f.fetch.mock.calls[0]!;
    const signal = options?.signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    controller.abort();
    expect(signal?.aborted).toBe(true);
    expect(f.fetch.mock.calls[0]?.[0]).toBe("https://runner.example.test/mcp-assistant/task/execute");
    expect(options?.headers).toMatchObject({ authorization: `Bearer ${token}` });
    expect(JSON.parse(String(f.fetch.mock.calls[0]?.[1]?.body))).toEqual({
      operation: "list",
      status: "pending",
      limit: 20,
    });
  });

  it("preserves the create/update/complete contracts", async () => {
    const f = fixture({ operation: "complete", todo: null });
    await f.call("assistant_todo_create", { title: "Review", priority: "high" });
    await f.call("assistant_todo_update", { todo_id: id, status: "pending" });
    await f.call("assistant_todo_complete", { todo_id: id });
    expect(f.fetch.mock.calls.map(([, options]) => JSON.parse(String(options?.body)))).toEqual([
      { operation: "create", title: "Review", priority: "high" },
      { operation: "update", todo_id: id, status: "pending" },
      { operation: "complete", todo_id: id },
    ]);
  });

  it("redacts malformed upstream responses and returns structured errors", async () => {
    const malformed = fixture({ secret: "private-upstream-value" });
    const result = await malformed.call("assistant_todo_list", {});
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).not.toContain("private-upstream-value");

    const failed = fixture({ code: "FORBIDDEN", retryable: false }, 403);
    expect(await failed.call("assistant_todo_list", {})).toMatchObject({
      isError: true,
      content: [{ type: "text", text: JSON.stringify({ code: "FORBIDDEN", retryable: false }) }],
    });
  });

  it("rejects unexpected input before network access", async () => {
    const f = fixture(null);
    expect(await f.call("assistant_todo_list", { owner_id: id })).toMatchObject({ isError: true });
    expect(f.fetch).not.toHaveBeenCalled();
  });

  it("does not instantiate disabled modules in the actual registry", () => {
    const registry = createCoreMcpRegistry({
      environment: {
        ...environment(),
        LINKSENSE_PERSONAL_ASSISTANT_ENABLED: "false",
      },
    });
    expect(registry.tools.map((tool) => tool.name)).not.toContain("assistant_todo_list");
    expect(registry.modules.map((module) => module.key)).not.toContain("assistant_todos_read");
  });
});
