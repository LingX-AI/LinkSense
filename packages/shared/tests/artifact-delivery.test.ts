import { describe, expect, it } from "vitest";
import { artifactReference } from "../src/artifact-delivery.js";
import { supportedLocales } from "../src/common.js";
import { localizedErrorMessage } from "../src/locale-messages.js";
import { harnessToolFieldsSchema } from "../src/events.js";

describe("artifact delivery references", () => {
  it("has a user-facing delivery error in every locale", () => {
    const labels = supportedLocales.map(locale => localizedErrorMessage("ARTIFACT_DELIVERY_FAILED", locale));
    expect(labels.every(text => text && !text.includes("ARTIFACT_DELIVERY_FAILED"))).toBe(true);
    expect(new Set(labels).size).toBe(supportedLocales.length);
  });

  it("matches normalized retry paths without exposing paths or matching a different conversation", () => {
    const ref = artifactReference("session", "site/index.html");
    expect(ref.key).toMatch(/^[a-f0-9]{64}$/u);
    expect(artifactReference("session", "site/index.html", true)).toEqual({ ...ref, web_bundle: true });
    expect(harnessToolFieldsSchema.safeParse({ artifact_ref: { ...ref, display_name: "/private/index.html" } }).success).toBe(false);
    expect(ref).toEqual(artifactReference("session", "./site/index.html"));
    expect(ref).not.toEqual(artifactReference("other", "site/index.html"));
    expect(ref).not.toEqual(artifactReference("session", "site/other.html"));
    expect(harnessToolFieldsSchema.safeParse({ artifact_ref: "private/index.html" }).success).toBe(false);
    expect(harnessToolFieldsSchema.safeParse({ artifact_failure: "raw provider error" }).success).toBe(false);
  });
});
