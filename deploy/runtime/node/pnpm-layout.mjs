import { constants, closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

const maxLayoutBytes = 4 * 1024 * 1024;

function usesPublishedPnpmStore(project, store) {
  const modules = join(project, "node_modules");
  const manifest = join(modules, ".modules.yaml");
  const modulesInfo = lstatSync(modules, { throwIfNoEntry: false });
  if (!modulesInfo) return false;
  if (!modulesInfo.isDirectory() || realpathSync(modules) !== modules) {
    throw new Error("Unexpected node_modules path");
  }
  let fd;
  try {
    fd = openSync(manifest, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.uid !== process.getuid() || info.size > maxLayoutBytes) {
      throw new Error("Unexpected pnpm layout file");
    }
    const bytes = Buffer.alloc(info.size + 1);
    const size = readSync(fd, bytes);
    if (size !== info.size) throw new Error("Changed pnpm layout file");
    // pnpm 10.6 wrote YAML. pnpm 10.34 and 12 write JSON at the same path.
    const layout = parse(bytes.toString("utf8", 0, size), { maxAliasCount: 0, logLevel: "error" });
    if (typeof layout?.packageManager !== "string") throw new Error("Missing pnpm layout version");
    if (!/^pnpm@10\.\d+\.\d+$/u.test(layout.packageManager)) return false;
    if (layout.layoutVersion !== 5 || layout.storeDir !== join(store, "v10") || layout.virtualStoreDir !== ".pnpm") {
      throw new Error("Unexpected pnpm 10 store layout");
    }
    if (realpathSync(store) !== store || realpathSync(join(modules, ".pnpm")) !== join(modules, ".pnpm")) {
      throw new Error("Unexpected pnpm 10 store path");
    }
    return true;
  } finally {
    closeSync(fd);
  }
}

try {
  console.log(usesPublishedPnpmStore(process.argv[2], process.argv[3]) ? "10" : "12");
} catch {
  console.error("linksense-pnpm cannot verify the installed layout of the managed project");
  process.exitCode = 78;
}
