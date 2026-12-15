import { createHash, createPublicKey, verify } from "node:crypto"
import { lstat, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"

const digest = value => createHash("sha256").update(value).digest("hex")

// Sign SHA256SUMS outside this process. No signing material is needed on the
// download host, in the installer or in the read-only acceptance workflow.
export async function prepareBootstrap(directory, publicFile) {
  const input = async (name, limit) => {
    const file = path.join(directory, name)
    const stat = await lstat(file)
    if (!stat.isFile() || !stat.size || stat.size > limit) throw new Error("Invalid manager distribution input")
    return readFile(file)
  }
  // createPublicKey also accepts a private key and would mask a signing setup mistake.
  const pem = (await readFile(publicFile, "utf8")).trim()
  if (!/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END PUBLIC KEY-----$/u.test(pem)) {
    throw new Error("Expected a PEM public key")
  }
  const key = createPublicKey(pem)
  if (!(key.asymmetricKeyType === "rsa" && key.asymmetricKeyDetails.modulusLength >= 2048) &&
      !(key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails.namedCurve === "prime256v1")) {
    throw new Error("Expected a P-256 or RSA public key of at least 2048 bits")
  }
  const sums = await input("SHA256SUMS", 1024)
  const signature = await input("SHA256SUMS.sig", 2048)
  if (!verify("sha256", sums, key, signature)) throw new Error("Invalid manager signature")
  let expected = ""
  for (const platform of ["darwin-amd64", "darwin-arm64", "linux-amd64", "linux-arm64"]) {
    const archive = `linksense-manager-${platform}.tar.gz`
    expected += digest(await input(archive, 8388608)) + "  " + archive + "\n"
  }
  if (!sums.equals(Buffer.from(expected))) throw new Error("Invalid manager archives or checksum list")
  const root = digest(sums)
  const script = (await readFile(new URL("../deploy/install/manager.sh.in", import.meta.url), "utf8"))
    .replace("@INDEX@", root)
    .replace("@PUBLIC_KEY@", key.export({ type: "spki", format: "pem" }).trimEnd())
    .replace("@CHECKSUMS@", expected.trimEnd())
    .replace("@SIGNATURE@", signature.toString("base64"))
  await writeFile(path.join(directory, "install-manager.sh"), script, { mode: 0o755, flag: "wx" })
  return { root, bootstrap: digest(script) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 4) throw new Error("usage: node scripts/prepare-manager-bootstrap.mjs <directory> <public.pem>")
  console.log(JSON.stringify(await prepareBootstrap(process.argv[2], process.argv[3])))
}
