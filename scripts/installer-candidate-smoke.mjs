import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { lstat, mkdtemp, readFile, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import path from "node:path"
import { pipeline } from "node:stream/promises"
import { pathToFileURL } from "node:url"
import { installerImages, prepareInstallerTestAssets } from "./prepare-installer-test-assets.mjs"
import { runInstallationSmoke } from "./release-installation-smoke.mjs"

// Serve the Buildx OCI layouts directly. Loading them into Docker would skip
// the installer's pull and unpack, and a registry container would dirty the host.
export async function candidateRegistry(root, names, architecture, { sourceSha, docling } = {}) {
  const routes = new Map()
  const images = {}
  for (const name of names) {
    assert.ok(installerImages.includes(name))
    const directory = path.join(root, name)
    const index = JSON.parse(await readFile(path.join(directory, "index.json"), "utf8"))
    assert.equal(index.manifests.length, 1, "Expected a single manifest")
    const [descriptor] = index.manifests
    assert.equal(descriptor.mediaType, "application/vnd.oci.image.manifest.v1+json")
    async function register({ digest, size }, isManifest = false) {
      assert.match(digest, /^sha256:[0-9a-f]{64}$/u, "Invalid OCI digest")
      const file = path.join(directory, "blobs", "sha256", digest.slice(7))
      const info = await lstat(file)
      assert.ok(info.isFile() && info.size === size, "Invalid OCI file or size")
      const type = isManifest ? descriptor.mediaType : "application/octet-stream"
      routes.set(`/v2/linksense-${name}/${isManifest ? "manifests" : "blobs"}/${digest}`, { file, digest, size, type })
      return file
    }
    async function metadata(entry, isManifest) {
      const data = await readFile(await register(entry, isManifest))
      assert.equal("sha256:" + createHash("sha256").update(data).digest("hex"), entry.digest, "OCI metadata digest mismatch")
      return JSON.parse(data)
    }
    const manifest = await metadata(descriptor, true)
    const config = await metadata(manifest.config, false)
    assert.equal(config.os, "linux")
    assert.equal(config.architecture, architecture, "Unexpected OCI architecture")
    if (name === "docling") {
      // Check the hashed config of the exact manifest served to both Docling services.
      assert.ok(docling && sourceSha, "Missing Docling baseline inputs")
      assert.match(sourceSha, /^[a-f0-9]{40}$/u)
      assert.match(docling.recipeFingerprint, /^[a-f0-9]{64}$/u)
      assert.match(docling.upstream, /@sha256:[a-f0-9]{64}$/u)
      const labels = config.config?.Labels
      assert.equal(labels?.["org.opencontainers.image.revision"], sourceSha, "Unexpected Docling revision")
      assert.equal(labels?.["com.linksense.baseline.recipe"], docling.recipeFingerprint, "Unexpected Docling recipe")
      assert.equal(labels?.["org.linksense.upstream.reference"], docling.upstream, "Unexpected Docling upstream")
    }
    let bytes = 0
    for (const layer of manifest.layers) {
      await register(layer) // The engine verifies layer digests on the real pull.
      bytes += layer.size
    }
    images[name] = { digest: descriptor.digest, bytes }
    if (name === "docling") images[name].baseline = docling
  }
  const server = createServer(async (request, response) => {
    if (!["GET", "HEAD"].includes(request.method)) return response.writeHead(405).end()
    response.setHeader("Docker-Distribution-Api-Version", "registry/2.0")
    if (request.url === "/v2/") return response.writeHead(200, { "Content-Type": "application/json" }).end("{}")
    const entry = routes.get(request.url)
    if (!entry) return response.writeHead(404).end()
    response.writeHead(200, {
      "Docker-Content-Digest": entry.digest,
      "Content-Type": entry.type,
      "Content-Length": entry.size,
    })
    if (request.method === "HEAD") return response.end()
    try { await pipeline(createReadStream(entry.file), response) } catch (error) { response.destroy(error) }
  })
  return { images, server }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [assets, edition, reports, previous, root] = process.argv.slice(2)
  assert.ok(["core", "full"].includes(edition) && previous && root)
  const names = installerImages.filter(name => edition === "full" || name !== "docling")
  const { images, server } = await candidateRegistry(root, names, process.arch === "x64" ? "amd64" : process.arch, {
    sourceSha: process.env.GITHUB_SHA,
    docling: edition === "full" && JSON.parse(process.env.DOCLING_PLAN || "null"),
  })
  const directory = await mkdtemp(path.join(tmpdir(), "linksense-candidate-"))
  try {
    const assetDirectory = path.join(directory, "assets")
    await prepareInstallerTestAssets(assets, assetDirectory, process.env.GITHUB_SHA, images)
    await new Promise((resolve, reject) => server.once("error", reject).listen(80, "127.0.0.1", resolve))
    await runInstallationSmoke({ assetDirectory, edition, reportDirectory: path.resolve(reports), previousAssetDirectory: path.resolve(previous) })
  } finally {
    server.close()
    server.closeAllConnections()
    await rm(directory, { recursive: true, force: true })
  }
}
