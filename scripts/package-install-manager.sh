#!/bin/sh
# Build offline from a prepared Go toolchain and module cache. Publish and sign separately.
set -eu
umask 022
export LC_ALL=C TZ=UTC COPYFILE_DISABLE=1
export GOTOOLCHAIN="${GOTOOLCHAIN:-go1.26.12}" GOWORK=off GOFLAGS='' GOPROXY=off GONOPROXY=none CGO_ENABLED=0
export GOAMD64=v1 GOARM64=v8.0
unset TAR_OPTIONS GZIP

fail() { printf '%s\n' "$*" >&2; exit 1; }

[ "$#" = 1 ] && [ -n "$1" ] || fail "usage: scripts/package-install-manager.sh <new-output-directory>"
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd -P)
case "$1" in /*) target=$1 ;; *) target=$PWD/$1 ;; esac
parent=$(CDPATH='' cd -- "$(dirname "$target")" && pwd -P)
target=$parent/$(basename "$target")
[ ! -e "$target" ] && [ ! -L "$target" ] || fail "Output already exists."
work=$(mktemp -d "$parent/.linksense-manager.XXXXXXXX")
trap 'rm -r "$work"' EXIT
trap 'exit 130' INT TERM HUP
payload=$work/payload
mkdir "$payload" "$work/output"

require_file() {
  [ -f "$1" ] && [ -s "$1" ] && [ ! -L "$1" ] || fail "Missing or invalid file: $1"
}

append_license() {
  printf '===== %s =====\n' "$1"
  found=false
  for name in LICENSE LICENSE.txt LICENSE.md NOTICE PATENTS; do
    file=$2/$name
    if [ -e "$file" ] || [ -L "$file" ]; then
      require_file "$file"
      printf '\n%s\n' "$name"
      cat "$file"
      printf '\n'
      case "$name" in LICENSE*) found=true ;; esac
    fi
  done
  [ "$found" = true ] || fail "Missing license for $1"
}

set -- LICENSE LICENSE-EXCEPTIONS.md ATTRIBUTION.md NOTICE TRADEMARK.md THIRD-PARTY-NOTICES.md
for name do
  require_file "$root/$name"
  install -m 0644 "$root/$name" "$payload/$name"
done
set -- linksense-manager "$@" GO-NOTICES.txt
cd "$root/deploy/release"
go mod verify
goroot=$(go env GOROOT)
goversion=$(go env GOVERSION)
tar_version=$(tar --version)

for platform in darwin-amd64 darwin-arm64 linux-amd64 linux-arm64; do
  export GOOS=${platform%-*} GOARCH=${platform#*-}
  # Enumerate the actual target imports. A partial list must never reach the archive.
  go list -mod=readonly -deps -f '{{with .Module}}{{if not .Main}}{{if .Replace}}replaced{{else}}{{.Path}}@{{.Version}}{{"\t"}}{{.Dir}}{{end}}{{end}}{{end}}' . > "$work/modules"
  sort -u "$work/modules" > "$work/linked"
  require_file "$work/linked"
  {
    append_license "Go $goversion" "$goroot"
    while IFS="$(printf '\t')" read -r module directory; do
      case "$module:$directory" in *@v*:/*) ;; *) fail "Unpinned or replaced Go dependency." ;; esac
      append_license "$module" "$directory"
    done < "$work/linked"
  } > "$payload/GO-NOTICES.txt"

  go build -mod=readonly -trimpath -buildvcs=false -ldflags='-s -w' -o "$payload/linksense-manager" .
  require_file "$payload/linksense-manager"
  chmod 0755 "$payload/linksense-manager"
  # Fix order, ownership, timestamps and permissions. Exclude extended file attributes.
  (
    cd "$payload"
    touch -t 200001010000.00 "$@"
    case "$tar_version" in
      *bsdtar*) set -- --uid 0 --gid 0 --uname root --gname root "$@" ;;
      *) set -- --owner=0 --group=0 --numeric-owner "$@" ;;
    esac
    tar --format=ustar -cf "$work/bundle.tar" "$@"
  )
  gzip -n -9 -c "$work/bundle.tar" > "$work/output/linksense-manager-$platform.tar.gz"
  rm "$payload/linksense-manager"
done

cd "$work/output"
if command -v sha256sum >/dev/null 2>&1; then
  sha256sum linksense-manager-*.tar.gz > SHA256SUMS
else
  shasum -a 256 linksense-manager-*.tar.gz > SHA256SUMS
fi
# mkdir is exclusive even if a competing build finished while we were staging.
mkdir "$target"
mv ./*.tar.gz "$target/"
mv SHA256SUMS "$target/"
