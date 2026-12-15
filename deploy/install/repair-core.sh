#!/bin/sh
set -eu
if [ "${1:-}" = --diagnose ]; then
  printf '%s\n' '[LS_HOST_invalid_config] --diagnose' >&2
  exit 64
fi
if [ -n "${LINKSENSE_RELEASE_BASE_URL:-}" ]; then
  base=${LINKSENSE_RELEASE_BASE_URL%/}
  case "$base" in
    *[!A-Za-z0-9_./:\[\]-]*|https:///*) printf '%s\n' '[LS_HOST_invalid_config] LINKSENSE_RELEASE_BASE_URL' >&2; exit 64 ;;
    https://?*) true ;;
    *) printf '%s\n' '[LS_HOST_invalid_config] LINKSENSE_RELEASE_BASE_URL' >&2; exit 64 ;;
  esac
else
  if [ "$(uname -s)" = Darwin ]; then
    install_dir=${LINKSENSE_INSTALL_DIR:-$HOME/.linksense}
    state_uid=$(id -u)
  else
    install_dir=${LINKSENSE_INSTALL_DIR:-/opt/linksense}
    state_uid=0
  fi
  state_file=$install_dir/install-state.env
  if [ -r "$state_file" ]; then
    [ -f "$state_file" ] && [ ! -L "$state_file" ] && [ "$(stat -c '%u:%a' "$state_file" 2>/dev/null || stat -f '%u:%Lp' "$state_file" 2>/dev/null)" = "$state_uid:600" ] || {
      printf '%s\n' "[LS_HOST_invalid_config] install-state.env (uid=$state_uid, 0600)" >&2
      exit 1
    }
    version=$(awk -F= '$1 == "STATE_RELEASE_VERSION" { count++; v=substr($0,length($1)+2) } END { if (count == 1) print v }' "$state_file")
    printf '%s' "$version" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$' || {
      printf '%s\n' "Invalid LinkSense installation state." >&2
      exit 1
    }
    base="https://github.com/LingX-AI/linksense/releases/download/$version"
  else
    base=https://github.com/LingX-AI/linksense/releases/latest/download
  fi
fi
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT HUP INT TERM
bootstrap_download() {
  download_status=0
  curl --proto '=https' --proto-redir '=https' --tlsv1.2 --retry 3 --retry-max-time 300 --connect-timeout 15 --max-time 300 -fsSL "$1" -o "$2" || download_status=$?
  case "$download_status" in
    0) ;;
    16|92) curl --http1.1 --proto '=https' --proto-redir '=https' --tlsv1.2 --retry 3 --retry-max-time 300 --connect-timeout 15 --max-time 300 -fsSL "$1" -o "$2" ;;
    *) return "$download_status" ;;
  esac
}
bootstrap_download "$base/repair-core.sh" "$tmp/repair-core.sh"
if [ "${1:-}" = --check-network ] && ! grep -q -- '--check-network)' "$tmp/repair-core.sh"; then
  if bootstrap_download https://linksense.org/raw/LingX-AI/linksense/d995c7929f5ebae655921359fed341c10c68e8cc/deploy/release/linksense-host.sh "$tmp/linksense-host.sh" 2>/dev/null ||
    bootstrap_download https://raw.githubusercontent.com/LingX-AI/linksense/d995c7929f5ebae655921359fed341c10c68e8cc/deploy/release/linksense-host.sh "$tmp/linksense-host.sh" 2>/dev/null; then
    . "$tmp/linksense-host.sh"
    [ "$#" -eq 1 ] || host_fail invalid_config installer_arguments
    host_network_diagnostics "$base"
    exit $?
  fi
  case "${LINKSENSE_CLI_LANGUAGE:-${LANG:-zh-CN}}" in
    en*) message='Unable to download --check-network diagnostics. Check HTTPS connectivity and retry.' ;;
    es*) message='No se pudo descargar el diagnóstico de --check-network. Compruebe la conexión HTTPS y vuelva a intentarlo.' ;;
    pt*) message='Não foi possível baixar o diagnóstico de --check-network. Verifique a conexão HTTPS e tente novamente.' ;;
    fr*) message='Impossible de télécharger le diagnostic --check-network. Vérifiez la connexion HTTPS et réessayez.' ;;
    ja*) message='--check-network の診断モジュールをダウンロードできません。HTTPS 接続を確認して再試行してください。' ;;
    *) message='无法下载 --check-network 网络诊断模块，请检查 HTTPS 连接后重试。' ;;
  esac
  printf '%s\n' "$message" >&2
  exit 1
fi
sh "$tmp/repair-core.sh" "$@"
