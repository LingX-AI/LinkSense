#!/usr/bin/env bash
# Both candidate checks and releases must use the same history and isolation rules.
set -euo pipefail
old=${1:?previous Worker image required}
image=${2:?candidate Worker image required}
version=${3:?candidate version required}
history=$(mktemp -d "$RUNNER_TEMP/runtime-history.XXXXXXXX")
sudo chown 1001:1000 "$history"
for phase in seed upgrade rollback; do
  worker=$old
  if [[ "$phase" = upgrade ]]; then worker=$image; fi
  timeout --kill-after=10s 150 docker run -i --rm --init --pull never --network none --read-only \
    --user 1001:1000 --cap-drop ALL --security-opt no-new-privileges:true \
    --tmpfs /tmp:rw,noexec,nosuid,nodev --mount "type=bind,source=$history,target=/home/linksense" \
    --env NODE_OPTIONS= --entrypoint node "$worker" --input-type=module - \
    "$phase" /home/linksense "$version" < scripts/agent-runtime-history-smoke.mjs
done
