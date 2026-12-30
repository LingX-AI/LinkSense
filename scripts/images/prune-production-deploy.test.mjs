import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"

const root = path.resolve(import.meta.dirname, "../..")
const script = path.join(root, "deploy/docker/prune-production-deploy.sh")

function deployFixture(t) {
  const directory = mkdtempSync(path.join(tmpdir(), "linksense-deploy-prune-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const modules = path.join(directory, "node_modules")
  const store = path.join(modules, ".pnpm")
  mkdirSync(path.join(store, "node_modules"), { recursive: true })
  for (const entry of [
    "prisma@7.8.0",
    "@prisma+studio-core@0.27.3",
    "@prisma+dev@0.24.3",
    "@electric-sql+pglite@0.4.1",
    "@electric-sql+pglite-socket@0.1.1",
    "effect@3.20.0",
    "typescript@6.0.3",
    "@prisma+client@7.8.0",
    "@prisma+adapter-pg@7.8.0",
  ]) {
    mkdirSync(path.join(store, entry), { recursive: true })
  }
  symlinkSync(path.join(store, "prisma@7.8.0"), path.join(modules, "prisma"))
  symlinkSync(path.join(store, "typescript@6.0.3"), path.join(modules, "typescript"))
  symlinkSync(path.join(store, "@prisma+client@7.8.0"), path.join(modules, "client"))
  symlinkSync(path.join(store, "missing-package@1.0.0"), path.join(modules, "dangling"))
  for (const source of ["src", "test", "scripts"]) mkdirSync(path.join(directory, source))
  writeFileSync(path.join(directory, "vitest.config.ts"), "export {}\n")
  writeFileSync(path.join(directory, "package.json"), "{}\n")
  return { directory, modules, store }
}

test("production deploys drop build-time Prisma peers and dead sources but keep the client", t => {
  const { directory, modules, store } = deployFixture(t)
  const result = spawnSync("/bin/sh", [script, directory], { encoding: "utf8" })
  assert.equal(result.status, 0, result.stderr)
  for (const entry of [
    "prisma@7.8.0",
    "@prisma+studio-core@0.27.3",
    "@prisma+dev@0.24.3",
    "@electric-sql+pglite@0.4.1",
    "@electric-sql+pglite-socket@0.1.1",
    "effect@3.20.0",
    "typescript@6.0.3",
  ]) {
    assert.equal(existsSync(path.join(store, entry)), false, entry)
  }
  for (const entry of ["@prisma+client@7.8.0", "@prisma+adapter-pg@7.8.0"]) {
    assert.equal(existsSync(path.join(store, entry)), true, entry)
  }
  assert.equal(existsSync(path.join(modules, "prisma")), false)
  assert.equal(existsSync(path.join(modules, "typescript")), false)
  assert.equal(existsSync(path.join(modules, "client")), true)
  assert.equal(existsSync(path.join(modules, "dangling")), false)
  for (const source of ["src", "test", "scripts", "vitest.config.ts"]) {
    assert.equal(existsSync(path.join(directory, source)), false, source)
  }
  assert.equal(existsSync(path.join(directory, "package.json")), true)
})

test("production deploys retain the Node tokenizer and PostgreSQL compiler payloads", t => {
  const { directory, store } = deployFixture(t)
  const tokenizer = path.join(store, "gpt-tokenizer@3.4.0", "node_modules/gpt-tokenizer")
  const prisma = path.join(store, "@prisma+client@7.8.0", "node_modules/@prisma/client/runtime")
  const discarded = [
    path.join(tokenizer, "src/bpeRanks/cl100k_base.js"),
    path.join(tokenizer, "dist/cl100k_base.js"),
    path.join(tokenizer, "data/cl100k_base.tiktoken"),
    ...["cockroachdb", "mysql", "sqlite", "sqlserver"].map(provider =>
      path.join(prisma, `query_compiler_fast_bg.${provider}.wasm-base64.mjs`)),
  ]
  const retained = [
    path.join(tokenizer, "LICENSE"),
    path.join(tokenizer, "esm/bpeRanks/cl100k_base.js"),
    path.join(tokenizer, "cjs/bpeRanks/cl100k_base.js"),
    path.join(prisma, "client.js"),
    path.join(prisma, "query_compiler_fast_bg.postgresql.wasm-base64.mjs"),
  ]
  for (const entry of [...discarded, ...retained]) {
    mkdirSync(path.dirname(entry), { recursive: true })
    writeFileSync(entry, "fixture\n")
  }

  const result = spawnSync("/bin/sh", [script, directory], { encoding: "utf8" })
  assert.equal(result.status, 0, result.stderr)
  for (const entry of discarded) assert.equal(existsSync(entry), false, entry)
  for (const entry of retained) assert.equal(readFileSync(entry, "utf8"), "fixture\n", entry)
})

test("pruning removes regular pnpm shims for deleted packages and preserves working shims", t => {
  const { directory, modules, store } = deployFixture(t)
  const writeShim = (binDirectory, name, target) => {
    mkdirSync(binDirectory, { recursive: true })
    const shim = path.join(binDirectory, name)
    writeFileSync(shim, `#!/bin/sh
basedir=$(dirname "$0")
if [ -x "$basedir/node" ]; then
  exec "$basedir/node"  "$basedir/${target}" "$@"
else
  exec node  "$basedir/${target}" "$@"
fi
`, { mode: 0o755 })
    return shim
  }

  const rootBins = path.join(modules, ".bin")
  const hoistedBins = path.join(store, "node_modules", ".bin")
  const retainedBins = path.join(store, "@prisma+client@7.8.0", "node_modules", ".bin")
  const pruned = [
    writeShim(rootBins, "prisma", "../../prisma/build/index.js"),
    writeShim(rootBins, "tsc", "../typescript/bin/tsc"),
    writeShim(hoistedBins, "pglite-server", "../@electric-sql/pglite-socket/dist/scripts/server.js"),
    writeShim(retainedBins, "tsserver", "../../typescript@6.0.3/node_modules/typescript/bin/tsserver"),
  ]
  mkdirSync(path.join(store, "node_modules", "other-tool", "bin"), { recursive: true })
  writeFileSync(path.join(store, "node_modules", "other-tool", "bin", "tsc"), 'console.log("working shim")\n')
  const working = writeShim(hoistedBins, "tsc", "../other-tool/bin/tsc")

  const result = spawnSync("/bin/sh", [script, directory], { encoding: "utf8" })
  assert.equal(result.status, 0, result.stderr)
  for (const shim of pruned) assert.equal(existsSync(shim), false, shim)
  const preserved = spawnSync(working, [], { encoding: "utf8" })
  assert.equal(preserved.status, 0, preserved.stderr)
  assert.equal(preserved.stdout, "working shim\n")
})

test("production deploys reject a missing application tree", () => {
  const result = spawnSync("/bin/sh", [script, path.join(tmpdir(), "linksense-missing-deploy")], { encoding: "utf8" })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Missing node_modules/u)
})

for (const layout of ["flat", "hoisted"]) {
  test(`production pruning rejects a ${layout} dependency layout before deleting files`, t => {
    const directory = mkdtempSync(path.join(tmpdir(), "linksense-deploy-prune-"))
    t.after(() => rmSync(directory, { recursive: true, force: true }))
    const prisma = path.join(directory, "node_modules", "prisma")
    const source = path.join(directory, "src")
    mkdirSync(prisma, { recursive: true })
    mkdirSync(source)
    if (layout === "hoisted") {
      const store = path.join(directory, "node_modules", ".pnpm")
      mkdirSync(store)
      writeFileSync(path.join(store, "lock.yaml"), "lockfileVersion: '9.0'\n")
    }

    const result = spawnSync("/bin/sh", [script, directory], { encoding: "utf8" })
    assert.equal(existsSync(prisma), true)
    assert.equal(existsSync(source), true, "source removal must start only after layout validation")
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /Expected an isolated pnpm deploy/u)
  })
}

test("application Dockerfiles prune production deploys and the API baseline mounts uv", () => {
  const api = readFileSync(path.join(root, "deploy/docker/Dockerfile.api"), "utf8")
  const runner = readFileSync(path.join(root, "deploy/docker/Dockerfile.runner"), "utf8")
  const runtime = readFileSync(path.join(root, "deploy/baselines/Dockerfile.runtime"), "utf8")
  assert.match(api, /prune-production-deploy \/opt\/linksense-api/u)
  assert.match(api, /require\('\.\/dist\/generated\/prisma\/client\.js'\)/u)
  assert.match(runner, /prune-production-deploy \/opt\/linksense-runner[\s\S]*runner-runtime-smoke\.mjs/u)
  assert.match(runtime, /--mount=type=bind,from=uv,source=\/uv,target=\/usr\/local\/bin\/uv/u)
  assert.doesNotMatch(runtime, /COPY --from=uv \/uv \/usr\/local\/bin\/uv/u)
})
