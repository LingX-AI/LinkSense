import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

const migrationUrl = new URL(
  "../../../prisma/migrations/20261221120000_add_harness_session_bindings/migration.sql",
  import.meta.url,
);

describe("harness session binding migration", () => {
  it("adds only binding storage with the expected unique and lookup constraints", async () => {
    const sql = await readFile(migrationUrl, "utf8");

    expect(sql).toContain('CREATE TABLE "harness_session_bindings"');
    expect(sql).toContain(
      'CONSTRAINT "harness_session_bindings_pkey" PRIMARY KEY ("conversation_id", "runtime_generation", "harness")',
    );
    expect(sql).toContain(
      'CREATE UNIQUE INDEX "harness_session_bindings_run_id_key" ON "harness_session_bindings"("run_id")',
    );
    expect(sql).toContain(
      'CREATE INDEX "harness_session_bindings_owner_phase_updated_idx"',
    );
    expect(sql).toContain(
      'CREATE INDEX "harness_session_bindings_phase_updated_idx"',
    );
    expect(sql).toContain(
      'CONSTRAINT "harness_session_bindings_phase_check" CHECK',
    );
    expect(sql).toContain(
      'CONSTRAINT "harness_session_bindings_revision_check" CHECK ("revision" >= 1)',
    );
  });

  it("is additive, uses no foreign keys, and does not touch existing tables", async () => {
    const sql = await readFile(migrationUrl, "utf8");

    expect(sql).not.toMatch(/\b(?:DROP|TRUNCATE|DELETE|UPDATE|ALTER)\b/iu);
    expect(sql).not.toMatch(/\b(?:REFERENCES|FOREIGN\s+KEY)\b/iu);
    expect(sql).not.toMatch(/"harness_session_bindings"\[\s*\]/u);
  });
});