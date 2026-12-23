import { describe, expect, it, vi } from "vitest";

import {
  initializeHarnessWorld,
  main,
} from "../src/harness/world-init.js";
import { loadHarnessWorldSettings } from "../src/harness/world-config.js";

const key = Buffer.alloc(32, 9).toString("base64");
const now = new Date("2026-12-21T12:00:00.000Z");

function env(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    DATABASE_URL: "postgresql://linksense:business-secret@postgres:5432/linksense",
    WORKFLOW_POSTGRES_URL:
      "postgresql://linksense_world:world-secret@postgres:5432/linksense_world",
    WORKFLOW_POSTGRES_ENCRYPTION_KEYS: JSON.stringify([
      { id: "world-1", from: "2020-01-01T00:00:00.000Z", key },
    ]),
    LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID: "linksense-harness-v1",
    ...overrides,
  };
}

describe("durable harness world initialization", () => {
  it("applies official migrations once to the configured dedicated database", async () => {
    const migrate = vi.fn(async () => ({ applied: ["0001", "0002"] }));
    const result = await initializeHarnessWorld(env(), { migrate, now: () => now });
    expect(migrate).toHaveBeenCalledTimes(1);
    expect(migrate).toHaveBeenCalledWith(
      "postgresql://linksense_world:world-secret@postgres:5432/linksense_world",
    );
    expect(result).toEqual({
      database: "linksense_world",
      deploymentId: "linksense-harness-v1",
      appliedMigrations: 2,
    });
    expect(JSON.stringify(result)).not.toContain("secret");
  });

  it("refuses the business database even when the World role differs", async () => {
    const migrate = vi.fn(async () => ({ applied: [] }));
    await expect(
      initializeHarnessWorld(
        env({
          WORKFLOW_POSTGRES_URL:
            "postgresql://different_role:other@POSTGRES:5432/linksense",
        }),
        { migrate, now: () => now },
      ),
    ).rejects.toThrow(/must not reuse the business DATABASE_URL/u);
    expect(migrate).not.toHaveBeenCalled();
  });

  it("rejects transaction pooling hints and partial configuration", async () => {
    expect(() =>
      loadHarnessWorldSettings(
        env({ WORKFLOW_POSTGRES_URL: "postgresql://w:p@db:5432/world?pgbouncer=true" }),
        now,
      ),
    ).toThrow(/transaction pooling/u);
    expect(() =>
      loadHarnessWorldSettings(
        env({ WORKFLOW_POSTGRES_URL: "postgresql://w:p@db:5432/world?pool_mode=transaction" }),
        now,
      ),
    ).toThrow(/transaction pooling/u);
    await expect(
      initializeHarnessWorld(env({ WORKFLOW_POSTGRES_ENCRYPTION_KEYS: undefined }), {
        migrate: vi.fn(async () => ({ applied: [] })),
        now: () => now,
      }),
    ).rejects.toThrow(/WORKFLOW_POSTGRES_ENCRYPTION_KEYS/u);
  });

  it("does not leak connection details through the one-shot CLI logger", async () => {
    const info = vi.fn();
    const error = vi.fn();
    const migrate = vi.fn(async () => {
      throw Object.assign(new Error("connect postgresql://linksense_world:world-secret@postgres/linksense_world failed"), { code: "ECONNREFUSED" });
    });
    await expect(
      main(env(), { info, error } as never, { migrate, now: () => now }),
    ).rejects.toThrow(/world-secret/u);
    expect(info).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(
      { errorClass: "Error", errorCode: "ECONNREFUSED" },
      "durable harness world initialization failed",
    );
    expect(JSON.stringify(error.mock.calls)).not.toContain("world-secret");
  });
});
