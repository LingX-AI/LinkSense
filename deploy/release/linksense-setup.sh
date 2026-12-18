#!/bin/sh
# Invoked only by the interactive manager. Re-evaluate on confirmation.
set -eu
[ "$(uname -s)" = Linux ] && [ "$(id -u)" = 0 ] || exit 1

setup_action() {
  [ -z "${DOCKER_CONTEXT:-}" ] || return 0
  case "${DOCKER_HOST:-}" in ''|unix:///var/run/docker.sock|unix:///run/docker.sock) ;; *) return 0 ;; esac
  if command -v docker >/dev/null 2>&1 && [ -z "${DOCKER_HOST:-}" ]; then
    endpoint=$(timeout 5 docker context inspect --format '{{.Endpoints.docker.Host}}' 2>/dev/null) || return 0
    case "$endpoint" in unix:///var/run/docker.sock|unix:///run/docker.sock) ;; *) return 0 ;; esac
  fi
  unit=$(timeout 5 systemctl show -p LoadState --value docker.service 2>/dev/null) || return 0
  case "$unit" in
    loaded)
      state=$(timeout 5 systemctl show -p ActiveState --value docker.service) || return 0
      case "$state" in inactive|failed) echo start ;; esac
      return 0 ;;
    not-found) ;;
    *) return 0 ;;
  esac
  target=${LINKSENSE_INSTALL_DIR:-/opt/linksense}
  [ ! -e "$target" ] && [ ! -L "$target" ] || return 0
  for binary in docker dockerd containerd podman; do
    if command -v "$binary" >/dev/null 2>&1; then return 0; fi
  done
  for dir in /var/lib/docker /var/lib/containerd /etc/docker; do
    if [ -L "$dir" ] || { [ -e "$dir" ] && [ -n "$(ls -A "$dir")" ]; }; then return 0; fi
  done
  for file in /run/docker.sock /run/containerd/containerd.sock /etc/apt/sources.list.d/*docker*; do
    if [ -e "$file" ] || [ -L "$file" ]; then return 0; fi
  done
  [ -r /etc/os-release ] && command -v apt-get >/dev/null 2>&1 || return 0
  distro=$(sed -n 's/^ID=//p' /etc/os-release | tr -d '"')
  case "$distro" in ubuntu|debian) echo install ;; esac
}

action=$(setup_action)
if [ "$1" = probe ]; then printf '%s\n' "$action"; exit 0; fi
[ -n "$action" ] && [ "$action" = "$1" ] || exit 1
if [ "$action" = install ]; then
  # The launcher uses 077. APT's unprivileged verifier needs access to keyrings.
  umask 022
  exec 9</etc/apt
  flock -n 9 || exit 1
  [ "$(setup_action)" = install ] || exit 1
  distro=$(sed -n 's/^ID=//p' /etc/os-release | tr -d '"')
  suite=$(sed -n 's/^VERSION_CODENAME=//p' /etc/os-release | tr -d '"')
  case "$distro" in ubuntu|debian) ;; *) exit 1 ;; esac
  case "$suite" in ''|*[!a-z0-9]*) exit 1 ;; esac
  # Verify the Docker Release (CE deb) key before trusting it for this source.
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  base=https://download.docker.com/linux/$distro
  curl -q -fsSL --proto '=https' --proto-redir '=https' --max-time 30 --retry 2 "$base/gpg" -o "$work/docker.asc"
  printf '1500c1f56fa9e26b9b8f42452a553675796ade0807cdce11975eb98170b3a570  %s\n' "$work/docker.asc" | sha256sum -c -
  curl -q -fsSL --proto '=https' --proto-redir '=https' --max-time 30 --retry 2 "$base/dists/$suite/InRelease" -o /dev/null
  key=/etc/apt/keyrings/linksense-docker.asc
  source=/etc/apt/sources.list.d/linksense-docker.sources
  [ ! -e "$key" ] && [ ! -L "$key" ] && [ ! -e "$source" ] && [ ! -L "$source" ] || exit 1
  mkdir -p /etc/apt/keyrings
  trap 'rm -f "$source" "$key"; rm -rf "$work"' EXIT
  install -m 0644 "$work/docker.asc" "$key"
  printf 'Types: deb\nURIs: %s\nSuites: %s\nComponents: stable\nSigned-By: %s\n' "$base" "$suite" "$key" > "$source"
  chmod 0644 "$source"
  apt-get -o Acquire::Retries=2 -o Acquire::https::Timeout=30 update
  apt-get --no-install-recommends --no-remove --no-upgrade -y install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  trap 'rm -rf "$work"' EXIT
fi
systemctl start docker.service
