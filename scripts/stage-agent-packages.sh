#!/usr/bin/env bash
# Print the verified, native, read-only mount source for an isolated smoke run.
set -euo pipefail
image=${1:?Worker image required}
inputs=${2:-}
cache=$(mktemp -d "${RUNNER_TEMP:?}/linksense-agent-cache.XXXXXXXX")
# Buildx exports a private directory owned by the invoking CI user. Match
# that identity so the verifier can read it with every capability dropped.
owner="$(id -u):$(id -g)"
docker run --rm --pull never --network none --read-only --entrypoint sh "$image" -ec '
  ! command -v codex && test ! -e /opt/linksense/agents/pi && test ! -e /opt/linksense/agents/dsh && test ! -e /opt/linksense/agents/claude'
mode=published
options=(--env LINKSENSE_AGENT_RUNTIME_PUBLIC_KEY --env LINKSENSE_AGENT_PACKAGE_CDN_DOMAIN)
if [[ -n "$inputs" ]]; then
  mode=local
  options=(--network none --mount "type=bind,source=$inputs,target=/inputs,readonly")
fi
relative=$(docker run -i --rm --pull never --read-only --cap-drop ALL --user "$owner" \
  --security-opt no-new-privileges:true --env NODE_OPTIONS= --mount "type=bind,source=$cache,target=/cache" \
  "${options[@]}" --entrypoint node "$image" --input-type=module - "$mode" < scripts/agents/stage-agent-packages.mjs)
[[ "$relative" =~ ^\.agent-runtime/packages/[0-9]+\.[0-9]+\.[0-9]+-(amd64|arm64)$ ]]
printf '%s/%s\n' "$cache" "$relative"
