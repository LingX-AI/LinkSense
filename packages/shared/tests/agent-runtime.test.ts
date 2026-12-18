import { describe, expect, it } from "vitest";
import { agentRuntimeVersionSchema } from "../src/index.js";

const agents = { codex: "0.170.1", pi: "1.9.0", dsh: "0.2.2-rc.5" };
const legacy = {
  version: "0.3.0",
  components: { specification: "1.0.0", adapters: agents, runtimes: agents, agUi: "1.0" },
};

describe("optional Agent runtime components", () => {
  it("preserves signed three-Agent metadata", () => {
    expect(agentRuntimeVersionSchema.parse(legacy)).toStrictEqual(legacy);
  });

  it.each([
    ["claude", "0.3.257", "2.1.257"],
    ["ai-sdk", "1.0.6", "7.1.14"],
  ] as const)("requires complete %s metadata when present", (kind, adapter, runtime) => {
    const adapters = { ...agents, [kind]: adapter };
    const runtimes = { ...agents, [kind]: runtime };
    const current = {
      version: "0.4.0",
      components: { ...legacy.components, adapters, runtimes },
    };
    expect(agentRuntimeVersionSchema.parse(current)).toStrictEqual(current);
    for (const change of [
      { adapters },
      { runtimes },
      { adapters, runtimes: { ...runtimes, [kind]: "latest" } },
      { adapters, runtimes: { ...runtimes, unknown: "1.2" } },
    ]) {
      const input = { ...legacy, components: { ...legacy.components, ...change } };
      expect(agentRuntimeVersionSchema.safeParse(input).success).toBe(false);
    }
  });
});
