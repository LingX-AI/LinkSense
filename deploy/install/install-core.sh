#!/bin/sh
set -eu
LINKSENSE_BOOTSTRAP_STARTED_EPOCH=$(date +%s)
export LINKSENSE_BOOTSTRAP_STARTED_EPOCH
if [ -n "${LINKSENSE_RELEASE_BASE_URL:-}" ]; then
  base=${LINKSENSE_RELEASE_BASE_URL%/}
  case "$base" in
    *[!A-Za-z0-9_./:\[\]-]*|https:///*) printf '%s\n' '[LS_HOST_invalid_config] LINKSENSE_RELEASE_BASE_URL' >&2; exit 64 ;;
    https://?*) true ;;
    *) printf '%s\n' '[LS_HOST_invalid_config] LINKSENSE_RELEASE_BASE_URL' >&2; exit 64 ;;
  esac
elif [ -n "${LINKSENSE_VERSION:-}" ]; then
  printf '%s' "$LINKSENSE_VERSION" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$' || {
    printf '%s\n' "LINKSENSE_VERSION must be a v-prefixed SemVer release." >&2
    exit 64
  }
  base="https://github.com/LingX-AI/linksense/releases/download/$LINKSENSE_VERSION"
else
  base=https://github.com/LingX-AI/linksense/releases/latest/download
fi
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT HUP INT TERM
bootstrap_download() {
  download_status=0
  curl --proto '=https' --proto-redir '=https' --tlsv1.2 --retry 3 --retry-max-time 300 --connect-timeout 15 --max-time 300 --speed-limit 1024 --speed-time 30 -fsSL "$1" -o "$2" || download_status=$?
  case "$download_status" in
    0) ;;
    16|92) curl --http1.1 --proto '=https' --proto-redir '=https' --tlsv1.2 --retry 3 --retry-max-time 300 --connect-timeout 15 --max-time 300 --speed-limit 1024 --speed-time 30 -fsSL "$1" -o "$2" ;;
    *) return "$download_status" ;;
  esac
}
bootstrap_download "$base/install-core.sh" "$tmp/install-core.sh"
# Early releases ignored unknown arguments and would run a real installation.
if [ "${1:-}" = --diagnose ] && ! grep -Eq '^[[:space:]]*--diagnose\)' "$tmp/install-core.sh"; then
  printf '%s\n' '[LS_HOST_invalid_config] --diagnose' >&2
  exit 64
fi
if [ "${1:-}" != --check-network ] && [ "${1:-}" != --diagnose ] && [ "${LINKSENSE_AI_HARNESS:-codex}" != codex ] &&
    { ! grep -Fqx '# RESOURCE_AI_HARNESS_FORMAT=1' "$tmp/install-core.sh" ||
      { [ "$LINKSENSE_AI_HARNESS" = claude ] && ! grep -Fqx '# RESOURCE_CLAUDE_HARNESS=1' "$tmp/install-core.sh"; }; }; then
  case "${LINKSENSE_CLI_LANGUAGE:-${LANG:-zh-CN}}" in
    en*) message='This release does not support LINKSENSE_AI_HARNESS. Choose a release that supports your runtime, or use Codex.' ;;
    es*) message='Esta versión no admite LINKSENSE_AI_HARNESS. Elige una versión compatible con el entorno de ejecución seleccionado o usa Codex.' ;;
    pt*) message='Esta versão não aceita LINKSENSE_AI_HARNESS. Escolha uma versão compatível com o ambiente de execução selecionado ou use o Codex.' ;;
    fr*) message='Cette version ne prend pas en charge LINKSENSE_AI_HARNESS. Choisissez une version compatible avec le moteur sélectionné ou utilisez Codex.' ;;
    ja*) message='このリリースは LINKSENSE_AI_HARNESS に対応していません。選択したランタイムに対応するリリースを選ぶか、Codex を使用してください。' ;;
    *) message='此版本不支持 LINKSENSE_AI_HARNESS。请选择支持所选运行时的版本，或使用 Codex。' ;;
  esac
  printf '%s\n' "$message" >&2
  exit 64
fi
if [ "${1:-}" = --check-network ] && ! grep -q -- '--check-network)' "$tmp/install-core.sh"; then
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
sh "$tmp/install-core.sh" "$@"
