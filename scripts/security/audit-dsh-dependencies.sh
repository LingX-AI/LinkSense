#!/bin/sh
set -eu

bridge=$(CDPATH='' cd -- "$(dirname "$0")/../../packages/ai-adapter/src/dsh-bridge" && pwd)
audit_dir=$(mktemp -d "${TMPDIR:-/tmp}/linksense-dsh-audit.XXXXXXXX")
trap 'rm -r "$audit_dir"' EXIT

# The Worker bootstrap materializes the standalone lock under pnpm's filename.
cp "$bridge/pnpm-lockfile.yaml" "$audit_dir/pnpm-lock.yaml"
cp "$bridge/package.json" "$bridge/pnpm-workspace.yaml" "$bridge/"*.patch "$audit_dir/"
pnpm --dir "$audit_dir" audit --registry=https://registry.npmjs.org --prod --audit-level high
