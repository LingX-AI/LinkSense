import { appendFileSync, readFileSync } from "node:fs"
import { z } from "zod"

const files = z.array(z.object({
  projectName: z.enum(["application", "components", "shared-components", "node"]),
  file: z.string().min(1),
}))

export function webShards(input) {
  const tests = files.parse(input)
  const application = tests.filter(test => test.projectName === "application").length
  const components = tests.length - application
  // PR #174 took ~5 s per application file and ~1.6 s per other file.
  // Target roughly 75 s per runner and never exceed main's parallelism.
  if (application / 15 + components / 48 <= 1) return []
  const shards = []
  function add(suite, count) {
    for (let i = 1; i <= count; i++) shards.push({ suite, shard: `${i}/${count}` })
  }
  add("application", Math.min(2, Math.ceil(application / 15)))
  add("components", Math.min(4, Math.ceil(components / 48)))
  return shards
}

if (import.meta.main) {
  const input = JSON.parse(readFileSync(process.argv[2], "utf8"))
  appendFileSync(process.env.GITHUB_OUTPUT, `shards=${JSON.stringify(webShards(input))}\n`)
}
