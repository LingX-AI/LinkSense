import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";

import { restoreDshImages, saveDshImages } from "../src/dsh-images.js";

const roots: string[] = [];
async function home() {
  const path = await mkdtemp(join(tmpdir(), "dsh-test-"));
  roots.push(path);
  return path;
}
afterEach(async () => {
  for (const path of roots.splice(0)) await rm(path, { recursive: true, force: true });
});

it.each([true, false])("retains native image objects and leaves the journal intact (disk=%s)", async disk => {
  const [source, target] = await Promise.all([home(), home()]);
  const journal = "native journal\n";
  const path = disk ? join(source, "history") : undefined;
  if (path) await writeFile(path, journal);
  expect(await saveDshImages(source, path)).toBeUndefined();
  const bytes = Buffer.from("private image");
  const hash = createHash("sha256").update(bytes).digest("hex");
  const relative = join("attachments", "v1", "objects", hash.slice(0, 2));
  await mkdir(join(source, relative), { recursive: true });
  await writeFile(join(source, relative, hash), bytes);
  const images = await saveDshImages(source, path);
  expect(images).toHaveLength(1);
  if (!images) throw new Error("Missing images");
  if (disk) expect(JSON.stringify(images)).not.toContain(bytes.toString("base64"));
  await restoreDshImages(target, images, path);
  expect(await readFile(join(target, relative, hash))).toEqual(bytes);
  if (path) expect(await readFile(path, "utf8")).toBe(journal);
  await writeFile(join(source, relative, hash), "changed");
  await expect(saveDshImages(source, path)).rejects.toThrow();
});

it("refuses invalid or corrupted image descriptors", async () => {
  const root = await home();
  for (const hash of ["../private", "a".repeat(64)]) {
    await expect(restoreDshImages(root, [{ hash, size: 1, data: "AA==" }])).rejects.toThrow();
  }
});
