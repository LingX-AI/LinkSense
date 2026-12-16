import metadata from "../package.json" with { type: "json" };

export const AI_HARNESS_VERSIONS = {
  specification: "1.0.211",
  adapters: {
    codex: "1.0.213",
    pi: "1.0.214",
    dsh: "1.0.151",
    claude: "0.3.257",
  },
  runtimes: {
    codex: "0.178.0",
    pi: "1.10.0",
    dsh: "0.3.0-rc.2",
    claude: "2.1.257",
  },
  agUi: "1.0",
} as const;

export const AGENT_RUNTIME_VERSION = {
  version: metadata.version,
  components: AI_HARNESS_VERSIONS,
} as const;
