import { tmpdir } from "node:os";
import { join } from "node:path";
import { modelAutoCompactContextRatio } from "@linksense/shared";
import { expect, it } from "vitest";
import { z } from "zod";

import { readDshCompaction, toolProfile } from "../src/dsh-session.js";

const profileSchema = z.array(z.object({
  insert: z.array(z.object({
    id: z.string(),
    name: z.string(),
    config: z.record(z.string(), z.unknown()).optional(),
  })),
}));

const root = join(tmpdir(), "linksense-dsh-profile");
const base = {
  sessionId: "00000000-0000-4000-8000-000000000000",
  workspace: join(root, "workspace"),
  runtimeHome: join(root, "runtime"),
  bootstrapDir: join(root, "bootstrap"),
  gatewayBaseUrl: "http://127.0.0.1:4321/v1",
  gatewayToken: "a".repeat(43),
  model: "vendor/model",
};

function profile(desktop: boolean, contextWindow: number, maxOutputTokens?: number) {
  const parsed = profileSchema.parse(JSON.parse(toolProfile(
    {
      ...base,
      contextWindow,
      maxOutputTokens,
      ...(desktop
        ? { desktopApproval: { url: "http://127.0.0.1:4322/approval", token: "b".repeat(43) } }
        : {}),
    },
    join(root, "sessions"),
    undefined,
  )));
  const first = parsed[0];
  if (first === undefined) throw new Error("Missing DSH profile");
  return first.insert;
}

it("mounts DSH compaction plugins with the shared threshold when desktop approvals are enabled", () => {
  const rows = profile(true, 200_000);
  const prunerIndex = rows.findIndex(row => row.name === "@deepseek-ai/dsh-compaction-tool-result-pruner");
  const basicIndex = rows.findIndex(row => row.name === "@deepseek-ai/dsh-compaction-basic");
  expect(prunerIndex).toBeGreaterThanOrEqual(0);
  expect(basicIndex).toBeGreaterThan(prunerIndex);
  expect(rows[basicIndex]?.config).toEqual({
    thresholdRatio: modelAutoCompactContextRatio,
    headroomTokens: 1024,
    maxTokens: 16_384,
    retainTokens: 20_000,
  });
  expect(rows.some(row => row.name === "@deepseek-ai/dsh-command-compact")).toBe(false);
});

it("keeps DSH compaction retention below the threshold for small context windows", () => {
  const rows = profile(true, 32_000);
  const basic = rows.find(row => row.name === "@deepseek-ai/dsh-compaction-basic");
  const threshold = Math.floor(Math.min(
    32_000 * modelAutoCompactContextRatio,
    32_000 - 16_384 - 1024,
  ));
  const retainTokens = basic?.config?.retainTokens;
  expect(typeof retainTokens).toBe("number");
  expect(retainTokens).toBeGreaterThan(0);
  expect(retainTokens).toBeLessThan(threshold);
  expect(basic?.config?.maxTokens).toBe(7_296);
});

it("uses the configured model output limit for requests and the compaction reserve", () => {
  const rows = profile(true, 32_000, 24_000);
  const provider = rows.find(row => row.id === "llm-pi-ai");
  expect(provider?.config?.providers).toMatchObject({
    linksense: { models: [{ contextWindow: 32_000, maxTokens: 24_000 }] },
  });
  expect(rows.find(row => row.id === "compaction-basic")?.config).toMatchObject({
    maxTokens: 3_488,
    retainTokens: 3_488,
  });
});

it.each([
  { desktop: true, supportsImageInput: true, input: ["text"], maxTokens: 16_384 },
  { desktop: false, supportsImageInput: undefined, input: ["text", "image"], maxTokens: 32_000 },
  { desktop: false, supportsImageInput: false, input: ["text"], maxTokens: 32_000 },
])("reports the model modalities for desktop=$desktop and image support=$supportsImageInput", ({
  desktop, supportsImageInput, input, maxTokens,
}) => {
  const [profile] = profileSchema.parse(JSON.parse(toolProfile({
    ...base,
    contextWindow: 32_000,
    supportsImageInput,
    ...(desktop ? { desktopApproval: { url: "http://127.0.0.1:4322/approval", token: "b".repeat(43) } } : {}),
  }, join(root, "sessions"), "previous-model")));
  expect(profile?.insert.some(row => row.id === "attachment-local")).toBe(!desktop);
  expect(profile?.insert.find(row => row.id === "llm-pi-ai")?.config?.providers).toMatchObject({
    linksense: {
      models: [base.model, "previous-model"].map(id => ({
        id,
        contextWindow: 32_000,
        maxTokens,
        input,
      })),
    },
  });
});

it("omits DSH compaction plugins when the window cannot fit the output reserve", () => {
  const rows = profile(true, 16_000);
  expect(rows.some(row => row.name.includes("compaction"))).toBe(false);
});

it("does not mount DSH compaction plugins without desktop token metering", () => {
  const rows = profile(false, 200_000);
  expect(rows.some(row => row.name.includes("compaction"))).toBe(false);
});

it("reads DSH compaction updates from ACP session info metadata", () => {
  expect(readDshCompaction({
    sessionUpdate: "session_info_update",
    _meta: { linksense: { contextCompacted: { id: "compact-1" } } },
  })).toEqual({ type: "compaction", toolCallId: "dsh-compaction-compact-1" });
  expect(readDshCompaction({
    sessionUpdate: "usage_update",
    used: 10,
    size: 100,
  })).toBeNull();
  expect(readDshCompaction({
    sessionUpdate: "session_info_update",
    _meta: { linksense: { contextCompacted: { id: "" } } },
  })).toBeNull();
});
