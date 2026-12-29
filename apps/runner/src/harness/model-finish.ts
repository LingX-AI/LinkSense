import { rm } from "node:fs/promises";
import { join } from "node:path";
import { harnessFinishReasonSchema, modelGatewayFailureCodeSchema } from "@linksense/shared";
import { z } from "zod";
import { assertTaskDirectoryParents } from "../workspace/workspace-manager.js";
import { readPrivateRegularFile, writeSharedRegularFileAtomically } from "../workspace/filesystem.js";

// The gateway runs in the Worker, the durable stream reader in the Controller.
// Only a bounded reason or a public failure code may cross this boundary.
// A successful next request clears the preceding diagnosis, including after
// native context compaction. Normal turns perform no marker writes.
const outcome = harnessFinishReasonSchema.or(modelGatewayFailureCodeSchema);
type ModelOutcome = z.infer<typeof outcome>;

export function modelFinishReceipt(
  directory: string, leaseId: string, options: { root?: string; recovering?: boolean } = {},
) {
  const file = join(directory, "harness-finish-" + z.uuid().parse(leaseId) + ".json");
  let marked = options.recovering === true;
  return {
    async record(reason: ModelOutcome): Promise<void> {
      if (reason === "stop") {
        if (marked) await rm(file, { force: true });
        marked = false;
        return;
      }
      await writeSharedRegularFileAtomically(file, JSON.stringify(outcome.parse(reason)), 0o600);
      marked = true;
    },
    async read(): Promise<ModelOutcome | undefined> {
      if (options.root) await assertTaskDirectoryParents(options.root, file);
      const value = await readPrivateRegularFile(file, 128);
      return value === null ? undefined : outcome.parse(JSON.parse(value));
    },
    async clear(): Promise<void> {
      await rm(file, { force: true });
    },
  };
}
