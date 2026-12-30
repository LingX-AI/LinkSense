import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { patchToolingLibraries } from "../../deploy/docker/patch-tooling-libraries.mjs";
import { validateHeaderInventory } from "../../deploy/docker/verify-kernel-headers.mjs";

function fixture(t, version = "12.25.1") {
  const directory = mkdtempSync(path.join(tmpdir(), "linksense-tooling-security-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const source = path.join(directory, "source");
  const root = path.join(directory, "pnpm");
  const parent = path.join(root, "dist/node_modules");
  mkdirSync(parent, { recursive: true });
  writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "pnpm", version }));
  return { source, root, parent };
}

test("native pnpm is pinned and needs no bundled library replacement", (t) => {
  const { source, root } = fixture(t);
  patchToolingLibraries(source, root, "pnpm");
  assert.equal(JSON.parse(readFileSync(path.join(root, "package.json"))).version, "12.25.1");
});
test("a reintroduced bundled http-cache-semantics fails the native distribution check", (t) => {
  const { source, root, parent } = fixture(t);
  mkdirSync(path.join(parent, "http-cache-semantics"));
  assert.throws(() => patchToolingLibraries(source, root, "pnpm"));
});
test("unexpected vendor versions fail before altering installed dependencies", (t) => {
  const { source, root } = fixture(t, "10.34.6");
  assert.throws(() => patchToolingLibraries(source, root, "pnpm"));
});
test("symlinked vendor libraries cannot redirect checks outside the verified package", (t) => {
  const { source, root, parent } = fixture(t);
  const elsewhere = path.join(path.dirname(root), "elsewhere");
  mkdirSync(elsewhere);
  rmSync(parent, { recursive: true }); symlinkSync(elsewhere, parent);
  assert.throws(() => patchToolingLibraries(source, root, "pnpm"));
});

const files = Array.from({ length: 600 }, (_, index) => `/usr/include/linux/header-${index}.h`);
const regular = { mode: 0o644, isDirectory: () => false, isFile: () => true };
test("header-only evidence permits only a complete non-executable userspace header inventory", () => {
  assert.equal(validateHeaderInventory(files, () => regular, ["linux-libc-dev:amd64", "gcc"]), 600);
  for (const packages of [["linux-image-6.8.0"], ["linux-modules-6.8.0"], ["linux-headers-6.8.0"]]) {
    assert.throws(() => validateHeaderInventory(files, () => regular, packages));
  }
  assert.throws(() => validateHeaderInventory([...files, "/boot/vmlinuz"], () => regular, []));
  assert.throws(() => validateHeaderInventory(files, () => ({ ...regular, mode: 0o755 }), []));
  assert.throws(() => validateHeaderInventory(files.slice(0, 5), () => regular, []));
});

test("migration and worker inherit baselines with pinned real library replacements and verified headers", () => {
  const api = readFileSync("deploy/docker/Dockerfile.api", "utf8");
  const runner = readFileSync("deploy/docker/Dockerfile.runner", "utf8");
  const baseline = readFileSync("deploy/baselines/Dockerfile.runtime", "utf8");
  assert.match(api, /FROM \$\{BASELINE_NODE_IMAGE\} AS migration/u);
  assert.match(runner, /FROM \$\{BASELINE_WORKER_IMAGE\} AS worker/u);
  assert.match(baseline, /FROM toolchain AS tooling-security-dependencies/u);
  assert.match(baseline, /patch-tooling-libraries\.mjs[^\n]+pnpm/u);
  assert.match(baseline, /FROM node-runtime AS worker-pnpm-legacy\nARG LINKSENSE_NODE_PACKAGE_REGISTRY_URL\nRUN [^\n]+ corepack prepare pnpm@10\.34\.9 \\/u);
  assert.match(baseline, /verify-tooling-libraries\.mjs[^\n]+\/pnpm\/corepack\/v1\/pnpm\/10\.34\.9 pnpm/u);
  assert.match(baseline, /COPY --from=worker-pnpm-legacy \/pnpm\/corepack\/v1\/pnpm\/10\.34\.9 \/opt\/linksense\/tooling\/pnpm-legacy/u);
  assert.match(baseline, /pnpm list --global --json npm/u);
  assert.doesNotMatch(baseline, /pnpm root --global/u);
  assert.match(baseline, /patch-tooling-libraries\.mjs[^\n]+"\$npm_root" npm \\/u);
  assert.match(baseline, /verify-tooling-libraries\.mjs[^\n]+"\$npm_root" npm \\/u);
  assert.match(baseline, /test "\$\(npm --version\)" = "12\.2\.0"/u);
  assert.equal((baseline.match(/node \/opt\/linksense\/tooling\/verify-kernel-headers\.mjs > \/opt\/linksense\/tooling\/kernel-headers\.evidence\.json/gu) ?? []).length, 1);
});
