import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"
import { candidateRegistry } from "../installer-candidate-smoke.mjs"

async function layout(t, name) {
  const root = await mkdtemp(path.join(tmpdir(), "linksense-oci-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const directory = path.join(root, name)
  const blobs = path.join(directory, "blobs", "sha256")
  await mkdir(blobs, { recursive: true })
  async function blob(value, type) {
    const data = Buffer.from(JSON.stringify(value))
    const hash = createHash("sha256").update(data).digest("hex")
    await writeFile(path.join(blobs, hash), data)
    return { digest: "sha256:" + hash, size: data.length, mediaType: "application/vnd.oci.image." + type }
  }
  const index = manifests => writeFile(path.join(directory, "index.json"), JSON.stringify({ manifests }))
  return { root, blobs, blob, index }
}

test("a native OCI candidate can only be pulled by its verified digest on loopback", async t => {
  const { root, blobs, blob, index } = await layout(t, "api")
  const config = await blob({ os: "linux", architecture: "amd64" }, "config.v1+json")
  const layer = await blob("sample layer", "layer.v1.tar+gzip")
  const manifest = await blob({ schemaVersion: 2, config, layers: [layer] }, "manifest.v1+json")
  await index([manifest])
  await assert.rejects(candidateRegistry(root, ["api"], "arm64"), /architecture/u)
  const { images, server } = await candidateRegistry(root, ["api"], "amd64")
  assert.deepEqual(images.api, { digest: manifest.digest, bytes: layer.size })
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve))
  t.after(() => server.close())
  const request = (name, method = "GET") => fetch(`http://127.0.0.1:${server.address().port}/v2/${name}`, { method })
  assert.equal((await request("")).status, 200)
  const response = await request(`linksense-api/manifests/${manifest.digest}`, "HEAD")
  assert.equal(response.headers.get("docker-content-digest"), manifest.digest)
  assert.equal(response.headers.get("content-type"), manifest.mediaType)
  assert.equal(await response.text(), "")
  const url = `linksense-api/blobs/${layer.digest}`
  assert.equal(await (await request(url)).json(), "sample layer")
  assert.equal((await request(url, "PUT")).status, 405)
  assert.equal((await request(`linksense-web/blobs/${layer.digest}`)).status, 404)
  assert.equal((await request("linksense-api/manifests/latest")).status, 404)
  assert.equal((await request("linksense-api/blobs/..%2Findex.json")).status, 404)
  await index([manifest, manifest])
  await assert.rejects(candidateRegistry(root, ["api"], "amd64"), /single manifest/u)
  await index([{ ...manifest, digest: "../index.json" }])
  await assert.rejects(candidateRegistry(root, ["api"], "amd64"), /digest/u)
  await index([manifest])
  await writeFile(path.join(blobs, layer.digest.slice(7)), "truncated")
  await assert.rejects(candidateRegistry(root, ["api"], "amd64"), /size/u)
  await writeFile(path.join(blobs, manifest.digest.slice(7)), " ".repeat(manifest.size))
  await assert.rejects(candidateRegistry(root, ["api"], "amd64"), /digest/u)
})

for (const name of ["migrate", "runner", "worker"]) {
  test(`the source installer serves its own ${name} image by digest`, async t => {
    const { root, blob, index } = await layout(t, name)
    const config = await blob({ os: "linux", architecture: "amd64" }, "config.v1+json")
    const layer = await blob("candidate", "layer.v1.tar+gzip")
    const manifest = await blob({ schemaVersion: 2, config, layers: [layer] }, "manifest.v1+json")
    await index([manifest])
    const { images, server } = await candidateRegistry(root, [name], "amd64")
    t.after(() => server.close())
    assert.equal(images[name].digest, manifest.digest)
  })
}

test("the served Docling manifest must bind the exact source revision, recipe and upstream digest", async t => {
  const { root, blob, index } = await layout(t, "docling")
  const source = "a".repeat(40)
  const plan = { recipeFingerprint: "b".repeat(64), upstream: "vendor/image@sha256:" + "c".repeat(64) }
  const labels = {
    "org.opencontainers.image.revision": source,
    "com.linksense.baseline.recipe": plan.recipeFingerprint,
    "org.linksense.upstream.reference": plan.upstream,
  }
  const docling = await blob({ os: "linux", architecture: "amd64", config: { Labels: labels } }, "config.v1+json")
  const layer = await blob("test layer", "layer.v1.tar+gzip")
  const candidate = await blob({ schemaVersion: 2, config: docling, layers: [layer] }, "manifest.v1+json")
  await index([candidate])
  const load = (sha, metadata) => candidateRegistry(root, ["docling"], "amd64", { sourceSha: sha, docling: metadata })
  await assert.rejects(load(source, undefined), /Docling baseline/u)
  await assert.rejects(load("d".repeat(40), plan), /revision/u)
  await assert.rejects(load(source, { ...plan, recipeFingerprint: "e".repeat(64) }), /recipe/u)
  await assert.rejects(load(source, { ...plan, upstream: "vendor/image@sha256:" + "f".repeat(64) }), /upstream/u)
  const verified = await load(source, plan)
  assert.deepEqual(verified.images.docling, { digest: candidate.digest, bytes: layer.size, baseline: plan })
})
