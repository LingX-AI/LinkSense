#!/usr/bin/env bash
set -euo pipefail

ref=${1:?release tag required}
tested=${2:?tested digest required}
[[ "$ref" =~ ^ghcr\.io/lingx-ai/linksense-(api|web|migrate|runner|worker):(agent-runtime-)?v[0-9]+\.[0-9]+\.[0-9]+$ ]]
[[ "${tested%@*}" == "${ref%:*}" && "${tested##*@}" =~ ^sha256:[0-9a-f]{64}$ ]]

# Never interpret an invalid index, a missing architecture, or a failed login
# as a free tag. These repositories must already allow anonymous pulls.
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
if ! docker buildx imagetools inspect --raw "$ref" > /dev/null 2>"$scratch/lookup"; then
  if [[ $(cat "$scratch/lookup") != "ERROR: $ref: not found" ]]; then
    cat "$scratch/lookup" >&2
    exit 1
  fi
  repo=${ref%:*}
  repo=${repo#ghcr.io/}
  request=(curl --proto '=https' --connect-timeout 10 --max-time 30 -sS)
  token=$("${request[@]}" -f "https://ghcr.io/token?service=ghcr.io&scope=repository:$repo:pull" |
    jq -er '.token | select(type == "string" and test("^[a-zA-Z0-9._~+/=-]+$"))')
  status=$(printf 'Authorization: Bearer %s\n' "$token" |
    "${request[@]}" -H @- -H 'Accept: application/vnd.oci.image.index.v1+json,application/vnd.docker.distribution.manifest.list.v2+json' \
      -o "$scratch/result" -w '%{http_code}' "https://ghcr.io/v2/$repo/manifests/${ref##*:}")
  if [[ "$status" != 404 ]] || ! jq -es 'length == 1 and (.[0].errors | map(.code)) == ["MANIFEST_UNKNOWN"]' "$scratch/result" >/dev/null; then
    echo "Cannot confirm $ref is absent. Refusing to promote it." >&2
    exit 1
  fi
  docker buildx imagetools create --tag "$ref" "$tested"
fi

current=$(scripts/resolve-release-image.sh "$ref" linux/amd64 linux/arm64)
if [[ "$current" != "$tested" ]]; then
  echo "$ref does not match the tested multi-platform digest." >&2
  exit 1
fi
