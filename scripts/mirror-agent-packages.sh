#!/usr/bin/env bash
# Run on the protected GitHub Actions runner, using the published release as the source of truth.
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

# Check existing objects on a retry. Never replace a different object or
# publish the signed manifest while any archive is missing.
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
  type=application/gzip
  if [[ "$name" == agent-packages.json ]]; then type=application/json; fi
  if ! oss put-object --key "$key" --body "file://$name" --forbid-overwrite=true \
      --content-type "$type" --cache-control "public, max-age=31536000, immutable, no-transform" >/dev/null 2>&1; then
    echo "Failed to upload OSS object $key" >&2
    exit 1
  fi
  echo "Uploaded $key"
done
