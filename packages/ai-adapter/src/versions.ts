import metadata from "../package.json" with { type: "json" };

/** Agent runtimes distributed as signed archives; AI SDK ships in the Runner. */
export const PACKAGED_AGENT_KINDS = ["codex", "pi", "dsh", "claude"] as const;

export const AI_HARNESS_VERSIONS = {
  specification: "2.0.9",
  adapters: {
    codex: "2.0.9",
    pi: "2.0.9",
    dsh: "1.0.161",
    claude: "2.0.9",
    "ai-sdk": "1.0.9",
  },
  runtimes: {
    codex: "0.179.0",
    pi: "1.10.0",
    dsh: "0.3.0-rc.4",
    claude: "2.1.353",
    "ai-sdk": "7.1.16",
  },
  agUi: "1.0",
} as const;

export const AGENT_RUNTIME_VERSION = {
  version: metadata.version,
  components: AI_HARNESS_VERSIONS,
} as const;
