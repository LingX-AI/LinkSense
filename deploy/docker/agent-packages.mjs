import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readlinkSync, realpathSync, renameSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";

const copy = { recursive: true, verbatimSymlinks: true };

// In an isolated pnpm deploy, siblings of each package are symlinks to its
// exact dependencies, including peers and platform-specific optional deps.
function dependencyLinks(modules) {
  return readdirSync(modules, { withFileTypes: true }).flatMap((entry) => {
    const file = join(modules, entry.name);
    if (entry.isSymbolicLink()) return [file];
    if (entry.isDirectory() && entry.name.startsWith("@")) return dependencyLinks(file);
    return [];
  });
}

function splitPi(deploy, destination) {
  const modules = realpathSync(join(deploy, "node_modules"));
  const store = join(modules, ".pnpm");
  const target = join(destination, "node_modules");
  const sdk = "@ai-sdk/harness-pi";
  const direct = join(modules, sdk);
  const entry = existsSync(direct)
    ? realpathSync(direct)
    : realpathSync(resolve(realpathSync(join(modules, "@linksense/ai-adapter")), "../..", sdk));

  function closure(links, exclude) {
    const packages = new Set();
    function add(link) {
      const path = realpathSync(link);
      if (path === exclude) return;
      const [key, directory] = relative(store, path).split(sep);
      assert(key && key !== ".." && directory === "node_modules", "Dependency outside the pnpm store");
      packages.add(key);
    }
    links.forEach(add);
    for (const key of packages) dependencyLinks(join(store, key, "node_modules")).forEach(add);
    return packages;
  }

  // A direct @linksense/ai-adapter deploy has no sibling Runner closure to
  // preserve. The Runner deploy keeps shared packages in place for its own use.
  const runner = existsSync(direct) ? new Set() : closure(dependencyLinks(modules), entry);
  const pi = closure([entry]);
  mkdirSync(join(target, ".pnpm"), { recursive: true });
  for (const key of pi) {
    const from = join(store, key);
    const to = join(target, ".pnpm", key);
    if (runner.has(key)) cpSync(from, to, copy);
    else renameSync(from, to);
  }
  const link = join(target, sdk);
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(relative(dirname(link), join(target, relative(modules, entry))), link);
  // The following production prune step removes all stale hoisted links.
}

function splitClaude(deploy, destination) {
  // Keep Anthropic's native package intact, including the license. The SDK
  // remains in the app and resolves this dependency from the signed mount.
  const modules = realpathSync(join(deploy, "node_modules"));
  const dependency = join(modules, "@linksense/ai-adapter");
  const adapter = existsSync(dependency) ? realpathSync(dependency) : realpathSync(deploy);
  const sdk = createRequire(join(adapter, "package.json")).resolve("@anthropic-ai/claude-agent-sdk");
  const platform = "@anthropic-ai/claude-agent-sdk-" + process.platform + "-" + process.arch;
  const native = dirname(createRequire(sdk).resolve(platform + "/claude"));
  assert(native.startsWith(join(modules, ".pnpm") + sep), "Claude binary outside the pnpm store");
  mkdirSync(dirname(destination), { recursive: true });
  renameSync(native, destination);
}

function copyCodex(source, destination) {
  // Keep the published JS launcher and all native helpers, without packing
  // pnpm's global store, global bin shims or unrelated global packages.
  const launcher = realpathSync(source);
  const platform = "@openai/codex-" + process.platform + "-" + process.arch;
  const require = createRequire(join(launcher, "package.json"));
  const native = dirname(require.resolve(platform + "/package.json"));
  cpSync(launcher, destination, copy);
  cpSync(native, join(destination, "node_modules", platform), copy);
  symlinkSync("codex.js", join(destination, "bin/codex"));
}

function checkLinks(root) {
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isSymbolicLink()) {
      assert(entry.isDirectory() || entry.isFile(), "Unsupported agent package entry");
      continue;
    }
    const path = join(entry.parentPath, entry.name);
    const link = readlinkSync(path);
    assert(!isAbsolute(link) && resolve(entry.parentPath, link).startsWith(root + sep)
      && realpathSync(path).startsWith(root + sep), "Unsafe agent package link: " + path);
  }
}

async function archive(source, output, architecture) {
  assert(["amd64", "arm64"].includes(architecture), "Unsupported architecture");
  mkdirSync(output, { recursive: true });
  const commands = ["codex", "pi", "dsh", "claude"].map(agent => {
    const root = realpathSync(join(source, agent));
    checkLinks(root);
    const file = join(output, "linksense-agent-" + agent + "-linux-" + architecture + ".tar.gz");
    return [
      "--format=gnu", "--sort=name", "--mtime=@0", "--numeric-owner", "--owner=0", "--group=0",
      "--exclude=./node_modules/.modules.yaml", "--exclude=./node_modules/.pnpm-workspace-state-v1.json",
      "--hard-dereference", "-czf", file, "-C", root, ".",
    ];
  });
  const run = promisify(execFile);
  const results = await Promise.allSettled(commands.map(args => run("tar", args)));
  for (const result of results) if (result.status === "rejected") throw result.reason;
}

const [, , command, source, destination, architecture] = process.argv;
switch (command) {
  case "split-pi": splitPi(source, destination); break;
  case "split-claude": splitClaude(source, destination); break;
  case "copy-codex": copyCodex(source, destination); break;
  case "archive": await archive(source, destination, architecture); break;
  default: throw new Error("Expected split-pi, split-claude, copy-codex or archive");
}
