import { createHash } from "node:crypto";
import { normalize } from "node:path";
import type { ArtifactReference } from "./events.js";

/** Correlation only. Never authorize a file by this value or publish the tool's input path. */
export function artifactReference(conversationId: string, workspaceRelativePath: string, webBundle = false): ArtifactReference {
  const key = createHash("sha256")
    .update(conversationId).update("\0").update(normalize(workspaceRelativePath))
    .digest("hex");
  return { key, ...(webBundle ? { web_bundle: true } : {}) };
}
