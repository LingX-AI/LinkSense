#!/usr/bin/env bash
set -euo pipefail

edition=$1
reports=$2
shift 2
# shellcheck source=deploy/release/linksense-host.sh
. ./deploy/release/linksense-host.sh

storage_budget() {
  local images role mib=2048 inodes=10000
  # Source-image builds have no frozen OCI references yet.
  [ "$#" -gt 0 ] || return 1
  images=$(awk -F= -v edition="$edition" '
    $1 ~ /^IMAGE_[A-Z_]+$/ && $1 !~ /_DIGEST$/ {
      if (edition == "core" && ($1 == "IMAGE_DOCLING" || $1 == "IMAGE_ELASTICSEARCH")) next
      if (NF != 2 || split($2, ref, "@sha256:") != 2 || length(ref[2]) != 64 || ref[2] !~ /^[0-9a-f]+$/) exit 1
      if (!seen[$1, $2]++) print $1
    }
  ' "$@") || return 1
  [ -n "$images" ] || return 1
  # Both versions can leave layers on disk, even after the first stack is gone.
  while IFS= read -r role; do
    host_image_reserve "$role"
    mib=$((mib + host_image_mib))
    inodes=$((inodes + host_image_inodes))
  done <<< "$images"
  printf '%s %s\n' "$((mib * 1024))" "$inodes"
}

storage_headroom() {
  local store=$1 free_kib free_inodes
  free_kib=$(sudo env LC_ALL=C df -Pk -- "$store" | awk 'NR == 2 { print $4 }') || free_kib=unknown
  free_inodes=$(sudo env LC_ALL=C df -Pi -- "$store" | awk 'NR == 2 { print $4 }') || free_inodes=unknown
  printf 'path=%s available_kib=%s available_inodes=%s\n' "$store" "${free_kib:-unknown}" "${free_inodes:-unknown}"
  [[ "$free_kib" =~ ^[0-9]+$ && "$free_inodes" =~ ^[0-9]+$ ]] &&
    [ "$free_kib" -ge "$required_kib" ] && [ "$free_inodes" -ge "$required_inodes" ]
}

check_stores() {
  local docker_root driver containerd_root config status=0
  if ! docker_root=$(docker info --format '{{.DockerRootDir}}') || [[ "$docker_root" != /* ]] || ! sudo test -d "$docker_root"; then
    printf 'Docker data root could not be verified.\n'
    return 1
  fi
  storage_headroom "$docker_root" || status=1
  driver=$(docker info --format '{{.Driver}}') || return 1
  if [ "$driver" != overlay2 ]; then
    # Match the installer’s containerd configuration and default root lookup.
    containerd_root=
    if config=$(sudo containerd config dump 2>/dev/null); then
      containerd_root=$(sed -nE "s/^root = ['\"]([^'\"]+)['\"]\$/\\1/p" <<< "$config" | awk 'NR == 1')
    fi
    containerd_root=${containerd_root:-/var/lib/containerd}
    if [[ "$containerd_root" != /* ]] || ! sudo test -d "$containerd_root"; then
      printf 'Containerd data root could not be verified.\n'
      return 1
    fi
    storage_headroom "$containerd_root" || status=1
  fi
  return "$status"
}

mkdir -p "$reports"
{
  enough=false
  if budget=$(storage_budget "$@"); then
    read -r required_kib required_inodes <<< "$budget"
    printf 'required_kib=%s required_inodes=%s\n' "$required_kib" "$required_inodes"
    if check_stores; then enough=true; fi
  else
    printf 'Storage budget could not be verified.\n'
  fi

  if [ "${RUNNER_ENVIRONMENT:-}" != github-hosted ]; then
    printf 'sdk_cleanup=not-hosted\n'
  elif [ "$enough" = true ]; then
    printf 'sdk_cleanup=skipped\n'
  else
    printf 'sdk_cleanup=performed\n'
    sudo rm -rf /usr/local/lib/android /usr/share/dotnet /opt/ghc /usr/local/.ghcup
    if [ -n "${required_kib:-}" ]; then check_stores || true; fi
  fi
  df -h /
} | tee "$reports/disk.txt"
sudo sysctl -w vm.max_map_count=262144
