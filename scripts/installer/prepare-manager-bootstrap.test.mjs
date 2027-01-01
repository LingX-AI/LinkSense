import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"
import { prepareBootstrap } from "./prepare-manager-bootstrap.mjs"

const sha = bytes => createHash("sha256").update(bytes).digest("hex")
const platforms = ["darwin-amd64", "darwin-arm64", "linux-amd64", "linux-arm64"]

function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "ls-manager-trust-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const manifest = platforms.map(platform => {
    const name = `linksense-manager-${platform}.tar.gz`
    writeFileSync(path.join(dir, "linksense-manager"), `#!/bin/sh
if [ -t 0 ]; then echo tty; fi
echo "${platform} $*"
if [ -t 0 ]; then tty; fi
exit 42
`)
    execFileSync("tar", ["czf", name, "linksense-manager"], { cwd: dir, env: { ...process.env, COPYFILE_DISABLE: "1" } })
    return sha(readFileSync(path.join(dir, name))) + "  " + name + "\n"
  }).join("")
  rmSync(path.join(dir, "linksense-manager"))
  const sums = path.join(dir, "SHA256SUMS")
  writeFileSync(sums, manifest)
  const bootstrap = path.join(dir, "install-manager.sh")
  const build = () => prepareBootstrap(dir)
  return { dir, manifest, sums, bootstrap, build }
}

test("the publisher needs only the four packages and SHA256SUMS and refuses obsolete signing arguments", async t => {
  const { dir, manifest, bootstrap } = fixture(t)
  const publisher = path.join(import.meta.dirname, "prepare-manager-bootstrap.mjs")
  const run = (...args) => spawnSync(process.execPath, [publisher, dir, ...args], { encoding: "utf8", timeout: 5000 })
  await assert.rejects(prepareBootstrap(dir, "public.pem"), /usage/u)
  assert.match(run("public.pem").stderr, /usage/u)
  assert.equal(existsSync(bootstrap), false)
  const result = run()
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), { root: sha(manifest), bootstrap: sha(readFileSync(bootstrap)) })
  assert.doesNotMatch(readFileSync(bootstrap, "utf8"), /PUBLIC KEY|SIGNATURE|public\.pem|openssl/u)
})

test("publisher refuses an invalid manifest, incomplete matrix, changed bytes or preexisting bootstrap", async t => {
  const { dir, sums, manifest, build, bootstrap } = fixture(t)
  for (const data of ["", "x".repeat(1025), manifest + manifest, manifest.split("\n").slice(1).join("\n"), manifest.trimEnd()]) {
    writeFileSync(sums, data)
    await assert.rejects(build)
  }
  rmSync(sums)
  await assert.rejects(build, { code: "ENOENT" })
  writeFileSync(path.join(dir, "other"), manifest)
  symlinkSync("other", sums)
  await assert.rejects(build, /input/u)
  rmSync(sums)
  writeFileSync(sums, manifest)
  for (const platform of platforms) {
    const file = path.join(dir, `linksense-manager-${platform}.tar.gz`)
    const original = readFileSync(file)
    writeFileSync(file, "changed")
    await assert.rejects(build, /archives/u)
    rmSync(file)
    await assert.rejects(build, { code: "ENOENT" })
    symlinkSync(sums, file)
    await assert.rejects(build, /input/u)
    rmSync(file)
    writeFileSync(file, original)
  }
  assert.equal(existsSync(bootstrap), false)
  writeFileSync(bootstrap, "existing")
  await assert.rejects(build, { code: "EEXIST" })
  assert.equal(readFileSync(bootstrap, "utf8"), "existing")
})

function launcher(dir, root) {
  const stub = (name, body) => writeFileSync(path.join(dir, name), "#!/bin/sh\nset -eu\n" + body, { mode: 0o700 })
  stub("uname", 'case "$1" in -m) echo "$CPU";; -s) echo "$OS";; esac\n')
  stub("id", '[ "$1" = -u ] && echo "$USER_ID"\n')
  stub("sudo", `echo elevated
[ "$#" = 2 ] && [ "$1" = --preserve-env=http_proxy,https_proxy,HTTP_PROXY,HTTPS_PROXY,ALL_PROXY,all_proxy,NO_PROXY,no_proxy,LINKSENSE_INSTALL_DIR,LINKSENSE_CLI_LANGUAGE,LINKSENSE_MANAGER_LOCALE,NO_COLOR,LINKSENSE_IMAGE_MIRROR,LINKSENSE_HUGGINGFACE_MIRRORS,LINKSENSE_UPDATE_CHECK_DISABLED ] || exit 8
printf '%s' "$LINKSENSE_MANAGER_LOCALE" > "$ROOT/sudo-locale"
if [ -n "\${LINKSENSE_INSTALL_DIR:-}" ]; then
  printf '%s\\n' "$LINKSENSE_INSTALL_DIR" "$LINKSENSE_CLI_LANGUAGE" "$NO_COLOR" "$LINKSENSE_IMAGE_MIRROR" "$LINKSENSE_HUGGINGFACE_MIRRORS" > "$ROOT/sudo-settings"
fi
case "$2" in "$ROOT"/linksense-bootstrap.*/linksense-manager) exec "$2" ;; *) exit 9 ;; esac
`)
  stub("curl", `echo "$*" >> "$ROOT/requests"
[ "$1" = --proto ] && [ "$2" = '=https' ] && [ "$3" = --proto-redir ] && [ "$4" = '=https' ] || exit 5
case "$*" in *--http1.1*) ;; *) if [ -n "\${ERROR:-}" ]; then exit "$ERROR"; fi ;; esac
while [ "$#" -gt 3 ]; do shift; done
[ "$2" = -o ] && [ "$1" = "$URL" ] || exit 7
cp "$ROOT/\${1##*/}" "$3"
`)
  return (platform, overrides = {}, { tty = false, args = ["--json", "plan", "core"], input } = {}) => {
    const [os, cpu] = platform.split("-")
    const options = {
      cwd: dir, encoding: "utf8", timeout: 5000, input, env: {
        PATH: dir + ":" + process.env.PATH, TMPDIR: dir, ROOT: dir, CPU: cpu === "amd64" ? "x86_64" : "arm64",
        OS: os === "darwin" ? "Darwin" : "Linux", USER_ID: "501", TERM: "xterm", SHELL: "/bin/sh",
        URL: `https://linksense.org/manager/${root}/linksense-manager-${platform}.tar.gz`,
        ...overrides,
      },
    }
    if (tty) {
      const command = 'cat ./install-manager.sh | sh -s -- ${ARG:+"$ARG"}'
      const commandArgs = process.platform === "darwin" ? ["-q", "/dev/null", "sh", "-c", command] : ["-qec", command, "/dev/null"]
      return spawnSync("script", commandArgs, { ...options, stdio: ["ignore", "pipe", "pipe"] })
    }
    return spawnSync("sh", [input === undefined ? "./install-manager.sh" : "-s", ...args], options)
  }
}

test("bootstrap selects exactly one target, preserves arguments and refuses tampered input", async t => {
  const { dir, manifest, build, bootstrap } = fixture(t)
  const result = await build()
  assert.equal(result.root, sha(manifest))
  assert.equal(result.bootstrap, sha(readFileSync(bootstrap)))
  const run = launcher(dir, result.root)
  for (const platform of platforms) {
    const result = run(platform)
    assert.equal(result.status, 42, result.stderr)
    assert.equal(result.stdout.trim(), platform + " --json plan core")
  }
  for (const overrides of [{ OS: "unsupported" }, { CPU: "unsupported" }, { LINKSENSE_MANAGER_ORIGIN: "http://host" }, { LINKSENSE_MANAGER_ORIGIN: "https://user:token@host" }]) {
    const blocked = run("linux-amd64", overrides)
    assert.notEqual(blocked.status, 42)
    assert.doesNotMatch(blocked.stderr, /token/u)
  }
  const archive = path.join(dir, "linksense-manager-linux-amd64.tar.gz")
  writeFileSync(archive, readFileSync(path.join(dir, "linksense-manager-linux-arm64.tar.gz")))
  assert.match(run("linux-amd64").stderr, /LS_MANAGER_digest/u)
  writeFileSync(archive, "corrupt")
  assert.match(run("linux-amd64").stderr, /LS_MANAGER_digest/u)
  const script = readFileSync(bootstrap, "utf8")
  const changed = script.replace(manifest, manifest.replace(/[a-f0-9]/u, letter => letter === "0" ? "1" : "0"))
  assert.notEqual(script, changed)
  writeFileSync(bootstrap, changed)
  assert.match(run("darwin-arm64").stderr, /LS_MANAGER_digest/u)
  assert.equal(readdirSync(dir).some(name => name.startsWith("linksense-bootstrap.")), false)
})

test("a truncated pipe never downloads or launches and only HTTP/2 errors trigger a bounded fallback", async t => {
  const { dir, build, bootstrap } = fixture(t)
  const run = launcher(dir, (await build()).root)
  const script = readFileSync(bootstrap, "utf8")
  const requests = path.join(dir, "requests")
  for (const input of [script.slice(0, script.indexOf("linksense-bootstrap.")), script.trimEnd().slice(0, -1)]) {
    assert.notEqual(run("linux-amd64", {}, { input, args: [] }).status, 42)
    assert.equal(existsSync(requests), false)
  }
  assert.equal(run("linux-amd64", { ERROR: "92" }, { input: script, args: [] }).status, 42)
  assert.match(run("linux-amd64", { ERROR: "22" }).stderr, /LS_MANAGER_download/u)
  const attempts = readFileSync(requests, "utf8").trim().split("\n")
  assert.deepEqual(attempts.map(line => line.includes("--http1.1")), [false, true, false])
  for (const line of attempts) assert.match(line, /--max-time 120 --max-filesize 8388608 --retry 2 --retry-max-time 150/u)
})

test("an archive without the manager cannot be unpacked into the host or elevated", async t => {
  const { dir, build, manifest, sums } = fixture(t)
  const archive = "linksense-manager-linux-amd64.tar.gz"
  const file = path.join(dir, archive)
  const original = sha(readFileSync(file))
  writeFileSync(path.join(dir, "notice"), "irrelevant")
  execFileSync("tar", ["czf", archive, "notice"], { cwd: dir })
  rmSync(path.join(dir, "notice"))
  writeFileSync(sums, manifest.replace(original, sha(readFileSync(file))))
  const run = launcher(dir, (await build()).root)
  const result = run("linux-amd64", {}, { tty: true })
  assert.match(result.stdout, /LS_MANAGER_archive/u)
  assert.doesNotMatch(result.stdout, /elevated/u)
  assert.equal(existsSync(path.join(dir, "notice")), false)
})

test("a Linux user without sudo receives the installation prerequisite in their language", async t => {
  const { dir, build } = fixture(t)
  const run = launcher(dir, (await build()).root)
  // The launcher's PATH contains only test doubles and the exact allowed utilities.
  rmSync(path.join(dir, "sudo"))
  for (const utility of ["sh", "script", "cat", "sha256sum", "shasum", "tar", "gzip", "cp", "chmod", "awk", "rm", "mktemp"]) {
    const source = process.env.PATH.split(path.delimiter).map(bin => path.join(bin, utility)).find(existsSync)
    if (source) symlinkSync(source, path.join(dir, utility))
  }
  for (const [locale, text] of [["zh-CN", "安装 sudo"], ["en-US", "Install sudo"], ["es-ES", "Instale sudo"], ["pt-BR", "Instale o sudo"], ["fr-FR", "Installez sudo"], ["ja-JP", "sudo をインストール"], ["unknown", "安装 sudo"]]) {
    const result = run("linux-amd64", { LINKSENSE_CLI_LANGUAGE: locale, PATH: dir }, { tty: true })
    assert.match(result.stdout, /LS_MANAGER_sudo/u)
    assert.ok(result.stdout.includes(text), result.stdout + result.stderr)
  }
})

test("interactive Linux sudo preserves only the selected instance, display, mirror and proxy settings", async t => {
  const { dir, build } = fixture(t)
  const run = launcher(dir, (await build()).root)
  const settings = {
    LINKSENSE_INSTALL_DIR: "/srv/linksense-secondary",
    LINKSENSE_CLI_LANGUAGE: "fr-FR",
    NO_COLOR: "1",
    LINKSENSE_IMAGE_MIRROR: "https://images.example.org",
    LINKSENSE_HUGGINGFACE_MIRRORS: "https://models.example.org",
  }
  const result = run("linux-arm64", { ...settings, LANG: "pt_BR.UTF-8", LC_MESSAGES: "ja_JP.UTF-8", LINKSENSE_INSTALL_ACTION: "upgrade" }, { tty: true })
  assert.match(result.stdout, /elevated\s+tty\s+linux-arm64/u, result.stderr)
  assert.deepEqual(readFileSync(path.join(dir, "sudo-settings"), "utf8").trim().split("\n"), Object.values(settings))
  assert.equal(readFileSync(path.join(dir, "sudo-locale"), "utf8"), "ja_JP.UTF-8")
})

test("a piped macOS launcher gives the native keyboard reader the actual terminal device", async t => {
  const { dir, build } = fixture(t)
  const run = launcher(dir, (await build()).root)
  for (const platform of ["darwin-amd64", "darwin-arm64"]) {
    const result = run(platform, {}, { tty: true })
    assert.match(result.stdout, /\/dev\/(?:ttys[0-9]+|pts\/[0-9]+)/u, result.stdout + result.stderr)
  }
})

test("piping to sh reconnects the terminal and elevates only a verified interactive Linux launch by a regular user", async t => {
  const { dir, build } = fixture(t)
  const run = launcher(dir, (await build()).root)
  const regular = run("linux-amd64", {}, { tty: true })
  assert.match(regular.stdout, /elevated\s+tty\s+linux-amd64/u, regular.stderr)
  for (const [platform, env] of [["darwin-arm64", {}], ["linux-arm64", { USER_ID: "0" }], ["linux-amd64", { ARG: "--help" }], ["linux-amd64", { TERM: "dumb" }]]) {
    const result = run(platform, env, { tty: true })
    assert.doesNotMatch(result.stdout, /elevated/u)
    assert.ok(result.stdout.includes(platform + " " + (env.ARG || "")), result.stdout + result.stderr)
  }
  assert.equal(run("linux-amd64", {}, { args: [] }).stdout.trim(), "linux-amd64")
  writeFileSync(path.join(dir, "linksense-manager-linux-amd64.tar.gz"), "corrupt")
  const blocked = run("linux-amd64", {}, { tty: true })
  assert.doesNotMatch(blocked.stdout, /elevated/u)
  assert.match(blocked.stdout, /LS_MANAGER_digest/u)
  assert.equal(readdirSync(dir).some(name => name.startsWith("linksense-bootstrap.")), false)
})

test("bootstrap recovers from a non-executable temporary directory before attempting a download", async t => {
  const { dir, build } = fixture(t)
  const run = launcher(dir, (await build()).root)
  const chmod = execFileSync("sh", ["-c", "command -v chmod"], { encoding: "utf8" }).trim()
  writeFileSync(path.join(dir, "chmod"), `#!/bin/sh
case "$2" in "$ROOT"/*) exit 0 ;; esac
exec "${chmod}" "$@"
`, { mode: 0o700 })
  const result = run("linux-amd64")
  assert.equal(result.status, 42, result.stderr)
  assert.equal(readFileSync(path.join(dir, "requests"), "utf8").trim().split("\n").length, 1)
  assert.equal(readdirSync(dir).some(name => name.startsWith("linksense-bootstrap.")), false)
})
