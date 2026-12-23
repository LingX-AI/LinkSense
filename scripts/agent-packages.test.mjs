import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";

const packager = "deploy/docker/agent-packages.mjs";
const run = (...args) => execFileSync(process.execPath, [packager, ...args], { stdio: "pipe" });

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "linksense-agent-package-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const modules = join(root, "runner/node_modules");
  const store = join(modules, ".pnpm");
  function install(key, name) {
    const base = join(store, key, "node_modules");
    const entry = join(base, name);
    mkdirSync(entry, { recursive: true });
    writeFileSync(join(entry, "package.json"), JSON.stringify({ name }));
    return { name, base, entry };
  }
  function link(base, { name, entry }) {
    const path = join(base, name);
    mkdirSync(dirname(path), { recursive: true });
    symlinkSync(relative(dirname(path), entry), path);
  }
  const adapter = install("adapter", "@linksense/ai-adapter");
  const pi = install("pi", "@ai-sdk/harness-pi");
  const agent = install("agent", "@earendil-works/pi-coding-agent");
  const shared = install("shared", "shared-sdk");
  const exclusive = install("exclusive", "private-dependency");
  link(modules, adapter);
  link(adapter.base, pi);
  link(adapter.base, shared);
  link(pi.base, agent);
  link(agent.base, exclusive);
  link(exclusive.base, agent);
  link(agent.base, shared);
  return { root, store, pi, agent, shared, exclusive };
}

function directAdapterFixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "linksense-agent-package-direct-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const modules = join(root, "adapter/node_modules");
  const store = join(modules, ".pnpm");
  function install(key, name) {
    const base = join(store, key, "node_modules");
    const entry = join(base, name);
    mkdirSync(entry, { recursive: true });
    writeFileSync(join(entry, "package.json"), JSON.stringify({ name }));
    return { name, base, entry };
  }
  function link(base, { name, entry }) {
    const path = join(base, name);
    mkdirSync(dirname(path), { recursive: true });
    symlinkSync(relative(dirname(path), entry), path);
  }
  const pi = install("pi", "@ai-sdk/harness-pi");
  const agent = install("agent", "@earendil-works/pi-coding-agent");
  link(modules, pi);
  link(pi.base, agent);
  return { root, store, pi, agent };
}

test("Pi ships as a relocatable closure including shared and cyclic dependencies, without leaking into the core", (t) => {
  const { root, store, pi, agent, shared, exclusive } = fixture(t);
  const destination = join(root, "agents/pi");
  run("split-pi", join(root, "runner"), destination);
  const entry = realpathSync(join(destination, "node_modules/@ai-sdk/harness-pi"));
  assert.ok(entry.startsWith(destination + "/"));
  assert.ok(existsSync(shared.entry));
  for (const dependency of [pi, agent, shared, exclusive]) {
    assert.ok(existsSync(join(destination, "node_modules/.pnpm", relative(store, dependency.entry), "package.json")));
    if (dependency !== shared) assert.ok(!existsSync(dependency.entry));
  }
  assert.ok(!existsSync(join(destination, "node_modules/.pnpm/adapter")));
  assert.ok(existsSync(join(store, "adapter/node_modules/shared-sdk/package.json")));
});

test("a direct ai-adapter deploy produces the same relocatable Pi closure", (t) => {
  const { root, store, pi, agent } = directAdapterFixture(t);
  const destination = join(root, "agents/pi");
  run("split-pi", join(root, "adapter"), destination);
  const entry = realpathSync(join(destination, "node_modules/@ai-sdk/harness-pi"));
  assert.ok(entry.startsWith(destination + "/"));
  for (const dependency of [pi, agent]) {
    assert.ok(existsSync(join(destination, "node_modules/.pnpm", relative(store, dependency.entry), "package.json")));
    assert.ok(!existsSync(dependency.entry));
  }
});

test("the package split rejects dependencies outside the isolated deploy before moving files", (t) => {
  const { root, pi, agent } = fixture(t);
  symlinkSync(root, join(agent.base, "escape"));
  assert.throws(() => run("split-pi", join(root, "runner"), join(root, "pi")), /outside the pnpm store/u);
  assert.ok(existsSync(pi.entry));
});

test("Codex packages only the launcher and its local native platform with no global pnpm dependency", (t) => {
  const { root } = fixture(t);
  const source = join(root, "global/node_modules/@openai/codex");
  const platform = "codex-" + process.platform + "-" + process.arch;
  const vendor = join(dirname(source), platform);
  mkdirSync(join(source, "bin"), { recursive: true });
  mkdirSync(join(vendor, "vendor"), { recursive: true });
  writeFileSync(join(source, "package.json"), JSON.stringify({ name: "@openai/codex" }));
  writeFileSync(join(source, "bin/codex.js"), "console.log(require('@openai/" + platform + "/package.json').name)");
  writeFileSync(join(vendor, "package.json"), JSON.stringify({ name: platform }));
  writeFileSync(join(vendor, "vendor/helper"), "native");
  const destination = join(root, "package");
  run("copy-codex", source, destination);
  rmSync(join(root, "global"), { recursive: true });
  assert.equal(execFileSync(process.execPath, [join(destination, "bin/codex")], { encoding: "utf8" }).trim(), platform);
  assert.ok(existsSync(join(destination, "node_modules/@openai", platform, "vendor/helper")));
});

for (const deployment of ["runner", "adapter"]) {
  test(`${deployment} deploy separates the Claude executable, platform metadata and license`, t => {
    const { root } = deployment === "runner" ? fixture(t) : directAdapterFixture(t);
    const modules = join(root, deployment, "node_modules");
    const sdk = join(modules, ".pnpm/adapter/node_modules/@anthropic-ai/claude-agent-sdk");
    const platform = "@anthropic-ai/claude-agent-sdk-" + process.platform + "-" + process.arch;
    const vendor = join(modules, ".pnpm/native/node_modules", platform);
    mkdirSync(sdk, { recursive: true });
    writeFileSync(join(sdk, "index.js"), "");
    mkdirSync(vendor, { recursive: true });
    writeFileSync(join(vendor, "package.json"), JSON.stringify({ name: platform }));
    writeFileSync(join(vendor, "LICENSE.md"), "fixture license");
    writeFileSync(join(vendor, "claude"), "fixture", { mode: 0o755 });
    symlinkSync(relative(dirname(sdk), vendor), join(dirname(sdk), platform.split("/")[1]));
    if (deployment === "adapter") {
      const direct = join(modules, "@anthropic-ai/claude-agent-sdk");
      mkdirSync(dirname(direct), { recursive: true });
      symlinkSync(relative(dirname(direct), sdk), direct);
    }
    const destination = join(root, "agents/claude");
    run("split-claude", join(root, deployment), destination);
    assert.ok(!existsSync(join(vendor, "claude")));
    assert.ok(existsSync(join(sdk, "index.js")));
    assert.equal(readFileSync(join(destination, "claude"), "utf8"), "fixture");
    assert.equal(readFileSync(join(destination, "LICENSE.md"), "utf8"), "fixture license");
    assert.equal(JSON.parse(readFileSync(join(destination, "package.json"), "utf8")).name, platform);
  });
}

test("packaging rejects escaping or absolute links and unsupported CPU architectures", (t) => {
  const { root } = fixture(t);
  const packs = join(root, "agents");
  const codex = join(packs, "codex");
  mkdirSync(codex, { recursive: true });
  symlinkSync("../..", join(codex, "escape"));
  assert.throws(() => run("archive", packs, join(root, "out"), "amd64"), /Unsafe agent package link/u);
  rmSync(join(codex, "escape"));
  symlinkSync(codex, join(codex, "absolute"));
  assert.throws(() => run("archive", packs, join(root, "out"), "arm64"), /Unsafe agent package link/u);
  assert.throws(() => run("archive", packs, join(root, "out"), "x86"), /Unsupported architecture/u);
});

test("all four independent archivers can start together and any failure blocks the package build", (t) => {
  const { root } = fixture(t);
  for (const kind of ["codex", "pi", "dsh", "claude"]) mkdirSync(join(root, kind));
  writeFileSync(join(root, "tar"), `#!/usr/bin/env bash
set -eu
while [ "$1" != -czf ]; do shift; done
touch "$2.started"
for attempt in {1..100}; do
  files=("$OUT"/*.started)
  if [ "\${#files[@]}" = 4 ]; then
    if [[ "$2" = *"-$FAIL-"* ]]; then exit 7; fi
    echo "$4" > "$2"
    exit 0
  fi
  sleep 0.02
done
exit 8
`, { mode: 0o755 });
  const archive = (arch, fail = "") => execFileSync(process.execPath, [packager, "archive", root, join(root, arch), arch], {
    env: { PATH: root + ":" + process.env.PATH, OUT: join(root, arch), FAIL: fail }, stdio: "pipe", timeout: 10_000,
  });
  archive("amd64");
  for (const kind of ["codex", "pi", "dsh", "claude"]) {
    const file = join(root, "amd64", `linksense-agent-${kind}-linux-amd64.tar.gz`);
    assert.equal(readFileSync(file, "utf8").trim(), join(root, kind));
  }
  assert.throws(() => archive("arm64", "pi"), /Command failed/u);
  assert(existsSync(join(root, "arm64/linksense-agent-dsh-linux-arm64.tar.gz")));
});

test("the release Worker and Controller contain only the shared application and expose independent Agent archives", () => {
  const dockerfile = readFileSync("deploy/docker/Dockerfile.runner", "utf8");
  for (const stage of ["worker", "controller"]) {
    const body = dockerfile.split(" AS " + stage + "\n")[1].split("\nFROM ")[0];
    assert.match(body, /COPY --link --from=build --chown=root:root \/opt\/linksense-runner \/app\//u);
    assert.doesNotMatch(body, /--from=(?:codex-runtime|dsh-runtime|packaged-agents)|pnpm add|pnpm install/u);
  }
  const controller = dockerfile.split(" AS controller\n")[1].split("\nFROM ")[0];
  for (const agent of ["pi", "claude"]) {
    assert.match(controller, new RegExp(`COPY --link --from=build --chown=root:root /opt/linksense/agents/${agent} /opt/linksense/agents/${agent}`, "u"));
  }
  assert.match(dockerfile, /agent-packages\.mjs split-pi \/opt\/linksense-runner/u);
  assert.match(dockerfile, /FROM scratch AS agent-packages\nCOPY --from=packaged-agents \/artifacts\//u);
  assert.match(dockerfile, /FROM worker AS worker-dev/u);
  assert.match(dockerfile, /--hard-dereference|agent-packages\.mjs archive/u);
  assert.match(readFileSync("docker-compose.yml", "utf8"), /target: worker-dev\n/u);
});

test("native package staging reads private Buildx output as its owner without privilege or network", t => {
  const { root } = fixture(t);
  const output = execFileSync("bash", ["-ec", `
    sudo() { echo "staging must not take ownership" >&2; exit 1; }
    docker() {
      if [[ "$*" == *"--entrypoint sh"* ]]; then return 0; fi
      [[ "$*" == *"--user $(id -u):$(id -g)"* ]] || exit 1
      [[ "$*" == *"--cap-drop ALL"* && "$*" == *"--network none"* ]] || exit 1
      [[ "$*" == *"target=/inputs,readonly"* ]] || exit 1
      echo ".agent-runtime/packages/1.2.3-arm64"
    }
    source scripts/stage-agent-packages.sh worker:local "$RUNNER_TEMP"
  `], { env: { ...process.env, RUNNER_TEMP: root }, encoding: "utf8", stdio: "pipe" });
  assert.match(output.trim(), /\/\.agent-runtime\/packages\/1\.2\.3-arm64$/u);
});
