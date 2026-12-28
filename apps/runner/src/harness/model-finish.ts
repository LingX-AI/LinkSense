import { rm } from "node:fs/promises";
import { join } from "node:path";
import { harnessFinishReasonSchema, type HarnessFinishReason } from "@linksense/shared";
import { z } from "zod";
import { assertTaskDirectoryParents } from "../workspace/workspace-manager.js";
import { readPrivateRegularFile, writeSharedRegularFileAtomically } from "../workspace/filesystem.js";

// The gateway runs in the Worker, the durable stream reader in the Controller.
// Carry only a bounded reason across this boundary. A successful next request
// clears the preceding incomplete step. Normal turns perform no marker writes.
export function modelFinishReceipt(
  directory: string, leaseId: string, options: { root?: string; recovering?: boolean } = {},
) {
  const file = join(directory, "harness-finish-" + z.uuid().parse(leaseId) + ".json");
  let marked = options.recovering === true;
  return {
    async record(reason: HarnessFinishReason): Promise<void> {
      if (reason === "stop") {
        if (marked) await rm(file, { force: true });
        marked = false;
        return;
      }
      await writeSharedRegularFileAtomically(file, JSON.stringify(reason), 0o600);
      marked = true;
    },
    async read(): Promise<HarnessFinishReason | undefined> {
      if (options.root) await assertTaskDirectoryParents(options.root, file);
      const value = await readPrivateRegularFile(file, 128);
      return value === null ? undefined : harnessFinishReasonSchema.parse(JSON.parse(value));
    },
    async clear(): Promise<void> {
      await rm(file, { force: true });
    },
  };
}
