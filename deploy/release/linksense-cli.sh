#!/bin/sh
set -eu

# BEGIN LinkSense CLI arguments
# The Linux launcher embeds this section so it can parse arguments before sudo.
cli_load_labels() {
  cli_colon=': '
  cli_separator=', '
  case "${LINKSENSE_CLI_LANGUAGE:-${LC_ALL:-${LC_MESSAGES:-${LANG:-zh-CN}}}}" in
    en*|EN*) cli_labels='Usage|Commands|Invalid command arguments|Unsupported command|command|port|service|version' ;;
    es*|ES*) cli_labels='Uso|Comandos|Argumentos de comando no válidos|Comando no compatible|comando|puerto|servicio|versión' ;;
    pt*|PT*) cli_labels='Uso|Comandos|Argumentos de comando inválidos|Comando não compatível|comando|porta|serviço|versão' ;;
    fr*|FR*)
      cli_labels='Utilisation|Commandes|Arguments de commande invalides|Commande non prise en charge|commande|port|service|version'
      cli_colon=' : ' ;;
    ja*|JA*)
      cli_labels='使用法|コマンド|コマンドの引数が無効です|サポートされていないコマンド|コマンド|ポート|サービス|バージョン'
      cli_colon='：'
      cli_separator='、' ;;
    *)
      cli_labels='用法|命令|无效的命令参数|不支持的命令|命令|端口|服务|版本'
      cli_colon='：'
      cli_separator='、' ;;
  esac
  IFS='|' read -r cli_usage_label cli_commands_label cli_invalid_label cli_unsupported_label \
    cli_command_label cli_port_label cli_service_label cli_version_label <<EOF
$cli_labels
EOF
}

cli_command_syntax() {
  case "$1" in
    menu|start|stop|restart|address|open|credential|version|repair) printf '%s' "$1" ;;
    status) printf 'status [--json]' ;;
    port) printf 'port <%s>' "$cli_port_label" ;;
    logs) printf 'logs [%s]' "$cli_service_label" ;;
    backup) printf 'backup list [--verify]' ;;
    doctor) printf 'doctor [--network]' ;;
    diagnose) printf 'diagnose [--logs] [--json]' ;;
    upgrade) printf 'upgrade [%s|--check]' "$cli_version_label" ;;
    uninstall) printf 'uninstall [--keep-data|--purge]' ;;
    convert) printf 'convert --to full|core [--check]' ;;
    *) return 1 ;;
  esac
}

cli_show_usage() {
  cli_load_labels
  if [ "$#" -eq 1 ]; then
    cli_syntax=$(cli_command_syntax "$1") || return 1
    printf '%s%slinksense %s\n' "$cli_usage_label" "$cli_colon" "$cli_syntax"
    return
  fi
  printf '%s%slinksense [%s]\n%s%s' "$cli_usage_label" "$cli_colon" "$cli_command_label" "$cli_commands_label" "$cli_colon"
  cli_delimiter=
  for cli_help_command in status start stop restart address open port credential logs backup doctor diagnose version repair upgrade uninstall convert; do
    printf '%s' "$cli_delimiter"
    cli_command_syntax "$cli_help_command"
    cli_delimiter=$cli_separator
  done
  printf '\n'
}

validate_version() {
  case "$1" in ''|*[!v0-9.]*) return 1 ;; esac
  printf '%s' "$1" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$'
}

cli_parse_convert() {
  cli_convert_target=
  cli_convert_check=false
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --to)
        [ "$#" -ge 2 ] && [ -z "$cli_convert_target" ] || return 1
        case "$2" in full|core) cli_convert_target=$2 ;; *) return 1 ;; esac
        shift 2 ;;
      --check) cli_convert_check=true; shift ;;
      *) return 1 ;;
    esac
  done
  [ -n "$cli_convert_target" ]
}

cli_validate_arguments() {
  case "$cli_command" in
    menu|start|stop|restart|address|open|credential|version|repair) [ "$#" -eq 0 ] ;;
    status)
      case "$#:${1:-}" in
        0:|1:--json) ;;
        1:--overview|1:--docker-ready|1:--latest) [ "${LINKSENSE_MANAGER_EVENTS:-}" = 1 ] ;;
        *) return 1 ;;
      esac ;;
    port|logs)
      if [ "$cli_command" = logs ] && [ "$#" -eq 0 ]; then return 0; fi
      [ "$#" -eq 1 ] || return 1
      case "$1" in ''|-*) return 1 ;; esac ;;
    backup)
      case "$#:${1:-}:${2:-}" in 1:list:|2:list:--verify) ;; *) return 1 ;; esac ;;
    doctor)
      case "$#:${1:-}" in 0:|1:--network) ;; *) return 1 ;; esac ;;
    diagnose)
      for cli_option do
        case "$cli_option" in --logs|--json) ;; *) return 1 ;; esac
      done ;;
    upgrade)
      case "$#:${1:-}" in 0:|1:--check) ;; 1:*) validate_version "$1" ;; *) return 1 ;; esac ;;
    uninstall)
      case "$#:${1:-}" in 0:|1:--keep-data|1:--purge) ;; *) return 1 ;; esac ;;
    convert) cli_parse_convert "$@" ;;
    *) return 2 ;;
  esac
}

cli_invalid_arguments() {
  cli_load_labels
  printf '%s%s%s\n' "$cli_invalid_label" "$cli_colon" "$1" >&2
  return 64
}

cli_unsupported_command() {
  cli_load_labels
  printf '%s%s%s\n' "$cli_unsupported_label" "$cli_colon" "$1" >&2
  return 1
}

linksense_parse_arguments() {
  cli_command=${1-menu}
  if [ "$#" -gt 0 ]; then shift; fi
  case "$cli_command" in
    help|-h|--help) cli_show_usage; exit 0 ;;
  esac
  for cli_option do
    case "$cli_option" in
      -h|--help)
        if cli_show_usage "$cli_command"; then exit 0; fi
        cli_unsupported_command "$cli_command"
        return ;;
    esac
  done
  if cli_validate_arguments "$@"; then return 0; else cli_status=$?; fi
  case "$cli_status" in
    1) cli_invalid_arguments "$cli_command" ;;
    2) cli_unsupported_command "$cli_command" ;;
  esac
}
# END LinkSense CLI arguments

argument_status=0
linksense_parse_arguments "$@" || argument_status=$?
if [ "$argument_status" -ne 0 ] && [ "${LINKSENSE_MANAGER_EVENTS:-}" != 1 ]; then
  exit "$argument_status"
fi
. "$(dirname "$0")/linksense-host.sh"
if [ "$argument_status" -ne 0 ]; then
  host_event reason invalid_args
  host_event failure invalid_config
  exit "$argument_status"
fi
command=$cli_command

HOST_OS=$(uname -s)
HOST_ARCHITECTURE=$(uname -m)
CURRENT_UID=$(id -u)

requested_language=${LINKSENSE_CLI_LANGUAGE:-${LC_ALL:-${LC_MESSAGES:-${LANG:-en-US}}}}
case "$requested_language" in
  zh*|ZH*|C|C.*|POSIX) CLI_LANGUAGE=zh-CN ;;
  *) CLI_LANGUAGE=en-US ;;
esac

text() {
  key=$1
  shift
  case "$CLI_LANGUAGE:$key" in
    zh-CN:unsupported_host) printf '不支持的主机系统：%s。' "$1" ;;
    zh-CN:run_without_sudo) printf '请使用当前 macOS 账号运行 linksense，不要使用 sudo。' ;;
    zh-CN:sudo_missing) printf '管理 LinkSense 需要 root 权限，但系统未安装 sudo。' ;;
    zh-CN:install_missing) printf '没有在 %s 找到可信的 LinkSense 安装。' "$1" ;;
    zh-CN:invalid_install) printf 'LinkSense 安装目录或状态文件不安全：%s' "$1" ;;
    zh-CN:docker_missing) printf '没有找到 Docker CLI。' ;;
    zh-CN:docker_stopped) printf 'Docker Engine 不可用；macOS 请启动 Docker Desktop，Linux 请启动 Docker 服务。' ;;
    zh-CN:compose_missing) printf '没有找到 Docker Compose V2。' ;;
    zh-CN:invalid_selection) printf '无效的菜单选项。' ;;
    zh-CN:label_version) printf '版本' ;;
    zh-CN:label_edition) printf '版本类型' ;;
    zh-CN:label_platform) printf '平台' ;;
    zh-CN:label_status) printf '状态' ;;
    zh-CN:label_address) printf '访问地址' ;;
    zh-CN:status_ready) printf '运行正常' ;;
    zh-CN:status_unavailable) printf '未就绪或已停止' ;;
    zh-CN:started) printf 'LinkSense 已启动：%s' "$1" ;;
    zh-CN:stopped) printf 'LinkSense 已停止；持久化数据卷未被删除。' ;;
    zh-CN:restarted) printf 'LinkSense 已重启：%s' "$1" ;;
    zh-CN:health_failed) printf 'LinkSense 未能在端口 %s 上通过健康检查。' "$1" ;;
    zh-CN:doctor_ok) printf 'LinkSense 健康诊断通过。' ;;
    zh-CN:volume_missing) printf '持久化数据卷 %s 不存在。' "$1" ;;
    zh-CN:volume_invalid) printf '持久化数据卷 %s 不符合本地存储配置和可信的 LinkSense 数据标签要求。' "$1" ;;
    zh-CN:service_invalid) printf '未知的 LinkSense 服务：%s' "$1" ;;
    zh-CN:port_prompt) printf '请输入新的 TCP 端口：' ;;
    zh-CN:port_invalid) printf '端口必须是 1 到 65535 之间的整数。' ;;
    zh-CN:port_restricted) printf '端口 %s 会被主流浏览器限制，请选择其他端口。' "$1" ;;
    zh-CN:port_same) printf 'LinkSense 已经使用端口 %s。' "$1" ;;
    zh-CN:port_occupied) printf '端口 %s 已被占用。' "$1" ;;
    zh-CN:port_unsupported) printf '当前安装配置不支持安全修改端口，请先升级 LinkSense。' ;;
    zh-CN:port_changed) printf '端口已从 %s 修改为 %s；访问地址：%s' "$1" "$2" "$3" ;;
    zh-CN:port_rollback) printf '端口修改失败，已恢复端口 %s 和原配置。' "$1" ;;
    zh-CN:credential_unavailable) printf '无法读取系统初始化状态。' ;;
    zh-CN:credential_expired) printf '系统已经完成初始化，一次性初始化凭证已失效。' ;;
    zh-CN:credential_not_required) printf '当前部署不需要一次性初始化凭证。' ;;
    zh-CN:credential_warning) printf '警告：该凭证只能用于创建首个管理员，请立即安全保存且不要分享。' ;;
    zh-CN:credential_label) printf '一次性初始化凭证' ;;
    zh-CN:confirm_credential) printf '确认当前屏幕不会被他人看到？[y/N] ' ;;
    zh-CN:cancelled) printf '操作已取消。' ;;
    zh-CN:repair_missing) printf '本次安装没有可用的 %s 修复脚本。' "$1" ;;
    zh-CN:upgrade_missing) printf '本次安装没有可用的升级脚本。' ;;
    zh-CN:upgrade_available) printf '当前版本 %s，最新版本 %s。运行 linksense upgrade 升级。' "$1" "$2" ;;
    zh-CN:upgrade_current) printf '已是最新版本 %s。' "$1" ;;
    zh-CN:upgrade_ahead) printf '当前版本 %s 高于最新发布 %s。' "$1" "$2" ;;
    zh-CN:upgrade_check_failed) printf '无法检查最新版本；请检查网络或设置 LINKSENSE_RELEASE_BASE_URL。' ;;
    zh-CN:uninstall_prompt) printf '删除所有数据卷和安装目录？输入 purge 确认：' ;;
    zh-CN:uninstall_kept) printf '服务已移除；数据卷和安装目录保留。运行 linksense start 可恢复，或使用 linksense uninstall --purge 删除全部数据。' ;;
    zh-CN:uninstall_purged) printf '已删除 LinkSense 服务、数据卷和安装目录。' ;;
    zh-CN:uninstall_failed) printf '无法完成卸载：%s' "$1" ;;
    zh-CN:convert_same) printf '当前已经是 %s 版型。' "$1" ;;
    zh-CN:convert_target_prompt) printf '输入目标版型（full 或 core）：' ;;
    zh-CN:convert_prompt) printf '将 LinkSense 从 %s 转换为 %s？会排空任务并先创建 PostgreSQL 备份。输入 convert 确认：' "$1" "$2" ;;
    zh-CN:convert_download) printf '无法下载转换脚本；请检查网络或设置 LINKSENSE_RELEASE_BASE_URL。' ;;
    zh-CN:convert_done) printf 'LinkSense 已转换为 %s。' "$1" ;;
    zh-CN:menu_title) printf 'LinkSense 管理工具' ;;
    zh-CN:menu_status) printf '查看服务状态' ;;
    zh-CN:menu_start) printf '启动 LinkSense' ;;
    zh-CN:menu_stop) printf '停止 LinkSense' ;;
    zh-CN:menu_restart) printf '重启 LinkSense' ;;
    zh-CN:menu_address) printf '查看访问地址' ;;
    zh-CN:menu_port) printf '修改访问端口' ;;
    zh-CN:menu_credential) printf '查看初始化凭证' ;;
    zh-CN:menu_logs) printf '查看服务日志' ;;
    zh-CN:menu_doctor) printf '运行健康诊断' ;;
    zh-CN:menu_repair) printf '修复当前版本' ;;
    zh-CN:menu_upgrade) printf '升级 LinkSense' ;;
    zh-CN:menu_upgrade_check) printf '检查更新' ;;
    zh-CN:menu_uninstall) printf '卸载 LinkSense' ;;
    zh-CN:menu_convert) printf '转换部署版型' ;;
    zh-CN:menu_diagnose) printf '生成诊断包' ;;
    zh-CN:backup_none) printf '没有找到升级备份。' ;;
    zh-CN:menu_open) printf '在浏览器中打开' ;;
    zh-CN:menu_exit) printf '退出' ;;
    zh-CN:menu_prompt) printf '请输入命令编号：' ;;
    en-US:unsupported_host) printf 'Unsupported host operating system: %s.' "$1" ;;
    en-US:run_without_sudo) printf 'Run linksense from the current macOS account without sudo.' ;;
    en-US:sudo_missing) printf 'Managing LinkSense requires root privileges, but sudo is not installed.' ;;
    en-US:install_missing) printf 'No trusted LinkSense installation was found at %s.' "$1" ;;
    en-US:invalid_install) printf 'The LinkSense installation directory or state is unsafe: %s' "$1" ;;
    en-US:docker_missing) printf 'Docker CLI was not found.' ;;
    en-US:docker_stopped) printf 'Docker Engine is unavailable; start Docker Desktop on macOS or the Docker service on Linux.' ;;
    en-US:compose_missing) printf 'Docker Compose V2 was not found.' ;;
    en-US:invalid_selection) printf 'Invalid menu selection.' ;;
    en-US:label_version) printf 'Version' ;;
    en-US:label_edition) printf 'Edition' ;;
    en-US:label_platform) printf 'Platform' ;;
    en-US:label_status) printf 'Status' ;;
    en-US:label_address) printf 'Address' ;;
    en-US:status_ready) printf 'ready' ;;
    en-US:status_unavailable) printf 'not ready or stopped' ;;
    en-US:started) printf 'LinkSense started: %s' "$1" ;;
    en-US:stopped) printf 'LinkSense stopped; persistent data volumes were not deleted.' ;;
    en-US:restarted) printf 'LinkSense restarted: %s' "$1" ;;
    en-US:health_failed) printf 'LinkSense did not pass its readiness check on port %s.' "$1" ;;
    en-US:doctor_ok) printf 'LinkSense diagnostics passed.' ;;
    en-US:volume_missing) printf 'Persistent data volume %s does not exist.' "$1" ;;
    en-US:volume_invalid) printf 'Persistent data volume %s does not meet the required local storage configuration and trusted LinkSense data labels.' "$1" ;;
    en-US:service_invalid) printf 'Unknown LinkSense service: %s' "$1" ;;
    en-US:port_prompt) printf 'Enter the new TCP port: ' ;;
    en-US:port_invalid) printf 'The port must be an integer between 1 and 65535.' ;;
    en-US:port_restricted) printf 'Port %s is restricted by major browsers; choose another port.' "$1" ;;
    en-US:port_same) printf 'LinkSense already uses port %s.' "$1" ;;
    en-US:port_occupied) printf 'Port %s is already in use.' "$1" ;;
    en-US:port_unsupported) printf 'This installation cannot change ports safely; upgrade LinkSense first.' ;;
    en-US:port_changed) printf 'Port changed from %s to %s; open %s' "$1" "$2" "$3" ;;
    en-US:port_rollback) printf 'Port migration failed; port %s and the previous configuration were restored.' "$1" ;;
    en-US:credential_unavailable) printf 'The system initialization status could not be read.' ;;
    en-US:credential_expired) printf 'The system is initialized and the one-time initialization credential has expired.' ;;
    en-US:credential_not_required) printf 'This deployment does not require a one-time initialization credential.' ;;
    en-US:credential_warning) printf 'Warning: use this credential only to create the first administrator. Save it securely and do not share it.' ;;
    en-US:credential_label) printf 'One-time initialization credential' ;;
    en-US:confirm_credential) printf 'Confirm that nobody else can see this screen? [y/N] ' ;;
    en-US:cancelled) printf 'Operation cancelled.' ;;
    en-US:repair_missing) printf 'The %s repair script is unavailable in this installation.' "$1" ;;
    en-US:upgrade_missing) printf 'The upgrade script is unavailable in this installation.' ;;
    en-US:upgrade_available) printf 'Installed %s; latest is %s. Run linksense upgrade to update.' "$1" "$2" ;;
    en-US:upgrade_current) printf 'Already on the latest version, %s.' "$1" ;;
    en-US:upgrade_ahead) printf 'Installed %s is newer than the latest release, %s.' "$1" "$2" ;;
    en-US:upgrade_check_failed) printf 'Could not check the latest release; check the network or set LINKSENSE_RELEASE_BASE_URL.' ;;
    en-US:uninstall_prompt) printf 'Delete all data volumes and the installation? Type purge to confirm: ' ;;
    en-US:uninstall_kept) printf 'Services removed; data volumes and the installation are preserved. Run linksense start to restore, or linksense uninstall --purge to delete everything.' ;;
    en-US:uninstall_purged) printf 'Removed LinkSense services, data volumes, and the installation directory.' ;;
    en-US:uninstall_failed) printf 'Uninstall failed: %s' "$1" ;;
    en-US:convert_same) printf 'This installation is already %s.' "$1" ;;
    en-US:convert_target_prompt) printf 'Enter the target edition (full or core): ' ;;
    en-US:convert_prompt) printf 'Convert LinkSense from %s to %s? Active work is drained and a PostgreSQL backup is created first. Type convert to confirm: ' "$1" "$2" ;;
    en-US:convert_download) printf 'Could not download the conversion script; check the network or set LINKSENSE_RELEASE_BASE_URL.' ;;
    en-US:convert_done) printf 'LinkSense is now %s.' "$1" ;;
    en-US:menu_title) printf 'LinkSense Control' ;;
    en-US:menu_status) printf 'Show service status' ;;
    en-US:menu_start) printf 'Start LinkSense' ;;
    en-US:menu_stop) printf 'Stop LinkSense' ;;
    en-US:menu_restart) printf 'Restart LinkSense' ;;
    en-US:menu_address) printf 'Show access address' ;;
    en-US:menu_port) printf 'Change access port' ;;
    en-US:menu_credential) printf 'Show initialization credential' ;;
    en-US:menu_logs) printf 'Show service logs' ;;
    en-US:menu_doctor) printf 'Run diagnostics' ;;
    en-US:menu_repair) printf 'Repair the installed release' ;;
    en-US:menu_upgrade) printf 'Upgrade LinkSense' ;;
    en-US:menu_upgrade_check) printf 'Check for updates' ;;
    en-US:menu_uninstall) printf 'Uninstall LinkSense' ;;
    en-US:menu_convert) printf 'Convert deployment edition' ;;
    en-US:menu_diagnose) printf 'Create diagnostics archive' ;;
    en-US:backup_none) printf 'No upgrade backups found.' ;;
    en-US:menu_open) printf 'Open in browser' ;;
    en-US:menu_exit) printf 'Exit' ;;
    en-US:menu_prompt) printf 'Select a command: ' ;;
    *) printf 'Unknown message: %s' "$key" ;;
  esac
}

say() {
  text "$@"
  printf '\n'
}

die() {
  case "$1" in
    sudo_missing|run_without_sudo) host_event failure permissions ;;
    docker_missing|compose_missing) host_event failure "$1" ;;
    docker_stopped) host_event failure docker_unreachable ;;
    health_failed) host_event failure stability ;;
    install_missing) host_report_missing_state ;;
    invalid_install) host_event reason "${3:-saved_state}"; host_event failure invalid_config ;;
    unsupported_host) host_event reason platform; host_event failure invalid_config ;;
    service_invalid) host_event reason invalid_args; host_event failure invalid_config ;;
    volume_invalid|volume_missing) host_event reason volume; host_event failure invalid_config ;;
    uninstall_failed) host_event reason uninstall; host_event failure invalid_config ;;
    convert_same) host_event reason edition; host_event failure invalid_config ;;
    credential_unavailable) host_event failure setup_credential ;;
    repair_missing|upgrade_missing) host_event reason launcher; host_event failure invalid_config ;;
    port_invalid|port_restricted) host_event reason http_port; host_event failure invalid_config ;;
    port_occupied) host_event failure port ;;
    port_unsupported) host_event reason port_change; host_event failure invalid_config ;;
  esac
  [ -z "${DOCTOR_CATEGORY:-}" ] || printf '[%s] ' "$DOCTOR_CATEGORY" >&2
  say "$@" >&2
  exit 1
}

if [ -n "${LINKSENSE_RELEASE_BASE_URL:-}" ]; then
  host_validate_release_base "$LINKSENSE_RELEASE_BASE_URL"
fi

if [ "${LINKSENSE_MANAGER_EVENTS:-}" = 1 ] && [ "${1:-}" = uninstall ] && [ "${2:-}" = --purge ]; then
  # The manager elevates first. The CLI's sudo path would drop the preview guard.
  if [ "$HOST_OS" = Linux ] && [ "$CURRENT_UID" -ne 0 ]; then
    host_event failure permissions
    exit 77
  fi
fi

case "$HOST_OS" in
  Linux)
    case "$HOST_ARCHITECTURE" in
      x86_64|amd64) HOST_PLATFORM=linux-amd64 ;;
      aarch64|arm64) HOST_PLATFORM=linux-arm64 ;;
      *) die unsupported_host "$HOST_OS/$HOST_ARCHITECTURE" ;;
    esac
    DEFAULT_INSTALL_DIR=/opt/linksense
    if [ "$CURRENT_UID" -ne 0 ]; then
      command -v sudo >/dev/null 2>&1 || die sudo_missing
      if [ -n "${LINKSENSE_RELEASE_BASE_URL:-}" ]; then
        exec sudo --preserve-env=http_proxy,https_proxy,HTTP_PROXY,HTTPS_PROXY,ALL_PROXY,all_proxy,NO_PROXY,no_proxy env \
          "LINKSENSE_INSTALL_DIR=${LINKSENSE_INSTALL_DIR:-$DEFAULT_INSTALL_DIR}" \
          "LINKSENSE_CLI_LANGUAGE=$requested_language" \
          "LINKSENSE_UPDATE_CHECK_DISABLED=${LINKSENSE_UPDATE_CHECK_DISABLED:-}" \
          "LINKSENSE_IMAGE_MIRROR=${LINKSENSE_IMAGE_MIRROR:-}" \
          "LINKSENSE_HUGGINGFACE_MIRRORS=${LINKSENSE_HUGGINGFACE_MIRRORS:-}" \
          "LINKSENSE_RELEASE_BASE_URL=$LINKSENSE_RELEASE_BASE_URL" \
          "$0" "$@"
      fi
      exec sudo --preserve-env=http_proxy,https_proxy,HTTP_PROXY,HTTPS_PROXY,ALL_PROXY,all_proxy,NO_PROXY,no_proxy env \
        "LINKSENSE_INSTALL_DIR=${LINKSENSE_INSTALL_DIR:-$DEFAULT_INSTALL_DIR}" \
        "LINKSENSE_CLI_LANGUAGE=$requested_language" \
        "LINKSENSE_UPDATE_CHECK_DISABLED=${LINKSENSE_UPDATE_CHECK_DISABLED:-}" \
        "LINKSENSE_IMAGE_MIRROR=${LINKSENSE_IMAGE_MIRROR:-}" \
        "LINKSENSE_HUGGINGFACE_MIRRORS=${LINKSENSE_HUGGINGFACE_MIRRORS:-}" \
        "$0" "$@"
    fi
    ;;
  Darwin)
    case "$HOST_ARCHITECTURE" in
      x86_64|amd64) HOST_PLATFORM=linux-amd64 ;;
      arm64|aarch64) HOST_PLATFORM=linux-arm64 ;;
      *) die unsupported_host "$HOST_OS/$HOST_ARCHITECTURE" ;;
    esac
    [ "$CURRENT_UID" -ne 0 ] || die run_without_sudo
    DEFAULT_INSTALL_DIR=${HOME:?HOME is required on macOS}/.linksense
    ;;
  *) die unsupported_host "$HOST_OS" ;;
esac

INSTALL_DIR=${LINKSENSE_INSTALL_DIR:-$DEFAULT_INSTALL_DIR}
STATE_FILE=$INSTALL_DIR/install-state.env
ENV_FILE=$INSTALL_DIR/.env
# Agent selection lives in the database; never inherit an old install override.
unset LINKSENSE_AI_HARNESS LINKSENSE_INSTALLED_AI_HARNESS

file_owner_uid() {
  stat -c '%u' "$1" 2>/dev/null || stat -f '%u' "$1" 2>/dev/null
}

file_mode() {
  stat -c '%a' "$1" 2>/dev/null || stat -f '%Lp' "$1" 2>/dev/null
}

validate_installation_file() {
  file=$1
  [ -f "$file" ] && [ ! -L "$file" ] || die install_missing "$INSTALL_DIR"
  [ "$(file_owner_uid "$file" 2>/dev/null || true)" = "$CURRENT_UID" ] || die invalid_install "$file" private_file
  [ "$(file_mode "$file" 2>/dev/null || true)" = 600 ] || die invalid_install "$file" private_file
}

validate_port() {
  case "$1" in ''|*[!0-9]*) return 1 ;; esac
  [ "$1" -ge 1 ] 2>/dev/null && [ "$1" -le 65535 ] 2>/dev/null
}

validate_install_dir() {
  host_install_root "$INSTALL_DIR" || die invalid_install "$INSTALL_DIR" install_dir
  [ -d "$install_root" ] || die install_missing "$INSTALL_DIR"
}

runtime_matches_state() {
  [ "$(read_key "$ENV_FILE" LINKSENSE_EDITION)" = "$EDITION" ] &&
    [ "$(read_key "$ENV_FILE" LINKSENSE_VERSION)" = "$VERSION" ] &&
    [ "$(read_key "$ENV_FILE" LINKSENSE_PLATFORM)" = "$PLATFORM" ]
}

# The original Linux amd64 release did not write a platform. Only the
# manager's read-only probes may recognize it, never ordinary CLI actions.
manager_legacy_identity() {
  [ "$HOST_OS:$HOST_PLATFORM:$VERSION" = Linux:linux-amd64:v0.1.0 ] &&
    [ "$(read_key "$STATE_FILE" STATE_ENV_FILE)" = "$INSTALL_DIR/.env" ] &&
    [ -n "$(read_key "$STATE_FILE" STATE_INSTALLED_AT)" ] &&
    read_key "$STATE_FILE" STATE_MANIFEST_SHA256 | grep -Eq '^[a-f0-9]{64}$' &&
    [ "$(read_key "$ENV_FILE" COMPOSE_PROJECT_NAME)" = linksense ] &&
    [ "$(read_key "$ENV_FILE" LINKSENSE_EDITION)" = "$EDITION" ] &&
    [ "$(read_key "$ENV_FILE" LINKSENSE_PUBLIC_SCHEME)" = "${PUBLIC_BASE_URL%%:*}" ] || return 1
  if grep -q '^STATE_PLATFORM=' "$STATE_FILE"; then return 1; else [ "$?" = 1 ] || return 1; fi
  PLATFORM=$HOST_PLATFORM
  manager_legacy=legacy
  runtime=$(read_key "$ENV_FILE" LINKSENSE_VERSION) || return 1
  checkpoint=$INSTALL_DIR/upgrade.pending
  if [ -e "$checkpoint" ] || [ -L "$checkpoint" ]; then
    validate_installation_file "$checkpoint"
    target=$(read_key "$checkpoint" UPGRADE_TARGET_VERSION) || return 1
    [ "$(read_key "$checkpoint" UPGRADE_FORMAT)" = 1 ] &&
      [ "$(read_key "$checkpoint" UPGRADE_FROM_VERSION)" = "$VERSION" ] &&
      [ "$(read_key "$checkpoint" UPGRADE_EDITION)" = "$EDITION" ] &&
      [ "$(read_key "$checkpoint" UPGRADE_PLATFORM)" = "$PLATFORM" ] &&
      read_key "$checkpoint" UPGRADE_TARGET_MANIFEST_SHA256 | grep -Eq '^[a-f0-9]{64}$' &&
      validate_version "$target" && ! host_version_ge "$VERSION" "$target" || return 1
    manager_legacy=legacy-pending
    # An interrupted migration may already have written the target runtime.
    if [ "$runtime" = "$target" ]; then
      [ "$(read_key "$ENV_FILE" LINKSENSE_PLATFORM)" = "$PLATFORM" ]
      return
    fi
  fi
  [ "$runtime" = "$VERSION" ] || return 1
  if grep -q '^LINKSENSE_PLATFORM=' "$ENV_FILE"; then return 1; else [ "$?" = 1 ]; fi
}

load_installation() {
  manager_legacy=
  validate_install_dir
  if [ ! -e "$STATE_FILE" ] && [ ! -L "$STATE_FILE" ] && [ -f "$INSTALL_DIR/install.pending" ]; then
    case "$command" in status|doctor|diagnose) STATE_FILE=$INSTALL_DIR/install.pending ;; esac
  fi
  validate_installation_file "$STATE_FILE"
  validate_installation_file "$ENV_FILE"
  EDITION=$(read_key "$STATE_FILE" STATE_EDITION 2>/dev/null || true)
  VERSION=$(read_key "$STATE_FILE" STATE_RELEASE_VERSION 2>/dev/null || true)
  PLATFORM=$(read_key "$STATE_FILE" STATE_PLATFORM 2>/dev/null || true)
  PUBLIC_BASE_URL=$(read_key "$ENV_FILE" LINKSENSE_PUBLIC_BASE_URL 2>/dev/null || true)
  RUNTIME_PORT=$(read_key "$ENV_FILE" LINKSENSE_HTTP_PORT 2>/dev/null || true)
  if [ "$STATE_FILE" = "$INSTALL_DIR/install.pending" ]; then
    [ "$(read_key "$STATE_FILE" STATE_FORMAT)" = 2 ] &&
      runtime_matches_state &&
      read_key "$STATE_FILE" STATE_MANIFEST_SHA256 | grep -Eq '^[a-f0-9]{64}$' || die invalid_install "$STATE_FILE"
    HTTP_PORT=$RUNTIME_PORT
  else
    recorded_dir=$(read_key "$STATE_FILE" STATE_INSTALL_DIR) || die invalid_install "$STATE_FILE"
    host_use_recorded_directory "$recorded_dir" || die invalid_install "$STATE_FILE"
    HTTP_PORT=$(read_key "$STATE_FILE" STATE_HTTP_PORT 2>/dev/null || true)
    if [ "${1:-}" = manager ] && [ "$(read_key "$STATE_FILE" STATE_FORMAT)" = 1 ]; then
      manager_legacy_identity || die invalid_install "$STATE_FILE"
    fi
  fi
  LINKSENSE_CPU_QUOTA_MODE=$(read_key "$ENV_FILE" LINKSENSE_CPU_QUOTA_MODE 2>/dev/null || true)
  LINKSENSE_CPU_QUOTA_MODE=${LINKSENSE_CPU_QUOTA_MODE:-strict}
  LINKSENSE_PLATFORM=$PLATFORM
  host_cpu_mode
  case "$EDITION" in core|full) ;; *) die invalid_install "$STATE_FILE" ;; esac
  validate_version "$VERSION" || die invalid_install "$STATE_FILE"
  case "$PLATFORM" in linux-amd64|linux-arm64) ;; *) die invalid_install "$STATE_FILE" ;; esac
  [ "$PLATFORM" = "$HOST_PLATFORM" ] || die invalid_install "$STATE_FILE" platform
  validate_port "$HTTP_PORT" || die invalid_install "$STATE_FILE" saved_port
  [ "$HTTP_PORT" = "$RUNTIME_PORT" ] || die invalid_install "$ENV_FILE" saved_port
  printf '%s' "$PUBLIC_BASE_URL" | grep -Eq '^https?://(\[[0-9A-Fa-f:]+\]|[A-Za-z0-9.-]+)(:[0-9]{1,5})?$' || die invalid_install "$ENV_FILE" public_url
}

ensure_docker() {
  host_use_saved_tools
  [ -n "$DOCKER_CLI" ] || die docker_missing
  docker info >/dev/null 2>&1 || die docker_stopped
  host_compose version >/dev/null 2>&1 || die compose_missing
}

pin_docker_endpoint() {
  host_pin_docker_endpoint || return 1
  # Desktop resolves this bind path inside its Linux VM.
  if [ "$HOST_OS" = Linux ]; then
    if grep -q '^LINKSENSE_DOCKER_SOCKET_SOURCE=' "$ENV_FILE"; then
      [ "$(read_key "$ENV_FILE" LINKSENSE_DOCKER_SOCKET_SOURCE)" = "${docker_endpoint#unix://}" ] || return 1
    elif [ "$?" != 1 ]; then
      return 1
    fi
  fi
}

compose() (
  # Compose prioritizes the caller's environment over --env-file, including
  # DATABASE_URL for the migration service. Keep the CLI and Docker settings intact.
  export COMPOSE_PROJECT_NAME=linksense
  unset LINKSENSE_TELEMETRY_DISABLED LINKSENSE_TELEMETRY_HOST_OS LINKSENSE_TELEMETRY_OWNER LINKSENSE_UPDATE_CHECK_DISABLED
  unset DATABASE_URL LOG_LEVEL BUSYBOX_IMAGE GATEWAY_IMAGE
  unset WORKFLOW_POSTGRES_MANAGED WORKFLOW_POSTGRES_PASSWORD WORKFLOW_POSTGRES_URL WORKFLOW_POSTGRES_ENCRYPTION_KEYS LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID
  while IFS='=' read -r setting _ || [ -n "$setting" ]; do
    case "$setting" in
      *[!A-Z0-9_]*) continue ;;
      LINKSENSE_*|WORKFLOW_*|POSTGRES_*|REDIS_*|MINIO_*|DOCLING_*|ELASTICSEARCH_*) unset "$setting" ;;
    esac
  done < "$ENV_FILE"
  host_compose --project-directory "$INSTALL_DIR" \
    --env-file "$ENV_FILE" \
    -f "$INSTALL_DIR/compose.common.yml" \
    -f "$INSTALL_DIR/compose.$EDITION.yml" "$@"
)

local_url() {
  printf 'http://127.0.0.1:%s' "$1"
}

ready() {
  curl --noproxy '*' --connect-timeout 3 --max-time 5 -fsS "$(local_url "$1")/api/v1/system/health/ready" >/dev/null 2>&1 && \
    curl --noproxy '*' --connect-timeout 3 --max-time 5 -fsS "$(local_url "$1")/" >/dev/null 2>&1
}

wait_until_ready() {
  port=$1
  attempts=0
  maximum=${LINKSENSE_CLI_WAIT_ATTEMPTS:-60}
  interval=${LINKSENSE_CLI_WAIT_INTERVAL_SECONDS:-2}
  while [ "$attempts" -lt "$maximum" ]; do
    ready "$port" && return 0
    attempts=$((attempts + 1))
    [ "$attempts" -ge "$maximum" ] || sleep "$interval"
  done
  return 1
}

wait_until_service_ready() {
  service=$1
  attempts=0
  maximum=${LINKSENSE_CLI_WAIT_ATTEMPTS:-60}
  interval=${LINKSENSE_CLI_WAIT_INTERVAL_SECONDS:-2}
  while [ "$attempts" -lt "$maximum" ]; do
    container_id=$(compose ps -q "$service" 2>/dev/null || true)
    if [ -n "$container_id" ]; then
      service_state=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{if .State.Running}}running{{else}}stopped{{end}}{{end}}' "$container_id" 2>/dev/null || true)
      case "$service_state" in healthy|running) return 0 ;; esac
    fi
    attempts=$((attempts + 1))
    [ "$attempts" -ge "$maximum" ] || sleep "$interval"
  done
  return 1
}

recreate_public_services() {
  port=$1
  compose up -d --no-deps --force-recreate api
  wait_until_service_ready api || return 1
  compose up -d --no-deps --force-recreate gateway
  wait_until_ready "$port"
}

operation_pending() {
  [ "$STATE_FILE" != "$INSTALL_DIR/install.pending" ] || return 0
  { [ -e "$INSTALL_DIR/upgrade.pending" ] || [ -L "$INSTALL_DIR/upgrade.pending" ]; } &&
    ! host_completed_checkpoint "$INSTALL_DIR"
}

pending_message() {
  if [ "$STATE_FILE" = "$INSTALL_DIR/install.pending" ]; then
    host_text install_incomplete "$EDITION" "$VERSION"
  else
    host_text operation_pending
  fi
}

require_completed_operation() {
  if operation_pending; then
    host_event failure operation_pending
    pending_message >&2
    exit 1
  fi
}

manager_project_conflict_state() (
  # Inspect only this installation's containers. Compose selects the shared project name.
  states=$(docker ps --all --filter 'label=com.docker.compose.project=linksense' \
    --filter "label=com.docker.compose.project.working_dir=$install_root" \
    --format '{{.Label "com.docker.compose.project.working_dir"}}:{{.State}}') || return 1
  [ -n "$states" ] || return 1
  activity=project-conflict-stopped
  while IFS=: read -r directory state; do
    [ "$directory" = "$install_root" ] || return 1
    case "$state" in
      running|restarting|paused) activity=project-conflict-running ;;
      created|exited) ;;
      *) return 1 ;;
    esac
  done <<EOF
$states
EOF
  printf '%s\n' "$activity"
)

manager_service_state() (
  runtime_matches_state && [ "$(read_key "$ENV_FILE" COMPOSE_PROJECT_NAME)" = linksense ] ||
    { printf 'invalid-runtime\n'; return; }
  for file in "$INSTALL_DIR/compose.common.yml" "$INSTALL_DIR/compose.$EDITION.yml"; do
    [ -f "$file" ] && [ ! -L "$file" ] || { printf 'invalid-runtime\n'; return; }
  done
  host_use_saved_tools
  [ -n "$DOCKER_CLI" ] || { printf 'docker-unavailable\n'; return; }
  pin_docker_endpoint || { printf 'docker-context\n'; return; }
  docker info >/dev/null || { printf 'docker-unavailable\n'; return; }
  if host_check_project_directory; then
    :
  elif [ "$?" -eq 2 ]; then
    manager_project_conflict_state || printf 'project-conflict\n'
    return
  else
    return 1
  fi
  host_compose version >/dev/null || { printf 'compose-unavailable\n'; return; }
  compose config --quiet >/dev/null || { printf 'invalid-runtime\n'; return; }
  activity=$(host_service_snapshot overview) || exit 1
  if [ "$activity" = ready ] && ! ready "$HTTP_PORT"; then activity=running; fi
  printf '%s\n' "$activity"
)

manager_overview() {
  host_install_root "$INSTALL_DIR" || die invalid_install "$INSTALL_DIR" install_dir
  if [ ! -e "$install_root" ]; then
    parent=$(dirname "$install_root")
    [ -d "$parent" ] && [ -x "$parent" ] && [ ! -L "$install_root" ] || die invalid_install "$INSTALL_DIR" install_dir
    printf '{"state":"fresh"}\n'
    return
  fi
  load_installation manager
  if [ -e "$INSTALL_DIR/install.pending" ] || [ -L "$INSTALL_DIR/install.pending" ]; then
    [ "$STATE_FILE" = "$INSTALL_DIR/install.pending" ] &&
      [ ! -e "$INSTALL_DIR/upgrade.pending" ] && [ ! -L "$INSTALL_DIR/upgrade.pending" ] || die invalid_install "$INSTALL_DIR" checkpoint
  fi
  if [ -e "$INSTALL_DIR/upgrade.pending" ] || [ -L "$INSTALL_DIR/upgrade.pending" ]; then
    validate_installation_file "$INSTALL_DIR/upgrade.pending"
  fi
  if [ -n "$manager_legacy" ]; then
    activity=$manager_legacy
  elif operation_pending; then
    activity=pending
  else
    # A failed Docker probe must not discard a trusted local identity or offer Start.
    activity=$(manager_service_state 2>/dev/null 3>/dev/null) || activity=inventory-unavailable
  fi
  printf '{"state":"%s","edition":"%s","version":"%s","http_port":%s,"public_base_url":"%s"}\n' \
    "$activity" "$EDITION" "$VERSION" "$HTTP_PORT" "$PUBLIC_BASE_URL"
}

command_status() {
  status_ready=false
  status_owned=false
  if operation_pending; then
    status_pending=true
  else
    status_pending=false
    ensure_docker
    if pin_docker_endpoint && host_check_project_directory; then
      status_owned=true
      if runtime_matches_state && ready "$HTTP_PORT" && (host_service_snapshot readiness) >/dev/null 2>&1; then status_ready=true; fi
    fi
  fi
  if [ "${1:-}" = --json ]; then
    printf '{"version":"%s","edition":"%s","platform":"%s","http_port":%s,"public_base_url":"%s","ready":%s,"pending":%s}\n' \
      "$(json_escape "$VERSION")" "$(json_escape "$EDITION")" "$(json_escape "$PLATFORM")" \
      "$HTTP_PORT" "$(json_escape "$PUBLIC_BASE_URL")" "$status_ready" "$status_pending"
    return 0
  fi
  printf '%s: %s\n' "$(text label_version)" "$VERSION"
  printf '%s: %s\n' "$(text label_edition)" "$EDITION"
  printf '%s: %s\n' "$(text label_platform)" "$PLATFORM"
  printf '%s: %s\n' "$(text label_address)" "$PUBLIC_BASE_URL"
  if [ "$status_pending" = true ]; then
    printf '%s: ' "$(text label_status)"
    pending_message
    return 0
  elif [ "$status_ready" = true ]; then
    printf '%s: %s\n' "$(text label_status)" "$(text status_ready)"
  else
    printf '%s: %s\n' "$(text label_status)" "$(text status_unavailable)"
  fi
  if [ "$status_owned" = true ]; then compose ps --all; fi
}

lock_runtime_operation() {
  host_lock_installation
  load_installation
  require_completed_operation
  runtime_matches_state || die invalid_install "$ENV_FILE"
  ensure_docker
  pin_docker_endpoint || die invalid_install "$ENV_FILE" docker_context
  [ "$(read_key "$ENV_FILE" COMPOSE_PROJECT_NAME)" = linksense ] &&
    host_check_project_directory || die invalid_install "$INSTALL_DIR" project
  # Stop remains available even when storage needs recovery.
  [ "${1:-}" = stop ] && return 0
  load_volume_ownership
  check_service_volume LINKSENSE_POSTGRES_VOLUME linksense-postgres
  check_service_volume LINKSENSE_REDIS_VOLUME linksense-redis
  check_service_volume LINKSENSE_MINIO_VOLUME linksense-minio
  check_service_volume LINKSENSE_USER_DATA_VOLUME "$user_data_volume"
  check_service_volume LINKSENSE_BACKUP_VOLUME "$backup_volume"
  if [ "$EDITION" = full ]; then
    check_service_volume LINKSENSE_ELASTICSEARCH_VOLUME linksense-elasticsearch
    check_service_volume LINKSENSE_TOKENIZER_VOLUME linksense-tokenizer
  fi
}

check_service_volume() {
  [ "$(read_key "$ENV_FILE" "$1")" = "$2" ] || die invalid_install "$ENV_FILE"
  case ",$volumes," in *",$2,"*) ;; *) die invalid_install "$STATE_FILE" ;; esac
  check_volume_ownership "$2" || die volume_invalid "$2"
}

command_start() {
  lock_runtime_operation
  host_capabilities
  ensure_default_world_env
  compose config --quiet
  prepare_harness_world
  activate_release_services
  wait_until_ready "$HTTP_PORT" || die health_failed "$HTTP_PORT"
  remove_obsolete_telemetry_volume
  say started "$PUBLIC_BASE_URL"
  host_unlock_installation
}

load_worker_instance() {
  control_network=$(read_key "$ENV_FILE" LINKSENSE_WORKER_CONTROL_NETWORK 2>/dev/null || true)
  user_volume=$(read_key "$ENV_FILE" LINKSENSE_USER_DATA_VOLUME 2>/dev/null || true)
  [ -n "$control_network" ] && [ -n "$user_volume" ] || return 1
  instance=$(host_worker_instance_key "$control_network" "$user_volume") || die invalid_install "$ENV_FILE"
}

task_workers() {
  docker ps -aq \
    --filter 'label=com.linksense.runner.managed=true' \
    --filter "label=com.linksense.runner.instance=$instance"
}

remove_task_workers() {
  if [ "$#" -eq 0 ]; then load_worker_instance || return 0; else instance=$1; fi
  worker_ids=$(task_workers)
  [ -n "$worker_ids" ] || return 0
  for worker_id in $worker_ids; do
    managed=$(docker inspect --format '{{ index .Config.Labels "com.linksense.runner.managed" }}' "$worker_id")
    actual_instance=$(docker inspect --format '{{ index .Config.Labels "com.linksense.runner.instance" }}' "$worker_id")
    [ "$managed" = true ] && [ "$actual_instance" = "$instance" ] || die invalid_install "$worker_id"
    docker stop --time 60 "$worker_id" >/dev/null 2>&1 || true
    docker rm "$worker_id" >/dev/null
  done
}

command_stop() {
  lock_runtime_operation stop
  compose stop -t 60 api runner >/dev/null 2>&1 || true
  remove_task_workers
  compose stop -t 60
  say stopped
  host_unlock_installation
}

command_restart() {
  lock_runtime_operation
  host_capabilities
  ensure_default_world_env
  compose config --quiet
  compose stop -t 60 api runner >/dev/null 2>&1 || true
  remove_task_workers
  if [ "${WORLD_ENV_CHANGED:-false}" = true ]; then
    prepare_harness_world
    activate_release_services
  else
    # Compose start honors health and completion conditions for initialization jobs.
    compose stop -t 60
    compose start
  fi
  wait_until_ready "$HTTP_PORT" || die health_failed "$HTTP_PORT"
  remove_obsolete_telemetry_volume
  say restarted "$PUBLIC_BASE_URL"
  host_unlock_installation
}

is_browser_restricted_port() {
  case "$1" in
    1|7|9|11|13|15|17|19|20|21|22|23|25|37|42|43|53|69|77|79|87|95|101|102|103|104|109|110|111|113|115|117|119|123|135|137|138|139|143|161|179|389|427|465|512|513|514|515|526|530|531|532|540|548|554|556|563|587|601|636|989|990|993|995|1719|1720|1723|2049|3659|4045|5060|5061|6000|6566|6665|6666|6667|6668|6669|6697|10080) return 0 ;;
    *) return 1 ;;
  esac
}

port_in_use() {
  port=$1
  [ -z "$(docker ps --filter "publish=$port" --format '{{.ID}}' | head -n 1)" ] || return 0
  if command -v ss >/dev/null 2>&1; then
    [ -z "$(ss -H -ltn "sport = :$port" 2>/dev/null | head -n 1)" ] || return 0
  elif command -v lsof >/dev/null 2>&1; then
    [ -z "$(lsof -nP -iTCP:"$port" -sTCP:LISTEN 2>/dev/null | awk 'NR == 2 {print; exit}')" ] || return 0
  elif command -v netstat >/dev/null 2>&1; then
    [ -z "$(netstat -ltn 2>/dev/null | awk -v port=":$port" '$4 ~ port "$" {print; exit}')" ] || return 0
  elif [ -r /proc/net/tcp ]; then
    port_hex=$(printf '%04X' "$port")
    [ -z "$(awk -v port=":$port_hex" '$2 ~ port "$" && $4 == "0A" {print; exit}' /proc/net/tcp /proc/net/tcp6 2>/dev/null)" ] || return 0
  fi
  return 1
}

replace_public_port() {
  url=$1
  old_port=$2
  new_port=$3
  scheme=${url%%://*}
  authority=${url#*://}
  case "$authority" in
    \[*\]:*) host=${authority%:*}; explicit_port=${authority##*:} ;;
    \[*\]) host=$authority; explicit_port= ;;
    *:*) host=${authority%:*}; explicit_port=${authority##*:} ;;
    *) host=$authority; explicit_port= ;;
  esac
  if [ -n "$explicit_port" ] && [ "$explicit_port" != "$old_port" ]; then
    printf '%s' "$url"
  elif [ -z "$explicit_port" ] && [ "$scheme" = https ]; then
    printf '%s' "$url"
  else
    printf '%s://%s:%s' "$scheme" "$host" "$new_port"
  fi
}

write_runtime_port() {
  target=$1
  new_port=$2
  new_public=$3
  new_minio=$4
  temporary=$target.cli-next.$$
  if ! awk -F= -v port="$new_port" -v public="$new_public" -v minio="$new_minio" '
    /^LINKSENSE_HTTP_PORT=/ { print "LINKSENSE_HTTP_PORT=" port; seen_port=1; next }
    /^LINKSENSE_PUBLIC_BASE_URL=/ { print "LINKSENSE_PUBLIC_BASE_URL=" public; seen_public=1; next }
    /^MINIO_PUBLIC_URL=/ { print "MINIO_PUBLIC_URL=" minio; seen_minio=1; next }
    { print }
    END { if (!seen_port || !seen_public || !seen_minio) exit 1 }
  ' "$target" >"$temporary"; then
    rm -f "$temporary"
    return 1
  fi
  chmod 0600 "$temporary"
  mv "$temporary" "$target"
}

write_state_port() {
  target=$1
  new_port=$2
  changed_at=$3
  temporary=$target.cli-next.$$
  if ! awk -F= -v port="$new_port" -v changed_at="$changed_at" '
    /^STATE_HTTP_PORT=/ { print "STATE_HTTP_PORT=" port; seen_port=1; next }
    /^STATE_LAST_PORT_CHANGE_AT=/ { print "STATE_LAST_PORT_CHANGE_AT=" changed_at; seen_changed=1; next }
    { print }
    END {
      if (!seen_port) exit 1
      if (!seen_changed) print "STATE_LAST_PORT_CHANGE_AT=" changed_at
    }
  ' "$target" >"$temporary"; then
    rm -f "$temporary"
    return 1
  fi
  chmod 0600 "$temporary"
  mv "$temporary" "$target"
}

gateway_running() {
  gateway_id=$(compose ps -q gateway 2>/dev/null || true)
  [ -n "$gateway_id" ] || return 1
  [ "$(docker inspect --format '{{.State.Running}}' "$gateway_id" 2>/dev/null || true)" = true ]
}

rollback_port() {
  backup_dir=$1
  old_port=$2
  cp -p "$backup_dir/.env" "$ENV_FILE"
  cp -p "$backup_dir/install-state.env" "$STATE_FILE"
  if [ "$3" = true ]; then
    recreate_public_services "$old_port" >/dev/null 2>&1 || true
  fi
  load_installation
  say port_rollback "$old_port" >&2
}

command_port_unlocked() {
  new_port=${1:-}
  validate_port "$new_port" || die port_invalid
  is_browser_restricted_port "$new_port" && die port_restricted "$new_port"
  [ "$new_port" != "$HTTP_PORT" ] || { say port_same "$HTTP_PORT"; return; }
  port_in_use "$new_port" && die port_occupied "$new_port"
  grep -F '${LINKSENSE_HTTP_PORT' "$INSTALL_DIR/compose.common.yml" >/dev/null 2>&1 || die port_unsupported

  old_port=$HTTP_PORT
  old_public=$PUBLIC_BASE_URL
  old_minio=$(read_key "$ENV_FILE" MINIO_PUBLIC_URL 2>/dev/null || true)
  [ -n "$old_minio" ] || die invalid_install "$ENV_FILE"
  new_public=$(replace_public_port "$old_public" "$old_port" "$new_port")
  if [ "$old_minio" = "$old_public" ]; then new_minio=$new_public; else new_minio=$old_minio; fi
  was_running=false
  gateway_running && was_running=true
  backup_dir=$INSTALL_DIR/backups/cli-port-$(date -u '+%Y%m%dT%H%M%SZ')-$$
  install -d -m 0700 "$INSTALL_DIR/backups" "$backup_dir"
  cp -p "$ENV_FILE" "$backup_dir/.env"
  cp -p "$STATE_FILE" "$backup_dir/install-state.env"
  changed_at=$(date -u '+%Y-%m-%dT%H:%M:%SZ')

  if ! write_runtime_port "$ENV_FILE" "$new_port" "$new_public" "$new_minio" || \
     ! write_state_port "$STATE_FILE" "$new_port" "$changed_at"; then
    rollback_port "$backup_dir" "$old_port" "$was_running"
    return 1
  fi
  HTTP_PORT=$new_port
  PUBLIC_BASE_URL=$new_public
  if ! compose config --quiet; then
    rollback_port "$backup_dir" "$old_port" "$was_running"
    return 1
  fi
  if [ "$was_running" = true ]; then
    if ! recreate_public_services "$new_port"; then
      rollback_port "$backup_dir" "$old_port" "$was_running"
      return 1
    fi
  fi
  say port_changed "$old_port" "$new_port" "$new_public"
}

command_port() {
  lock_runtime_operation
  (trap - EXIT; command_port_unlocked "$@")
  load_installation
  host_unlock_installation
}

command_open() {
  if [ "$HOST_OS" = Darwin ] && command -v open >/dev/null 2>&1; then
    open "$PUBLIC_BASE_URL"
  else
    printf '%s\n' "$PUBLIC_BASE_URL"
  fi
}

command_credential() {
  require_confirmation=${1:-false}
  if [ "$require_confirmation" = true ]; then
    text confirm_credential
    IFS= read -r confirmation || confirmation=
    case "$confirmation" in y|Y|yes|YES|Yes|是) ;; *) say cancelled; return ;; esac
  fi
  manager_events=${LINKSENSE_MANAGER_EVENTS:-0}
  response=$(curl --noproxy '*' --connect-timeout 3 --max-time 5 -fsS "$(local_url "$HTTP_PORT")/api/v1/system/bootstrap" 2>/dev/null) ||
    die credential_unavailable
  # Require both flags in the successful bootstrap envelope. A missing or
  # ambiguous value must never be read as false, even on older releases.
  credential_status=$(printf '%s\n' "$response" | LC_ALL=C awk '
    { body = body $0 }
    END {
      gsub(/[[:space:]]*:[[:space:]]*/, ":", body)
      gsub(/[[:space:]]*,[[:space:]]*/, ",", body)
      gsub(/\{[[:space:]]*/, "{", body)
      gsub(/[[:space:]]*\}/, "}", body)
      if (!sub(/^\{"success":true,"data":\{/, "", body) || !sub(/\}(,"request_id":"[^"]+")?\}$/, "", body)) exit 1
      # Only direct members of data describe setup. Ignore quoted values
      # (including escaped quotes and braces) and nested settings.
      gsub(/\\./, "_", body)
      gsub(/:"[^"]*"/, ":null", body)
      while (gsub(/\{[^{}]*\}/, "null", body)) {}
      if (body ~ /[{}]/) exit 1
      body = "," body ","
      if (gsub(/"initialized":/, "&", body) != 1 || gsub(/"initialization_credential_required":/, "&", body) != 1) exit 1
      if (body !~ /,"initialized":(true|false),/ || body !~ /,"initialization_credential_required":(true|false),/) exit 1
      initialized = body ~ /"initialized":true/
      required = body ~ /"initialization_credential_required":true/
      if (initialized && required) exit 1
      print initialized ? "expired" : (required ? "pending" : "not_required")
    }
  ') || die credential_unavailable
  if [ "$credential_status" = expired ]; then
    if [ "$manager_events" = 1 ]; then
      printf '{"status":"expired"}\n'
    else
      say credential_expired
    fi
    return
  fi
  if [ "$credential_status" = not_required ]; then
    if [ "$manager_events" = 1 ]; then
      printf '{"status":"not_required"}\n'
    else
      say credential_not_required
    fi
    return
  fi
  [ "$credential_status" = pending ] || die credential_unavailable
  credential=$(read_key "$ENV_FILE" LINKSENSE_INITIALIZATION_TOKEN 2>/dev/null || true)
  [ -n "$credential" ] || die invalid_install "$ENV_FILE"
  if [ "$manager_events" = 1 ]; then
    case "$credential" in *[!0-9a-f]*) die invalid_install "$ENV_FILE" ;; esac
    [ "${#credential}" -eq 64 ] || die invalid_install "$ENV_FILE"
    printf '{"status":"pending","credential":"%s"}\n' "$credential"
    return
  fi
  say credential_warning
  printf '\n%s:\n%s\n' "$(text credential_label)" "$credential"
}

load_volume_ownership() {
  installed_at=$(read_key "$STATE_FILE" STATE_INSTALLED_AT) || die invalid_install "$STATE_FILE"
  [ -n "$installed_at" ] || die invalid_install "$STATE_FILE"
  user_data_volume=$(read_key "$ENV_FILE" LINKSENSE_USER_DATA_VOLUME) || die invalid_install "$ENV_FILE"
  backup_volume=$(read_key "$ENV_FILE" LINKSENSE_BACKUP_VOLUME) || die invalid_install "$ENV_FILE"
  [ "$user_data_volume" != "$backup_volume" ] || die invalid_install "$ENV_FILE"
  volumes=$(read_key "$STATE_FILE" STATE_DATA_VOLUMES) || die invalid_install "$STATE_FILE"
  telemetry_volume=false
  legacy_telemetry=false
  [ "$user_data_volume" != linksense-telemetry ] && [ "$backup_volume" != linksense-telemetry ] || die invalid_install "$ENV_FILE"
  telemetry_owner=$(read_key "$ENV_FILE" LINKSENSE_TELEMETRY_OWNER 2>/dev/null || true)
  if [ -n "$telemetry_owner" ] && [ "$telemetry_owner" != "legacy" ] &&
     [ "$telemetry_owner" != "$(host_installation_id "$installed_at")" ]; then
    die invalid_install "$ENV_FILE"
  fi
  # Uninstall purges leftover volumes recorded in state or still present in Docker.
  existing_volume_names=$(docker volume ls --format '{{.Name}}') || die volume_invalid linksense-telemetry
  if printf '%s\n' "$existing_volume_names" | grep -Fxq linksense-telemetry; then
    telemetry_volume=true
    case ",$volumes," in *,linksense-telemetry,*) ;; *) volumes="$volumes,linksense-telemetry" ;; esac
  fi
  # Older installations may record custom user and backup names. Never guess a
  # role from one source alone, or pass arbitrary paths or mount options.
  case "$volumes" in *[!A-Za-z0-9_.,-]*) die invalid_install "$STATE_FILE" ;; esac
  for volume in "$user_data_volume" "$backup_volume"; do
    case "$volume" in ''|*[!A-Za-z0-9_.-]*|[!A-Za-z0-9]*) die invalid_install "$ENV_FILE" ;; esac
    case ",$volumes," in *",$volume,"*) ;; *) die invalid_install "$STATE_FILE" ;; esac
  done
  legacy_common=true
  legacy_full=true
  for marker in STATE_COMMON_VOLUME_LABELS STATE_FULL_VOLUME_LABELS; do
    if grep -q "^$marker=" "$STATE_FILE"; then
      [ "$(read_key "$STATE_FILE" "$marker")" = 1 ] || die invalid_install "$STATE_FILE"
      case "$marker" in
        STATE_COMMON_VOLUME_LABELS) legacy_common=false ;;
        STATE_FULL_VOLUME_LABELS) legacy_full=false ;;
      esac
    elif [ "$?" != 1 ]; then
      die invalid_install "$STATE_FILE"
    fi
  done
}

check_volume_ownership() {
  case "$1" in
    linksense-telemetry) host_check_data_volume "$1" "$installed_at" "$legacy_telemetry" ;;
    "$user_data_volume") host_check_data_volume "$1" "$installed_at" "$legacy_common" user-data ;;
    "$backup_volume") host_check_data_volume "$1" "$installed_at" "$legacy_common" backups ;;
    linksense-elasticsearch|linksense-tokenizer) host_check_data_volume "$1" "$installed_at" "$legacy_full" ;;
    *) host_check_data_volume "$1" "$installed_at" "$legacy_common" ;;
  esac
}

# After a healthy start on a Compose file without telemetry-data, remove only an
# unused volume carrying this installation's LinkSense telemetry labels.
remove_obsolete_telemetry_volume() {
  [ "$telemetry_volume" = true ] || return 0
  grep -Fxq '  telemetry-data:' "$INSTALL_DIR/compose.common.yml" && return 0
  check_volume_ownership linksense-telemetry || return 0
  telemetry_users=$(docker ps -aq --filter volume=linksense-telemetry 2>/dev/null || echo busy)
  [ -z "$telemetry_users" ] || return 0
  if docker volume rm linksense-telemetry >/dev/null 2>&1; then
    volumes=$(printf '%s' "$volumes" | tr ',' '\n' | grep -v '^linksense-telemetry$' | paste -sd ',' -)
    telemetry_volume=false
    state_tmp=$STATE_FILE.tmp.$$
    if awk -F= '
      $1 == "STATE_DATA_VOLUMES" {
        count=split($2, items, ","); kept=""
        for (i=1; i<=count; i++) if (items[i] != "linksense-telemetry" && items[i] != "") kept = (kept ? kept "," : "") items[i]
        print "STATE_DATA_VOLUMES=" kept
        next
      }
      { print }
    ' "$STATE_FILE" > "$state_tmp" &&
      chmod 0600 "$state_tmp" && mv "$state_tmp" "$STATE_FILE"; then
      :
    else
      rm -f "$state_tmp"
    fi
  fi
}

command_backup() {
  restore_mode=--list
  if [ "${1:-}" = --verify ]; then restore_mode=--file=/dev/null; fi
  # Serialize the read-only mount against uninstall and backup publication.
  host_lock_installation
  load_installation
  ensure_docker
  pin_docker_endpoint || { host_text backup_list_failed >&2; exit 1; }
  backup_image=$(read_key "$ENV_FILE" POSTGRES_IMAGE 2>/dev/null || true)
  host_pinned_image "$backup_image" || die invalid_install "$ENV_FILE"
  load_volume_ownership
  check_volume_ownership "$backup_volume" || die volume_invalid "$backup_volume"
  # One read-only container. Read just each archive directory unless explicitly
  # asked to walk the entire dump. Neither mode connects to a database.
  backup_status=0
  backup_names=$(docker run --pull=never --rm --network none --read-only --cap-drop ALL \
    --mount "type=volume,src=$backup_volume,dst=/backups,readonly,volume-nocopy" \
    --entrypoint /bin/sh "$backup_image" -ec '
      cd /backups
      names=$(ls -1)
      printf "%s\n" "$names" | grep -qx postgres || { test "$?" = 1 && exit 0; exit 1; }
      test -d postgres && test ! -L postgres || exit 1
      cd postgres
      ls -1 >/dev/null
      status=0
      for file in linksense-preupgrade-*.dump *.partial .partial; do
        test -e "$file" || test -L "$file" || continue
        case "$file" in *[!a-zA-Z0-9.-]*) status=2; continue ;; esac
        if test -f "$file" && test ! -L "$file" &&
            printf "%s\n" "$file" | grep -Eq "^linksense-preupgrade-v[0-9]+\.[0-9]+\.[0-9]+-to-v[0-9]+\.[0-9]+\.[0-9]+-[0-9]{8}T[0-9]{6}Z\.dump$" &&
            pg_restore "$1" "$file" >/dev/null; then
          printf "%s\n" "$file"
        else
          status=2
        fi
      done
      exit "$status"
    ' sh "$restore_mode" 2>/dev/null) || backup_status=$?
  case "$backup_status" in
    0|2) ;;
    *) host_text backup_list_failed >&2; exit 1 ;;
  esac
  if [ -n "$backup_names" ]; then
    printf '%s\n' "$backup_names"
    [ "$restore_mode" != --list ] || host_text backup_quick >&2
  fi
  if [ "$backup_status" = 2 ]; then
    host_text backup_invalid >&2
    exit 1
  fi
  if [ -z "$backup_names" ]; then
    say backup_none
  fi
}

command_logs() {
  ensure_docker
  service=${1:-}
  if [ -n "$service" ]; then
    printf '%s' "$service" | grep -Eq '^[a-z0-9-]+$' || die service_invalid "$service"
    compose config --services | grep -Fx "$service" >/dev/null 2>&1 || die service_invalid "$service"
    compose logs --tail 200 "$service"
  else
    compose logs --tail 200
  fi
}

json_escape() {
  printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'
}

# Keep raw and partially filtered files outside the tree passed to tar.
diagnose_capture() {
  diagnose_file=$1
  shift
  diagnose_status=0
  ( "$@" ) > "$diagnose_work/raw" 2>&1 || diagnose_status=$?
  case "$diagnose_file" in
    doctor.txt|compose-ps.txt|logs.txt) printf 'exit_status=%s\n' "$diagnose_status" >> "$diagnose_work/raw" ;;
  esac
  if host_redact_diagnostics < "$diagnose_work/raw" > "$diagnose_work/redacted"; then
    mv "$diagnose_work/redacted" "$diagnose_files/$diagnose_file"
  else
    host_text diagnostics_omitted "$diagnose_file" >&2
  fi
}

diagnose_docker() {
  docker version 2>&1 || printf 'docker version failed\n'
  printf '\n'
  docker info 2>&1 || printf 'docker info failed\n'
}

command_diagnose() (
  diagnose_logs=false
  diagnose_json=false
  for diagnose_arg in "$@"; do
    case "$diagnose_arg" in
      --logs) diagnose_logs=true ;;
      --json) diagnose_json=true ;;
    esac
  done
  umask 077
  host_use_saved_tools
  diagnose_root=$INSTALL_DIR/diagnostics
  [ ! -L "$diagnose_root" ] || die invalid_install "$diagnose_root"
  install -d -m 0700 "$diagnose_root"
  diagnose_work=$(mktemp -d "${TMPDIR:-/tmp}/linksense-diagnostics.XXXXXX") || {
    host_text diagnose_failed >&2
    exit 1
  }
  trap 'rm -rf "$diagnose_work"' EXIT HUP INT TERM
  diagnose_files=$diagnose_work/files
  mkdir "$diagnose_files"
  diagnose_pending=false
  if operation_pending; then diagnose_pending=true; fi
  diagnose_release=$(host_public_release_origin "$(read_key "$STATE_FILE" STATE_RELEASE_BASE_URL 2>/dev/null || true)") || diagnose_release=
  diagnose_manifest=$(read_key "$STATE_FILE" STATE_MANIFEST_SHA256 2>/dev/null || true)
  printf '%s' "$diagnose_manifest" | grep -Eq '^[0-9a-f]{64}$' || diagnose_manifest=
  diagnose_installed=$(read_key "$STATE_FILE" STATE_INSTALLED_AT 2>/dev/null || true)
  printf '%s' "$diagnose_installed" | grep -Eq '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$' || diagnose_installed=
  diagnose_created_at=$(date -u '+%Y-%m-%dT%H:%M:%SZ')
  diagnose_archive=$diagnose_root/linksense-diagnostics-$(date -u '+%Y%m%dT%H%M%SZ')-$$.tar.gz

  {
    printf 'created_at=%s\n' "$diagnose_created_at"
    printf 'version=%s\n' "$VERSION"
    printf 'edition=%s\n' "$EDITION"
    printf 'platform=%s\n' "$PLATFORM"
    printf 'http_port=%s\n' "$HTTP_PORT"
    printf 'public_base_url=%s\n' "$PUBLIC_BASE_URL"
    printf 'install_dir=%s\n' "$INSTALL_DIR"
    printf 'manifest_sha256=%s\n' "$diagnose_manifest"
    printf 'release_base_url=%s\n' "$diagnose_release"
    printf 'installed_at=%s\n' "$diagnose_installed"
    printf 'pending=%s\n' "$diagnose_pending"
  } > "$diagnose_files/metadata.txt"

  if [ -n "$DOCKER_CLI" ]; then
    diagnose_capture docker-info.txt diagnose_docker
    diagnose_capture compose-version.txt host_compose version
  else
    printf 'Docker CLI unavailable\n' > "$diagnose_files/docker-info.txt"
    printf 'Docker CLI unavailable\n' > "$diagnose_files/compose-version.txt"
  fi

  # A fresh checkpoint can predate Compose assets and the installed launcher.
  if [ "$STATE_FILE" = "$INSTALL_DIR/install.pending" ]; then
    diagnose_ps_status=1
    pending_message > "$diagnose_files/compose-ps.txt"
    diagnose_logs=false
  else
    diagnose_capture compose-ps.txt compose ps --all
    diagnose_ps_status=$diagnose_status
  fi
  diagnose_capture doctor.txt command_doctor
  diagnose_doctor_status=$diagnose_status

  diagnose_timings_available=false
  if [ -f "$INSTALL_DIR/install-timings.env" ] && [ ! -L "$INSTALL_DIR/install-timings.env" ]; then
    diagnose_capture timings.txt cat "$INSTALL_DIR/install-timings.env"
    if [ "$diagnose_status" = 0 ] && [ -f "$diagnose_files/timings.txt" ]; then diagnose_timings_available=true; fi
  else
    printf 'install-timings.env is not available for this installation.\n' > "$diagnose_files/timings.txt"
  fi
  if [ "$diagnose_logs" = true ]; then
    diagnose_capture logs.txt compose logs --no-color --tail 500
    [ -f "$diagnose_files/logs.txt" ] || diagnose_logs=false
  fi

  {
    printf '{\n'
    printf '  "format": 1,\n'
    printf '  "created_at": "%s",\n' "$(json_escape "$diagnose_created_at")"
    printf '  "version": "%s",\n' "$(json_escape "$VERSION")"
    printf '  "edition": "%s",\n' "$(json_escape "$EDITION")"
    printf '  "platform": "%s",\n' "$(json_escape "$PLATFORM")"
    printf '  "http_port": %s,\n' "$HTTP_PORT"
    printf '  "public_base_url": "%s",\n' "$(json_escape "$PUBLIC_BASE_URL")"
    printf '  "install_dir": "%s",\n' "$(json_escape "$INSTALL_DIR")"
    printf '  "manifest_sha256": "%s",\n' "$diagnose_manifest"
    printf '  "release_base_url": "%s",\n' "$(json_escape "$diagnose_release")"
    printf '  "installed_at": "%s",\n' "$diagnose_installed"
    printf '  "pending": %s,\n' "$diagnose_pending"
    printf '  "compose_ps_exit_status": %s,\n' "$diagnose_ps_status"
    printf '  "doctor_exit_status": %s,\n' "$diagnose_doctor_status"
    printf '  "timings_available": %s,\n' "$([ "$diagnose_timings_available" = true ] && printf true || printf false)"
    printf '  "logs_included": %s\n' "$([ "$diagnose_logs" = true ] && printf true || printf false)"
    printf '}\n'
  } > "$diagnose_files/summary.json"

  if ! COPYFILE_DISABLE=1 tar -czf "$diagnose_archive" -C "$diagnose_files" .; then
    rm -f "$diagnose_archive"
    host_text diagnose_failed >&2
    exit 1
  fi
  chmod 0600 "$diagnose_archive"
  if [ "$diagnose_json" = true ]; then
    printf '{"archive":"%s","version":"%s","edition":"%s","pending":%s,"doctor_exit_status":%s,"compose_ps_exit_status":%s,"logs_included":%s}\n' \
      "$(json_escape "$diagnose_archive")" "$(json_escape "$VERSION")" "$(json_escape "$EDITION")" "$diagnose_pending" \
      "$diagnose_doctor_status" "$diagnose_ps_status" \
      "$([ "$diagnose_logs" = true ] && printf true || printf false)"
  else
    host_text diagnose_created "$diagnose_archive"
  fi
  if [ "$diagnose_logs" = true ]; then
    if [ "$diagnose_json" = true ]; then
      host_text diagnose_logs_warning >&2
    else
      host_text diagnose_logs_warning
    fi
  fi
)

command_doctor() {
  require_completed_operation
  if [ "${1:-}" = --network ]; then
    DOCTOR_CATEGORY=network
    host_use_saved_tools
    network_base=${LINKSENSE_RELEASE_BASE_URL:-$(read_key "$STATE_FILE" STATE_RELEASE_BASE_URL 2>/dev/null || true)}
    network_base=${network_base:-https://github.com/LingX-AI/linksense/releases/download/$VERSION}
    network_manifest=$INSTALL_DIR/release-manifest.env
    network_hash=$(read_key "$STATE_FILE" STATE_MANIFEST_SHA256 2>/dev/null || true)
    if [ -n "$network_hash" ] && [ -f "$network_manifest" ] && [ ! -L "$network_manifest" ] &&
      [ "$(host_sha256 "$network_manifest")" = "$network_hash" ]; then
      # Keep the canonical origin even when the active runtime uses a mirror.
      network_busybox=$(read_key "$network_manifest" IMAGE_BUSYBOX 2>/dev/null || true)
      network_api=$(read_key "$network_manifest" IMAGE_LINKSENSE_API 2>/dev/null || true)
    else
      network_busybox=$(read_key "$ENV_FILE" BUSYBOX_IMAGE 2>/dev/null || true)
      network_api=$(read_key "$ENV_FILE" LINKSENSE_API_IMAGE 2>/dev/null || true)
    fi
    if [ -n "$network_busybox" ] && [ -n "$network_api" ]; then
      host_network_diagnostics "$network_base" "$network_busybox" "$network_api"
    else
      host_network_diagnostics "$network_base"
    fi
    DOCTOR_CATEGORY=
    return
  fi
  DOCTOR_CATEGORY=host
  ensure_docker
  host_capabilities
  DOCTOR_CATEGORY=config
  runtime_matches_state || die invalid_install "$ENV_FILE"
  host_check_project_directory || die invalid_install "$INSTALL_DIR" project
  compose config --quiet || { host_event reason compose; host_event failure invalid_config; exit 1; }
  load_volume_ownership
  old_ifs=$IFS
  IFS=,
  for volume in $volumes; do
    [ -z "$volume" ] && continue
    [ "$volume" != linksense-telemetry ] || continue
    docker volume inspect "$volume" >/dev/null 2>&1 || die volume_missing "$volume"
    check_volume_ownership "$volume" || die volume_invalid "$volume"
  done
  IFS=$old_ifs
  DOCTOR_CATEGORY=services
  host_service_snapshot >/dev/null || die health_failed "$HTTP_PORT"
  ready "$HTTP_PORT" || die health_failed "$HTTP_PORT"
  compose ps --all || { host_event failure stability; exit 1; }
  say doctor_ok
  DOCTOR_CATEGORY=
}

command_repair() {
  require_completed_operation
  ensure_docker
  repair_script=$INSTALL_DIR/bin/repair-$EDITION.sh
  [ -x "$repair_script" ] || die repair_missing "$EDITION"
  release_base=${LINKSENSE_RELEASE_BASE_URL:-$(read_key "$STATE_FILE" STATE_RELEASE_BASE_URL 2>/dev/null || true)}
  if [ -n "$release_base" ]; then
    host_validate_release_base "$release_base"
    LINKSENSE_INSTALL_DIR=$INSTALL_DIR LINKSENSE_RELEASE_BASE_URL=$release_base "$repair_script"
  else
    LINKSENSE_INSTALL_DIR=$INSTALL_DIR "$repair_script"
  fi
}

# The manager pins this exact manifest if the user later approves the upgrade.
# Keep the advisory lookup independent of Docker and the installed upgrade script.
manager_upgrade_check() (
  require_completed_operation
  [ ! -e "$INSTALL_DIR/install.pending" ] && [ ! -L "$INSTALL_DIR/install.pending" ] || exit 1
  [ "$manager_legacy" = legacy ] || runtime_matches_state || exit 1
  # Match the identity fields required by upgrade_action before contacting a release server.
  case "$(read_key "$STATE_FILE" STATE_FORMAT)" in
    2) ;;
    1) [ "$manager_legacy" = legacy ] || exit 1 ;;
    *) exit 1 ;;
  esac
  [ -n "$(read_key "$STATE_FILE" STATE_INSTALLED_AT)" ] || exit 1
  installed_digest=$(read_key "$STATE_FILE" STATE_MANIFEST_SHA256)
  printf '%s' "$installed_digest" | grep -Eq '^[a-f0-9]{64}$' || exit 1
  manager_release_check "$1" "$VERSION" "$installed_digest"
)

manager_fetch_release() {
  target_base=$1
  target_file=$2
  target_url=$target_base/${target_file##*/}
  if [ "$target_base" = "$release_proxy" ]; then
    set -- --connect-timeout 3 --max-time 5 --max-redirs 0
    deadline=6
  else
    set -- --connect-timeout 8 --max-time 18
    deadline=19
  fi
  set -- curl -q --globoff --proto '=https' --proto-redir '=https' --tlsv1.2 \
    --max-filesize 131072 -fsSL "$@" -o "$target_file"
  if [ -n "$HOST_TRANSFER_ACTIVE_FILE" ]; then set -- host_bounded "$deadline" "$@"; fi
  "$@" "$target_url" && return 0
  case "$?" in
    5|6|7|16|18|28|35|52|55|56|92) [ "$target_base" != "$release_proxy" ] && "$@" --http1.1 "$target_url" ;;
    *) return 1 ;;
  esac
}

manager_release_tag_valid() {
  [ "${#1}" -le 64 ] && validate_version "$1" || return 1
  case "$1" in v0[0-9]*|*.0[0-9]*) return 1 ;; esac
}

# The welcome screen can verify the same release before an installation exists.
manager_release_check() (
  current=$2
  installed_digest=$3
  [ -z "$current" ] || manager_release_tag_valid "$current" || exit 1
  HOST_TRANSFER_ACTIVE_FILE=${LINKSENSE_MANAGER_LOOKUP_FILE:-}
  release_proxy=
  set -- "$1"
  if [ -z "${LINKSENSE_RELEASE_BASE_URL:-}" ]; then
    release_proxy=https://linksense.org/releases/latest/download
    set -- "$release_proxy" "$1"
  fi
  work=$(mktemp -d)
  trap 'rm -r "$work"' EXIT
  manifest=$work/release-manifest.env
  for source do
    host_transfer_cancelled && exit 130
    # Never combine a cached manifest with a checksum fetched from another source.
    rm -f "$manifest" "$manifest.sha256"
    manager_fetch_release "$source" "$manifest" || continue
    latest=$(read_key "$manifest" RELEASE_VERSION) || continue
    manager_release_tag_valid "$latest" || continue
    [ "$(read_key "$manifest" MANIFEST_FORMAT)" = 2 ] &&
      [ "$(read_key "$manifest" RELEASE_EDITION_SUPPORT)" = core-full ] &&
      [ "$(read_key "$manifest" RELEASE_PLATFORMS)" = linux-amd64,linux-arm64 ] || continue
    manager_fetch_release "$source" "$manifest.sha256" || continue
    digest=$(host_sha256 "$manifest") || continue
    checksum=$(cat "$manifest.sha256") || continue
    case "$checksum" in
      "$digest"|"$digest  release-manifest.env") ;;
      *) continue ;;
    esac
    if [ -n "$current" ] && host_version_ge "$current" "$latest"; then exit 0; fi
    [ "$digest" != "$installed_digest" ] || continue
    if [ -z "$current" ]; then
      printf 'release %s %s\n' "$latest" "$digest"
    else
      printf '{"edition":"%s","version":"%s","target":"%s","manifest_sha256":"%s"}\n' \
        "$EDITION" "$current" "$latest" "$digest"
    fi
    exit 0
  done
  exit 1
)

command_upgrade() {
  if [ "${1:-}" = --check ]; then
    upgrade_check_base=${LINKSENSE_RELEASE_BASE_URL:-https://github.com/LingX-AI/linksense/releases/latest/download}
    upgrade_check_base=${upgrade_check_base%/}
    if [ "${LINKSENSE_MANAGER_EVENTS:-}" = 1 ] && [ "$command" = upgrade ]; then
      [ "$#" -eq 1 ] || return 1
      manager_upgrade_check "$upgrade_check_base"
      return
    fi
    upgrade_check_manifest=$(curl --proto '=https' --proto-redir '=https' --tlsv1.2 \
      --retry 2 --connect-timeout 10 --max-time 30 -fsSL \
      "$upgrade_check_base/release-manifest.env" 2>/dev/null) || {
      say upgrade_check_failed >&2
      return 1
    }
    upgrade_latest=$(printf '%s\n' "$upgrade_check_manifest" | sed -n 's/^RELEASE_VERSION=//p' | head -n 1)
    validate_version "$upgrade_latest" || {
      say upgrade_check_failed >&2
      return 1
    }
    if [ "$upgrade_latest" = "$VERSION" ]; then
      say upgrade_current "$VERSION"
    elif host_version_ge "$upgrade_latest" "$VERSION"; then
      say upgrade_available "$VERSION" "$upgrade_latest"
    else
      say upgrade_ahead "$VERSION" "$upgrade_latest"
    fi
    return 0
  fi
  target=${1:-}
  ensure_docker
  upgrade_script=$INSTALL_DIR/bin/upgrade.sh
  [ -x "$upgrade_script" ] || die upgrade_missing
  if [ -n "$target" ]; then
    LINKSENSE_INSTALL_DIR=$INSTALL_DIR LINKSENSE_VERSION=$target "$upgrade_script"
  else
    LINKSENSE_INSTALL_DIR=$INSTALL_DIR "$upgrade_script"
  fi
  ensure_default_world_env
  if [ "${WORLD_ENV_CHANGED:-false}" = true ]; then
    compose config --quiet
    prepare_harness_world
    activate_release_services
    wait_until_ready "$HTTP_PORT" || die health_failed "$HTTP_PORT"
  fi
}

command_convert() {
  convert_target=$1
  convert_check=$2
  [ "$convert_target" != "$EDITION" ] || die convert_same "$EDITION"
  if [ "$convert_check" = false ]; then
    text convert_prompt "$EDITION" "$convert_target"
    IFS= read -r convert_confirmation || convert_confirmation=
    [ "$convert_confirmation" = convert ] || { say cancelled; return 0; }
  fi
  convert_base=${LINKSENSE_RELEASE_BASE_URL:-$(read_key "$STATE_FILE" STATE_RELEASE_BASE_URL 2>/dev/null || true)}
  convert_base=${convert_base:-https://github.com/LingX-AI/linksense/releases/download/$VERSION}
  host_validate_release_base "$convert_base"
  convert_manifest=$INSTALL_DIR/release-manifest.env
  convert_script=$INSTALL_DIR/bin/convert.sh
  convert_manifest_sha=$(read_key "$STATE_FILE" STATE_MANIFEST_SHA256 2>/dev/null || true)
  printf '%s' "$convert_manifest_sha" | grep -Eq '^[0-9a-f]{64}$' || die invalid_install "$STATE_FILE"
  [ -f "$convert_manifest" ] && [ ! -L "$convert_manifest" ] &&
    [ "$(file_owner_uid "$convert_manifest" 2>/dev/null || true)" = "$CURRENT_UID" ] &&
    [ "$(host_sha256 "$convert_manifest")" = "$convert_manifest_sha" ] ||
    die invalid_install "$convert_manifest"
  convert_script_sha=$(read_key "$convert_manifest" RESOURCE_CONVERT_SHA256 2>/dev/null || true)
  printf '%s' "$convert_script_sha" | grep -Eq '^[0-9a-f]{64}$' || die invalid_install "$convert_manifest"
  [ -f "$convert_script" ] && [ ! -L "$convert_script" ] &&
    [ "$(file_owner_uid "$convert_script" 2>/dev/null || true)" = "$CURRENT_UID" ] &&
    [ "$(host_sha256 "$convert_script")" = "$convert_script_sha" ] ||
    die invalid_install "$convert_script"
  LINKSENSE_INSTALL_DIR=$INSTALL_DIR \
    LINKSENSE_CONVERT_TO=$convert_target \
    LINKSENSE_CONVERT_CHECK=$convert_check \
    LINKSENSE_RELEASE_BASE_URL=$convert_base \
    sh "$convert_script"
  [ "$convert_check" = true ] || say convert_done "$convert_target"
}

purge_blocked() {
  [ "$mode" = --purge ] || die uninstall_failed "$1"
  host_text purge_blocked "$1" >&2
  exit 1
}

purge_binding() {
  [ "$(read_key "$ENV_FILE" "$1")" = "$2" ] || die invalid_install "$ENV_FILE"
  # Compose gives exported variables precedence over the verified env file.
  export "$1=$2"
}

prepare_uninstall() {
  [ "$(read_key "$STATE_FILE" STATE_FORMAT)" = 2 ] || die invalid_install "$STATE_FILE"
  [ "$(file_owner_uid "$INSTALL_DIR")" = "$CURRENT_UID" ] || die invalid_install "$INSTALL_DIR"
  case "$(file_mode "$INSTALL_DIR")" in 7[0145][0145]) ;; *) die invalid_install "$INSTALL_DIR" ;; esac
  pin_docker_endpoint || purge_blocked Docker
  purge_binding COMPOSE_PROJECT_NAME linksense
  purge_binding LINKSENSE_EDITION "$EDITION"
  purge_binding LINKSENSE_VERSION "$VERSION"
  purge_binding LINKSENSE_PLATFORM "$PLATFORM"
  purge_binding LINKSENSE_INTERNAL_NETWORK linksense-internal
  purge_binding LINKSENSE_WORKER_CONTROL_NETWORK linksense-worker-control
  purge_binding LINKSENSE_WORKER_EGRESS_NETWORK linksense-worker-egress
  purge_networks='linksense-internal linksense-worker-control linksense-worker-egress'
  if [ "$EDITION" = full ]; then
    purge_binding LINKSENSE_KNOWLEDGE_NETWORK linksense-knowledge-internal
    purge_networks="$purge_networks linksense-knowledge-internal"
  fi
  [ "$(read_key "$STATE_FILE" STATE_NETWORKS)" = "$(printf '%s' "$purge_networks" | tr ' ' ',')" ] || die invalid_install "$STATE_FILE"
  load_worker_instance || die invalid_install "$ENV_FILE"
  purge_volumes=
  [ "$mode" = --purge ] || return 0
  load_volume_ownership
  purge_binding LINKSENSE_POSTGRES_VOLUME linksense-postgres
  purge_binding LINKSENSE_REDIS_VOLUME linksense-redis
  purge_binding LINKSENSE_MINIO_VOLUME linksense-minio
  purge_binding LINKSENSE_USER_DATA_VOLUME linksense-user-data
  purge_binding LINKSENSE_BACKUP_VOLUME linksense-backups
  # A verified downgrade retains its Full volume inventory, but not its removed network.
  common=linksense-postgres,linksense-redis,linksense-minio,linksense-user-data,linksense-backups
  purge_volumes='linksense-postgres linksense-redis linksense-minio linksense-user-data'
  purge_inventory=$volumes
  if [ "$telemetry_volume" = true ]; then
    purge_inventory=$(printf '%s' "$volumes" | tr ',' '\n' | grep -v '^linksense-telemetry$' | paste -sd ',' -)
  fi
  case "$EDITION:$purge_inventory" in
    "core:$common") ;;
    *":$common,linksense-elasticsearch,linksense-tokenizer")
      purge_binding LINKSENSE_ELASTICSEARCH_VOLUME linksense-elasticsearch
      purge_binding LINKSENSE_TOKENIZER_VOLUME linksense-tokenizer
      purge_volumes="$purge_volumes linksense-elasticsearch linksense-tokenizer" ;;
    *) die invalid_install "$STATE_FILE" ;;
  esac
  if [ "$telemetry_volume" = true ]; then
    existing_volumes=$(docker volume ls --format '{{.Name}}') || die volume_invalid linksense-telemetry
    if printf '%s\n' "$existing_volumes" | grep -Fxq linksense-telemetry; then
      purge_volumes="$purge_volumes linksense-telemetry"
    fi
  fi
  purge_volumes="$purge_volumes linksense-backups"
}

check_purge_users() {
  purge_users=$(docker ps -aq --filter "$2=$3") || purge_blocked "$3"
  for purge_user in $purge_users; do
    [ "$1" != after ] || purge_blocked "$3"
    owner=$(docker inspect --format '{{or (index .Config.Labels "com.docker.compose.project") ""}}:{{or (index .Config.Labels "com.docker.compose.project.working_dir") ""}}:{{or (index .Config.Labels "com.linksense.runner.managed") ""}}:{{or (index .Config.Labels "com.linksense.runner.instance") ""}}' "$purge_user") || purge_blocked "$3"
    case "$owner" in "linksense:$install_root::"|"::true:$instance") ;; *) purge_blocked "$3" ;; esac
  done
}

check_purge_targets() {
  check_purge_users "$1" label com.docker.compose.project=linksense
  for volume in $purge_volumes; do
    check_volume_ownership "$volume" || purge_blocked "$volume"
    check_purge_users "$1" volume "$volume"
  done
  # Compose down may already have removed these networks. Only skip a positively
  # empty lookup; an inspect failure must never be treated as a missing network.
  purge_network_ids=
  for network in $purge_networks; do
    network_id=$(docker network ls --no-trunc --filter "name=^$network\$" --format '{{.ID}}') || purge_blocked "$network"
    [ -n "$network_id" ] || continue
    case "$network_id" in *[!0-9a-f]*) purge_blocked "$network" ;; esac
    [ "${#network_id}" = 64 ] || purge_blocked "$network"
    if [ "$1" != before ]; then
      case " $confirmed_networks " in *" $network_id "*) ;; *) purge_blocked "$network" ;; esac
    fi
    identity=$(docker network inspect --format '{{.Name}}:{{index .Labels "com.docker.compose.project"}}:{{index .Labels "com.docker.compose.network"}}' "$network_id") || purge_blocked "$network"
    role=${network#linksense-}
    [ "$role" != internal ] || role=default
    [ "$identity" = "$network:linksense:$role" ] || purge_blocked "$network"
    check_purge_users "$1" network "$network"
    purge_network_ids="$purge_network_ids $network_id"
  done
}

release_image_ref() (
  runtime=$(read_key "$ENV_FILE" "${1}_IMAGE") || return 1
  recorded=$(read_key "$STATE_FILE" "STATE_${1}_IMAGE") || return 1
  [ "$recorded" = "$runtime" ] && host_pinned_image "$runtime" || return 1
  origin=$(read_key "$2" "IMAGE_$1") || return 1
  digest=$(read_key "$2" "IMAGE_${1}_DIGEST") || return 1
  host_pinned_image "$origin" && [ "${origin#*@}" = "$digest" ] &&
    [ "${runtime#*@}" = "$digest" ] || return 1
  # A previous install may have used the built-in mirror even if disabled now.
  [ "$runtime" = "$origin" ] ||
    [ "$runtime" = "$(LINKSENSE_IMAGE_MIRROR=auto host_image_mirrors "$origin")" ] ||
    [ "$runtime" = "$(host_image_mirrors "$origin")" ] || return 1
  printf '%s\n' "$runtime"
)

release_image_present() {
  image_repo=${1%@*}
  image_familiar=$image_repo
  case "$image_repo" in
    docker.io/*|index.docker.io/*)
      image_familiar=${image_repo#*/}
      image_familiar=${image_familiar#library/} ;;
  esac
  # Only a successful lookup can establish absence. Docker shortens Hub names.
  image_listing=$(docker image ls --digests --no-trunc --format '{{.Repository}}@{{.Digest}}' "$image_repo" 2>/dev/null) ||
    die uninstall_failed "docker image ls"
  while IFS= read -r listed_image; do
    case "$listed_image" in "$1"|"$image_familiar@${1##*@}") return 0 ;; esac
  done <<EOF
$image_listing
EOF
  return 1
}

remove_release_images() {
  images_removed=0
  images_shared=0
  images_unverified=0
  images_absent=0
  set -- LINKSENSE_API LINKSENSE_WEB LINKSENSE_MIGRATE LINKSENSE_RUNNER LINKSENSE_WORKER \
    POSTGRES REDIS MINIO MINIO_CLIENT BUSYBOX GATEWAY
  [ "$EDITION" != full ] || set -- "$@" ELASTICSEARCH DOCLING
  image_manifest=$INSTALL_DIR/release-manifest.env
  [ -f "$image_manifest" ] && [ ! -L "$image_manifest" ] &&
    [ "$(file_owner_uid "$image_manifest" 2>/dev/null)" = "$CURRENT_UID" ] &&
    image_hash=$(read_key "$STATE_FILE" STATE_MANIFEST_SHA256) &&
    [ -n "$image_hash" ] && [ "$(host_sha256 "$image_manifest" 2>/dev/null)" = "$image_hash" ] &&
    [ "$(read_key "$image_manifest" MANIFEST_FORMAT)" = 2 ] &&
    [ "$(read_key "$image_manifest" RELEASE_VERSION)" = "$VERSION" ] || {
      images_unverified=$#
      return 0
    }
  image_seen=' '
  for image_key do
    if ! image_ref=$(release_image_ref "$image_key" "$image_manifest" 2>/dev/null); then
      images_unverified=$((images_unverified + 1))
      continue
    fi
    case "$image_seen" in *" $image_ref "*) continue ;; esac
    image_seen="$image_seen$image_ref "
    if ! release_image_present "$image_ref"; then
      images_absent=$((images_absent + 1))
      continue
    fi
    image_users=$(docker ps -aq --filter "ancestor=$image_ref" 2>/dev/null) ||
      die uninstall_failed "docker ps"
    if [ -n "$image_users" ]; then
      images_shared=$((images_shared + 1))
      continue
    fi
    docker image rm --no-prune "$image_ref" >/dev/null 2>&1 ||
      die uninstall_failed "docker image rm"
    if release_image_present "$image_ref"; then die uninstall_failed "docker image rm"; fi
    images_removed=$((images_removed + 1))
  done
}


purge_snapshot() {
  validate_install_dir
  validate_installation_file "$STATE_FILE"
  validate_installation_file "$ENV_FILE"
  require_completed_operation
  stat -c '%d:%i' "$INSTALL_DIR" 2>/dev/null || stat -f '%d:%i' "$INSTALL_DIR" || return 1
  for input in "$STATE_FILE" "$ENV_FILE" "$INSTALL_DIR/compose.common.yml" "$INSTALL_DIR/compose.$EDITION.yml"; do
    [ -f "$input" ] && [ ! -L "$input" ] || return 1
    host_sha256 "$input" || return 1
  done
}

check_confirmed_purge() {
  current=$(purge_snapshot) && [ "$current" = "$confirmed_install" ] || purge_blocked "$INSTALL_DIR"
  current=$(docker volume inspect --format '{{.Name}}:{{.CreatedAt}}' $purge_volumes) &&
    [ "$current" = "$confirmed_volumes" ] || purge_blocked "$purge_volumes"
  check_purge_targets "$1"
}

uninstall_locked() {
  prepare_uninstall
  check_purge_targets before
  confirmed_networks=$purge_network_ids
  if [ "$mode" = --purge ]; then
    confirmed_install=$(purge_snapshot) || purge_blocked "$INSTALL_DIR"
    confirmed_volumes=$(docker volume inspect --format '{{.Name}}:{{.CreatedAt}}' $purge_volumes) &&
      [ -n "$confirmed_volumes" ] || purge_blocked "$purge_volumes"
    if [ "${LINKSENSE_MANAGER_EVENTS:-}" = 1 ]; then
      # Bind both invocations to the same locked snapshots, including resource identities.
      scope_sha256=$(printf '%s\000' "$INSTALL_DIR" "$VERSION" "$EDITION" "$docker_endpoint" "$confirmed_install" \
        "$purge_volumes" "$confirmed_volumes" "$purge_networks" "$confirmed_networks" | host_sha256 -) ||
        host_fail invalid_config purge_scope
      if [ "${LINKSENSE_MANAGER_PURGE:-}" = preview ]; then
        printf '{"version":"%s","edition":"%s","install_dir":"%s","volumes":"%s","networks":"%s","scope_sha256":"%s"}\n' \
          "$VERSION" "$EDITION" "$INSTALL_DIR" "$purge_volumes" "$purge_networks" "$scope_sha256"
        return 0
      fi
      [ "${LINKSENSE_MANAGER_PURGE:-}" = "$scope_sha256" ] || host_fail invalid_config purge_scope
      # Compare the complete input. Shell read can silently discard embedded NULs.
      cmp -s - /dev/fd/4 4<<'EOF' || host_fail invalid_config purge_confirmation
purge
EOF
    else
      host_text purge_scope "$INSTALL_DIR" "$purge_volumes" "$purge_networks"
      text uninstall_prompt
      IFS= read -r confirmation || confirmation=
      [ "$confirmation" = purge ] || { say cancelled; return 0; }
    fi
    check_confirmed_purge confirmed
  fi
  compose stop -t 60 api runner >/dev/null 2>&1 || die uninstall_failed "compose stop"
  remove_task_workers "$instance"
  compose down --remove-orphans || die uninstall_failed "compose down"
  remaining=$(task_workers) && [ -z "$remaining" ] || die uninstall_failed workers
  if [ "$mode" = --purge ]; then
    check_confirmed_purge after
  else
    check_purge_targets after
  fi
  for network_id in $purge_network_ids; do
    docker network rm "$network_id" >/dev/null || die uninstall_failed "$network_id"
    remaining=$(docker network ls -q --filter "id=$network_id") && [ -z "$remaining" ] || die uninstall_failed "$network_id"
  done
  remove_release_images
  host_text uninstall_images "$images_removed" "$images_shared" "$images_unverified"
  if [ "$mode" = --keep-data ]; then
    say uninstall_kept
    host_event cleanup "$images_removed" "$images_shared" "$images_unverified"
    return 0
  fi
  # Image cleanup can take time. Revalidate ownership immediately before the
  # first destructive storage operation, with backups still last.
  check_confirmed_purge after
  for volume in $purge_volumes; do
    docker volume rm "$volume" >/dev/null || die uninstall_failed "$volume"
    remaining=$(docker volume ls -q --filter "name=^$volume\$") && [ -z "$remaining" ] || die uninstall_failed "$volume"
  done
  current=$(purge_snapshot) && [ "$current" = "$confirmed_install" ] || purge_blocked "$INSTALL_DIR"
  launcher=/usr/local/bin/linksense
  [ "$HOST_OS" = Darwin ] && launcher=$HOME/.local/bin/linksense
  if [ -f "$launcher" ] && [ ! -L "$launcher" ] && grep -Fq '# LinkSense managed launcher' "$launcher" &&
     grep -Fq "$INSTALL_DIR/bin/linksense-cli.sh" "$launcher"; then
    rm -f "$launcher"
  fi
  rm -rf "$INSTALL_DIR"
  [ ! -e "$INSTALL_DIR" ] && [ ! -L "$INSTALL_DIR" ] || die uninstall_failed "$INSTALL_DIR"
  say uninstall_purged
  host_event cleanup "$images_removed" "$images_shared" "$images_unverified"
}

command_uninstall() {
  mode=${1---keep-data}
  host_lock_installation
  load_installation
  require_completed_operation
  ensure_docker
  # Keep project and endpoint bindings local to this operation in the menu.
  (trap - EXIT; uninstall_locked)
  host_unlock_installation
}

show_menu() {
  while :; do
    printf '\n================ %s ================\n' "$(text menu_title)"
    printf '%s: %s  %s: %s  %s: %s\n' \
      "$(text label_version)" "$VERSION" \
      "$(text label_edition)" "$EDITION" \
      "$(text label_address)" "$PUBLIC_BASE_URL"
    printf '\n(1) %-24s (6) %s\n' "$(text menu_status)" "$(text menu_port)"
    printf '(2) %-24s (7) %s\n' "$(text menu_start)" "$(text menu_credential)"
    printf '(3) %-24s (8) %s\n' "$(text menu_stop)" "$(text menu_logs)"
    printf '(4) %-24s (9) %s\n' "$(text menu_restart)" "$(text menu_doctor)"
    printf '(5) %-24s (10) %s\n' "$(text menu_address)" "$(text menu_repair)"
    printf '(11) %s\n' "$(text menu_upgrade)"
    printf '(12) %s\n' "$(text menu_diagnose)"
    printf '(13) %s\n' "$(text menu_open)"
    printf '(14) %s\n' "$(text menu_upgrade_check)"
    printf '(15) %s\n' "$(text menu_uninstall)"
    printf '(16) %s\n' "$(text menu_convert)"
    printf '(0) %s\n\n' "$(text menu_exit)"
    text menu_prompt
    IFS= read -r selection || return 0
    case "$selection" in
      1) command_status ;;
      2) command_start ;;
      3) command_stop ;;
      4) command_restart ;;
      5) printf '%s\n' "$PUBLIC_BASE_URL" ;;
      6) text port_prompt; IFS= read -r requested_port || requested_port=; command_port "$requested_port" ;;
      7) command_credential true ;;
      8) command_logs ;;
      9) command_doctor ;;
      10) command_repair ;;
      11) command_upgrade ;;
      12) command_diagnose ;;
      13) command_open ;;
      14) command_upgrade --check ;;
      15) command_uninstall ;;
      16)
        text convert_target_prompt
        IFS= read -r convert_selection || convert_selection=
        cli_parse_convert --to "$convert_selection" || { cli_invalid_arguments convert; return; }
        command_convert "$cli_convert_target" "$cli_convert_check" ;;
      0) return 0 ;;
      *) say invalid_selection >&2 ;;
    esac
  done
}

if [ "$command" = status ] && [ "$#" = 2 ] && [ "${LINKSENSE_MANAGER_EVENTS:-}" = 1 ]; then
  case "$2" in
    --overview) manager_overview; exit 0 ;;
    --docker-ready)
      [ -n "$DOCKER_CLI" ] || exit 1
      HOST_TRANSFER_ACTIVE_FILE=${LINKSENSE_MANAGER_LOOKUP_FILE:-}
      host_pin_docker_endpoint || exit 1
      host_bounded 5 "$DOCKER_CLI" info >/dev/null
      exit 0 ;;
    --latest)
      latest_base=${LINKSENSE_RELEASE_BASE_URL:-https://github.com/LingX-AI/linksense/releases/latest/download}
      manager_release_check "${latest_base%/}" "" ""
      exit 0 ;;
  esac
fi

# The manager checks this host before asking for an edition. Never interpret
# unreadable, incomplete or linked state as an empty installation.
if [ "$command" = doctor ] && [ "$#" = 1 ] && [ "${LINKSENSE_MANAGER_EVENTS:-}" = 1 ]; then
  host_install_root "$INSTALL_DIR" || die invalid_install "$INSTALL_DIR"
  if [ -e "$install_root" ]; then
    load_installation
    require_completed_operation
    host_use_saved_tools
    [ -n "$DOCKER_CLI" ] || die docker_missing
    pin_docker_endpoint || { host_event failure docker_context; exit 1; }
    command_doctor
    host_event doctor installed
  else
    parent=$(dirname "$install_root")
    [ -d "$parent" ] && [ -x "$parent" ] || die invalid_install "$INSTALL_DIR"
    [ -n "$DOCKER_CLI" ] || die docker_missing
    host_pin_docker_endpoint || { host_event failure docker_context; exit 1; }
    ensure_docker
    [ ! -e "$install_root" ] && [ ! -L "$install_root" ] || die invalid_install "$INSTALL_DIR"
    host_event doctor host
  fi
  exit 0
fi

if [ "$command" = upgrade ] && [ "$#" = 2 ] && [ "$2" = --check ] && [ "${LINKSENSE_MANAGER_EVENTS:-}" = 1 ]; then
  load_installation manager
else
  load_installation
fi
trap host_unlock_installation EXIT
trap 'exit 130' HUP INT TERM

case "$command" in
  menu) show_menu ;;
  status) shift; command_status "${1:-}" ;;
  start) command_start ;;
  stop) command_stop ;;
  restart) command_restart ;;
  address) printf '%s\n' "$PUBLIC_BASE_URL" ;;
  open) command_open ;;
  port) shift; command_port "${1:-}" ;;
  credential) command_credential false ;;
  logs) shift; command_logs "${1:-}" ;;
  backup) command_backup "${3:-}" ;;
  doctor) command_doctor "${2:-}" ;;
  diagnose)
    shift
    command_diagnose "$@" ;;
  version) printf '%s (%s, %s)\n' "$VERSION" "$EDITION" "$PLATFORM" ;;
  repair) command_repair ;;
  upgrade) shift; command_upgrade "$@" ;;
  uninstall) shift; command_uninstall "$@" ;;
  convert) command_convert "$cli_convert_target" "$cli_convert_check" ;;
esac
