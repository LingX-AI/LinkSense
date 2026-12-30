import assert from "node:assert/strict"
import { resolve } from "node:path"
import test from "node:test"
import { webShards } from "../../apps/web/ci-shards.mjs"

const files = (projectName, count) => Array.from({ length: count }, (_, i) => ({ projectName, file: `/${projectName}/${i}.test.ts` }))

test("no affected files and small PRs use the existing Web runner", () => {
  assert.deepEqual(webShards([]), [])
  assert.deepEqual(webShards([...files("application", 1), ...files("components", 1)]), [])
  assert.deepEqual(webShards(files("node", 48)), [])
})

test("shard only the affected suites and cap full runs at the same 2+4 split as main", () => {
  assert.deepEqual(webShards([...files("node", 15), ...files("components", 20), ...files("shared-components", 14)]), [
    { suite: "components", shard: "1/2" }, { suite: "components", shard: "2/2" },
  ])
  const expected = [
    { suite: "application", shard: "1/2" }, { suite: "application", shard: "2/2" },
    { suite: "components", shard: "1/4" }, { suite: "components", shard: "2/4" },
    { suite: "components", shard: "3/4" }, { suite: "components", shard: "4/4" },
  ]
  for (const count of [192, 473]) {
    assert.deepEqual(webShards([...files("application", 37), ...files("components", count)]), expected)
  }
})

test("never emit test paths or unknown projects into the job matrix", () => {
  assert.throws(() => webShards([{ projectName: "unexpected", file: "/a" }]))
  assert.throws(() => webShards({ error: "No data" }))
  assert.throws(() => webShards([{ projectName: "node" }]))
  const entries = files("application", 17)
  entries[0].file = "x\nshards=[]"
  assert.deepEqual(webShards(entries), [
    { suite: "application", shard: "1/2" }, { suite: "application", shard: "2/2" },
  ])
})

test("shards separate measured slow files and keep every project/file pair exactly once", async () => {
  const { default: Sequencer } = await import("../../apps/web/ci-test-sequencer.ts")
  const root = resolve("apps/web")
  const spec = (name, file) => ({ project: { name, config: { root } }, moduleId: resolve(root, file) })
  const slowest = spec("components", "src/features/admin/model-channel-editors.test.tsx")
  const secondSlowest = spec("components", "src/pages/conversation-pages.test.tsx")
  const oddFile = "src/test name [$()].test.tsx\n"
  const entries = [
    spec("components", oddFile), spec("shared-components", oddFile),
    slowest, secondSlowest, spec("node", "src/b.test.ts"), spec("node", "src/a.test.ts"),
  ]
  const shard = (index, input) => new Sequencer({ config: { shard: { index, count: 2 } } }).shard(input)
  const [first, second] = await Promise.all([shard(1, entries), shard(2, entries)])
  assert.ok(first.includes(slowest))
  assert.ok(second.includes(secondSlowest))
  assert.equal(first.length + second.length, entries.length)
  assert.deepEqual(new Set([...first, ...second]), new Set(entries))
  assert.deepEqual(await shard(1, entries.toReversed()), first)
  assert.deepEqual(await shard(2, entries.toReversed()), second)
  assert.deepEqual(await shard(1, []), [])
})

test("untimed DOM files account for per-file worker overhead across projects", async () => {
  const { default: Sequencer } = await import("../../apps/web/ci-test-sequencer.ts")
  const root = resolve("apps/web")
  const entries = ["components", ...Array(4).fill("shared-components"), ...Array(4).fill("node")].map((name, index) => ({
    project: { name, config: { root } },
    moduleId: resolve(root, `src/unmeasured-${index}.test.ts`),
  }))
  const shards = await Promise.all([1, 2].map(index =>
    new Sequencer({ config: { shard: { index, count: 2 } } }).shard(entries),
  ))
  assert.deepEqual(shards.map(shard => shard.filter(file => file.project.name !== "node").length).sort(), [2, 3])
})
