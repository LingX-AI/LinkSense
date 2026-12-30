import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { baselineFingerprint, baselineInputs, readBaseline, validateMaintenanceProof } from "../../deploy/baselines/tools/baseline-images.mjs"
import { checkBaselineDockerDefaults } from "../images/baseline-adoption.mjs"
import { sourceFingerprint } from "../source-fingerprint.mjs"

const root = resolve(import.meta.dirname, "../..")
const lock = "deploy/baselines/images.lock.json"
const docling = [
  "deploy/hardened/Dockerfile.docling",
  "deploy/hardened/patch-docling-ocr-diagnostics.py",
  "deploy/hardened/patch-docling-rq.py",
  "deploy/hardened/verify-docling-runtime.py",
]

// The installer smoke rebuilds only one baseline service. All other recipes
// must still match the recorded source. Never produce an adoptable descriptor.
export function inspectDoclingCandidate(recorded, directory = root) {
  const baseline = readBaseline(join(directory, lock), recorded)
  assert.equal(sourceFingerprint(directory, baselineInputs, docling), sourceFingerprint(recorded, baselineInputs, docling),
    "Baseline inputs outside Docling changed. The installer preview cannot verify those images.")
  const changedInputs = docling.filter(name => {
    const data = readFileSync(join(directory, name))
    const previous = join(recorded, name)
    return !existsSync(previous) || !data.equals(readFileSync(previous))
  })
  const upstream = JSON.parse(readFileSync(join(directory, "deploy/baselines/upstream-images.json"), "utf8")).DOCLING
  assert.match(upstream, /^quay\.io\/docling-project\/docling-serve-cpu:v[\d.]+@sha256:[a-f0-9]{64}$/u)
  const defaults = readFileSync(join(directory, docling[0]), "utf8").match(/^ARG UPSTREAM_IMAGE=.*$/gmu)
  assert.deepEqual(defaults, [`ARG UPSTREAM_IMAGE=${upstream}`], "Docling upstream differs from the frozen image")
  return {
    baselineId: baseline.id, recordedFingerprint: baseline.recipeFingerprint,
    recipeFingerprint: baselineFingerprint(directory), upstream, changedInputs,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const baseline = checkBaselineDockerDefaults(root)
  const run = execFileSync("gh", ["api", `repos/LingX-AI/LinkSense/actions/runs/${baseline.id.split("-")[1]}`], { encoding: "utf8", timeout: 60_000 })
  validateMaintenanceProof(baseline, JSON.parse(run))
  const recorded = mkdtempSync(join(tmpdir(), "linksense-docling-source-"))
  try {
    const input = execFileSync("git", ["archive", baseline.sourceCommit, "--", ...baselineInputs], { cwd: root, timeout: 30_000, maxBuffer: 8 * 1024 ** 2 })
    execFileSync("tar", ["-xf", "-", "-C", recorded], { input, timeout: 30_000 })
    console.log(JSON.stringify(inspectDoclingCandidate(recorded)))
  } finally {
    rmSync(recorded, { recursive: true, force: true })
  }
}
