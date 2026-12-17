#!/bin/sh
set -eu
umask 022
export LC_ALL=C TZ=UTC COPYFILE_DISABLE=1
fail() { printf '%s\n' "$*" >&2; exit 1; }
[ "$#" = 1 ] && [ -n "$1" ] || fail "usage: scripts/package-install-manager.sh <new-output-directory>"
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd -P)
case "$1" in /*) target=$1 ;; *) target=$PWD/$1 ;; esac
parent=$(CDPATH='' cd -- "$(dirname "$target")" && pwd -P)
target=$parent/$(basename "$target")
[ ! -e "$target" ] && [ ! -L "$target" ] || fail "Output already exists."
work=$(mktemp -d "$parent/.linksense-manager.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
trap 'exit 130' INT TERM HUP
payload=$work/payload
mkdir "$payload" "$work/output"
require_file() { [ -f "$1" ] && [ -s "$1" ] && [ ! -L "$1" ] || fail "Missing or invalid file: $1"; }
for name in LICENSE LICENSE-EXCEPTIONS.md ATTRIBUTION.md NOTICE TRADEMARK.md THIRD-PARTY-NOTICES.md; do
  require_file "$root/$name"
  install -m 0644 "$root/$name" "$payload/$name"
done
release="$root/deploy/release"
pnpm --dir "$release" install --frozen-lockfile --ignore-workspace --ignore-scripts >/dev/null
for platform in darwin-amd64 darwin-arm64 linux-amd64 linux-arm64; do
  case "$platform" in
    darwin-amd64) target_triple=x86_64-macos; runtime=darwin-x64 ;;
    darwin-arm64) target_triple=aarch64-macos; runtime=darwin-arm64 ;;
    linux-amd64) target_triple=x86_64-linux-musl; runtime=linux-x64-musl ;;
    linux-arm64) target_triple=aarch64-linux-musl; runtime=linux-arm64-musl ;;
  esac
  rm -f "$release/linksense-manager"
  (cd "$release" && SCRIPTC_RUNTIME_PACK="$release/node_modules/@scriptc/runtime-$runtime" SCRIPTC_TARGET="$target_triple" pnpm exec tsx scripts/build-manager.ts)
  require_file "$release/linksense-manager"
  install -m 0755 "$release/linksense-manager" "$payload/linksense-manager"
  {
    printf '%s\n\n' '===== tui 0.5.2 (Apache-2.0) ====='
    cat "$release/node_modules/.pnpm/tui@0.5.2_scriptc@0.6.0/node_modules/tui/LICENSE"
    printf '\n===== scriptc 0.6.0 (Apache-2.0) =====\n'
    cat "$release/node_modules/.pnpm/scriptc@0.6.0/node_modules/scriptc/LICENSE"
  } > "$payload/NATIVE-TOOL-NOTICES.txt"
  tar_version=$(tar --version)
  (
    cd "$payload"
    touch -t 200001010000.00 LICENSE LICENSE-EXCEPTIONS.md ATTRIBUTION.md NOTICE TRADEMARK.md THIRD-PARTY-NOTICES.md NATIVE-TOOL-NOTICES.txt linksense-manager
    case "$tar_version" in
      *bsdtar*) tar --no-xattrs --uid 0 --gid 0 --uname root --gname root -cf "$work/bundle.tar" linksense-manager LICENSE LICENSE-EXCEPTIONS.md ATTRIBUTION.md NOTICE TRADEMARK.md THIRD-PARTY-NOTICES.md NATIVE-TOOL-NOTICES.txt ;;
      *) tar --owner=0 --group=0 --numeric-owner -cf "$work/bundle.tar" linksense-manager LICENSE LICENSE-EXCEPTIONS.md ATTRIBUTION.md NOTICE TRADEMARK.md THIRD-PARTY-NOTICES.md NATIVE-TOOL-NOTICES.txt ;;
    esac
  )
  gzip -n -9 -c "$work/bundle.tar" > "$work/output/linksense-manager-$platform.tar.gz"
  rm "$payload/linksense-manager"
done
cd "$work/output"
if command -v sha256sum >/dev/null 2>&1; then sha256sum linksense-manager-*.tar.gz > SHA256SUMS; else shasum -a 256 linksense-manager-*.tar.gz > SHA256SUMS; fi
mkdir "$target"
mv ./*.tar.gz SHA256SUMS "$target/"
