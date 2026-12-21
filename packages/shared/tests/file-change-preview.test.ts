import { describe, expect, it } from "vitest";
import { isSensitiveFileChangePath } from "../src/index.js";

describe("sensitive file change previews", () => {
  it("recognizes Windows trailing dots and spaces in directories and file names", () => {
    expect(isSensitiveFileChangePath("work\\.SSH . .\\config")).toBe(true);
    expect(isSensitiveFileChangePath("work/cert.PEM . . ")).toBe(true);
    expect(isSensitiveFileChangePath(".envrc. ")).toBe(true);
  });

  it("keeps interior spaces and dots distinct from a trailing suffix", () => {
    expect(isSensitiveFileChangePath("work/.ssh notes/config")).toBe(false);
    expect(isSensitiveFileChangePath("work/cert.pem" + " .".repeat(16_384) + "txt")).toBe(false);
  });
});
