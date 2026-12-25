import { randomBytes, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";

import { expect, it, vi } from "vitest";

import { openAiSdkSession } from "../src/ai-sdk-session.js";

it("keeps concurrent AI SDK language-model requests on their own routes and never retries via an ambient provider", async () => {
  const previous = globalThis.AI_SDK_DEFAULT_PROVIDER;
  const routes = ["local", "server"].map((model, index) => ({
    model, sessionId: randomUUID(), workspace: tmpdir(), reasoningEffort: "low" as const,
    gatewayToken: randomBytes(32).toString("base64url"),
    gatewayBaseUrl: `http://127.0.0.1:${4100 + index}/v1`,
    signal: AbortSignal.timeout(5_000),
  }));
  const requests: string[] = [];
  vi.stubEnv("AI_GATEWAY_BASE_URL", "https://unexpected.invalid");
  vi.stubEnv("AI_GATEWAY_API_KEY", randomUUID());
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const model = new Headers(init.headers).get("ai-language-model-id");
    const route = routes.find(item => item.model === model);
    const authorized = new Headers(init.headers).get("authorization") === `Bearer ${route?.gatewayToken}`;
    requests.push(`${model} ${url} ${authorized}`);
    return new Response(null, { status: 403 });
  });
  const sessions: Awaited<ReturnType<typeof openAiSdkSession>>[] = [];
  try {
    for (const route of routes) sessions.push(await openAiSdkSession(route));
    await Promise.all(sessions.map(({ session, model }) =>
      expect(session.stream({ prompt: model, emit() {} })).rejects.toThrow()));
    expect(requests.sort()).toEqual(routes.map(route => `${route.model} ${route.gatewayBaseUrl}/v4/ai/language-model true`));
    expect(globalThis.AI_SDK_DEFAULT_PROVIDER).toBe(previous);
  } finally {
    await Promise.all(sessions.map(({ session }) => session.close()));
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
