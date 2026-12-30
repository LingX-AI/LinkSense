#!/usr/bin/env bash
# Run by the release actor from a repository checkout after downloading the
# published release assets; the published release is the source of truth.
set -euo pipefail
: "${OSS_BUCKET:?}" "${OSS_ACCESS_KEY_ID:?}" "${OSS_ACCESS_KEY_SECRET:?}" "${RUNNER_TEMP:?}"
export -n OSS_BUCKET OSS_ACCESS_KEY_ID OSS_ACCESS_KEY_SECRET
node scripts/agent-package-release.mjs "${1:?}" "${TAG:?}" --verify
cd "$1"
prefix="linksense/agent-packages/${TAG#agent-packages-}"

oss() {
  OSS_ACCESS_KEY_ID="$OSS_ACCESS_KEY_ID" OSS_ACCESS_KEY_SECRET="$OSS_ACCESS_KEY_SECRET" \
    "$RUNNER_TEMP/ossutil" api "$@" --bucket "$OSS_BUCKET" --region cn-guangzhou \
    --endpoint https://oss-cn-guangzhou.aliyuncs.com --quiet --language en \
    --connect-timeout 10 --read-timeout 120 --retry-times 2
}

# Check the whole signed set before starting any writes, including on retries.
missing=()
manifest_missing=false
for name in linksense-agent-*-linux-*.tar.gz agent-packages.json; do
  key="$prefix/$name"
  if result=$(oss head-object --key "$key" 2>&1); then
    if ! oss get-object --key "$key" 2>/dev/null | cmp - "$name"; then
      echo "Cannot verify existing OSS object $key. Refusing to replace it." >&2
      exit 1
    fi
    echo "Verified existing $key"
    continue
  fi
  if [[ "$result" != *"Http Status Code: 404."* ]]; then
    echo "Cannot check OSS object $key" >&2
    exit 1
  fi
  if [[ "$name" == agent-packages.json ]]; then
    manifest_missing=true
  else
    missing+=("$name")
  fi
done

upload() {
  local name=$1 key="$prefix/$1" type=$2
  if ! oss put-object --key "$key" --body "file://$name" --forbid-overwrite=true \
      --content-type "$type" --cache-control "public, max-age=31536000, immutable, no-transform" >/dev/null 2>&1; then
    echo "Failed to upload OSS object $key" >&2
    exit 1
  fi
  echo "Uploaded $key"
}

# Signature verification limits this batch to the signed archives. Reap every
# transfer even on failure, and publish the manifest only after all succeed.
if (( ${#missing[@]} )); then
  pids=()
  failed=0
  for name in "${missing[@]}"; do
    upload "$name" application/gzip &
    pids+=("$!")
  done
  for pid in "${pids[@]}"; do
    wait "$pid" || failed=1
  done
  if (( failed )); then exit 1; fi
fi
if [[ "$manifest_missing" == true ]]; then
  upload agent-packages.json application/json
fi
