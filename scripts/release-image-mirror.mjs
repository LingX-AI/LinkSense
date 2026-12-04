#!/usr/bin/env node
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const pinnedReference = /^[a-z0-9][a-z0-9.-]*(?::[0-9]{1,5})?\/[a-z0-9][a-z0-9._/-]*@sha256:[0-9a-f]{64}$/u;
const registryPattern = /^[a-z0-9][a-z0-9.-]*(?::[0-9]{1,5})?$/u;
const repositoryPattern = /^[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*$/u;
const versionPattern = /^v[0-9]+\.[0-9]+\.[0-9]+$/u;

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
    const child = spawn(process.env.SKOPEO || "skopeo", args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(Object.assign(new Error(`skopeo ${args[0]} failed with exit ${code}`), { code, stdout, stderr }));
      }
    });
    child.stdin.end(input ?? "");
  });
}

async function inspectDigest(authFile, reference) {
  try {
    const args = ["inspect"];
    if (authFile) args.push("--authfile", authFile);
    args.push("--format", "{{.Digest}}", `docker://${reference}`);
    const { stdout } = await skopeo(args);
    return stdout.trim();
  } catch (error) {
    const detail = `${error.stdout ?? ""}\n${error.stderr ?? ""}`;
    if (/manifest unknown|not found|404|name unknown/iu.test(detail)) return null;
    throw error;
  }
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
  try {
    // The password only ever travels through stdin, never through argv or logs.
    await skopeo(["login", "--username", username, "--password-stdin", "--authfile", authFile, registry], `${password}\n`);
    for (const target of targets) {
      const existing = await inspectDigest(authFile, target.destination);
      if (existing === target.digest) {
        log(`skip ${target.tag}: already mirrored`);
        continue;
      }
      if (existing) {
        throw new Error(`ACR tag ${target.tag} already points to ${existing}; expected ${target.digest}`);
      }
      log(`copy ${target.role} -> ${target.destination}`);
      await skopeo([
        "copy",
        "--all",
        "--preserve-digests",
        "--authfile",
        authFile,
        `docker://${target.source}`,
        `docker://${target.destination}`,
      ]);
      const copied = await inspectDigest(authFile, target.destination);
      if (copied !== target.digest) {
        throw new Error(`Mirror digest mismatch for ${target.tag}: ${copied} != ${target.digest}`);
      }
    }
    if (verifyAnonymous) {
      const anonymousAuth = path.join(authDirectory, "anonymous.json");
      await writeFile(anonymousAuth, "{}\n", { mode: 0o600 });
      for (const target of targets) {
        const digest = await inspectDigest(anonymousAuth, target.destination);
        if (digest !== target.digest) {
          throw new Error(`Anonymous ACR access failed for ${target.tag}: ${digest ?? "not found"} != ${target.digest}`);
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
