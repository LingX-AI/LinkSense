#!/usr/bin/env node
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const pinnedReference = /^[a-z0-9][a-z0-9.-]*(?::[0-9]{1,5})?\/[a-z0-9][a-z0-9._/-]*@sha256:[0-9a-f]{64}$/u;
const digestPattern = /^sha256:[0-9a-f]{64}$/u;
const registryPattern = /^[a-z0-9][a-z0-9.-]*(?::[0-9]{1,5})?$/u;
const repositoryPattern = /^[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*$/u;
const versionPattern = /^v[0-9]+\.[0-9]+\.[0-9]+$/u;
const mirrorPlatforms = ["amd64", "arm64"];
const copyAttempts = 3;

export function parseManifest(source) {
  const entries = Object.create(null);
  for (const line of source.split(/\r?\n/u)) {
    if (!line || line.startsWith("#")) continue;
    const match = /^([A-Z][A-Z0-9_]*)=([^\r\n]*)$/u.exec(line);
    if (!match || Object.hasOwn(entries, match[1])) {
      throw new Error("Invalid or duplicate release manifest entry");
    }
    entries[match[1]] = match[2];
  }
  return entries;
}

export function mirrorRole(key) {
  if (!key.startsWith("IMAGE_") || key.endsWith("_DIGEST")) return null;
  return key.slice("IMAGE_".length).replace(/^LINKSENSE_/u, "").toLowerCase().replaceAll("_", "-");
}

export function mirrorTargets(manifest, { registry, repository, version = manifest.RELEASE_VERSION }) {
  if (!registryPattern.test(registry)) throw new Error(`Invalid ACR registry: ${registry}`);
  if (!repositoryPattern.test(repository)) throw new Error(`Invalid ACR repository: ${repository}`);
  if (!versionPattern.test(version ?? "")) throw new Error(`Invalid release version: ${version}`);
  const targets = [];
  for (const [key, reference] of Object.entries(manifest)) {
    const role = mirrorRole(key);
    if (!role) continue;
    if (!pinnedReference.test(reference)) throw new Error(`${key} must be an immutable OCI reference`);
    const digest = reference.slice(reference.indexOf("@") + 1);
    const recordedDigest = manifest[`${key}_DIGEST`];
    if (recordedDigest && recordedDigest !== digest) {
      throw new Error(`${key} does not match ${key}_DIGEST`);
    }
    targets.push({
      key,
      role,
      source: reference,
      digest,
      tag: `${role}-${version}`,
      destination: `${registry}/${repository}:${role}-${version}`,
    });
  }
  if (targets.length === 0) throw new Error("Release manifest contains no images to mirror");
  return targets;
}

function skopeo(args, input) {
  return new Promise((resolve, reject) => {
    const [command, ...options] = args;
    const deadline = command === "copy" ? "180m" : "2m";
    const env = { ...process.env };
    delete env.ACR_PASSWORD;
    const child = spawn(process.env.SKOPEO || "skopeo", [command, "--command-timeout", deadline, ...options], {
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdout = [];
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) {
        resolve(Buffer.concat(stdout));
        return;
      }
      const failure = registryFailure(command, stderr);
      const detail = stderr.replace(/\s+/gu, " ").trim().slice(0, 500);
      reject(Object.assign(new Error(`skopeo ${command} failed with exit ${code}${failure ? ` (${failure})` : ""}${detail ? `: ${detail}` : ""}`), { failure }));
    });
    child.stdin.on("error", (error) => {
      if (error.code !== "EPIPE") reject(error);
    });
    child.stdin.end(input ?? "");
  });
}

function registryFailure(command, stderr) {
  if (command === "inspect") {
    // skopeo wraps the fatal message in quotes and escapes the inner image
    // name, so the parser must accept both "docker://" and \"docker://\".
    const detail = /(?:parsing image name \\?"docker:\/\/[^"\r\n]+?\\?":|retrieving manifest for image:) reading manifest \S+ in \S+: ([^\r\n]+)/iu.exec(stderr)?.[1];
    if (detail && /^(?:manifest unknown\b|name unknown\b|repository name not known to registry\b|StatusCode: 404,)/iu.test(detail)) {
      return "missing manifest";
    }
  }
  if (command === "copy" && !/unauthorized|authentication required|invalid username\/password|denied:|permission denied/iu.test(stderr)) {
    if (/(?:^|:\s)(?:unexpected )?EOF"?\s*$/imu.test(stderr)
      || /\b(?:connection reset by peer|broken pipe|i\/o timeout|too many requests to registry)\b/iu.test(stderr)
      || /(?:received unexpected HTTP status:|invalid status code from registry) (?:429|500|502|503|504)\b/iu.test(stderr)) {
      return "transient registry failure";
    }
  }
  return null;
}

async function inspectRaw(authFile, reference) {
  try {
    const auth = authFile ? ["--authfile", authFile] : ["--no-creds"];
    return await skopeo(["inspect", ...auth, "--raw", `docker://${reference}`]);
  } catch (error) {
    if (error.failure === "missing manifest") return null;
    throw error;
  }
}

function digestOf(content) {
  return `sha256:${createHash("sha256").update(content).digest("hex")}`;
}

async function inspectDigest(authFile, reference) {
  const raw = await inspectRaw(authFile, reference);
  return raw === null ? null : digestOf(raw);
}

async function inspectChildManifest(authFile, repository, expectedDigest) {
  const actualDigest = await inspectDigest(authFile, `${repository}@${expectedDigest}`);
  if (actualDigest === null) return false;
  if (actualDigest !== expectedDigest) {
    throw new Error(`Child manifest bytes hash to ${actualDigest}, expected ${expectedDigest}`);
  }
  return true;
}

function requiredManifests(rawIndex, tag) {
  let index;
  try {
    index = JSON.parse(rawIndex);
  } catch {
    throw new Error(`Invalid multi-platform index for ${tag}`);
  }
  if (index?.schemaVersion !== 2 || !Array.isArray(index.manifests)) {
    throw new Error(`Invalid multi-platform index for ${tag}`);
  }
  const digests = {};
  for (const platform of mirrorPlatforms) {
    // Match the platform requirements used by scripts/resolve-release-image.sh.
    const matches = index.manifests.filter(image => {
      const imagePlatform = image?.platform;
      if (imagePlatform?.os !== "linux" || imagePlatform.architecture !== platform) return false;
      const variant = imagePlatform.variant ?? "";
      return variant === "" || (platform === "arm64" && variant === "v8");
    });
    const digest = matches[0]?.digest;
    if (matches.length !== 1 || typeof digest !== "string" || !digestPattern.test(digest)) {
      throw new Error(`Index for ${tag} must contain exactly one valid linux/${platform} manifest`);
    }
    digests[platform] = digest;
  }
  // Docker also fetches the attestations linked to the selected platform.
  // Missing ones can break a pull even when the executable image is intact.
  const attestations = new Set();
  for (const { annotations, digest } of index.manifests) {
    if (annotations?.["vnd.docker.reference.type"] !== "attestation-manifest"
      || !Object.values(digests).includes(annotations["vnd.docker.reference.digest"])) continue;
    if (typeof digest !== "string" || !digestPattern.test(digest)) {
      throw new Error(`Invalid attestation manifest digest for ${tag}`);
    }
    attestations.add(digest);
  }
  return { platforms: digests, attestations };
}

async function copyWithRetries({ authFile, source, destination, expectedDigest, all = false, label, log }) {
  const args = [
    "copy", ...(all ? ["--all"] : []), "--preserve-digests", "--authfile", authFile,
    `docker://${source}`, `docker://${destination}`,
  ];
  for (let attempt = 1; attempt <= copyAttempts; attempt += 1) {
    let failure;
    try {
      await skopeo(args);
    } catch (error) {
      if (error.failure !== "transient registry failure") throw error;
      failure = error;
    }
    // A dropped response can hide a successful write to an immutable tag.
    const copied = await inspectDigest(authFile, destination);
    if (copied === expectedDigest) return;
    if (copied !== null || !failure) {
      throw new Error(`Mirror digest mismatch for ${destination}: ${copied ?? "not found"} != ${expectedDigest}`);
    }
    if (attempt === copyAttempts) throw failure;
    log(`${label}: copy attempt ${attempt} failed; retrying (${attempt + 1}/${copyAttempts})`);
  }
}

async function ensurePlatformAvailable(authFile, target, repository, platform, expectedDigest, log) {
  if (await inspectChildManifest(authFile, repository, expectedDigest)) {
    log(`platform ${target.role} linux/${platform}: ok`);
    return;
  }

  const platformReference = `${target.destination}-linux-${platform}`;
  const existingChild = await inspectDigest(authFile, platformReference);
  if (existingChild && existingChild !== expectedDigest) {
    throw new Error(
      `ACR child tag ${platformReference} points to ${existingChild}; expected ${expectedDigest}`,
    );
  }
  if (!existingChild) {
    log(`retain ${target.role} linux/${platform} -> ${platformReference}`);
    await copyWithRetries({
      authFile,
      source: `${target.source.slice(0, target.source.indexOf("@"))}@${expectedDigest}`,
      destination: platformReference,
      expectedDigest,
      label: `${target.role} linux/${platform}`,
      log,
    });
  }

  if (!(await inspectChildManifest(authFile, repository, expectedDigest))) {
    throw new Error(
      `ACR platform ${target.role} linux/${platform} remains unavailable after retaining its child tag`,
    );
  }
  log(`platform ${target.role} linux/${platform}: retained`);
}

export async function mirrorReleaseImages({
  manifestPath,
  registry,
  repository,
  version,
  username = process.env.ACR_USERNAME,
  password = process.env.ACR_PASSWORD,
  dryRun = false,
  verifyAnonymous = false,
  log = console.log,
}) {
  const manifest = parseManifest(await readFile(manifestPath, "utf8"));
  const targets = mirrorTargets(manifest, { registry, repository, version });
  if (dryRun) {
    for (const target of targets) log(`${target.role}: ${target.source} -> ${target.destination}`);
    return targets;
  }
  if (!username || !password) throw new Error("ACR_USERNAME and ACR_PASSWORD are required");
  const authDirectory = await mkdtemp(path.join(tmpdir(), "linksense-acr-auth-"));
  const authFile = path.join(authDirectory, "auth.json");
  const destinationRepository = `${registry}/${repository}`;
  const expectedPlatforms = new Map();
  try {
    // The password only ever travels through stdin, never through argv or logs.
    await skopeo(["login", "--username", username, "--password-stdin", "--authfile", authFile, registry], `${password}\n`);
    for (const target of targets) {
      const mirroredIndex = await inspectRaw(authFile, target.destination);
      const existing = mirroredIndex === null ? null : digestOf(mirroredIndex);
      if (existing !== null && existing !== target.digest) {
        throw new Error(`ACR tag ${target.tag} already points to ${existing}; expected ${target.digest}`);
      }
      const rawIndex = mirroredIndex ?? await inspectRaw(authFile, target.source);
      if (rawIndex === null) throw new Error(`Source index not found for ${target.tag}`);
      const rawDigest = existing ?? digestOf(rawIndex);
      if (rawDigest !== target.digest) {
        throw new Error(`Source index digest mismatch for ${target.tag}: ${rawDigest} != ${target.digest}`);
      }
      const { platforms, attestations } = requiredManifests(rawIndex, target.tag);
      expectedPlatforms.set(target.destination, platforms);

      if (existing === target.digest) {
        log(`skip ${target.tag}: already mirrored`);
      } else {
        log(`copy ${target.role} -> ${target.destination}`);
        await copyWithRetries({
          authFile,
          source: target.source,
          destination: target.destination,
          expectedDigest: target.digest,
          all: true,
          label: target.role,
          log,
        });
      }

      for (const platform of mirrorPlatforms) {
        await ensurePlatformAvailable(
          authFile,
          target,
          destinationRepository,
          platform,
          platforms[platform],
          log,
        );
      }
      for (const digest of attestations) {
        if (!(await inspectChildManifest(verifyAnonymous ? null : authFile, destinationRepository, digest))) {
          throw new Error(`${verifyAnonymous ? "Anonymous " : ""}ACR attestation unavailable for ${target.tag} at ${digest}`);
        }
      }
    }
    if (verifyAnonymous) {
      for (const target of targets) {
        const digest = await inspectDigest(null, `${destinationRepository}@${target.digest}`);
        if (digest !== target.digest) {
          throw new Error(`Anonymous ACR access failed for ${target.tag}: ${digest ?? "not found"} != ${target.digest}`);
        }
        for (const platform of mirrorPlatforms) {
          const expectedDigest = expectedPlatforms.get(target.destination)[platform];
          if (!(await inspectChildManifest(null, destinationRepository, expectedDigest))) {
            throw new Error(
              `Anonymous ACR platform access failed for ${target.tag} linux/${platform}`,
            );
          }
        }
        log(`anonymous ${target.tag}: ok`);
      }
    }
  } finally {
    await rm(authDirectory, { recursive: true, force: true });
  }
  return targets;
}

function parseArguments(argumentsList) {
  const options = { dryRun: false };
  for (let index = 0; index < argumentsList.length; index += 1) {
    const argument = argumentsList[index];
    if (argument === "--dry-run") {
      options.dryRun = true;
      continue;
    }
    if (argument === "--verify-anonymous") {
      options.verifyAnonymous = true;
      continue;
    }
    if (!["--manifest", "--registry", "--repository", "--version"].includes(argument)) {
      throw new Error(`Unknown argument: ${argument}`);
    }
    const value = argumentsList[index + 1];
    if (!value) throw new Error(`${argument} requires a value`);
    options[argument.slice(2)] = value;
    index += 1;
  }
  if (!options.manifest) throw new Error("--manifest is required");
  return options;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const options = parseArguments(process.argv.slice(2));
    await mirrorReleaseImages({
      manifestPath: options.manifest,
      registry: options.registry ?? process.env.ACR_REGISTRY ?? "linksense-registry.cn-shenzhen.cr.aliyuncs.com",
      repository: options.repository ?? process.env.ACR_REPOSITORY ?? "rainbow/linksense",
      version: options.version,
      dryRun: options.dryRun,
      verifyAnonymous: options.verifyAnonymous,
    });
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
