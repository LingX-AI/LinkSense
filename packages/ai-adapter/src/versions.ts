import metadata from "../package.json" with { type: "json" };

export const AI_HARNESS_VERSIONS = {
  specification: "1.0.209",
  adapters: {
    codex: "1.0.211",
    pi: "1.0.212",
    dsh: "1.0.149",
    claude: "0.3.257",
  },
  runtimes: {
    codex: "0.177.4",
    pi: "1.10.0",
    dsh: "0.2.2-rc.5",
    claude: "2.1.257",
  },
  agUi: "1.0",
} as const;

export const AGENT_RUNTIME_VERSION = {
  version: metadata.version,
  components: AI_HARNESS_VERSIONS,
} as const;
