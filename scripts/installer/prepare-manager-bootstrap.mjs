import { createHash } from "node:crypto"
import { lstat, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"

const digest = value => createHash("sha256").update(value).digest("hex")

export async function prepareBootstrap(directory) {
  if (arguments.length !== 1 || !directory) throw new Error("usage: node scripts/installer/prepare-manager-bootstrap.mjs <directory>")
  const input = async (name, limit) => {
    const file = path.join(directory, name)
    const stat = await lstat(file)
    if (!stat.isFile() || !stat.size || stat.size > limit) throw new Error("Invalid manager distribution input")
    return readFile(file)
  }
  const sums = await input("SHA256SUMS", 1024)
  let expected = ""
  for (const platform of ["darwin-amd64", "darwin-arm64", "linux-amd64", "linux-arm64"]) {
    const archive = `linksense-manager-${platform}.tar.gz`
    expected += digest(await input(archive, 8388608)) + "  " + archive + "\n"
  }
  if (!sums.equals(Buffer.from(expected))) throw new Error("Invalid manager archives or checksum list")
  const root = digest(sums)
  const script = (await readFile(new URL("../../deploy/install/manager.sh.in", import.meta.url), "utf8"))
    .replace("@INDEX@", root)
    .replace("@CHECKSUMS@", expected.trimEnd())
  await writeFile(path.join(directory, "install-manager.sh"), script, { mode: 0o755, flag: "wx" })
  return { root, bootstrap: digest(script) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(await prepareBootstrap(...process.argv.slice(2))))
}
