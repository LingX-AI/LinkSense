#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "$0")/.." && pwd)
pin=$(sed -nE 's@^ADD --checksum=sha256:([a-f0-9]{64}) https://ffmpeg\.org/releases/ffmpeg-([0-9]+(\.[0-9]+)+)\.tar\.xz /tmp/ffmpeg\.tar\.xz$@\1 \2@p' \
  "$root/deploy/docker/Dockerfile.api")
[[ "$pin" =~ ^[a-f0-9]{64}\ [0-9]+(\.[0-9]+)+$ ]] || {
  echo "Expected one checksum-pinned FFmpeg release in Dockerfile.api." >&2
  exit 1
}
read -r checksum version <<< "$pin"

case "${1-}" in
  smoke)
    image=${2:?usage: verify-voice-ffmpeg.sh smoke IMAGE}
    scratch=$(mktemp -d)
    trap 'rm -rf "$scratch"' EXIT
    smoke="$root/apps/api/test/integration/voice-audio-ffmpeg.ts"
    node "$smoke" --generate "$scratch"
    # Mount the directory so the image user can traverse the test path.
    mkdir "$scratch/integration"
    cp "$smoke" "$scratch/integration/"
    chmod -R a+rX "$scratch"
    recipe_checksum=$(sha256sum "$root/deploy/docker/build-voice-ffmpeg.sh" | cut -d ' ' -f 1)
    docker run --rm --network none --read-only --user 1000:1000 \
      --tmpfs /tmp:mode=1777,size=64m \
      --mount "type=bind,src=$scratch,dst=/app/test,readonly" \
      --entrypoint /bin/sh "$image" -ec '
        prefix=/opt/linksense/ffmpeg
        for program in ffmpeg ffprobe; do
          test "$(command -v "$program")" = "$prefix/bin/$program"
          banner=$("$program" -version)
          case "$banner" in "$program version $1 "*) ;; *) echo "$banner" >&2; exit 1 ;; esac
        done
        sources="$prefix/share/ffmpeg"
        test -s "$sources/COPYING.LGPLv2.1"
        test -s "$sources/LICENSE.md"
        test "$(cat "$sources/RELEASE")" = "$1"
        printf "%s  %s\n" "$2" "$sources/ffmpeg.tar.xz" "$3" "$sources/build-voice-ffmpeg.sh" | sha256sum --check --strict
        exec node /app/test/integration/voice-audio-ffmpeg.ts --verify-image /app/test
      ' smoke "$version" "$checksum" "$recipe_checksum"
    ;;
  scan)
    reference=${2:?usage: verify-voice-ffmpeg.sh scan API_DIGEST REPORT_DIRECTORY}
    reports=${3:?usage: verify-voice-ffmpeg.sh scan API_DIGEST REPORT_DIRECTORY}
    [[ "$reference" =~ ^ghcr\.io/lingx-ai/linksense-api@sha256:[a-f0-9]{64}$ ]] || {
      echo "Expected an immutable LinkSense API image digest." >&2
      exit 1
    }
    scratch=$(mktemp -d)
    trap 'rm -rf "$scratch"' EXIT
    # Trivy remains responsible for distro and language packages. Grype scans
    # the upstream component by CPE because it has no distro package record.
    for variable in $(compgen -e GRYPE_); do unset "$variable"; done
    cat > "$scratch/grype.yaml" <<EOF
check-for-app-update: false
db:
  cache-dir: $scratch/db
  require-update-check: true
EOF
    cpe="cpe:2.3:a:ffmpeg:ffmpeg:$version:*:*:*:*:*:*:*"
    jq -n --arg image "$reference" --arg version "$version" --arg sha256 "$checksum" --arg cpe "$cpe" \
      '{image:$image, component:"ffmpeg", version:$version, sourceSha256:$sha256, cpe:$cpe}' \
      > "$reports/ffmpeg-inventory.json"
    rm -f "$reports/ffmpeg-grype.json" "$reports/ffmpeg.cdx.json"
    timeout --kill-after=30s 480 grype --config "$scratch/grype.yaml" "$cpe" --fail-on high \
      -o "json=$reports/ffmpeg-grype.json" -o "cyclonedx-json=$reports/ffmpeg.cdx.json" \
      > "$reports/ffmpeg-grype.log" 2>&1 || {
        echo "The FFmpeg scan did not pass. See $reports/ffmpeg-grype.log." >&2
        exit 1
      }
    jq -es --arg cpe "$cpe" --arg version "$version" '
      length == 1 and (.[0] |
        .descriptor.name == "grype" and .descriptor.version == "0.121.3" and
        .descriptor.db.status.valid == true and (.descriptor.db.providers.nvd.captured | type == "string" and length > 0) and
        .source.type == "cpe" and .source.target == $cpe and
        (.matches | type == "array" and all(.[];
          .artifact.name == "ffmpeg" and .artifact.version == $version and
          (.vulnerability.severity | IN("Negligible","Low","Medium","Unknown")))))
    ' "$reports/ffmpeg-grype.json" >/dev/null || {
      echo "Invalid, mismatched, or blocking findings in $reports/ffmpeg-grype.json." >&2
      exit 1
    }
    jq -es --arg cpe "$cpe" --arg version "$version" '
      length == 1 and (.[0] |
        .bomFormat == "CycloneDX" and any(.components[]; .name == "ffmpeg" and .version == $version and .cpe == $cpe))
    ' "$reports/ffmpeg.cdx.json" >/dev/null || {
      echo "Invalid or mismatched FFmpeg inventory in $reports/ffmpeg.cdx.json." >&2
      exit 1
    }
    ;;
  *)
    echo "Usage: verify-voice-ffmpeg.sh smoke IMAGE | scan API_DIGEST REPORT_DIRECTORY" >&2
    exit 64
    ;;
esac
