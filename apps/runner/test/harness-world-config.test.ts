import { describe, expect, it } from "vitest";

import {
  HarnessWorldConfigurationError,
  loadHarnessWorldSettings,
  parseHarnessWorldEncryptionKeys,
} from "../src/harness/world-config.js";
import { loadSupervisorSettingsFromEnv } from "../src/controller/harness-supervisor.js";

const key = Buffer.alloc(32, 7).toString("base64");
const keys = (entries: unknown) => JSON.stringify(entries);
const now = new Date("2026-12-21T12:00:00.000Z");

function env(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    WORKFLOW_POSTGRES_URL: "postgresql://world:world@127.0.0.1:5432/world",
    WORKFLOW_POSTGRES_ENCRYPTION_KEYS: keys([
      { id: "k1", from: "2020-01-01T00:00:00.000Z", key },
    ]),
    DATABASE_URL: "postgresql://build:build@127.0.0.1:5432/build",
    ...overrides,
  };
}

describe("durable harness world configuration", () => {
  it("requires a non-empty JSON key ring with an active base64 32-byte key", () => {
    expect(() => parseHarnessWorldEncryptionKeys(undefined, now)).toThrow(
      HarnessWorldConfigurationError,
    );
    expect(() => parseHarnessWorldEncryptionKeys("[]", now)).toThrow(
      HarnessWorldConfigurationError,
    );
    expect(() =>
      parseHarnessWorldEncryptionKeys(
        keys([{ id: "k1", from: "2020-01-01T00:00:00.000Z", key: "short" }]),
        now,
      ),
    ).toThrow(HarnessWorldConfigurationError);
    expect(() =>
      parseHarnessWorldEncryptionKeys(
        keys([
          { id: "k1", from: "2020-01-01T00:00:00.000Z", key },
          { id: "k1", from: "2021-01-01T00:00:00.000Z", key },
        ]),
        now,
      ),
    ).toThrow(HarnessWorldConfigurationError);
    expect(() =>
      parseHarnessWorldEncryptionKeys(
        keys([{ id: "future", from: "2027-01-01T00:00:00.000Z", key }]),
        now,
      ),
    ).toThrow(HarnessWorldConfigurationError);
  });

  it("loads validated settings and rejects reusing the business database", () => {
    const settings = loadHarnessWorldSettings(env(), now);
    expect(settings).toMatchObject({
      connectionString: "postgresql://world:world@127.0.0.1:5432/world",
      deploymentId: "linksense-harness-v1",
      queueConcurrency: 10,
      maxPoolSize: 12,
    });
    const sameDatabase = env({
      WORKFLOW_POSTGRES_URL: "postgresql://build:build@127.0.0.1:5432/build",
    });
    expect(() => loadHarnessWorldSettings(sameDatabase, now)).toThrow(
      /must not reuse the business DATABASE_URL/u,
    );
    expect(() =>
      loadHarnessWorldSettings(env({ LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID: "postgres" }), now),
    ).toThrow(HarnessWorldConfigurationError);
    expect(
      loadHarnessWorldSettings(env({ WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "4" }), now)
        .queueConcurrency,
    ).toBe(4);
    expect(() =>
      loadHarnessWorldSettings(env({ WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "0" }), now),
    ).toThrow(/WORKFLOW_POSTGRES_WORKER_CONCURRENCY/u);
    expect(() =>
      loadHarnessWorldSettings(env({ WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "51" }), now),
    ).toThrow(/WORKFLOW_POSTGRES_WORKER_CONCURRENCY/u);
  });

  it("treats an unconfigured controller as opt-in and rejects partial configuration", () => {
    expect(loadSupervisorSettingsFromEnv({ DATABASE_URL: "postgresql://db" }, now)).toBeNull();
    expect(() =>
      loadSupervisorSettingsFromEnv(
        { WORKFLOW_POSTGRES_URL: "postgresql://world:world@127.0.0.1:5432/world" },
        now,
      ),
    ).toThrow(/Incomplete durable harness configuration/u);
  });

  it("blocks the Compose business database without requiring its credentials", () => {
    const businessIdentity = {
      DATABASE_URL: undefined,
      LINKSENSE_BUSINESS_POSTGRES_URL: "postgresql://postgres:5432/linksense",
    };
    for (const url of [
      "postgresql://world:world@postgres/%6Cinksense",
      "postgresql://world:world@external-db:5450/linksense?host=postgres&port=5432",
    ]) {
      const configuration = env({ ...businessIdentity, WORKFLOW_POSTGRES_URL: url });
      expect(() => loadHarnessWorldSettings(configuration, now)).toThrow(/must not reuse the business DATABASE_URL/u);
      expect(() => loadSupervisorSettingsFromEnv(configuration, now)).toThrow(/must not reuse the business DATABASE_URL/u);
    }
    expect(
      loadHarnessWorldSettings(
        env({
          ...businessIdentity,
          WORKFLOW_POSTGRES_URL: "postgresql://world:world@postgres/linksense_world",
        }),
        now,
      ).connectionString,
    ).toBe("postgresql://world:world@postgres/linksense_world");
  });
});
