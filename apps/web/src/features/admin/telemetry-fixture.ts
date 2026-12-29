import type { TelemetryStatus } from "@linksense/shared"

export const telemetryFixture: TelemetryStatus = {
  disabled: false,
  enabled: false,
  invite: false,
  status: "off",
  last_success_at: null,
  revision: 1,
  preview: {
    id: null,
    version: "v0.3.16",
    edition: "full",
    os: "unknown",
    arch: "arm64",
  },
}
