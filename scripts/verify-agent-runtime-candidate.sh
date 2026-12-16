#!/usr/bin/env bash
# Run only on a disposable native runner. No registry login, image push or
# baseline adoption. The default Docker driver keeps local FROM images visible.
set -euo pipefail
case "$(uname -sm)" in
  "Linux x86_64") native=amd64 ;;
  "Linux aarch64") native=arm64 ;;
  *) echo "A native Linux runner is required." >&2; exit 1 ;;
esac
test "$native" = "$ARCHITECTURE"
test "$(git rev-parse HEAD)" = "$GITHUB_SHA"
previous=${PREVIOUS_RUNTIME_SOURCE:-}
if [[ -n "$previous" ]]; then
  [[ "$previous" =~ ^[0-9a-f]{40}$ && "$previous" != "$GITHUB_SHA" ]]
  git merge-base --is-ancestor "$previous" "$GITHUB_SHA"
fi
node scripts/agent-runtime-release.mjs verify-key
prefix="linksense-check-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
build=(docker buildx build --builder default --load --platform "linux/$native" --progress plain)
for target in node worker; do
  "${build[@]}" -f deploy/baselines/Dockerfile.runtime --target "$target" \
    --build-arg "SECURITY_REBUILD_ID=$prefix" -t "$prefix-$target" .
done
docker run --rm --network none --entrypoint sh "$prefix-worker" -ec '! command -v codex'
docker run --rm --network none --entrypoint node "$prefix-worker" /opt/linksense/tooling/verify-kernel-headers.mjs

runtime=("${build[@]}" -f deploy/docker/Dockerfile.runner
  --build-arg "BASELINE_NODE_IMAGE=$prefix-node"
  --build-arg "BASELINE_WORKER_IMAGE=$prefix-worker")
"${runtime[@]}" --target controller --build-arg LINKSENSE_AGENT_RUNTIME_PUBLIC_KEY \
  --build-arg LINKSENSE_AGENT_PACKAGE_CDN_DOMAIN -t "$prefix-controller" .
docker image inspect --format '{{json .Config.Env}}' "$prefix-controller" |
  jq -e 'index("LINKSENSE_AGENT_RUNTIME_PUBLIC_KEY=" + env.LINKSENSE_AGENT_RUNTIME_PUBLIC_KEY) != null and
         index("LINKSENSE_AGENT_PACKAGE_CDN_DOMAIN=" + (env.LINKSENSE_AGENT_PACKAGE_CDN_DOMAIN // "")) != null' >/dev/null
image="$prefix-candidate"
"${runtime[@]}" --target worker -t "$image" .
docker image inspect "$prefix-worker" "$image" | jq -e --arg arch "$native" '
  .[0].RootFS.Layers as $base | ($base | length) > 0 and
  .[1].RootFS.Layers[:($base | length)] == $base and all(.[]; .Architecture == $arch)'
docker image inspect --format '{{.Architecture}} {{.Id}} {{.Size}}' "$prefix-node" "$prefix-worker" "$prefix-controller" "$image"
stage_packages() {
  docker buildx build --builder default --platform "linux/$native" -f "$2/deploy/docker/Dockerfile.runner" \
    --build-arg "BASELINE_NODE_IMAGE=$prefix-node" --build-arg "BASELINE_WORKER_IMAGE=$prefix-worker" \
    --target agent-packages --output "type=local,dest=$RUNNER_TEMP/$1-packages" "$2" >&2
  wc -c "$RUNNER_TEMP/$1-packages/"*.tar.gz >&2
  bash scripts/stage-agent-packages.sh "$1" "$RUNNER_TEMP/$1-packages"
}
export LINKSENSE_SMOKE_AGENTS LINKSENSE_SMOKE_PREVIOUS_AGENTS
LINKSENSE_SMOKE_AGENTS=$(stage_packages "$image" .)
node scripts/worker-isolation-smoke.mjs "$image"
if [[ -z "$previous" ]]; then exit 0; fi

# Exercise old component pins against the same Runner and compatibility
# contract. The comparison tree is disposable and never enters a release.
scratch=$(mktemp -d "$RUNNER_TEMP/runtime-check.XXXXXXXX")
git archive "$GITHUB_SHA" | tar -x -C "$scratch"
git archive "$previous" pnpm-lock.yaml pnpm-workspace.yaml patches \
  apps/runner/src/codex/runtime-version.json packages/ai-adapter/package.json \
  packages/ai-adapter/src/versions.ts packages/ai-adapter/src/dsh-bridge \
  packages/ai-adapter/src/dsh-session.ts packages/ai-adapter/src/dsh.ts \
  packages/ai-adapter/tests/dsh-runtime-smoke.mjs \
  packages/ai-adapter/tests/fixtures/core-mcp-fixture-server.mjs | tar -x -C "$scratch"
node --input-type=module - "$scratch" <<'JS'
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const adapter = "packages/ai-adapter";
const root = join(process.argv[2], adapter);
const pkg = JSON.parse(readFileSync(join(root, "package.json")));
const current = JSON.parse(readFileSync(join(adapter, "package.json")));
const { AI_HARNESS_VERSIONS } = await import(pathToFileURL(join(root, "src/versions.ts")));
console.log("Previous dependency set", pkg.version, AI_HARNESS_VERSIONS);
writeFileSync(join(root, "package.json"), JSON.stringify({ ...current, version: pkg.version,
  dependencies: pkg.dependencies, devDependencies: pkg.devDependencies }));
writeFileSync(join(root, "src/versions.ts"),
  'import metadata from "../package.json" with { type: "json" };\n' +
  'export const AI_HARNESS_VERSIONS = ' + JSON.stringify(AI_HARNESS_VERSIONS) + ' as const;\n' +
  'export const AGENT_RUNTIME_VERSION = {version: metadata.version, components: AI_HARNESS_VERSIONS} as const;\n');
JS
"${runtime[@]}" --target worker -t "$prefix-before" "$scratch"
LINKSENSE_SMOKE_PREVIOUS_AGENTS=$(stage_packages "$prefix-before" "$scratch")
version=$(node -p 'require("./packages/ai-adapter/package.json").version')
bash scripts/agent-runtime-history-smoke.sh "$prefix-before" "$image" "$version"
