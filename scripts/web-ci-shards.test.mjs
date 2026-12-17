import assert from "node:assert/strict"
import test from "node:test"
import { webShards } from "../apps/web/ci-shards.mjs"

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
