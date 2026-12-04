import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { mirrorReleaseImages, mirrorTargets, parseManifest } from "./release-image-mirror.mjs";

const registry = "linksense-registry.cn-shenzhen.cr.aliyuncs.com";
const repository = "rainbow/linksense";
const digest = `sha256:${"a".repeat(64)}`;
const manifest = `RELEASE_VERSION=v0.3.14
IMAGE_LINKSENSE_API=ghcr.io/lingx-ai/linksense-api@${digest}
IMAGE_LINKSENSE_API_DIGEST=${digest}
IMAGE_POSTGRES=docker.io/library/postgres@${digest}
IMAGE_POSTGRES_DIGEST=${digest}
`;

test("mirror targets use one immutable ACR repository and role-version tags", () => {
  const targets = mirrorTargets(parseManifest(manifest), { registry, repository });
  assert.deepEqual(targets.map(({ role, tag, destination, digest: imageDigest }) => ({ role, tag, destination, digest: imageDigest })), [
    {
      role: "api",
      tag: "api-v0.3.14",
      destination: `${registry}/${repository}:api-v0.3.14`,
      digest,
    },
    {
      role: "postgres",
      tag: "postgres-v0.3.14",
      destination: `${registry}/${repository}:postgres-v0.3.14`,
      digest,
    },
  ]);
});

test("mirroring logs in with the password on stdin and preserves the source digest", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "linksense-mirror-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const state = path.join(directory, "state");
  const log = path.join(directory, "skopeo.log");
  const stdin = path.join(directory, "skopeo.stdin");
  await import("node:fs/promises").then(({ mkdir }) => mkdir(state));
  const executable = path.join(directory, "skopeo");
  await writeFile(executable, `#!/bin/sh
printf '%s\\n' "$*" >> "$SKOPEO_LOG"
case "$1" in
  login)
    cat > "$SKOPEO_STDIN"
    exit 0
    ;;
  inspect)
    for argument do reference=$argument; done
    tag=\${reference##*:}
    if [ -f "$SKOPEO_STATE/$tag" ]; then
      cat "$SKOPEO_STATE/$tag"
      exit 0
    fi
    echo "manifest unknown" >&2
    exit 1
    ;;
  copy)
    for argument do destination=$argument; done
    tag=\${destination##*:}
    printf '%s\\n' "$SKOPEO_DIGEST" > "$SKOPEO_STATE/$tag"
    exit 0
    ;;
  *) exit 64 ;;
esac
`, { mode: 0o755 });
  const previous = process.env.SKOPEO;
  process.env.SKOPEO = executable;
  process.env.SKOPEO_LOG = log;
  process.env.SKOPEO_STDIN = stdin;
  process.env.SKOPEO_STATE = state;
  process.env.SKOPEO_DIGEST = digest;
  try {
    const manifestPath = path.join(directory, "release-manifest.env");
    const sourceManifest = `RELEASE_VERSION=v0.3.14\nIMAGE_LINKSENSE_API=ghcr.io/lingx-ai/linksense-api@${digest}\n`;
    await writeFile(manifestPath, sourceManifest);
    const output = [];
    const targets = await mirrorReleaseImages({
      manifestPath,
      registry,
      repository,
      username: "ci-user",
      password: "test-password-value",
      verifyAnonymous: true,
      log: (line) => output.push(line),
    });
    assert.equal(targets.length, 1);
    assert.match(output.join("\n"), /copy api -> .*:api-v0\.3\.14/u);
    const calls = await readFile(log, "utf8");
    assert.doesNotMatch(calls, /test-password-value/u);
    assert.ok(calls.includes("login --username ci-user --password-stdin"));
    assert.ok(calls.includes("copy --all --preserve-digests"));
    assert.equal((await readFile(stdin, "utf8")).trim(), "test-password-value");
    assert.equal((await readFile(path.join(state, "api-v0.3.14"), "utf8")).trim(), digest);

    await writeFile(log, "");
    const rerun = await mirrorReleaseImages({
      manifestPath,
      registry,
      repository,
      username: "ci-user",
      password: "test-password-value",
      log: () => {},
    });
    assert.equal(rerun.length, 1);
    assert.doesNotMatch(await readFile(log, "utf8"), /copy --all/u);
  } finally {
    if (previous === undefined) delete process.env.SKOPEO;
    else process.env.SKOPEO = previous;
    delete process.env.SKOPEO_LOG;
    delete process.env.SKOPEO_STDIN;
    delete process.env.SKOPEO_STATE;
    delete process.env.SKOPEO_DIGEST;
  }
});

test("an immutable ACR tag pointing at another digest fails instead of overwriting", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "linksense-mirror-mismatch-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const state = path.join(directory, "state");
  await import("node:fs/promises").then(({ mkdir }) => mkdir(state));
  const other = `sha256:${"b".repeat(64)}`;
  await writeFile(path.join(state, "api-v0.3.14"), `${other}\n`);
  const executable = path.join(directory, "skopeo");
  await writeFile(executable, `#!/bin/sh
case "$1" in
  login) cat > /dev/null; exit 0 ;;
  inspect)
    for argument do reference=$argument; done
    tag=\${reference##*:}
    cat "$SKOPEO_STATE/$tag"
    ;;
  *) exit 64 ;;
esac
`, { mode: 0o755 });
  const previous = process.env.SKOPEO;
  process.env.SKOPEO = executable;
  process.env.SKOPEO_STATE = state;
  try {
    const manifestPath = path.join(directory, "release-manifest.env");
    await writeFile(manifestPath, `RELEASE_VERSION=v0.3.14\nIMAGE_LINKSENSE_API=ghcr.io/lingx-ai/linksense-api@${digest}\n`);
    await assert.rejects(
      mirrorReleaseImages({
        manifestPath,
        registry,
        repository,
        username: "ci-user",
        password: "test-password-value",
        log: () => {},
      }),
      /already points to/u,
    );
  } finally {
    if (previous === undefined) delete process.env.SKOPEO;
    else process.env.SKOPEO = previous;
    delete process.env.SKOPEO_STATE;
  }
});

test("dry runs do not authenticate or call skopeo", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "linksense-mirror-dry-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const log = path.join(directory, "skopeo.log");
  const previous = process.env.SKOPEO;
  process.env.SKOPEO = path.join(directory, "missing-skopeo");
  try {
    const manifestPath = path.join(directory, "release-manifest.env");
    await writeFile(manifestPath, `RELEASE_VERSION=v0.3.14\nIMAGE_LINKSENSE_API=ghcr.io/lingx-ai/linksense-api@${digest}\n`);
    const output = [];
    const targets = await mirrorReleaseImages({
      manifestPath,
      registry,
      repository,
      dryRun: true,
      log: (line) => output.push(line),
    });
    assert.equal(targets.length, 1);
    assert.match(output.join("\n"), /api: .* -> .*:api-v0\.3\.14/u);
    await assert.rejects(readFile(log), { code: "ENOENT" });
  } finally {
    if (previous === undefined) delete process.env.SKOPEO;
    else process.env.SKOPEO = previous;
  }
});
