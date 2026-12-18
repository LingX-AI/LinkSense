import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const execute = promisify(execFile);
const capabilityFields = ["CapInh", "CapPrm", "CapEff", "CapBnd", "CapAmb"];

function statusField(status, name) {
  const value = status.match(new RegExp(`^${name}:\\s*(.+)$`, "mu"))?.[1];
  assert.ok(value, `missing Linux process field: ${name}`);
  return value.trim();
}

export function assertTaskProcessStatus(status, identity) {
  for (const [field, expected] of [["Uid", identity.uid], ["Gid", identity.gid]]) {
    assert.deepEqual(statusField(status, field).split(/\s+/u).map(Number),
      [expected, expected, expected, expected], `unexpected task ${field}`);
  }
  for (const field of capabilityFields) {
    assert.match(statusField(status, field), /^0{16}$/u, `task retained ${field}`);
  }
  assert.equal(statusField(status, "NoNewPrivs"), "1", "task must not gain privileges on exec");
}

export async function assertDshRuntimeSmoke(dsh, run = execute) {
  const dshResult = await run(dsh.command, dsh.args, {
    env: { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin` },
    // Plan and Goal add serial cold ACP starts to the history suite. Keep the
    // per-turn deadlines and leave 40s of the Docker timeout for other probes.
    encoding: "utf8", timeout: 90_000, maxBuffer: 16_384,
  });
  assert.match(dshResult.stdout, /^DSH runtime smoke passed:/mu);
}

export async function assertWorkerIsolation(runtimeRoot) {
  const load = (relative) => import(pathToFileURL(path.join(runtimeRoot, relative)).href);
  const { linksenseRuntimeIdentity } = await load("node_modules/@linksense/shared/dist/index.js");
  const { isolatedChildInvocation } = await load("dist/child-process-isolation.js");
  const { assertCodexRuntimeVersion } = await load("dist/codex/runtime-version.js");
  const { probeHarnessStartup } = await load("dist/harness/runtime.js");
  const dshBootstrapDirectory = process.env.LINKSENSE_DSH_BOOTSTRAP_DIR;
  assert.ok(dshBootstrapDirectory, "Worker image must configure the DSH bootstrap directory");
  const identity = { uid: linksenseRuntimeIdentity.taskUid, gid: linksenseRuntimeIdentity.sharedGid };
  assert.equal(process.getuid(), linksenseRuntimeIdentity.apiUid, "smoke must start as the trusted supervisor");
  assert.equal(process.getgid(), identity.gid);
  const supervisorStatus = await readFile("/proc/self/status", "utf8");
  for (const field of capabilityFields) {
    // Linux CAP_SETPCAP is capability 8. It belongs only to the supervisor.
    assert.ok((BigInt(`0x${statusField(supervisorStatus, field)}`) & 0x100n) !== 0n,
      `supervisor needs SETPCAP in ${field} to clear task capabilities`);
  }
  const invocation = isolatedChildInvocation(process.execPath, ["--input-type=module", "--eval", `
    import assert from 'node:assert/strict';
    import { execFileSync } from 'node:child_process';
    import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
    import path from 'node:path';
    assert.throws(() => process.setuid(0), { code: 'EPERM' });
    assert.throws(() => process.setgid(0), { code: 'EPERM' });
    const root = await mkdtemp('/tmp/linksense-pnpm-smoke-');
    try {
      const runtime = path.join(root, '.local/share/linksense');
      const project = path.join(runtime, 'node');
      const store = path.join(runtime, 'cache/pnpm/store');
      async function packFixture(name) {
        const directory = path.join(root, name);
        const fixture = path.join(root, name + '.tgz');
        await mkdir(path.join(directory, 'package'), { recursive: true });
        await writeFile(path.join(directory, 'package/package.json'), JSON.stringify({ name, version: '1.0.0' }));
        execFileSync('/usr/bin/tar', ['--format=ustar', '-czf', fixture, '-C', directory, 'package']);
        return fixture;
      }
      const fixture = await packFixture('linksense-offline-smoke');
      const env = {
        PATH: process.env.PATH,
        HOME: root,
        TMPDIR: root,
        LINKSENSE_USER_NODE_PROJECT: project,
        LINKSENSE_NODE_PACKAGE_REGISTRY_URL: 'https://npm.example.test/',
        XDG_CACHE_HOME: path.join(root, 'cache'),
        PNPM_HOME: path.join(runtime, 'pnpm-home'),
        npm_config_store_dir: store,
      };
      const managed = (args) => execFileSync('/opt/linksense/bin/linksense-pnpm', args, {
        timeout: 6_000, encoding: 'utf8', env,
      });
      assert.equal(managed(['--version']).trim(), '12.25.1');
      managed(['add', '--offline', fixture]);
      const installed = await readFile(path.join(project, 'node_modules', 'linksense-offline-smoke', 'package.json'), 'utf8');
      assert.equal(JSON.parse(installed).version, '1.0.0');
      await rm(project, { recursive: true });
      await mkdir(project);
      const manifestPath = path.join(project, 'package.json');
      await writeFile(manifestPath, JSON.stringify({ name: 'legacy-runtime', private: true }));
      execFileSync(process.execPath, ['/opt/linksense/tooling/pnpm-legacy/bin/pnpm.cjs',
        '--dir', project, 'add', '--offline', fixture], { env, timeout: 6_000 });
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
      // The Worker supervisor updates this field during startup.
      await writeFile(manifestPath, JSON.stringify({ ...manifest, packageManager: 'pnpm@12.25.1' }));
      assert.equal(managed(['--version']).trim(), '10.34.9');
      const added = await packFixture('linksense-legacy-update');
      managed(['add', '--offline', added]);
      managed(['remove', 'linksense-legacy-update']);
      assert.deepEqual(Object.keys(JSON.parse(await readFile(manifestPath, 'utf8')).dependencies), ['linksense-offline-smoke']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
    console.log(await readFile('/proc/self/status', 'utf8'));
  `], identity);
  const { stdout } = await execute(invocation.command, invocation.args, {
    encoding: "utf8", timeout: 20_000, maxBuffer: 16_384,
  });
  assertTaskProcessStatus(stdout, identity);
  await assertCodexRuntimeVersion({ command: "codex", processIdentity: identity });
  for (const harness of ["codex", "pi", "dsh", "claude"]) {
    await probeHarnessStartup({ harness, dshBootstrapDirectory, processIdentity: identity });
  }
  const dsh = isolatedChildInvocation(process.execPath, [
    path.join(runtimeRoot, "dsh-runtime-smoke.mjs"),
    dshBootstrapDirectory,
  ], identity);
  await assertDshRuntimeSmoke(dsh);
  console.log(JSON.stringify({ taskUid: identity.uid, taskGid: identity.gid,
    capabilitiesCleared: true, privilegeEscalationDenied: true, codexVersionVerified: true,
    alternativeHarnessStartupVerified: true, dshRuntimeVerified: true, claudeRuntimeVerified: true }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await assertWorkerIsolation(path.resolve(process.argv[2] ?? process.cwd()));
}
