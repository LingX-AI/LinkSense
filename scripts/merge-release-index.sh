#!/usr/bin/env bash
set -euo pipefail

tag=${1:?candidate tag required}
name=${2:?image name required}
[[ "$tag" =~ ^(candidate|baseline)-[0-9]+-[0-9]+$ ]]
[[ "$name" =~ ^[a-z][a-z0-9-]*$ ]]
repository="ghcr.io/lingx-ai/linksense-$name"
inputs=()
for arch in amd64 arm64; do
  ref=$(cat "image-platform-references/$name-$arch")
  [[ "$ref" =~ ^"${repository}@sha256:"[0-9a-f]{64}$ ]]
  inputs+=("$ref")
done
docker buildx imagetools create --tag "$repository:$tag" "${inputs[@]}"
sh scripts/resolve-release-image.sh "$repository:$tag" linux/amd64 linux/arm64 > "image-references/$name"
