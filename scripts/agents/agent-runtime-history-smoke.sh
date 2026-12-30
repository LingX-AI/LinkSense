#!/usr/bin/env bash
# Both candidate checks and releases must use the same history and isolation rules.
set -euo pipefail
old=${1:?previous Worker image required}
image=${2:?candidate Worker image required}
version=${3:?candidate version required}
history=$(mktemp -d "$RUNNER_TEMP/runtime-history.XXXXXXXX")
sudo chown 1001:1000 "$history"
phases=(seed upgrade rollback)
if [[ "$old" == "$image" ]]; then
  phases=(fresh)
elif [[ -z "${LINKSENSE_SMOKE_PREVIOUS_AGENTS:-}" ]] &&
   docker image inspect --format '{{json .Config.Env}}' "$old" | jq -e 'index("LINKSENSE_DSH_BOOTSTRAP_DIR=/opt/linksense/agents/dsh") != null' >/dev/null; then
  LINKSENSE_SMOKE_PREVIOUS_AGENTS=$(bash scripts/stage-agent-packages.sh "$old")
fi
for phase in "${phases[@]}"; do
  worker=$old
  source_dir=${LINKSENSE_SMOKE_PREVIOUS_AGENTS:-}
  if [[ "$phase" = upgrade || "$phase" = fresh ]]; then worker=$image; source_dir=${LINKSENSE_SMOKE_AGENTS:?}; fi
  mounts=()
  if [[ -n "$source_dir" ]]; then
    mounts=(--mount "type=bind,source=$source_dir,target=/opt/linksense/agents,readonly")
  fi
  timeout --kill-after=10s 150 docker run -i --rm --init --pull never --network none --read-only \
    --user 1001:1000 --cap-drop ALL --security-opt no-new-privileges:true \
    --tmpfs /tmp:rw,noexec,nosuid,nodev --mount "type=bind,source=$history,target=/home/linksense" \
    "${mounts[@]}" --env CODEX_BIN=/opt/linksense/agents/codex/bin/codex --env NODE_OPTIONS= --entrypoint node "$worker" --input-type=module - \
    "$phase" /home/linksense "$version" < scripts/agents/agent-runtime-history-smoke.mjs
done
