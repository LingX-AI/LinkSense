import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { mirrorReleaseImages, mirrorTargets, parseManifest } from "./release-image-mirror.mjs";

const registry = "linksense-registry.cn-shenzhen.cr.aliyuncs.com";
const repository = "rainbow/linksense";
const amd64Manifest = JSON.stringify({
  schemaVersion: 2,
  mediaType: "application/vnd.oci.image.manifest.v1+json",
  config: { mediaType: "application/vnd.oci.image.config.v1+json", digest: `sha256:${"d".repeat(64)}`, size: 2 },
  layers: [],
  annotations: { platform: "amd64" },
});
const arm64Manifest = JSON.stringify({
  schemaVersion: 2,
  mediaType: "application/vnd.oci.image.manifest.v1+json",
  config: { mediaType: "application/vnd.oci.image.config.v1+json", digest: `sha256:${"e".repeat(64)}`, size: 2 },
  layers: [],
  annotations: { platform: "arm64" },
});
const amd64Digest = `sha256:${createHash("sha256").update(amd64Manifest).digest("hex")}`;
const arm64Digest = `sha256:${createHash("sha256").update(arm64Manifest).digest("hex")}`;
const attestation = JSON.stringify({ schemaVersion: 2, annotations: { fixture: "arm64 attestation" }, layers: [] });
const attestationDigest = `sha256:${createHash("sha256").update(attestation).digest("hex")}`;
const releaseIndex = JSON.stringify({
  schemaVersion: 2,
  mediaType: "application/vnd.oci.image.index.v1+json",
  manifests: [
    { digest: amd64Digest, platform: { os: "linux", architecture: "amd64" } },
    { digest: `sha256:${"f".repeat(64)}`, platform: { os: "linux", architecture: "arm64", variant: "v9" } },
    { digest: arm64Digest, platform: { os: "linux", architecture: "arm64", variant: "v8" } },
  ],
});
const digest = `sha256:${createHash("sha256").update(releaseIndex).digest("hex")}`;
const otherIndex = JSON.stringify({ ...JSON.parse(releaseIndex), annotations: { changed: "true" } });
const otherDigest = `sha256:${createHash("sha256").update(otherIndex).digest("hex")}`;
const apiManifest = `RELEASE_VERSION=v0.3.14
IMAGE_LINKSENSE_API=ghcr.io/lingx-ai/linksense-api@${digest}
IMAGE_LINKSENSE_API_DIGEST=${digest}
`;
const manifest = `${apiManifest}IMAGE_POSTGRES=docker.io/library/postgres@${digest}
IMAGE_POSTGRES_DIGEST=${digest}
`;

async function createSkopeoFixture(t, prefix) {
  const directory = await mkdtemp(path.join(tmpdir(), prefix));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const state = path.join(directory, "state");
  const log = path.join(directory, "skopeo.log");
  const stdin = path.join(directory, "skopeo.stdin");
  const executable = path.join(directory, "skopeo");
  const manifestPath = path.join(directory, "release-manifest.env");
  await mkdir(state);
  await writeFile(manifestPath, apiManifest);
  await writeFile(executable, `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.SKOPEO_LOG, args.join(" ") + "\\n");
if (process.env.ACR_PASSWORD) process.exit(64);
const option = (name) => {
  const index = args.indexOf(name);
  return index < 0 ? null : args[index + 1];
};
const authFile = option("--authfile");
const anonymous = args.includes("--no-creds") || (authFile && path.basename(authFile) === "anonymous.json");
const reference = args.at(-1).replace(/^docker:\\/\\//u, "");
const mirror = reference.startsWith(process.env.SKOPEO_MIRROR);
const sourceReference = reference.includes("@") ? reference.slice(reference.indexOf("@") + 1) : null;
const platform = option("--override-arch");
const tag = reference.slice(reference.lastIndexOf(":") + 1);
const stateFile = (name) => path.join(process.env.SKOPEO_STATE, name);
const readState = (name) => {
  try {
    return fs.readFileSync(stateFile(name), "utf8").trim();
  } catch {
    return null;
  }
};
const writeState = (name, value) => fs.writeFileSync(stateFile(name), value + "\\n");
function missingManifest() {
  const repository = sourceReference ? reference.split("@")[0] : reference.slice(0, reference.lastIndexOf(":"));
  const plain = 'Error parsing image name "docker://' + reference + '": reading manifest ' + (sourceReference ?? tag) + " in " + repository + ": manifest unknown";
  // Real skopeo wraps the fatal message in a quoted logfmt field and escapes
  // the inner quotes; reproduce that exact shape when requested.
  console.error(process.env.SKOPEO_ESCAPED_MISSING === "1"
    ? 'time="2026-12-09T08:06:52Z" level=fatal msg="' + plain.replaceAll('"', '\\\\"') + '"'
    : plain);
  process.exit(1);
}
if (args[0] === "login") {
  fs.writeFileSync(process.env.SKOPEO_STDIN, fs.readFileSync(0, "utf8"));
  process.exit(0);
}
if (args[0] === "inspect") {
  const tagDigest = readState("top-" + tag);
  if (args.includes("--raw")) {
    if (!mirror && readState("origin-offline")) {
      console.error("Get registry manifest: connection reset by peer");
      process.exit(1);
    }
    const inspectionFailure = mirror && readState("inspection-failure");
    if (inspectionFailure) {
      console.error(inspectionFailure);
      process.exit(1);
    }
    const digestIsMirrored = sourceReference && fs.readdirSync(process.env.SKOPEO_STATE).some(name => (
      name.startsWith("top-") && readState(name) === sourceReference
    ));
    if ((sourceReference === process.env.SKOPEO_DIGEST && (!mirror || digestIsMirrored)) || tagDigest === process.env.SKOPEO_DIGEST) {
      if (anonymous && mirror && sourceReference && process.env.SKOPEO_ANONYMOUS_INDEX_DENIED === "1") {
        missingManifest();
      }
      process.stdout.write(process.env.SKOPEO_INDEX);
      process.exit(0);
    }
    if (tagDigest === process.env.SKOPEO_OTHER_DIGEST) {
      process.stdout.write(process.env.SKOPEO_OTHER_INDEX);
      process.exit(0);
    }
    if (sourceReference === process.env.SKOPEO_ATTESTATION_DIGEST) {
      const access = readState("attestation");
      if (!access || (anonymous && access === "private")) missingManifest();
      process.stdout.write(access === "corrupt" ? "{}" : process.env.SKOPEO_ATTESTATION);
      process.exit(0);
    }
    const platformByDigest = {
      [process.env.SKOPEO_PLATFORM_AMD64]: "amd64",
      [process.env.SKOPEO_PLATFORM_ARM64]: "arm64",
    };
    const childPlatform = platformByDigest[sourceReference ?? tagDigest];
    if (anonymous && childPlatform && process.env.SKOPEO_ANONYMOUS_PLATFORM_DENIED === "1") {
      missingManifest();
    }
    if (childPlatform && readState("digest-" + childPlatform)) {
      process.stdout.write(childPlatform === "amd64" ? process.env.SKOPEO_AMD64_MANIFEST : process.env.SKOPEO_ARM64_MANIFEST);
      process.exit(0);
    }
    missingManifest();
  }
  const format = option("--format");
  let result = null;
  if (format === "{{.Digest}}" && !platform) {
    result = readState("top-" + tag);
    if (result === process.env.SKOPEO_DIGEST && !readState("digest-amd64")) {
      console.error("Error parsing manifest for image: choosing an image from manifest list: manifest unknown");
      process.exit(1);
    }
  }
  if (!result) {
    console.error("manifest unknown");
    process.exit(1);
  }
  console.log(result);
  process.exit(0);
}
if (args[0] === "copy") {
  const destination = reference;
  const destinationTag = destination.slice(destination.lastIndexOf(":") + 1);
  const copyFailure = readState("copy-failure");
  if (copyFailure) {
    console.error(copyFailure);
    process.exit(1);
  }
  if (readState("top-" + destinationTag)) {
    console.error("denied: immutable tag already exists");
    process.exit(1);
  }
  if (!args.includes("--all")) {
    const expected = args.at(-2).split("@")[1];
    if (![process.env.SKOPEO_PLATFORM_AMD64, process.env.SKOPEO_PLATFORM_ARM64].includes(expected)) process.exit(65);
    const architecture = expected === process.env.SKOPEO_PLATFORM_AMD64 ? "amd64" : "arm64";
    const suffix = "-linux-" + architecture;
    if (!destinationTag.endsWith(suffix)) process.exit(65);
    const mainTag = destinationTag.slice(0, -suffix.length);
    writeState("top-" + destinationTag, expected);
    writeState("platform-" + mainTag + "-" + architecture, expected);
    writeState("digest-" + architecture, "1");
  } else {
    const attemptFile = stateFile("copy-attempted");
    if (process.env.SKOPEO_FAIL_FIRST_COPY === "1" && !fs.existsSync(attemptFile)) {
      fs.writeFileSync(attemptFile, "1\\n");
      console.error("unexpected EOF");
      process.exit(1);
    }
    writeState("top-" + destinationTag, process.env.SKOPEO_DIGEST);
    if (process.env.SKOPEO_COPY_PLATFORMS === "1") {
      writeState("platform-" + destinationTag + "-amd64", process.env.SKOPEO_PLATFORM_AMD64);
      writeState("platform-" + destinationTag + "-arm64", process.env.SKOPEO_PLATFORM_ARM64);
      writeState("digest-amd64", "1");
      writeState("digest-arm64", "1");
    }
    if (readState("lose-copy-response")) {
      console.error("unexpected EOF");
      process.exit(1);
    }
  }
  console.log(destination);
  process.exit(0);
}
process.exit(64);
`, { mode: 0o755 });
  return { manifestPath, state, log, stdin, executable };
}

function installSkopeoEnvironment(fixture, {
  publishPlatforms = true,
  failFirstCopy = false,
  denyAnonymousIndex = false,
  denyAnonymousPlatforms = false,
  index = releaseIndex,
} = {}) {
  const indexDigest = `sha256:${createHash("sha256").update(index).digest("hex")}`;
  const values = {
    ACR_PASSWORD: "test-password-value",
    SKOPEO: fixture.executable,
    SKOPEO_LOG: fixture.log,
    SKOPEO_STDIN: fixture.stdin,
    SKOPEO_STATE: fixture.state,
    SKOPEO_MIRROR: `${registry}/${repository}`,
    SKOPEO_INDEX: index,
    SKOPEO_DIGEST: indexDigest,
    SKOPEO_OTHER_INDEX: otherIndex,
    SKOPEO_OTHER_DIGEST: otherDigest,
    SKOPEO_AMD64_MANIFEST: amd64Manifest,
    SKOPEO_ARM64_MANIFEST: arm64Manifest,
    SKOPEO_ATTESTATION: attestation,
    SKOPEO_ATTESTATION_DIGEST: attestationDigest,
    SKOPEO_PLATFORM_AMD64: amd64Digest,
    SKOPEO_PLATFORM_ARM64: arm64Digest,
    SKOPEO_COPY_PLATFORMS: publishPlatforms ? "1" : "0",
    SKOPEO_FAIL_FIRST_COPY: failFirstCopy ? "1" : "0",
    SKOPEO_ANONYMOUS_INDEX_DENIED: denyAnonymousIndex ? "1" : "0",
    SKOPEO_ANONYMOUS_PLATFORM_DENIED: denyAnonymousPlatforms ? "1" : "0",
    SKOPEO_ESCAPED_MISSING: process.env.SKOPEO_ESCAPED_MISSING,
  };
  const previous = new Map();
  for (const [key, value] of Object.entries(values)) {
    previous.set(key, process.env[key]);
    process.env[key] = value;
  }
  return () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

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
  const fixture = await createSkopeoFixture(t, "linksense-mirror-");
  const restoreEnvironment = installSkopeoEnvironment(fixture);
  try {
    const { manifestPath } = fixture;
    const output = [];
    const targets = await mirrorReleaseImages({
      manifestPath,
      registry,
      repository,
      username: "ci-user",
      verifyAnonymous: true,
      log: (line) => output.push(line),
    });
    assert.equal(targets.length, 1);
    assert.match(output.join("\n"), /copy api -> .*:api-v0\.3\.14/u);
    assert.match(output.join("\n"), /anonymous api-v0\.3\.14: ok/u);
    const calls = await readFile(fixture.log, "utf8");
    assert.doesNotMatch(calls, /test-password-value/u);
    assert.match(calls, /^login --command-timeout 2m --username ci-user --password-stdin\b/mu);
    assert.match(calls, /^copy --command-timeout 180m --all --preserve-digests\b/mu);
    assert.doesNotMatch(calls, /--retry-times/u);
    for (const expected of [digest, amd64Digest, arm64Digest]) {
      assert.ok(calls.split("\n").some(line => (
        line.startsWith("inspect --command-timeout 2m --no-creds --raw ")
        && line.endsWith(`docker://${registry}/${repository}@${expected}`)
      )));
    }
    assert.equal((await readFile(fixture.stdin, "utf8")).trim(), "test-password-value");
    assert.equal((await readFile(path.join(fixture.state, "top-api-v0.3.14"), "utf8")).trim(), digest);
    assert.equal((await readFile(path.join(fixture.state, "platform-api-v0.3.14-amd64"), "utf8")).trim(), amd64Digest);
    assert.equal((await readFile(path.join(fixture.state, "platform-api-v0.3.14-arm64"), "utf8")).trim(), arm64Digest);

    await writeFile(fixture.log, "");
    await writeFile(path.join(fixture.state, "origin-offline"), "1\n");
    const rerun = await mirrorReleaseImages({
      manifestPath,
      registry,
      repository,
      username: "ci-user",
      password: "test-password-value",
      log: () => {},
    });
    assert.equal(rerun.length, 1);
    assert.doesNotMatch(await readFile(fixture.log, "utf8"), /^copy |ghcr\.io/mu);
  } finally {
    restoreEnvironment();
  }
});

test("an absent destination tag reported in skopeo's escaped fatal format is treated as missing", async (t) => {
  const fixture = await createSkopeoFixture(t, "linksense-mirror-escaped-missing-");
  process.env.SKOPEO_ESCAPED_MISSING = "1";
  t.after(() => { delete process.env.SKOPEO_ESCAPED_MISSING; });
  t.after(installSkopeoEnvironment(fixture));
  const output = [];
  const targets = await mirrorReleaseImages({
    manifestPath: fixture.manifestPath,
    registry,
    repository,
    username: "ci-user",
    verifyAnonymous: true,
    log: (line) => output.push(line),
  });
  assert.equal(targets.length, 1);
  assert.match(output.join("\n"), /copy api -> .*:api-v0\.3\.14/u);
  assert.match(output.join("\n"), /anonymous api-v0\.3\.14: ok/u);
});

test("missing ACR platform children are retained and anonymous verification checks both architectures", async (t) => {
  const fixture = await createSkopeoFixture(t, "linksense-mirror-platforms-");
  const restoreEnvironment = installSkopeoEnvironment(fixture, {
    publishPlatforms: false,
    failFirstCopy: true,
  });
  try {
    const { manifestPath } = fixture;
    const output = [];
    await mirrorReleaseImages({
      manifestPath,
      registry,
      repository,
      username: "ci-user",
      password: "test-password-value",
      verifyAnonymous: true,
      log: (line) => output.push(line),
    });

    const logs = output.join("\n");
    assert.match(logs, /api: copy attempt 1 failed; retrying \(2\/3\)/u);
    assert.match(logs, /retain api linux\/amd64/u);
    assert.match(logs, /retain api linux\/arm64/u);
    assert.match(logs, /anonymous api-v0\.3\.14: ok/u);
    const calls = await readFile(fixture.log, "utf8");
    for (const [architecture, expected] of [["amd64", amd64Digest], ["arm64", arm64Digest]]) {
      assert.ok(calls.split("\n").some(line => line.startsWith("copy ") && line.endsWith(
        `docker://ghcr.io/lingx-ai/linksense-api@${expected} docker://${registry}/${repository}:api-v0.3.14-linux-${architecture}`,
      )));
    }
    assert.equal((await readFile(path.join(fixture.state, "top-api-v0.3.14-linux-amd64"), "utf8")).trim(), amd64Digest);
    assert.equal((await readFile(path.join(fixture.state, "top-api-v0.3.14-linux-arm64"), "utf8")).trim(), arm64Digest);
  } finally {
    restoreEnvironment();
  }
});

test("an existing immutable index missing its host platform is repaired without recopying the index", async (t) => {
  const fixture = await createSkopeoFixture(t, "linksense-mirror-repair-");
  t.after(installSkopeoEnvironment(fixture, { publishPlatforms: false }));
  await writeFile(path.join(fixture.state, "top-api-v0.3.14"), `${digest}\n`);

  await mirrorReleaseImages({
    manifestPath: fixture.manifestPath,
    registry,
    repository,
    username: "ci-user",
    password: "test-password-value",
    verifyAnonymous: true,
    log: () => {},
  });

  assert.doesNotMatch(await readFile(fixture.log, "utf8"), /^copy [^\n]* --all\b/mu);
  assert.equal((await readFile(path.join(fixture.state, "top-api-v0.3.14-linux-amd64"), "utf8")).trim(), amd64Digest);
  assert.equal((await readFile(path.join(fixture.state, "top-api-v0.3.14-linux-arm64"), "utf8")).trim(), arm64Digest);
});

test("a lost copy response does not repeat the committed immutable write", async (t) => {
  const fixture = await createSkopeoFixture(t, "linksense-mirror-copy-response-");
  t.after(installSkopeoEnvironment(fixture));
  await writeFile(path.join(fixture.state, "lose-copy-response"), "1\n");

  await mirrorReleaseImages({
    manifestPath: fixture.manifestPath,
    registry,
    repository,
    username: "ci-user",
    password: "test-password-value",
    verifyAnonymous: true,
    log: () => {},
  });

  const copies = (await readFile(fixture.log, "utf8")).split("\n").filter(line => line.startsWith("copy "));
  assert.equal(copies.length, 1);
});

for (const [name, failureFile, detail, copies, expectedDetail] of [
  ["a credential helper error stops before any copy", "inspection-failure", "Error parsing image name: credential helper not found (StatusCode: 404)", 0, "credential helper not found"],
  ["a temporary inspection error stops before any copy", "inspection-failure", "pinging container registry: received unexpected HTTP status: 503", 0, "received unexpected HTTP status: 503"],
  ["a copy authorization failure stops after one attempt", "copy-failure", "unauthorized: authentication required: unexpected EOF", 1, "unauthorized: authentication required"],
  ["a persistent unexpected EOF stops after three attempts", "copy-failure", "writing blob: unexpected EOF", 3, "writing blob: unexpected EOF"],
]) {
  test(name, async (t) => {
    const fixture = await createSkopeoFixture(t, "linksense-mirror-failure-");
    t.after(installSkopeoEnvironment(fixture));
    await writeFile(path.join(fixture.state, failureFile), detail);

    await assert.rejects(mirrorReleaseImages({
      manifestPath: fixture.manifestPath,
      registry,
      repository,
      username: "ci-user",
      log: () => {},
    }), (error) => {
      assert.match(error.message, /skopeo (?:inspect|copy) failed with exit 1/u);
      assert.ok(error.message.includes(expectedDetail), `failure message must keep the registry detail: ${error.message}`);
      return true;
    });

    const calls = await readFile(fixture.log, "utf8");
    assert.equal((calls.match(/^copy /gmu) ?? []).length, copies);
    await assert.rejects(readFile(path.join(fixture.state, "top-api-v0.3.14")), { code: "ENOENT" });
  });
}

test("registry failure details are bounded and credentials never reach the message", async (t) => {
  const fixture = await createSkopeoFixture(t, "linksense-mirror-long-failure-");
  t.after(installSkopeoEnvironment(fixture));
  const echoedCredential = "ci-user";
  await writeFile(path.join(fixture.state, "inspection-failure"), `denied:\n${"x".repeat(2000)} ${echoedCredential}`);

  await assert.rejects(mirrorReleaseImages({
    manifestPath: fixture.manifestPath,
    registry,
    repository,
    username: "ci-user",
    log: () => {},
  }), (error) => {
    assert.ok(error.message.length < 600, `failure message must stay bounded: ${error.message.length}`);
    assert.ok(!error.message.includes(echoedCredential), "failure message must not echo credentials");
    assert.ok(!error.message.includes("\n"), "failure message must stay on one line");
    return true;
  });
});

test("an index with two compatible arm64 descriptors fails before any copy", async (t) => {
  const fixture = await createSkopeoFixture(t, "linksense-mirror-duplicate-platform-");
  const index = JSON.parse(releaseIndex);
  index.manifests.push({ digest: arm64Digest, platform: { os: "linux", architecture: "arm64" } });
  const serialized = JSON.stringify(index);
  const alternateDigest = `sha256:${createHash("sha256").update(serialized).digest("hex")}`;
  t.after(installSkopeoEnvironment(fixture, { index: serialized }));
  await writeFile(fixture.manifestPath, apiManifest.replaceAll(digest, alternateDigest));

  await assert.rejects(mirrorReleaseImages({
    manifestPath: fixture.manifestPath,
    registry,
    repository,
    username: "ci-user",
    log: () => {},
  }), /exactly one valid linux\/arm64 manifest/u);
  assert.doesNotMatch(await readFile(fixture.log, "utf8"), /^copy /mu);
});

for (const [access, failure] of [
  ["missing", /attestation.*unavailable/iu],
  ["private", /anonymous.*attestation/iu],
  ["corrupt", /manifest bytes hash/iu],
  ["public", null],
]) {
  test(`a ${access} attestation referenced by the arm64 image is checked even when both platforms exist`, async (t) => {
    const fixture = await createSkopeoFixture(t, "linksense-mirror-attestation-");
    const index = JSON.parse(releaseIndex);
    index.manifests.push({
      digest: attestationDigest,
      platform: { os: "unknown", architecture: "unknown" },
      annotations: { "vnd.docker.reference.type": "attestation-manifest", "vnd.docker.reference.digest": arm64Digest },
    });
    const serialized = JSON.stringify(index);
    const expected = `sha256:${createHash("sha256").update(serialized).digest("hex")}`;
    t.after(installSkopeoEnvironment(fixture, { index: serialized }));
    await writeFile(fixture.manifestPath, apiManifest.replaceAll(digest, expected));
    if (access !== "missing") await writeFile(path.join(fixture.state, "attestation"), access);
    const check = mirrorReleaseImages({
      manifestPath: fixture.manifestPath, registry, repository, username: "ci-user",
      verifyAnonymous: access !== "missing", log: () => {},
    });
    if (failure) await assert.rejects(check, failure);
    else {
      await check;
      const calls = await readFile(fixture.log, "utf8");
      assert.ok(calls.split("\n").some(line => line.includes("--no-creds --raw") && line.endsWith(`@${attestationDigest}`)));
    }
  });
}

test("anonymous access to the exact release index digest is required when the tag and children are readable", async (t) => {
  const fixture = await createSkopeoFixture(t, "linksense-mirror-anonymous-index-");
  t.after(installSkopeoEnvironment(fixture, { denyAnonymousIndex: true }));
  await assert.rejects(
    mirrorReleaseImages({
      manifestPath: fixture.manifestPath,
      registry,
      repository,
      username: "ci-user",
      password: "test-password-value",
      verifyAnonymous: true,
      log: () => {},
    }),
    /Anonymous ACR access failed for api-v0\.3\.14/u,
  );
});

test("anonymous platform access blocks release publication", async (t) => {
  const fixture = await createSkopeoFixture(t, "linksense-mirror-anonymous-platform-");
  const restoreEnvironment = installSkopeoEnvironment(fixture, { denyAnonymousPlatforms: true });
  try {
    await assert.rejects(
      mirrorReleaseImages({
        manifestPath: fixture.manifestPath,
        registry,
        repository,
        username: "ci-user",
        password: "test-password-value",
        verifyAnonymous: true,
        log: () => {},
      }),
      /Anonymous ACR platform access failed for api-v0\.3\.14 linux\/amd64/u,
    );
  } finally {
    restoreEnvironment();
  }
});

test("an immutable ACR tag pointing at another digest fails instead of overwriting", async (t) => {
  const fixture = await createSkopeoFixture(t, "linksense-mirror-mismatch-");
  const restoreEnvironment = installSkopeoEnvironment(fixture, { publishPlatforms: false });
  await writeFile(path.join(fixture.state, "top-api-v0.3.14"), `${otherDigest}\n`);
  try {
    await assert.rejects(
      mirrorReleaseImages({
        manifestPath: fixture.manifestPath,
        registry,
        repository,
        username: "ci-user",
        password: "test-password-value",
        log: () => {},
      }),
      /already points to/u,
    );
    assert.doesNotMatch(await readFile(fixture.log, "utf8"), /^copy /mu);
  } finally {
    restoreEnvironment();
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
