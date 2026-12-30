#!/bin/sh
set -eu
. "$(dirname "$0")/linksense-host.sh"
unset LINKSENSE_AI_HARNESS LINKSENSE_INSTALLED_AI_HARNESS

EDITION=${LINKSENSE_INSTALL_EDITION:-}
ACTION=${LINKSENSE_INSTALL_ACTION:-}
unset STATE_COMMON_VOLUME_LABELS STATE_FULL_VOLUME_LABELS STATE_DATA_VOLUMES
REQUESTED_HTTP_PORT=${LINKSENSE_HTTP_PORT:-}
REQUESTED_CPU_QUOTA_MODE=${LINKSENSE_CPU_QUOTA_MODE:-}
REQUESTED_TELEMETRY_DISABLED=${LINKSENSE_TELEMETRY_DISABLED-false}
unset LINKSENSE_TELEMETRY_HOST_OS LINKSENSE_TELEMETRY_OWNER STATE_TELEMETRY_DISABLED UPGRADE_TELEMETRY_DISABLED
HTTP_PORT=${REQUESTED_HTTP_PORT:-18081}
ELASTICSEARCH_ROOT_USERNAME=elastic
REQUIRED_DOCKER_API=1.45
REQUIRED_COMPOSE_VERSION=2.24.4
DEFAULT_RELEASE_ORIGIN=https://github.com/LingX-AI/linksense/releases
RELEASE_SELECTOR=${LINKSENSE_VERSION:-latest}
LAST_STAGE=bootstrap
# Stage timing starts at the first stage so preflight tool failures stay clean.
INSTALL_STARTED_EPOCH=
STAGE_TIMING_NAME=
STAGE_TIMING_EPOCH=
STAGE_TIMINGS=
IMAGE_TIMINGS=
DIAGNOSTICS_READY=false
UPGRADE_RUNTIME_STOPPED=false
UPGRADE_CONFIG_CHANGED=false
UPGRADE_MIGRATION_STARTED=false
UPGRADE_PENDING_EXISTED=false
UPGRADE_BACKUP_URI=
UPGRADE_BACKUP_VERIFIED=false
unset UPGRADE_BACKUP_SHA256 UPGRADE_WORLD_BACKUP_SHA256
UPGRADE_PREVIOUS_DIR=
UPGRADE_PREVIOUS_BIN_FILES=
UPGRADE_PREVIOUS_TOKENIZER_REVISION=
RELEASE_RESOURCE_BASE=

HOST_OS=$(uname -s)
HOST_ARCHITECTURE=$(uname -m)
INSTALL_OWNER_UID=$(id -u)
case "$HOST_OS:$HOST_ARCHITECTURE" in
  Linux:x86_64|Linux:amd64)
    LINKSENSE_PLATFORM=linux-amd64
    DEFAULT_INSTALL_DIR=/opt/linksense
    ;;
  Linux:aarch64|Linux:arm64)
    LINKSENSE_PLATFORM=linux-arm64
    DEFAULT_INSTALL_DIR=/opt/linksense
    ;;
  Darwin:x86_64|Darwin:amd64)
    LINKSENSE_PLATFORM=linux-amd64
    DEFAULT_INSTALL_DIR=${HOME:?HOME is required on macOS}/.linksense
    ;;
  Darwin:arm64|Darwin:aarch64)
    LINKSENSE_PLATFORM=linux-arm64
    DEFAULT_INSTALL_DIR=${HOME:?HOME is required on macOS}/.linksense
    ;;
  Linux:*)
    printf 'Unsupported Linux CPU architecture: %s. LinkSense supports x86_64 and ARM64.\n' "$HOST_ARCHITECTURE" >&2
    exit 64
    ;;
  Darwin:*)
    printf 'Unsupported macOS CPU architecture: %s. LinkSense supports Intel and Apple silicon.\n' "$HOST_ARCHITECTURE" >&2
    exit 64
    ;;
  *)
    printf 'Unsupported host operating system: %s. LinkSense supports Linux and macOS with Docker Desktop.\n' "$HOST_OS" >&2
    exit 64
    ;;
esac
INSTALL_DIR=${LINKSENSE_INSTALL_DIR:-$DEFAULT_INSTALL_DIR}

if [ "$ACTION" = upgrade ] && [ -z "$EDITION" ] && [ "${1:-}" != --check-network ]; then
  upgrade_identity_file=$INSTALL_DIR/install-state.env
  [ -f "$upgrade_identity_file" ] && [ ! -L "$upgrade_identity_file" ] || {
    host_report_missing_state
    printf 'No trusted LinkSense installation exists at %s.\n' "$upgrade_identity_file" >&2
    exit 1
  }
  EDITION=$(awk -F= '$1 == "STATE_EDITION" { print $2; exit }' "$upgrade_identity_file")
fi

case "$EDITION:$ACTION" in
  :resume|:repair) [ "${LINKSENSE_MANAGER_EVENTS:-}" = 1 ] || exit 64 ;;
  core:install|full:install|core:repair|full:repair|core:upgrade|full:upgrade|core:convert|full:convert) ;;
  :upgrade) [ "${1:-}" = --check-network ] || { printf '%s\n' "Invalid installer entry point." >&2; exit 64; } ;;
  *) printf '%s\n' "Invalid installer entry point." >&2; exit 64 ;;
esac
PROGRAM="LinkSense $EDITION $ACTION"

if [ "$HOST_OS" = Linux ] && [ "$INSTALL_OWNER_UID" -ne 0 ] && [ "${1:-}" != --check-network ]; then
  host_event failure permissions
  printf '%s\n' "Please run this script as root (for example: curl ... | sudo sh)." >&2
  exit 77
fi
if [ "$HOST_OS" = Darwin ] && [ "$INSTALL_OWNER_UID" -eq 0 ]; then
  host_event failure permissions
  printf '%s\n' "Run this script from your macOS account without sudo so Docker Desktop uses your active user context." >&2
  exit 77
fi

TMP_ROOT=""
HOST_PROBE_ID=
INSTALL_STAGING_DIR=
INSTALL_CHECKPOINT_READY=false
RELEASE_DOWNLOAD_JOBS=
FULL_PROBE_PID=
FAILURE_REASON_CODE=
cleanup() {
  if [ -n "${INSTALL_STAGING_DIR:-}" ] && [ -d "$INSTALL_STAGING_DIR" ]; then
    rm -f "$INSTALL_STAGING_DIR/.env" "$INSTALL_STAGING_DIR/.env.tmp.$$" "$INSTALL_STAGING_DIR/.env.tmp.$$.legacy" \
      "$INSTALL_STAGING_DIR/install.pending" "$INSTALL_STAGING_DIR/install.pending.tmp.$$"
    rmdir "$INSTALL_STAGING_DIR" 2>/dev/null || true
  fi
  host_unlock_installation
  if [ -n "${HOST_PROBE_ID:-}" ]; then docker rm -f -v "$HOST_PROBE_ID" >/dev/null 2>&1 || true; fi
  if [ -n "$TMP_ROOT" ] && [ -d "$TMP_ROOT" ]; then
    rm -r "$TMP_ROOT"
  fi
}

check_release_storage() {
  # Writable layers, volumes, tokenizer, extraction and control files.
  disk_required_mib=2048
  inode_reserve=10000
  disk_target_images=0
  disk_uncached_images=0
  for disk_key in $(release_image_keys); do
    disk_target_images=$((disk_target_images + 1))
    if reuse_installed_image "$disk_key"; then continue; fi
    disk_image=$(eval "printf '%s' \"\${$disk_key}\"")
    disk_mirrors=$(host_image_mirrors "$disk_image")
    if ! host_cached_image "$disk_image" $disk_mirrors; then
      disk_uncached_images=$((disk_uncached_images + 1))
      host_image_reserve "$disk_key"
      disk_required_mib=$((disk_required_mib + host_image_mib))
      inode_reserve=$((inode_reserve + host_image_inodes))
    fi
  done
  host_event images "$disk_uncached_images" "$disk_target_images"
  host_text storage_plan "$disk_uncached_images" "$disk_target_images" "$disk_required_mib" "$inode_reserve" >&2
  disk_required_kib=$((disk_required_mib * 1024))
  docker_root=$(docker info --format '{{.DockerRootDir}}') || host_fail storage DockerRootDir_unknown
  if [ "$HOST_OS" = Linux ] && [ -d "$docker_root" ]; then
    host_storage "$docker_root" "$disk_required_kib" "$inode_reserve"
    # The classic overlay2 image store keeps image layers under DockerRootDir.
    disk_driver=$(docker info --format '{{.Driver}}' 2>/dev/null) || disk_driver=
    if [ "$disk_driver" = overlay2 ]; then return 0; fi
    # Docker 29 can keep its images in a containerd root outside the default
    # directory. A configuration that cannot be read, or that failed on the way
    # out, falls back to that default rather than trusting a partial dump; a
    # missing directory is still not checked.
    containerd_root=
    containerd_config=$(containerd config dump 2>/dev/null) && \
      containerd_root=$(printf '%s\n' "$containerd_config" | sed -nE "s/^root = ['\"]([^'\"]+)['\"]\$/\\1/p" | head -n 1)
    containerd_root=${containerd_root:-/var/lib/containerd}
    if [ -d "$containerd_root" ]; then host_storage "$containerd_root" "$disk_required_kib" "$inode_reserve"; fi
  elif [ "${1:-}" = --plan ]; then
    # Reading the Docker Desktop VM filesystem requires running a container.
    host_event deferred storage
  else
    pull_image IMAGE_BUSYBOX probe
    disk_stats=$(docker run --pull=never --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges:true --memory 64m --pids-limit 16 "$HOST_PULLED_IMAGE" sh -ec 'df -Pk /; df -Pi /') || host_fail storage Docker_VM
    host_check_storage Docker_VM "$disk_required_kib" "$inode_reserve" "$disk_stats"
  fi
}

probe_postgres_runtime() {
  HOST_PROBE_ID=$(docker create --label com.linksense.host-probe=true \
    --network none --read-only --user postgres --cap-drop ALL \
    --security-opt no-new-privileges=true \
    --memory 256m --memory-swap 256m --pids-limit 64 \
    --tmpfs /tmp:rw,nosuid,nodev,noexec,size=256m \
    --entrypoint sh "$IMAGE_POSTGRES" -ec '
      initdb -D /tmp/linksense-pg-probe -U linksense_probe --auth=trust >/tmp/init.log 2>&1
      pg_ctl -D /tmp/linksense-pg-probe -o "-c listen_addresses= -k /tmp" -l /tmp/server.log -w start
      psql -h /tmp -U linksense_probe -d postgres -Atc "SELECT 1"
      pg_ctl -D /tmp/linksense-pg-probe -m fast -w stop
    ' 2>"$TMP_ROOT/postgres-probe.log") || host_fail postgres_runtime create
  if ! host_bounded 60 "$DOCKER_CLI" start --attach "$HOST_PROBE_ID" >"$TMP_ROOT/postgres-probe.out" 2>"$TMP_ROOT/postgres-probe.log"; then
    host_fail postgres_runtime runtime
  fi
  docker rm -v "$HOST_PROBE_ID" >/dev/null
  HOST_PROBE_ID=
}

probe_host_runtime() {
  host_capabilities
  probe_cpu=1
  [ "${LINKSENSE_CPU_QUOTA_MODE:-strict}" != compatible ] || probe_cpu=0
  HOST_PROBE_ID=$(docker create --label com.linksense.host-probe=true --network none \
    --read-only --cap-drop ALL --security-opt no-new-privileges:true \
    --memory 128m --memory-swap 128m --pids-limit 32 --cpus "$probe_cpu" \
    -e "PROBE_CPU=$probe_cpu" \
    --tmpfs /tmp:rw,nosuid,nodev,noexec,size=16m "$IMAGE_BUSYBOX" sh -ec '
      ! touch /linksense-readonly-probe 2>/dev/null
      echo test >/tmp/linksense-probe
      grep -Eq "^NoNewPrivs:[[:space:]]*1$" /proc/self/status
      for probe_cap in CapInh CapPrm CapEff CapBnd CapAmb; do grep -Eq "^$probe_cap:[[:space:]]*0+$" /proc/self/status; done
      test "$(ls /sys/class/net)" = lo
      if [ -f /sys/fs/cgroup/memory.max ]; then
        test "$(cat /sys/fs/cgroup/memory.max)" = 134217728
        test "$(cat /sys/fs/cgroup/pids.max)" = 32
        if [ -f /sys/fs/cgroup/memory.swap.max ]; then test "$(cat /sys/fs/cgroup/memory.swap.max)" = 0
        else test "$(wc -l </proc/swaps)" -le 1; fi
        if [ "$PROBE_CPU" = 1 ]; then test "$(cat /sys/fs/cgroup/cpu.max)" = "100000 100000"; fi
      else
        test "$(cat /sys/fs/cgroup/memory/memory.limit_in_bytes)" = 134217728
        test "$(cat /sys/fs/cgroup/pids/pids.max)" = 32
        if [ -f /sys/fs/cgroup/memory/memory.memsw.limit_in_bytes ]; then test "$(cat /sys/fs/cgroup/memory/memory.memsw.limit_in_bytes)" = 134217728
        else test "$(wc -l </proc/swaps)" -le 1; fi
        if [ "$PROBE_CPU" = 1 ]; then
          test "$(cat /sys/fs/cgroup/cpu/cpu.cfs_quota_us)" = 100000
          test "$(cat /sys/fs/cgroup/cpu/cpu.cfs_period_us)" = 100000
        fi
      fi
      cat /proc/sys/vm/max_map_count
    ' 2>"$TMP_ROOT/host-probe.log") || host_fail probe create
  if ! host_bounded 30 "$DOCKER_CLI" start --attach "$HOST_PROBE_ID" >"$TMP_ROOT/host-probe.out" 2>"$TMP_ROOT/host-probe.log"; then host_fail probe runtime; fi
  probe_map_count=$(cat "$TMP_ROOT/host-probe.out")
  docker rm "$HOST_PROBE_ID" >/dev/null
  HOST_PROBE_ID=
  probe_postgres_runtime
}

ensure_full_host_map_count() {
  [ "$EDITION" = full ] || return 0
  printf '%s' "$probe_map_count" | grep -Eq '^[0-9]+$' || host_fail sysctl unknown
  if [ "$probe_map_count" -lt 262144 ]; then
    if [ "$HOST_OS" != Linux ] || [ "$(id -u)" != 0 ]; then host_fail sysctl "current=$probe_map_count"; fi
    sysctl_file=/etc/sysctl.d/90-linksense.conf
    [ ! -L "$sysctl_file" ] || host_fail sysctl symlink
    if [ -f "$sysctl_file" ]; then grep -Fx '# LinkSense managed vm.max_map_count' "$sysctl_file" >/dev/null || host_fail sysctl existing_unmanaged_file; fi
    sysctl -w vm.max_map_count=262144 >/dev/null 2>&1 || host_fail sysctl "current=$probe_map_count"
    install -d -m 0755 /etc/sysctl.d
    printf '%s\n' '# LinkSense managed vm.max_map_count' 'vm.max_map_count=262144' > "$TMP_ROOT/linksense-sysctl.conf"
    install -m 0644 "$TMP_ROOT/linksense-sysctl.conf" "$sysctl_file"
  fi
}

compose_bounded() {
  compose_seconds=$1
  shift
  if [ -n "$COMPOSE_CLI" ]; then
    host_bounded "$compose_seconds" "$COMPOSE_CLI" --project-directory "$INSTALL_DIR" --env-file "$INSTALL_DIR/.env" -f "$INSTALL_DIR/compose.common.yml" -f "$INSTALL_DIR/compose.$EDITION.yml" "$@"
  else
    host_bounded "$compose_seconds" "$DOCKER_CLI" compose --project-directory "$INSTALL_DIR" --env-file "$INSTALL_DIR/.env" -f "$INSTALL_DIR/compose.common.yml" -f "$INSTALL_DIR/compose.$EDITION.yml" "$@"
  fi
}

service_snapshot() {
  host_service_snapshot
}

verify_service_stability() {
  service_snapshot > "$TMP_ROOT/services.before"
  if [ "${ACTION:-}:${EDITION:-}" = install:full ]; then
    log "$(host_text full_probe_start)"
    log "$(host_text full_probe_warmup)"
    HOST_TRANSFER_ACTIVE_FILE=$TMP_ROOT/active
    : > "$HOST_TRANSFER_ACTIVE_FILE"
    # Register the bounded probe before an interrupt can release the install lock.
    probe_interrupted=false
    trap 'probe_interrupted=true' HUP INT TERM
    (
      trap - EXIT
      trap '' HUP INT TERM
      run_full_release_probe
    ) &
    FULL_PROBE_PID=$!
    if [ "${LINKSENSE_MANAGER_EVENTS:-}" = 1 ]; then
      trap ':' HUP INT TERM
    else
      trap 'exit 130' HUP INT TERM
      [ "$probe_interrupted" = false ] || exit 130
    fi
  fi
  host_text observing_services 30 >&2
  stability_deadline=$(($(date +%s) + 30))
  while :; do
    stability_now=$(date +%s)
    if [ -n "${FULL_PROBE_PID:-}" ] && { [ "$stability_now" -ge "$stability_deadline" ] || ! kill -0 "$FULL_PROBE_PID" 2>/dev/null; }; then
      # The probe can outlast the window. Always sample again after it succeeds.
      # A caught signal also interrupts wait. Ignore it only for this builtin,
      # so commands launched afterwards still receive their normal signals.
      probe_status=0
      if [ "${LINKSENSE_MANAGER_EVENTS:-}" = 1 ]; then trap '' HUP INT TERM; fi
      wait "$FULL_PROBE_PID" || probe_status=$?
      if [ "${LINKSENSE_MANAGER_EVENTS:-}" = 1 ]; then trap ':' HUP INT TERM; fi
      [ "$probe_status" -eq 0 ] || exit "$probe_status"
      FULL_PROBE_PID=
      rm -f "$HOST_TRANSFER_ACTIVE_FILE"
      HOST_TRANSFER_ACTIVE_FILE=
    elif [ "$stability_now" -lt "$stability_deadline" ]; then
      sleep 5
    else
      break
    fi
    service_snapshot > "$TMP_ROOT/services.after"
    cmp -s "$TMP_ROOT/services.before" "$TMP_ROOT/services.after" || host_fail stability container_state_changed
  done
}

restore_pre_migration_upgrade() {
  case "$ACTION" in upgrade|convert) ;; *) return 0 ;; esac
  [ "$UPGRADE_RUNTIME_STOPPED" = true ] || return 0
  [ "$UPGRADE_MIGRATION_STARTED" = false ] || return 0
  [ "$UPGRADE_PENDING_EXISTED" = false ] || return 0
  previous_edition=${UPGRADE_PREVIOUS_EDITION:-${EDITION:-}}
  # Readiness failures can exit the shell. Preserve the original exit status.
  if (
    EDITION=$previous_edition
    if [ "$UPGRADE_CONFIG_CHANGED" = true ]; then
      [ -n "$UPGRADE_PREVIOUS_DIR" ] || exit 1
      if [ -n "${UPGRADE_PREVIOUS_BIN_FILES:-}" ]; then
        upgrade_management_paths_safe || exit 1
      fi
      for previous_file in .env LICENSE LICENSE-EXCEPTIONS.md ATTRIBUTION.md TRADEMARK.md NOTICE THIRD-PARTY-NOTICES.md compose.common.yml "compose.$EDITION.yml" gateway.conf.template release-manifest.env release-manifest.env.sha256 ${UPGRADE_PREVIOUS_BIN_FILES:-}; do
        if [ -f "$UPGRADE_PREVIOUS_DIR/$previous_file" ]; then
          cp -p "$UPGRADE_PREVIOUS_DIR/$previous_file" "$INSTALL_DIR/$previous_file" || exit 1
        else
          case "$previous_file" in
            bin/*|LICENSE-EXCEPTIONS.md|ATTRIBUTION.md|TRADEMARK.md|NOTICE|THIRD-PARTY-NOTICES.md)
              rm -f "$INSTALL_DIR/$previous_file" || exit 1
              ;;
          esac
        fi
      done
    fi
    # Compose prefers exported overrides even if the backup failed before
    # writing .env. Always reload the previous mode and limits on recovery.
    for previous_key in $(printf '%s' "${RUNTIME_ENV_KEYS:-}" | tr '|' ' '); do unset "$previous_key"; done
    unset LINKSENSE_CPU_QUOTA_MODE LINKSENSE_DOCLING_API_CPUS LINKSENSE_DOCLING_WORKER_CPUS
    load_strict_env "$INSTALL_DIR/.env" runtime || exit 1
    [ "$LINKSENSE_EDITION" = "$EDITION" ] || exit 1
    if [ "$UPGRADE_CONFIG_CHANGED:$ACTION:$EDITION" = true:upgrade:full ] && [ -n "$UPGRADE_PREVIOUS_TOKENIZER_REVISION" ]; then
      host_pinned_image "$BUSYBOX_IMAGE" && docker volume inspect linksense-tokenizer >/dev/null || exit 1
      docker run --rm --network none \
        -v linksense-tokenizer:/tokenizer \
        "$BUSYBOX_IMAGE" sh -ec '
          test -d "/tokenizer/releases/$1"
          ln -sfn "releases/$1" /tokenizer/.previous
          mv -Tf /tokenizer/.previous /tokenizer/current
        ' sh "$UPGRADE_PREVIOUS_TOKENIZER_REVISION" >/dev/null || exit 1
    fi
    activate_release_services >/dev/null || exit 1
    wait_for_health || exit 1
    if [ "$ACTION:$EDITION" = convert:core ]; then remove_empty_knowledge_network || exit 1; fi
    rm -f "$INSTALL_DIR/upgrade.pending"
  ); then
    EDITION=$previous_edition
    printf '%s\n' "The previous LinkSense configuration was restored because database migration had not started." >&2
  else
    host_text rollback_failed "$INSTALL_DIR/upgrade.pending" >&2
  fi
  if [ "${UPGRADE_BACKUP_VERIFIED:-false}" = true ]; then
    printf 'The validated database backup remains at %s\n' "$UPGRADE_BACKUP_URI" >&2
    if [ -n "${UPGRADE_WORLD_BACKUP_SHA256:-}" ]; then
      printf 'World backup: %s\n' "${UPGRADE_BACKUP_URI%.dump}-world.dump" >&2
    fi
  fi
}

on_exit() {
  status=$?
  trap - EXIT
  set +e
  if [ -n "${RELEASE_DOWNLOAD_JOBS:-}${FULL_PROBE_PID:-}" ]; then
    # Let each job stop and reap its own client before releasing the lock.
    trap '' HUP INT TERM
    rm -f "$HOST_TRANSFER_ACTIVE_FILE"
    for active_job in ${RELEASE_DOWNLOAD_JOBS:-} ${FULL_PROBE_PID:-}; do
      wait "$active_job" 2>/dev/null || true
    done
    HOST_TRANSFER_ACTIVE_FILE=
    # Catch repeat interrupts here so diagnostic watchdogs can receive SIGTERM.
    trap ':' HUP INT TERM
  fi
  if [ "$status" -ne 0 ]; then
    restore_pre_migration_upgrade
    printf 'FAILED: %s stopped during stage: %s\n' "$PROGRAM" "$LAST_STAGE" >&2
    case "${ACTION:-install}" in
      repair) host_text stage_hint_repair "$LAST_STAGE" >&2 ;;
      upgrade) host_text stage_hint_upgrade "$LAST_STAGE" >&2 ;;
      convert) host_text stage_hint_convert "$LAST_STAGE" >&2 ;;
      *) host_text stage_hint_install "$LAST_STAGE" >&2 ;;
    esac
    if [ -n "$INSTALL_STARTED_EPOCH" ]; then
      exit_epoch=$(date +%s 2>/dev/null || printf '%s' "$INSTALL_STARTED_EPOCH")
      host_text failure_elapsed "$(host_text duration_seconds "$((exit_epoch - INSTALL_STARTED_EPOCH))")" >&2
    fi
    # A checkpoint can be malformed or refer to a corrupted archive. Never
    # print or endorse its URI before the verification for this run succeeded.
    if [ "${UPGRADE_BACKUP_VERIFIED:-false}" = true ] && [ "$UPGRADE_MIGRATION_STARTED" = true ]; then
      if [ "${LINKSENSE_MANAGER_EVENTS:-}" = 1 ]; then host_event failure migration_pending; fi
      if [ "$ACTION" = convert ]; then
        printf '%s\n' \
          "Conversion stopped after database migration started, so LinkSense did not automatically roll back images or the database." \
          "The validated backup and pending state were preserved. Rerun the same conversion after reviewing diagnostics." >&2
      else
        printf '%s\n' \
          "Database migration may have started, so LinkSense did not automatically roll back images or the database." \
          "The validated backup and upgrade.pending state were preserved. Run upgrade.sh again after reviewing diagnostics." >&2
      fi
      printf 'Backup: %s\n' "$UPGRADE_BACKUP_URI" >&2
      if [ -n "${UPGRADE_WORLD_BACKUP_SHA256:-}" ]; then
        printf 'World backup: %s\n' "${UPGRADE_BACKUP_URI%.dump}-world.dump" >&2
      fi
    fi
    if [ "${INSTALL_CHECKPOINT_READY:-false}" = true ] && [ -f "$INSTALL_DIR/install.pending" ]; then
      # Keep a tiny, allowlisted summary, never raw Docker output or the environment.
      failure_stage=${LAST_STAGE#Stage }
      failure_stage=${failure_stage%%/*}
      failure_reason=
      if [ -n "${TMP_ROOT:-}" ] && [ -f "$TMP_ROOT/full-probe-failure.code" ]; then
        failure_reason=$(cat "$TMP_ROOT/full-probe-failure.code" 2>/dev/null || true)
      fi
      case "$failure_reason" in
        *[!A-Z0-9_]*|'') failure_reason= ;;
      esac
      [ "${#failure_reason}" -le 64 ] || failure_reason=
      if failure_tmp=$(mktemp "$INSTALL_DIR/.failure.XXXXXXXX"); then
        if [ -n "$failure_reason" ]; then
          printf 'FAILED_STAGE=%s\nELAPSED_SECONDS=%s\nEXIT_CODE=%s\nFAILED_REASON_CODE=%s\n' "$failure_stage" "$((exit_epoch - INSTALL_STARTED_EPOCH))" "$status" "$failure_reason" > "$failure_tmp" &&
            mv "$failure_tmp" "$INSTALL_DIR/install-failure.env" || rm -f "$failure_tmp"
        else
          printf 'FAILED_STAGE=%s\nELAPSED_SECONDS=%s\nEXIT_CODE=%s\n' "$failure_stage" "$((exit_epoch - INSTALL_STARTED_EPOCH))" "$status" > "$failure_tmp" &&
            mv "$failure_tmp" "$INSTALL_DIR/install-failure.env" || rm -f "$failure_tmp"
        fi
      fi
    fi
    if [ "$DIAGNOSTICS_READY" = true ] && [ -f "$INSTALL_DIR/compose.common.yml" ]; then
      compose ps >&2
      printf 'Diagnostics: cd %s && docker compose --env-file .env -f compose.common.yml -f compose.%s.yml ps\n' "$INSTALL_DIR" "$EDITION" >&2
    fi
  fi
  cleanup
  exit "$status"
}
trap on_exit EXIT
trap 'exit 130' HUP INT TERM

fail() {
  if [ "${LINKSENSE_MANAGER_EVENTS:-}" = 1 ]; then
    [ -z "${3:-}" ] || host_event reason "$3"
    host_event failure "${2:-invalid_config}"
  fi
  printf 'ERROR: %s\n' "$1" >&2
  exit 1
}

validate_install_dir() {
  host_install_root "$INSTALL_DIR" || host_fail invalid_config LINKSENSE_INSTALL_DIR
  INSTALL_DIR=$install_root
}

file_owner_uid() {
  stat -c '%u' "$1" 2>/dev/null || stat -f '%u' "$1" 2>/dev/null
}

file_mode() {
  stat -c '%a' "$1" 2>/dev/null || stat -f '%Lp' "$1" 2>/dev/null
}

verify_private_file() {
  file=$1
  label=$2
  [ -f "$file" ] && [ ! -L "$file" ] || fail "$label is missing or is not a regular file: $file" invalid_config private_file
  owner=$(file_owner_uid "$file" || true)
  mode=$(file_mode "$file" || true)
  [ "$owner" = "$INSTALL_OWNER_UID" ] || fail "$label must be owned by the LinkSense installation user: $file" invalid_config private_file
  [ "$mode" = 600 ] || fail "$label must have mode 0600: $file" invalid_config private_file
}

validate_http_port() {
  port=$1
  printf '%s' "$port" | grep -Eq '^[1-9][0-9]{0,4}$' || fail "LINKSENSE_HTTP_PORT must be an integer between 1 and 65535." invalid_config "${2:-http_port}"
  [ "$port" -le 65535 ] || fail "LINKSENSE_HTTP_PORT must be an integer between 1 and 65535." invalid_config "${2:-http_port}"
}

resolve_http_port() {
  installed_port=
  state_file=$INSTALL_DIR/install-state.env
  if [ -e "$state_file" ] || [ -L "$state_file" ]; then
    verify_private_file "$state_file" "The installation state"
    installed_port=$(awk -F= '$1 == "STATE_HTTP_PORT" { print $2; exit }' "$state_file")
  elif [ -f "$INSTALL_DIR/install.pending" ] && [ -e "$INSTALL_DIR/.env" ]; then
    verify_private_file "$INSTALL_DIR/install.pending" "The interrupted installation state"
    verify_private_file "$INSTALL_DIR/.env" "The protected environment file"
    installed_port=$(awk -F= '$1 == "LINKSENSE_HTTP_PORT" { print $2; exit }' "$INSTALL_DIR/.env")
  fi

  if [ -n "$installed_port" ]; then
    validate_http_port "$installed_port" saved_port
    if [ -n "$REQUESTED_HTTP_PORT" ] && [ "$REQUESTED_HTTP_PORT" != "$installed_port" ]; then
      fail "This installation already uses TCP $installed_port. Changing the port requires a dedicated port migration instead of an install, repair, or upgrade run." invalid_config port_change
    fi
    HTTP_PORT=$installed_port
  fi
  validate_http_port "$HTTP_PORT"
}

log() {
  printf '%s\n' "[$PROGRAM] $*"
}

format_duration() {
  format_seconds=$1
  if [ "$format_seconds" -ge 60 ]; then
    host_text duration_minutes "$((format_seconds / 60))" "$((format_seconds % 60))"
  else
    host_text duration_seconds "$format_seconds"
  fi
}

log_stage() {
  LAST_STAGE=$1
  if [ "${LINKSENSE_MANAGER_EVENTS:-}" = 1 ] && [ "$ACTION" != resume ]; then
    manager_step=${1#Stage }
    manager_step=${manager_step%%[/:]*}
    # A slow event reader may still send a cancellation for a previous stage.
    # Catch it at the source before starting protected work, without passing
    # ignored signals to child commands.
    case "$manager_step" in [5-9]) trap ':' HUP INT TERM ;; esac
    case "$ACTION" in upgrade|convert) manager_total=9 ;; *) manager_total=7 ;; esac
    host_event stage "$manager_step" "$manager_total"
  fi
  NOW_EPOCH=$(date +%s 2>/dev/null) || NOW_EPOCH=${STAGE_TIMING_EPOCH:-0}
  if [ -z "$INSTALL_STARTED_EPOCH" ]; then
    INSTALL_STARTED_EPOCH=$NOW_EPOCH
    bootstrap_epoch=${LINKSENSE_BOOTSTRAP_STARTED_EPOCH:-}
    if [ "${ACTION:-install}" = install ] && printf '%s' "$bootstrap_epoch" | grep -Eq '^[1-9][0-9]{9}$' &&
      [ "$bootstrap_epoch" -le "$NOW_EPOCH" ]; then
      INSTALL_STARTED_EPOCH=$bootstrap_epoch
    fi
  fi
  if [ -n "$STAGE_TIMING_NAME" ]; then
    STAGE_TIMINGS="${STAGE_TIMINGS}${STAGE_TIMING_NAME}|$((NOW_EPOCH - STAGE_TIMING_EPOCH))
"
  fi
  STAGE_TIMING_NAME=$1
  STAGE_TIMING_EPOCH=$NOW_EPOCH
  log "$(host_text stage_elapsed "$1" "$(format_duration "$((NOW_EPOCH - INSTALL_STARTED_EPOCH))")")"
}

print_stage_timings() {
  [ -n "$STAGE_TIMING_NAME" ] || return 0
  total_epoch=$(date +%s 2>/dev/null) || total_epoch=$STAGE_TIMING_EPOCH
  log "$(host_text stage_timings)"
  printf '%s%s|%s\n' "$STAGE_TIMINGS" "$STAGE_TIMING_NAME" "$((total_epoch - STAGE_TIMING_EPOCH))" |
    while IFS='|' read -r timing_stage timing_seconds; do
      host_text stage_duration "$timing_stage" "$(format_duration "$timing_seconds")"
    done
  log "$(host_text total_elapsed "$(format_duration "$((total_epoch - INSTALL_STARTED_EPOCH))")")"
}

write_stage_timings() {
  [ -n "$STAGE_TIMING_NAME" ] || return 0
  [ -n "${INSTALL_STARTED_EPOCH:-}" ] || INSTALL_STARTED_EPOCH=$STAGE_TIMING_EPOCH
  timings_total_epoch=$(date +%s 2>/dev/null) || timings_total_epoch=$STAGE_TIMING_EPOCH
  timings_file=$INSTALL_DIR/install-timings.env
  timings_tmp=$timings_file.tmp.$$
  timings_version=${RELEASE_VERSION:-${state_release:-}}
  if ! {
    printf 'TIMINGS_FORMAT=1\n'
    printf 'TIMINGS_ACTION=%s\n' "${ACTION:-install}"
    printf 'TIMINGS_EDITION=%s\n' "$EDITION"
    printf 'TIMINGS_RELEASE_VERSION=%s\n' "$timings_version"
    printf 'TIMINGS_STARTED_EPOCH=%s\n' "$INSTALL_STARTED_EPOCH"
    printf 'TIMINGS_RECORDED_AT=%s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
    printf 'TIMINGS_TOTAL_SECONDS=%s\n' "$((timings_total_epoch - INSTALL_STARTED_EPOCH))"
    timings_index=0
    while IFS='|' read -r timings_stage timings_seconds; do
      [ -n "$timings_stage" ] || continue
      timings_index=$((timings_index + 1))
      printf 'TIMINGS_STAGE_%s_NAME=%s\n' "$timings_index" "$timings_stage"
      printf 'TIMINGS_STAGE_%s_SECONDS=%s\n' "$timings_index" "$timings_seconds"
    done <<EOF
$(printf '%s%s|%s\n' "$STAGE_TIMINGS" "$STAGE_TIMING_NAME" "$((timings_total_epoch - STAGE_TIMING_EPOCH))")
EOF
    printf 'TIMINGS_STAGE_COUNT=%s\n' "$timings_index"
    printf '%s' "${IMAGE_TIMINGS:-}"
  } > "$timings_tmp"; then
    rm -f "$timings_tmp"
    return 0
  fi
  chmod 0600 "$timings_tmp" 2>/dev/null || {
    rm -f "$timings_tmp"
    return 0
  }
  mv "$timings_tmp" "$timings_file" 2>/dev/null || rm -f "$timings_tmp"
}

open_public_url() {
  [ "${HOST_OS:-$(uname -s)}" = Darwin ] || return 0
  [ -n "${LINKSENSE_PUBLIC_BASE_URL:-}" ] || return 0
  type open >/dev/null 2>&1 || return 0
  open "$LINKSENSE_PUBLIC_BASE_URL" >/dev/null 2>&1 || true
}

print_initialization_credential() {
  # Only this path completes a new installation, including install.pending
  # recovery. The interactive manager retrieves the credential privately.
  if [ "${LINKSENSE_MANAGER_EVENTS:-}" = 1 ]; then
    host_event installed
    return
  fi
  highlight=
  credential_highlight=
  reset=
  if [ -t 1 ] && [ "${TERM:-dumb}" != dumb ]; then
    highlight=$(printf '\033[1;33m')
    credential_highlight=$(printf '\033[1;36m')
    reset=$(printf '\033[0m')
  fi
  divider='========================================================================'
  printf '\n%s%s%s\n' "$highlight" "$divider" "$reset"
  printf '%s%s%s\n' "$highlight" '  ACTION REQUIRED: SAVE YOUR INITIALIZATION CREDENTIAL NOW' "$reset"
  printf '%s%s%s\n\n' "$highlight" "$divider" "$reset"
  printf 'LinkSense is ready at: %s\n\n' "$LINKSENSE_PUBLIC_BASE_URL"
  printf '%s\n' 'Copy and securely save the credential below before continuing:'
  printf '%s%s%s\n\n' "$credential_highlight" "$LINKSENSE_INITIALIZATION_TOKEN" "$reset"
  printf '%s\n' \
    'You need this credential to create the first administrator.' \
    'Do not share it. Future repair runs will not display it again.' \
    'It becomes unusable after the first administrator is initialized.'
  printf '%s%s%s\n' "$highlight" "$divider" "$reset"
}

version_ge() {
  current=${1#v}
  required=${2#v}
  awk -v current="$current" -v required="$required" 'BEGIN {
    current_parts = split(current, current_values, ".")
    required_parts = split(required, required_values, ".")
    parts = current_parts > required_parts ? current_parts : required_parts
    for (position = 1; position <= parts; position += 1) {
      current_value = (current_values[position] == "" ? 0 : current_values[position]) + 0
      required_value = (required_values[position] == "" ? 0 : required_values[position]) + 0
      if (current_value > required_value) exit 0
      if (current_value < required_value) exit 1
    }
    exit 0
  }'
}

check_docker_api() {
  api_version=$1
  [ -n "$api_version" ] || fail "Could not read the Docker Engine API version." invalid_config docker_api
  version_ge "$api_version" "$REQUIRED_DOCKER_API" || {
    docker_help >&2
    host_fail engine "$api_version" "$REQUIRED_DOCKER_API"
  }
}

docker_help() {
  if [ "$HOST_OS" = Darwin ]; then
    printf '%s\n' \
      "Install or update Docker Desktop for Mac: https://docs.docker.com/desktop/setup/install/mac-install/" \
      "Open Docker Desktop and wait until the Docker Engine is running."
    return
  fi
  os_id=${OS_ID:-linux}
  if [ "$os_id" = centos ]; then
    case "${OS_VERSION_ID:-}" in
      7|7.*|8|8.*)
        host_text legacy_docker_os "CentOS $OS_VERSION_ID" https://docs.docker.com/engine/install/centos/
        return
        ;;
    esac
  fi
  case "$os_id" in
    ubuntu|debian)
      printf '%s\n' \
        "Install Docker: curl -fsSL https://get.docker.com -o get-docker.sh && sudo sh get-docker.sh" \
        "Upgrade Docker: sudo apt-get update && sudo apt-get install --only-upgrade docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin"
      ;;
    fedora|rhel|rocky|almalinux|centos)
      printf '%s\n' \
        "Install Docker: curl -fsSL https://get.docker.com -o get-docker.sh && sudo sh get-docker.sh" \
        "Upgrade Docker: sudo dnf upgrade docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin"
      ;;
    *)
      printf '%s\n' "Use Docker's official installation guide: https://docs.docker.com/engine/install/"
      ;;
  esac
}

read_os_release() {
  OS_ID=linux
  OS_VERSION_ID=
  if [ -r /etc/os-release ]; then
    OS_ID=$(sed -n 's/^ID=//p' /etc/os-release | head -n 1 | tr -d '"')
    OS_VERSION_ID=$(sed -n 's/^VERSION_ID=//p' /etc/os-release | head -n 1 | tr -d '"')
  fi
}

resolve_cpu_mode() {
  CPU_MODE_CHANGED=false
  HOST_CPU_QUOTA_MODE=${REQUESTED_CPU_QUOTA_MODE:-strict}
  if [ -f "$INSTALL_DIR/install-state.env" ] || [ -f "$INSTALL_DIR/install.pending" ]; then
    verify_private_file "$INSTALL_DIR/.env" "The protected environment file"
    installed_cpu_mode=$(awk -F= '$1 == "LINKSENSE_CPU_QUOTA_MODE" {print $2}' "$INSTALL_DIR/.env")
    installed_cpu_mode=${installed_cpu_mode:-strict}
    if [ -n "$REQUESTED_CPU_QUOTA_MODE" ] && [ "$REQUESTED_CPU_QUOTA_MODE" != "$installed_cpu_mode" ]; then CPU_MODE_CHANGED=true; fi
    if [ -n "$REQUESTED_CPU_QUOTA_MODE" ] && [ "$REQUESTED_CPU_QUOTA_MODE" != "$installed_cpu_mode" ] && [ "$ACTION" != upgrade ]; then
      host_fail invalid_config CPU_mode_change_requires_upgrade
    fi
    HOST_CPU_QUOTA_MODE=${REQUESTED_CPU_QUOTA_MODE:-$installed_cpu_mode}
  fi
  LINKSENSE_CPU_QUOTA_MODE=$HOST_CPU_QUOTA_MODE
  host_cpu_mode
}

select_available_port() {
  if [ "$ACTION" = install ] && [ -z "$REQUESTED_HTTP_PORT" ] && [ -z "${LINKSENSE_PUBLIC_BASE_URL:-}" ] && [ ! -d "$INSTALL_DIR" ]; then
    original_port=$HTTP_PORT
    while ! (trap - EXIT HUP INT TERM; check_port) >/dev/null 2>&1 3>&-; do
      HTTP_PORT=$((HTTP_PORT + 1))
      [ "$HTTP_PORT" -lt "$((original_port + 20))" ] || { HTTP_PORT=$original_port; check_port; }
    done
    [ "$HTTP_PORT" = "$original_port" ] || host_text port "$HTTP_PORT"
  else
    check_port
  fi
}

check_port() {
  own_container=false
  occupied_container=$(docker ps --filter "publish=$HTTP_PORT" --format '{{.ID}} {{.Names}}' | head -n 1 || true)
  if [ -n "$occupied_container" ]; then
    container_id=$(printf '%s' "$occupied_container" | awk '{print $1}')
    project=$(docker inspect --format '{{ index .Config.Labels "com.docker.compose.project" }}' "$container_id" 2>/dev/null || true)
    if { [ "$ACTION" = repair ] || [ "$ACTION" = upgrade ] || [ -f "$INSTALL_DIR/install.pending" ] || [ -f "$INSTALL_DIR/install-state.env" ]; } && [ "$project" = linksense ]; then
      own_container=true
    else
      fail "TCP $HTTP_PORT is published by another container: $occupied_container. Stop or reconfigure it manually, then retry." port
    fi
  fi

  if command -v ss >/dev/null 2>&1; then
    listener=$(ss -ltnp 2>/dev/null | awk -v port=":$HTTP_PORT" '$4 ~ port "$" { print; exit }')
  elif command -v lsof >/dev/null 2>&1; then
    listener=$(lsof -nP -iTCP:"$HTTP_PORT" -sTCP:LISTEN 2>/dev/null | awk 'NR == 2 { print; exit }')
  elif command -v netstat >/dev/null 2>&1; then
    listener=$(netstat -ltnp 2>/dev/null | awk -v port=":$HTTP_PORT" '$4 ~ port "$" { print; exit }')
  else
    port_hex=$(printf '%04X' "$HTTP_PORT")
    listener=$(awk -v port=":$port_hex" '$2 ~ port "$" && $4 == "0A" { print; exit }' /proc/net/tcp /proc/net/tcp6 2>/dev/null || true)
  fi
  if [ -n "${listener:-}" ] && [ "$own_container" != true ]; then
    fail "TCP $HTTP_PORT is already in use: $listener" port
  fi
}

check_full_cpu() {
  [ "$EDITION:$LINKSENSE_PLATFORM" = full:linux-amd64 ] || return 0
  log "Checking x86-64-v2 CPU features inside Docker Engine."
  pull_image IMAGE_BUSYBOX probe
  # Docker Desktop may expose a different CPU feature set than the CLI host.
  missing_cpu_features=$(docker run --pull=never --rm --network none --read-only \
    --cap-drop ALL --security-opt no-new-privileges \
    --entrypoint awk "$HOST_PULLED_IMAGE" '
      BEGIN {
        count = split("cx16 lahf_lm popcnt ssse3 sse4_1 sse4_2 sse3", required)
      }
      /^flags[ \t]*:/ {
        cpu_count++
        features = $0
        sub(/^[^:]*:/, "", features)
        gsub(/[ \t]+/, " ", features)
        features = " " features " "
        if (index(features, " pni ")) features = features "sse3 "
        for (i = 1; i <= count; i++) {
          if (!index(features, " " required[i] " ")) missing[required[i]] = 1
        }
      }
      END {
        if (!cpu_count) exit 2
        for (i = 1; i <= count; i++) {
          if (missing[required[i]]) print required[i]
        }
      }
    ' /proc/cpuinfo) || fail "Could not check CPU features inside Docker Engine. Ensure Docker can run the release BusyBox image and expose readable /proc/cpuinfo, then retry. CPU compatibility has not been established." invalid_config full_cpu
  [ -z "$missing_cpu_features" ] || fail "Full on linux/amd64 requires x86-64-v2 CPU features inside Docker Engine.
Missing CPU features: $missing_cpu_features
Shut down the Docker Engine VM and select host/host-passthrough or a supported x86-64-v2-AES CPU model, then power it on and retry. The physical host must also support these features.
Adding vCPUs or memory cannot supply missing instructions." invalid_config full_cpu
}

preflight() {
  if [ "$HOST_OS" = Linux ]; then
    read_os_release
  else
    OS_ID=macos
  fi

  command -v curl >/dev/null 2>&1 || fail "curl is required. Install it with your operating system package manager." invalid_config curl
  command -v cmp >/dev/null 2>&1 || host_fail required_command cmp
  command -v script >/dev/null 2>&1 || host_fail required_command 'script (util-linux)'
  host_image_mirrors >/dev/null
  host_use_saved_tools
  if [ -n "$DOCKER_CLI" ]; then
    detected_api=$(docker version --format '{{.Server.APIVersion}}' 2>/dev/null || true)
    [ -z "$detected_api" ] || check_docker_api "$detected_api"
  fi
  host_prepare_tools
  host_check_docker_credentials

  if ! docker info >/dev/null 2>&1; then
    if [ "$HOST_OS" = Darwin ]; then
      docker_help >&2
      fail "Docker Desktop is stopped or the current macOS account cannot access its Docker context." docker_unreachable
    else
      printf '%s\n' \
        "Start Docker: sudo systemctl enable --now docker" \
        "If Docker is running but access is denied: sudo usermod -aG docker \"${SUDO_USER:-${USER:-root}}\"" \
        "Log out and back in after changing group membership." >&2
      fail "Docker daemon is stopped or the current identity cannot access it." docker_unreachable
    fi
  fi

  docker_os=$(docker info --format '{{.OSType}}' 2>/dev/null || true)
  [ "$docker_os" = linux ] || fail "The active Docker context must run Linux containers." invalid_config platform
  docker_architecture=$(docker info --format '{{.Architecture}}' 2>/dev/null || true)
  case "$docker_architecture" in
    x86_64|amd64) docker_platform=linux-amd64 ;;
    aarch64|arm64) docker_platform=linux-arm64 ;;
    *) fail "The active Docker Engine reports an unsupported CPU architecture: ${docker_architecture:-unknown}." invalid_config platform ;;
  esac
  [ "$docker_platform" = "$LINKSENSE_PLATFORM" ] || fail "The active Docker Engine platform is $docker_platform, but this host requires $LINKSENSE_PLATFORM." invalid_config platform

  api_version=$(docker version --format '{{.Server.APIVersion}}' 2>/dev/null || true)
  check_docker_api "$api_version"

  compose_version=$(host_compose version --short 2>/dev/null | sed 's/^v//' || true)
  [ -n "$compose_version" ] || {
    docker_help >&2
    fail "Docker Compose V2 is not installed." compose_missing
  }
  version_ge "$compose_version" "$REQUIRED_COMPOSE_VERSION" || {
    docker_help >&2
    fail "Docker Compose $compose_version is too old; $REQUIRED_COMPOSE_VERSION or newer is required." compose_old
  }

  host_pin_docker_endpoint || fail "The active Docker context must use a local Unix socket; remote Docker contexts are not supported by the one-line installer." docker_context
  docker_cli_socket=${docker_endpoint#unix://}
  host_check_project_directory || host_fail invalid_config com.docker.compose.project.working_dir
  [ -S "$docker_cli_socket" ] || fail "The active Docker socket is unavailable: $docker_cli_socket" invalid_config docker_unreachable
  if [ "$HOST_OS" = Darwin ]; then
    # Docker Desktop evaluates bind sources inside its Linux VM, where the
    # Engine socket remains /var/run/docker.sock even when the macOS CLI uses
    # the per-user ~/.docker/run/docker.sock endpoint.
    LINKSENSE_DOCKER_SOCKET_SOURCE=/var/run/docker.sock
  else
    LINKSENSE_DOCKER_SOCKET_SOURCE=$docker_cli_socket
  fi
  LINKSENSE_DOCKER_SOCKET_PATH=/var/run/docker.sock

  memory_bytes=$(host_engine_memory_bytes)
  memory_kb=$((memory_bytes / 1024))
  if [ "$EDITION" = full ]; then
    required_memory_kb=$((10 * 1024 * 1024))
  else
    required_memory_kb=$((8 * 1024 * 1024))
  fi
  host_event memory "$((memory_kb / 1024))" "$((required_memory_kb / 1024))"
  if [ "$memory_kb" -lt "$required_memory_kb" ]; then
    memory_gib=$(awk -v bytes="$memory_bytes" 'BEGIN { printf "%.2f", bytes / 1024 / 1024 / 1024 }')
    required_memory_gib=$((required_memory_kb / 1024 / 1024))
    if [ "$HOST_OS" = Darwin ]; then
      memory_help="Open Docker Desktop > Settings > Resources > Advanced > Memory limit, increase the VM allocation above ${required_memory_gib} GiB to allow for VM overhead, then apply the changes and restart Docker Desktop."
    else
      memory_help="Increase the memory available to the Docker Engine host or its virtual machine above ${required_memory_gib} GiB, then restart Docker if its allocation changed."
    fi
    fail "Insufficient Docker Engine memory: ${memory_gib} GiB (${memory_kb} KiB) available; $EDITION requires at least ${required_memory_gib} GiB (${required_memory_kb} KiB).
This checks memory available to Docker Engine, not the host's physical memory when Docker runs in a virtual machine.
$memory_help
Verify the new allocation with: docker info --format '{{.MemTotal}}' (bytes), then retry the installer." memory
  fi
  host_capabilities
  select_available_port
  host_event port "$HTTP_PORT"
}

sha256_file() {
  host_sha256 "$1"
}

download() {
  host_download "$@"
}

verify_file() {
  file=$1
  expected=$2
  actual=$(sha256_file "$file")
  [ "$actual" = "$expected" ] || fail "Checksum mismatch for $(basename "$file"): expected $expected, got $actual." invalid_config checksum
}

download_verified() {
  verified_url=$1
  verified_target=$2
  verified_sha=$3
  shift 3
  verified_source=
  verified_cache=$TMP_ROOT/cache
  if [ "$ACTION:${LINKSENSE_CONVERT_CHECK:-false}" = convert:true ]; then
    # Read only an existing, verified file. Preflight never writes to the installed cache.
    installed_entry=$INSTALL_DIR/cache/$verified_sha
    if [ ! -L "$INSTALL_DIR/cache" ] && [ ! -L "$installed_entry" ] && [ -f "$installed_entry" ] &&
      [ "$(sha256_file "$installed_entry")" = "$verified_sha" ]; then
      cp "$installed_entry" "$verified_target" || return "$?"
      verify_file "$verified_target" "$verified_sha"
      return 0
    fi
  fi
  if [ "$ACTION:${LINKSENSE_CONVERT_CHECK:-false}" != convert:true ] &&
    { [ -f "$INSTALL_DIR/install.pending" ] || [ -f "$INSTALL_DIR/install-state.env" ]; }; then
    verified_cache=$INSTALL_DIR/cache
  fi
  [ ! -L "$verified_cache" ] || host_fail invalid_config cache_symlink
  mkdir -p "$verified_cache" || return "$?"
  chmod 0700 "$verified_cache" || return "$?"
  verified_entry=$verified_cache/$verified_sha
  [ ! -L "$verified_entry" ] || host_fail invalid_config cache_entry_symlink
  [ ! -e "$verified_entry" ] || [ -f "$verified_entry" ] || host_fail invalid_config cache_entry
  if [ ! -f "$verified_entry" ] || [ "$(sha256_file "$verified_entry")" != "$verified_sha" ]; then
    # curl appends to .part and the shell truncates .error. Neither may alias a user file.
    for verified_work in "$verified_entry.part" "$verified_entry.error"; do
      [ ! -L "$verified_work" ] || host_fail invalid_config cache_entry_symlink
      [ -e "$verified_work" ] || continue
      [ -f "$verified_work" ] && [ "$(stat -c '%h' "$verified_work" 2>/dev/null || stat -f '%l' "$verified_work")" = 1 ] ||
        host_fail invalid_config cache_entry
    done
    if [ "$#" -eq 0 ]; then
      verified_limit=3
      verified_output=report-terminal
    else
      verified_limit=2
      verified_output=report
    fi
    for verified_source in "$verified_url" "$@"; do
      # curl may report success on HTTP 416 without adding bytes. A mirror
      # can also inherit a bad prefix. Only retry a resumed digest mismatch.
      for verified_attempts in "$verified_limit" 1; do
        verified_status=0
        verified_transfer=$(host_download "$verified_source" "$verified_entry" resume "$verified_attempts" "$verified_output") || verified_status=$?
        if [ "$verified_status" != 0 ]; then
          if [ "$#" -eq 0 ] || [ "$verified_status" = 130 ]; then return "$verified_status"; fi
          verified_failure=download
          break
        fi
        verified_actual=$(sha256_file "$verified_entry") || return "$?"
        if [ "$verified_actual" = "$verified_sha" ]; then
          verified_failure=
          break 2
        fi
        verified_failure=checksum
        # host_download moved .part to the entry, so the next request starts at zero.
        rm -f "$verified_entry" || return "$?"
        [ "$verified_transfer" = resumed ] || break
      done
    done
    case "$verified_failure" in
      checksum)
        fail "Checksum mismatch for $(basename "$verified_target"): expected $verified_sha, got $verified_actual." invalid_config checksum ;;
      download)
        host_text tokenizer_help >&2
        host_fail download "sources=$(( $# + 1 ))" ;;
    esac
  fi
  cp "$verified_entry" "$verified_target" || return "$?"
  # Install the bytes that were actually checked, even if a cache entry changed during the copy.
  verify_file "$verified_target" "$verified_sha"
}

load_strict_env() {
  file=$1
  scope=$2
  case "$scope" in
    manifest) config_reason=manifest ;;
    upgrade) config_reason=checkpoint ;;
    *) config_reason=saved_state ;;
  esac
  loaded_keys='|'
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in ''|'#'*) continue ;; esac
    key=${line%%=*}
    value=${line#*=}
    printf '%s' "$key" | grep -Eq '^[A-Z][A-Z0-9_]*$' || fail "Invalid key in $(basename "$file")." invalid_config "$config_reason"
    [ "$line" != "$key" ] || fail "Invalid line in $(basename "$file")." invalid_config "$config_reason"
    case "$key" in
      WORKFLOW_POSTGRES_ENCRYPTION_KEYS)
        printf '%s\n' "$value" | grep -Eq '^[][A-Za-z0-9_./:=+,"{} -]*$' || fail "Unsafe value for $key in $(basename "$file")." invalid_config "$config_reason"
        ;;
      WORKFLOW_POSTGRES_URL)
        printf '%s\n' "$value" | grep -Eq '^[A-Za-z0-9_./:@?&=+,%-]*$' || fail "Unsafe value for $key in $(basename "$file")." invalid_config "$config_reason"
        ;;
      *)
        printf '%s\n' "$value" | tr -d '[]' | grep -Eq '^[A-Za-z0-9_./:@?&=+,-]*$' || fail "Unsafe value for $key in $(basename "$file")." invalid_config "$config_reason"
        ;;
    esac
    case "$loaded_keys" in *"|$key|"*) fail "Duplicate key $key in $(basename "$file")." invalid_config "$config_reason" ;; esac
    case "$scope:$key" in
      manifest:MANIFEST_FORMAT|manifest:RESOURCE_HOST_ADAPTATION_FORMAT|manifest:RELEASE_VERSION|manifest:RELEASE_EDITION_SUPPORT|manifest:RELEASE_PLATFORMS|manifest:RELEASE_GIT_COMMIT|manifest:RELEASE_BUILD_TIME|manifest:RELEASE_WORKFLOW_ID|manifest:RELEASE_ASSET_BASE_URL|manifest:MIN_DOCKER_API|manifest:MIN_DOCKER_COMPOSE|manifest:CORE_MIN_MEMORY_GIB|manifest:CORE_MIN_DISK_GIB|manifest:CORE_MIN_FREE_INODES|manifest:FULL_MIN_MEMORY_GIB|manifest:FULL_MIN_DISK_GIB|manifest:FULL_MIN_FREE_INODES|manifest:IMAGE_*|manifest:RESOURCE_*|manifest:TOKENIZER_*) ;;
      runtime:LINKSENSE_ELASTICSEARCH_MEMORY_MB) ;;
      runtime:LINKSENSE_INSTALLED_AI_HARNESS)
        loaded_keys="$loaded_keys$key|"
        continue
        ;;
      runtime:LINKSENSE_TELEMETRY_HOST_OS)
        case "$value" in linux|macos|unknown) ;; *) fail "Invalid value for $key." invalid_config "$config_reason" ;; esac
        ;;
      runtime:LINKSENSE_TELEMETRY_OWNER)
        [ "$value" = legacy ] || printf '%s' "$value" | grep -Eq '^[a-f0-9]{64}$' || fail "Invalid value for $key." invalid_config "$config_reason"
        ;;
      state:STATE_TELEMETRY_DISABLED|upgrade:UPGRADE_TELEMETRY_DISABLED)
        [ "$value" = true ] || host_fail invalid_config "$key"
        ;;
      runtime:LINKSENSE_MANAGED_BROWSER_ENABLED|runtime:LINKSENSE_TELEMETRY_DISABLED)
        case "$value" in
          true|false) ;;
          *) fail "Invalid value for $key in $(basename "$file")." invalid_config "$config_reason" ;;
        esac
        ;;
      runtime:WORKFLOW_POSTGRES_MANAGED)
        case "$value" in
          true|false) ;;
          *) fail "Invalid value for $key in $(basename "$file")." invalid_config "$config_reason" ;;
        esac
        ;;
      runtime:LINKSENSE_CPU_QUOTA_MODE|runtime:LINKSENSE_API_MEMORY_MB|runtime:LINKSENSE_API_NODE_OPTIONS|runtime:LINKSENSE_RUNNER_MEMORY_MB|runtime:LINKSENSE_RUNNER_NODE_OPTIONS|runtime:LINKSENSE_POSTGRES_MEMORY_MB|runtime:LINKSENSE_REDIS_MEMORY_MB|runtime:LINKSENSE_MINIO_MEMORY_MB|runtime:LINKSENSE_KB_PARSING_CONCURRENCY|runtime:LINKSENSE_KB_CHUNKING_CONCURRENCY|runtime:LINKSENSE_KB_PARENTING_CONCURRENCY|runtime:LINKSENSE_KB_EMBEDDING_CONCURRENCY|runtime:LINKSENSE_KB_INDEXING_CONCURRENCY|runtime:LINKSENSE_KB_ACTIVATION_CONCURRENCY|runtime:LINKSENSE_DOCLING_API_CPUS|runtime:LINKSENSE_DOCLING_WORKER_CPUS) ;;
      state:STATE_RELEASE_VERSION) printf '%s' "$value" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$' || host_fail invalid_config "$key" ;;
      state:STATE_EDITION) case "$value" in core|full) ;; *) host_fail invalid_config "$key" ;; esac ;;
      state:STATE_PLATFORM) case "$value" in linux-amd64|linux-arm64) ;; *) host_fail invalid_config "$key" ;; esac ;;
      state:STATE_INSTALL_DIR)
        [ "$value" = "$INSTALL_DIR" ] || host_use_recorded_directory "$value" || host_fail invalid_config "$key" ;;
      state:STATE_COMMON_VOLUME_LABELS|state:STATE_FULL_VOLUME_LABELS) [ "$value" = 1 ] || host_fail invalid_config "$key" ;;
      state:STATE_*) ;;
      upgrade:UPGRADE_*)
        # Never let checkpoint data set transient controls such as
        # UPGRADE_PENDING_EXISTED or UPGRADE_PREVIOUS_DIR.
        case " $HOST_UPGRADE_CHECKPOINT_FIELDS " in
          *" ${key#UPGRADE_} "*) ;;
          *) host_fail invalid_config upgrade.pending ;;
        esac ;;
      runtime:COMPOSE_PROJECT_NAME|runtime:LINKSENSE_EDITION|runtime:LINKSENSE_VERSION|runtime:LINKSENSE_PLATFORM|runtime:LINKSENSE_DOCKER_SOCKET_SOURCE|runtime:LINKSENSE_DOCKER_SOCKET_PATH|runtime:LINKSENSE_PUBLIC_BASE_URL|runtime:LINKSENSE_PUBLIC_SCHEME|runtime:LINKSENSE_HTTP_PORT|runtime:POSTGRES_DB|runtime:POSTGRES_USER|runtime:POSTGRES_PASSWORD|runtime:DATABASE_URL|runtime:REDIS_PASSWORD|runtime:REDIS_URL|runtime:DOCLING_REDIS_URL|runtime:LINKSENSE_JWT_SECRET|runtime:LINKSENSE_INITIALIZATION_TOKEN|runtime:LINKSENSE_LOGIN_RATE_LIMIT_HMAC_SECRET|runtime:LINKSENSE_PASSWORD_RESET_RATE_LIMIT_HMAC_SECRET|runtime:LINKSENSE_CREDENTIAL_MASTER_KEY|runtime:LINKSENSE_CREDENTIAL_KEY_ID|runtime:LINKSENSE_RUNNER_SHARED_SECRET|runtime:MINIO_ROOT_USER|runtime:MINIO_ROOT_PASSWORD|runtime:MINIO_ACCESS_KEY|runtime:MINIO_SECRET_KEY|runtime:MINIO_BUCKET|runtime:MINIO_KNOWLEDGE_BUCKET|runtime:MINIO_ENDPOINT|runtime:MINIO_PORT|runtime:MINIO_USE_SSL|runtime:MINIO_PUBLIC_URL|runtime:MINIO_REGION|runtime:LINKSENSE_MAX_CONCURRENT_CONVERSATIONS|runtime:LINKSENSE_RUNNER_APP_SERVER_PROCESS_LIMIT|runtime:LINKSENSE_CODEX_APP_SERVER_IDLE_TTL_SECONDS|runtime:LINKSENSE_WORKER_IDLE_TTL_SECONDS|runtime:LINKSENSE_WORKER_READY_TIMEOUT_SECONDS|runtime:LINKSENSE_WORKER_MEMORY_MB|runtime:LINKSENSE_WORKER_CPUS|runtime:LINKSENSE_WORKER_PIDS_LIMIT|runtime:LINKSENSE_WORKER_TMPFS_MB|runtime:LINKSENSE_WORKER_SHM_MB|runtime:LINKSENSE_BROWSER_SESSION_LIMIT|runtime:LINKSENSE_API_IMAGE|runtime:LINKSENSE_WEB_IMAGE|runtime:LINKSENSE_MIGRATE_IMAGE|runtime:LINKSENSE_RUNNER_IMAGE|runtime:LINKSENSE_WORKER_IMAGE|runtime:LINKSENSE_WORKER_IMAGE_REVISION|runtime:POSTGRES_IMAGE|runtime:REDIS_IMAGE|runtime:MINIO_IMAGE|runtime:MINIO_CLIENT_IMAGE|runtime:BUSYBOX_IMAGE|runtime:GATEWAY_IMAGE|runtime:ELASTICSEARCH_IMAGE|runtime:DOCLING_IMAGE|runtime:LINKSENSE_POSTGRES_VOLUME|runtime:LINKSENSE_REDIS_VOLUME|runtime:LINKSENSE_MINIO_VOLUME|runtime:LINKSENSE_USER_DATA_VOLUME|runtime:LINKSENSE_BACKUP_VOLUME|runtime:LINKSENSE_ELASTICSEARCH_VOLUME|runtime:LINKSENSE_TOKENIZER_VOLUME|runtime:LINKSENSE_INTERNAL_NETWORK|runtime:LINKSENSE_WORKER_CONTROL_NETWORK|runtime:LINKSENSE_WORKER_EGRESS_NETWORK|runtime:LINKSENSE_KNOWLEDGE_NETWORK|runtime:ELASTICSEARCH_ROOT_PASSWORD|runtime:ELASTICSEARCH_USERNAME|runtime:ELASTICSEARCH_PASSWORD|runtime:DOCLING_SERVE_API_KEY|runtime:LINKSENSE_KB_HYBRID_TOKENIZER|runtime:LINKSENSE_TOKENIZER_MOUNT_PATH|runtime:WORKFLOW_POSTGRES_URL|runtime:WORKFLOW_POSTGRES_ENCRYPTION_KEYS|runtime:WORKFLOW_POSTGRES_MANAGED|runtime:WORKFLOW_POSTGRES_PASSWORD|runtime:LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID) ;;
      *) fail "Unexpected key $key in $(basename "$file")." invalid_config "$config_reason" ;;
    esac
    export "$key=$value"
    loaded_keys="$loaded_keys$key|"
  done < "$file"
  if [ "$scope" = runtime ]; then RUNTIME_ENV_KEYS=$loaded_keys; fi
}

require_loaded_keys() {
  for required_key in "$@"; do
    case "$loaded_keys" in
      *"|$required_key|"*) ;;
      *) fail "Required key $required_key is missing from the protected configuration." invalid_config "${config_reason:-saved_state}" ;;
    esac
  done
}

release_base() {
  if [ -n "${LINKSENSE_RELEASE_BASE_URL:-}" ]; then
    printf '%s' "${LINKSENSE_RELEASE_BASE_URL%/}"
  elif [ "$RELEASE_SELECTOR" = latest ]; then
    printf '%s/latest/download' "$DEFAULT_RELEASE_ORIGIN"
  else
    printf '%s/download/%s' "$DEFAULT_RELEASE_ORIGIN" "$RELEASE_SELECTOR"
  fi
}

fetch_manifest() {
  base=$1
  host_validate_release_base "$base"
  manifest=$TMP_ROOT/release-manifest.env
  checksum=$TMP_ROOT/release-manifest.env.sha256
  download "$base/release-manifest.env.sha256" "$checksum"
  expected=$(awk 'NF { print $1; exit }' "$checksum")
  printf '%s' "$expected" | grep -Eq '^[0-9a-f]{64}$' || fail "The release-manifest checksum file is invalid." invalid_config checksum
  download "$base/release-manifest.env" "$manifest"
  verify_file "$manifest" "$expected"
  if [ "${LINKSENSE_MANAGER_EVENTS:-}" = 1 ] && [ -n "${LINKSENSE_MANAGER_MANIFEST:-}" ]; then
    [ "$expected" = "$LINKSENSE_MANAGER_MANIFEST" ] || host_fail invalid_config LINKSENSE_MANAGER_MANIFEST
  fi
  MANIFEST_SHA256=$expected
  export MANIFEST_SHA256
  unset RESOURCE_HOST_ADAPTATION_FORMAT RESOURCE_FULL_FRESH_MIN_MEMORY_GIB
  load_strict_env "$manifest" manifest
  require_loaded_keys MANIFEST_FORMAT RELEASE_VERSION RELEASE_EDITION_SUPPORT RELEASE_PLATFORMS RELEASE_ASSET_BASE_URL
  host_validate_release_base "$RELEASE_ASSET_BASE_URL"
  require_loaded_keys MIN_DOCKER_API MIN_DOCKER_COMPOSE CORE_MIN_MEMORY_GIB FULL_MIN_MEMORY_GIB
  [ "${MANIFEST_FORMAT:-}" = 2 ] || fail "Unsupported release manifest format." invalid_config manifest
  case "${RESOURCE_HOST_ADAPTATION_FORMAT:-0}" in 0|1) ;; *) host_fail invalid_config RESOURCE_HOST_ADAPTATION_FORMAT ;; esac
  printf '%s' "${RELEASE_VERSION:-}" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$' || fail "The release manifest version is invalid." invalid_config manifest
  [ "${RELEASE_EDITION_SUPPORT:-}" = core-full ] || fail "This manifest does not support Core and Full." invalid_config manifest
  [ "${RELEASE_PLATFORMS:-}" = linux-amd64,linux-arm64 ] || fail "This manifest does not contain the required amd64 and ARM64 platforms." invalid_config manifest
  case ",${RELEASE_PLATFORMS:-}," in
    *",$LINKSENSE_PLATFORM,"*) ;;
    *) fail "This release does not support $LINKSENSE_PLATFORM." invalid_config manifest ;;
  esac
  [ "${MIN_DOCKER_API:-}" = "$REQUIRED_DOCKER_API" ] || fail "The release manifest has an inconsistent Docker API requirement." invalid_config manifest
  [ "${MIN_DOCKER_COMPOSE:-}" = "$REQUIRED_COMPOSE_VERSION" ] || fail "The release manifest has an inconsistent Docker Compose requirement." invalid_config manifest
  [ "${CORE_MIN_MEMORY_GIB:-}" = 8 ] || fail "The release manifest has inconsistent Core host requirements." invalid_config manifest
  printf '%s' "${FULL_MIN_MEMORY_GIB:-}" | grep -Eq '^[1-9][0-9]{0,3}$' && [ "$FULL_MIN_MEMORY_GIB" -ge 10 ] || fail "The release manifest has invalid Full host requirements." invalid_config manifest
  if [ -n "${RESOURCE_FULL_FRESH_MIN_MEMORY_GIB:-}" ]; then
    printf '%s' "$RESOURCE_FULL_FRESH_MIN_MEMORY_GIB" | grep -Eq '^[1-9][0-9]{0,3}$' && [ "$RESOURCE_FULL_FRESH_MIN_MEMORY_GIB" -ge 10 ] || host_fail invalid_config RESOURCE_FULL_FRESH_MIN_MEMORY_GIB
  fi
  if [ "${LINKSENSE_CPU_QUOTA_MODE:-strict}" = compatible ] && [ "${RESOURCE_HOST_ADAPTATION_FORMAT:-}" != 1 ]; then
    host_fail invalid_config release_has_no_CPU_compatibility_support
  fi
  if [ "$EDITION" = full ] && [ ! -f "$INSTALL_DIR/install-state.env" ]; then
    manifest_memory_bytes=$(host_engine_memory_bytes)
    manifest_fresh_memory_gib=${RESOURCE_FULL_FRESH_MIN_MEMORY_GIB:-$FULL_MIN_MEMORY_GIB}
    if [ "$manifest_fresh_memory_gib" -gt 10 ]; then
      host_event memory "$((manifest_memory_bytes / 1024 / 1024))" "$((manifest_fresh_memory_gib * 1024))"
    fi
    [ "$manifest_memory_bytes" -ge "$((manifest_fresh_memory_gib * 1024 * 1024 * 1024))" ] || fail "This release requires at least $manifest_fresh_memory_gib GiB of Docker Engine memory." memory
  fi
  for required_hash in RESOURCE_LICENSE_SHA256 RESOURCE_LICENSE_EXCEPTIONS_SHA256 RESOURCE_ATTRIBUTION_SHA256 RESOURCE_TRADEMARK_SHA256 RESOURCE_NOTICE_SHA256 RESOURCE_THIRD_PARTY_NOTICES_SHA256 RESOURCE_COMPOSE_COMMON_SHA256 RESOURCE_COMPOSE_CORE_SHA256 RESOURCE_COMPOSE_FULL_SHA256 RESOURCE_GATEWAY_SHA256 RESOURCE_CLI_SHA256 RESOURCE_INSTALLER_ENGINE_SHA256 RESOURCE_INSTALL_CORE_SHA256 RESOURCE_INSTALL_FULL_SHA256 RESOURCE_REPAIR_CORE_SHA256 RESOURCE_REPAIR_FULL_SHA256 RESOURCE_UPGRADE_SHA256 RESOURCE_CONVERT_SHA256; do
    require_loaded_keys "$required_hash"
    eval "hash_value=\${$required_hash:-}"
    printf '%s' "$hash_value" | grep -Eq '^[0-9a-f]{64}$' || fail "The release manifest is missing a valid $required_hash." invalid_config manifest
  done
  for required_image in IMAGE_LINKSENSE_API IMAGE_LINKSENSE_WEB IMAGE_LINKSENSE_MIGRATE IMAGE_LINKSENSE_RUNNER IMAGE_LINKSENSE_WORKER IMAGE_POSTGRES IMAGE_REDIS IMAGE_MINIO IMAGE_MINIO_CLIENT IMAGE_BUSYBOX IMAGE_GATEWAY IMAGE_ELASTICSEARCH IMAGE_DOCLING; do
    require_loaded_keys "$required_image" "${required_image}_DIGEST"
    eval "image_value=\${$required_image:-}"
    printf '%s' "$image_value" | grep -Eq '^[a-z0-9./-]+@sha256:[0-9a-f]{64}$' || fail "The release manifest is missing a valid $required_image." invalid_config manifest
    digest_key="${required_image}_DIGEST"
    eval "digest_value=\${$digest_key:-}"
    printf '%s' "$digest_value" | grep -Eq '^sha256:[0-9a-f]{64}$' || fail "The release manifest is missing a valid $digest_key." invalid_config manifest
    [ "$digest_value" = "${image_value#*@}" ] || fail "$digest_key does not match $required_image." invalid_config manifest
  done
  if [ "$RELEASE_SELECTOR" != latest ]; then
    [ "${RELEASE_VERSION:-}" = "$RELEASE_SELECTOR" ] || fail "Requested $RELEASE_SELECTOR but the manifest describes ${RELEASE_VERSION:-unknown}." invalid_config version
  fi
  if [ "$EDITION" = full ]; then
    require_loaded_keys TOKENIZER_FILE_COUNT TOKENIZER_REVISION TOKENIZER_TOTAL_BYTES
    printf '%s' "${TOKENIZER_FILE_COUNT:-}" | grep -Eq '^[1-9][0-9]*$' || fail "The tokenizer file count is invalid." invalid_config manifest
    printf '%s' "${TOKENIZER_REVISION:-}" | grep -Eq '^[0-9a-f]{40,64}$' || fail "The tokenizer revision is invalid." invalid_config manifest
    printf '%s' "${TOKENIZER_TOTAL_BYTES:-}" | grep -Eq '^[1-9][0-9]*$' || fail "The tokenizer total size is invalid." invalid_config manifest
    tokenizer_size_sum=0
    tokenizer_index=1
    while [ "$tokenizer_index" -le "$TOKENIZER_FILE_COUNT" ]; do
      require_loaded_keys "TOKENIZER_FILE_${tokenizer_index}_PATH" "TOKENIZER_FILE_${tokenizer_index}_URL" \
        "TOKENIZER_FILE_${tokenizer_index}_SHA256" "TOKENIZER_FILE_${tokenizer_index}_SIZE"
      tokenizer_path=$(tokenizer_value "$tokenizer_index" PATH)
      tokenizer_url=$(tokenizer_value "$tokenizer_index" URL)
      tokenizer_sha=$(tokenizer_value "$tokenizer_index" SHA256)
      tokenizer_size=$(tokenizer_value "$tokenizer_index" SIZE)
      printf '%s' "$tokenizer_path" | grep -Eq '^[A-Za-z0-9._-]+$' || fail "The tokenizer manifest contains an unsafe filename." invalid_config manifest
      host_public_release_origin "$tokenizer_url" >/dev/null || host_fail invalid_config "TOKENIZER_FILE_${tokenizer_index}_URL"
      printf '%s' "$tokenizer_sha" | grep -Eq '^[0-9a-f]{64}$' || fail "The tokenizer manifest contains an invalid SHA-256." invalid_config manifest
      printf '%s' "$tokenizer_size" | grep -Eq '^[1-9][0-9]*$' || fail "The tokenizer manifest contains an invalid file size." invalid_config manifest
      tokenizer_size_sum=$((tokenizer_size_sum + tokenizer_size))
      tokenizer_index=$((tokenizer_index + 1))
    done
    [ "$tokenizer_size_sum" = "$TOKENIZER_TOTAL_BYTES" ] || fail "The tokenizer manifest total size does not match its file entries." invalid_config manifest
  fi
  host_event release "$RELEASE_VERSION" "$MANIFEST_SHA256"
}

fetch_release_resources() {
  if [ -n "${LINKSENSE_RELEASE_BASE_URL:-}" ]; then
    base=${LINKSENSE_RELEASE_BASE_URL%/}
  else
    base=$RELEASE_ASSET_BASE_URL
  fi
  host_validate_release_base "$base"
  RELEASE_RESOURCE_BASE=$base
  stage=$TMP_ROOT/resources
  mkdir "$stage"
  set --
  for resource in LICENSE LICENSE-EXCEPTIONS.md ATTRIBUTION.md TRADEMARK.md NOTICE THIRD-PARTY-NOTICES.md compose.common.yml "compose.$EDITION.yml" gateway.conf.template linksense-cli.sh "repair-$EDITION.sh" upgrade.sh convert.sh; do
    case "$resource" in
      LICENSE) expected=$RESOURCE_LICENSE_SHA256 ;;
      LICENSE-EXCEPTIONS.md) expected=$RESOURCE_LICENSE_EXCEPTIONS_SHA256 ;;
      ATTRIBUTION.md) expected=$RESOURCE_ATTRIBUTION_SHA256 ;;
      TRADEMARK.md) expected=$RESOURCE_TRADEMARK_SHA256 ;;
      NOTICE) expected=$RESOURCE_NOTICE_SHA256 ;;
      THIRD-PARTY-NOTICES.md) expected=$RESOURCE_THIRD_PARTY_NOTICES_SHA256 ;;
      compose.common.yml) expected=$RESOURCE_COMPOSE_COMMON_SHA256 ;;
      compose.core.yml) expected=$RESOURCE_COMPOSE_CORE_SHA256 ;;
      compose.full.yml) expected=$RESOURCE_COMPOSE_FULL_SHA256 ;;
      gateway.conf.template) expected=$RESOURCE_GATEWAY_SHA256 ;;
      linksense-cli.sh) expected=$RESOURCE_CLI_SHA256 ;;
      repair-core.sh) expected=$RESOURCE_REPAIR_CORE_SHA256 ;;
      repair-full.sh) expected=$RESOURCE_REPAIR_FULL_SHA256 ;;
      upgrade.sh) expected=$RESOURCE_UPGRADE_SHA256 ;;
      convert.sh) expected=$RESOURCE_CONVERT_SHA256 ;;
    esac
    # Shared digests must not race on the same resumable .part file.
    case " $* " in
      *":$expected "*) printf '%s %s\n' "$resource" "$expected" >> "$TMP_ROOT/duplicate-resources" ;;
      *) set -- "$@" "$resource:$expected" ;;
    esac
  done
  host_text checking_assets >&2
  run_release_downloads 4 "$@"
  if [ -f "$TMP_ROOT/duplicate-resources" ]; then
    while read -r resource expected; do
      download_verified "$base/$resource" "$stage/$resource" "$expected"
    done < "$TMP_ROOT/duplicate-resources"
  fi
}

random_hex() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32
  else
    od -An -N32 -tx1 /dev/urandom | tr -d ' \n'
  fi
}

random_base64_32() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -base64 32 | tr -d '\n'
  else
    dd if=/dev/urandom bs=32 count=1 2>/dev/null | base64 | tr -d '\n'
  fi
}

ensure_harness_world_env() {
  # Fresh installs and upgrades enable durable harness World by default. An explicit
  # WORKFLOW_POSTGRES_MANAGED=false with no external URL opts out; an external URL
  # with MANAGED unset implies MANAGED=false.
  if [ -z "${WORKFLOW_POSTGRES_MANAGED:-}" ]; then
    if [ -n "${WORKFLOW_POSTGRES_URL:-}" ]; then
      WORKFLOW_POSTGRES_MANAGED=false
    else
      WORKFLOW_POSTGRES_MANAGED=true
    fi
  fi
  case "$WORKFLOW_POSTGRES_MANAGED" in
    true) ;;
    false)
      [ -n "${WORKFLOW_POSTGRES_URL:-}${WORKFLOW_POSTGRES_ENCRYPTION_KEYS:-}" ] || return 0
      ;;
    *) fail "WORKFLOW_POSTGRES_MANAGED must be true or false." invalid_config saved_state ;;
  esac
  if [ -z "${WORKFLOW_POSTGRES_URL:-}" ]; then
    [ "$WORKFLOW_POSTGRES_MANAGED" = true ] || fail "WORKFLOW_POSTGRES_URL is required when the durable harness World is externally managed." invalid_config saved_state
    [ -n "${WORKFLOW_POSTGRES_PASSWORD:-}" ] || WORKFLOW_POSTGRES_PASSWORD=$(random_hex)
    WORKFLOW_POSTGRES_URL="postgresql://linksense_world:${WORKFLOW_POSTGRES_PASSWORD}@postgres:5432/linksense_world"
    if [ -z "${WORKFLOW_POSTGRES_ENCRYPTION_KEYS:-}" ]; then
      world_key=$(random_base64_32)
      world_from=$(date -u '+%Y-%m-%dT%H:%M:%SZ')
      WORKFLOW_POSTGRES_ENCRYPTION_KEYS="[{\"id\":\"world-v1\",\"from\":\"$world_from\",\"key\":\"$world_key\"}]"
      unset world_key world_from
    fi
  elif [ "$WORKFLOW_POSTGRES_MANAGED" = true ] && [ -z "${WORKFLOW_POSTGRES_PASSWORD:-}" ]; then
    fail "WORKFLOW_POSTGRES_PASSWORD is required for the managed durable harness World." invalid_config saved_state
  fi
  [ -n "${WORKFLOW_POSTGRES_ENCRYPTION_KEYS:-}" ] ||
    fail "WORKFLOW_POSTGRES_ENCRYPTION_KEYS is required for an existing durable harness World." invalid_config saved_state
  if [ -z "${LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID:-}" ]; then
    LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID=linksense-harness-v1
  fi
  export WORKFLOW_POSTGRES_MANAGED WORKFLOW_POSTGRES_URL WORKFLOW_POSTGRES_ENCRYPTION_KEYS
  [ -z "${WORKFLOW_POSTGRES_PASSWORD:-}" ] || export WORKFLOW_POSTGRES_PASSWORD
  export LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID
}

validate_http_origin() {
  origin_value=$1
  case "$origin_value" in *[[:space:]]*) fail "The public URL must be a single HTTP(S) origin." invalid_config public_url ;; esac
  printf '%s' "$origin_value" | grep -Eq '^https?://(\[[0-9A-Fa-f:]+\]|[A-Za-z0-9.-]+)(:[0-9]{1,5})?$' || fail "The public URL must be an HTTP(S) origin without credentials, path, query, or fragment." invalid_config public_url
  origin_authority=${origin_value#*://}
  case "$origin_authority" in
    \[*\]:*) origin_port=${origin_authority##*:} ;;
    \[*\]) origin_port= ;;
    *:*) origin_port=${origin_authority##*:} ;;
    *) origin_port= ;;
  esac
  if [ -n "$origin_port" ]; then
    [ "$origin_port" -ge 1 ] && [ "$origin_port" -le 65535 ] || fail "The public URL port must be between 1 and 65535." invalid_config public_url
  fi
}

detect_public_url() {
  if [ -n "${LINKSENSE_PUBLIC_BASE_URL:-}" ]; then
    public_url=${LINKSENSE_PUBLIC_BASE_URL%/}
    validate_http_origin "$public_url"
    printf '%s' "$public_url"
    return
  fi
  if [ "$HOST_OS" = Darwin ]; then
    printf 'http://127.0.0.1:%s' "$HTTP_PORT"
    return
  fi
  if command -v ip >/dev/null 2>&1; then
    host_ip=$(ip route get 1.1.1.1 2>/dev/null | awk '{ for (i=1; i<=NF; i++) if ($i == "src") { print $(i+1); exit } }' || true)
  else
    host_ip=$(hostname -I 2>/dev/null | awk '{ print $1 }' || true)
  fi
  [ -n "$host_ip" ] || host_ip=127.0.0.1
  case "$host_ip" in
    *:*) printf 'http://[%s]:%s' "$host_ip" "$HTTP_PORT" ;;
    *) printf 'http://%s:%s' "$host_ip" "$HTTP_PORT" ;;
  esac
}

write_runtime_env() {
  env_tmp=$INSTALL_DIR/.env.tmp.$$
  umask 077
  {
    printf '%s\n' \
      "COMPOSE_PROJECT_NAME=linksense" \
      "LINKSENSE_EDITION=$EDITION" \
      "LINKSENSE_VERSION=$RELEASE_VERSION" \
      "LINKSENSE_PLATFORM=$LINKSENSE_PLATFORM" \
      "LINKSENSE_DOCKER_SOCKET_SOURCE=$LINKSENSE_DOCKER_SOCKET_SOURCE" \
      "LINKSENSE_DOCKER_SOCKET_PATH=$LINKSENSE_DOCKER_SOCKET_PATH" \
      "LINKSENSE_PUBLIC_BASE_URL=$LINKSENSE_PUBLIC_BASE_URL" \
      "LINKSENSE_PUBLIC_SCHEME=$LINKSENSE_PUBLIC_SCHEME" \
      "LINKSENSE_HTTP_PORT=$HTTP_PORT" \
      "LINKSENSE_CPU_QUOTA_MODE=${LINKSENSE_CPU_QUOTA_MODE:-strict}" \
      "LINKSENSE_API_MEMORY_MB=${LINKSENSE_API_MEMORY_MB:-0}" \
      "LINKSENSE_API_NODE_OPTIONS=${LINKSENSE_API_NODE_OPTIONS:-}" \
      "LINKSENSE_RUNNER_MEMORY_MB=${LINKSENSE_RUNNER_MEMORY_MB:-0}" \
      "LINKSENSE_RUNNER_NODE_OPTIONS=${LINKSENSE_RUNNER_NODE_OPTIONS:-}" \
      "LINKSENSE_POSTGRES_MEMORY_MB=${LINKSENSE_POSTGRES_MEMORY_MB:-0}" \
      "LINKSENSE_REDIS_MEMORY_MB=${LINKSENSE_REDIS_MEMORY_MB:-0}" \
      "LINKSENSE_MINIO_MEMORY_MB=${LINKSENSE_MINIO_MEMORY_MB:-0}" \
      "POSTGRES_DB=linksense" \
      "POSTGRES_USER=linksense" \
      "POSTGRES_PASSWORD=$POSTGRES_PASSWORD" \
      "DATABASE_URL=postgresql://linksense:$POSTGRES_PASSWORD@postgres:5432/linksense" \
      "REDIS_PASSWORD=$REDIS_PASSWORD" \
      "REDIS_URL=redis://:$REDIS_PASSWORD@redis:6379/0" \
      "LINKSENSE_JWT_SECRET=$LINKSENSE_JWT_SECRET" \
      "LINKSENSE_LOGIN_RATE_LIMIT_HMAC_SECRET=$LINKSENSE_LOGIN_RATE_LIMIT_HMAC_SECRET" \
      "LINKSENSE_PASSWORD_RESET_RATE_LIMIT_HMAC_SECRET=$LINKSENSE_PASSWORD_RESET_RATE_LIMIT_HMAC_SECRET" \
      "LINKSENSE_CREDENTIAL_MASTER_KEY=$LINKSENSE_CREDENTIAL_MASTER_KEY" \
      "LINKSENSE_CREDENTIAL_KEY_ID=v1" \
      "LINKSENSE_RUNNER_SHARED_SECRET=$LINKSENSE_RUNNER_SHARED_SECRET" \
      "LINKSENSE_INITIALIZATION_TOKEN=$LINKSENSE_INITIALIZATION_TOKEN" \
      "MINIO_ROOT_USER=linksense-root" \
      "MINIO_ROOT_PASSWORD=$MINIO_ROOT_PASSWORD" \
      "MINIO_ACCESS_KEY=linksense-app" \
      "MINIO_SECRET_KEY=$MINIO_SECRET_KEY" \
      "MINIO_BUCKET=linksense-files" \
      "MINIO_KNOWLEDGE_BUCKET=linksense-knowledge" \
      "MINIO_ENDPOINT=minio" \
      "MINIO_PORT=9000" \
      "MINIO_USE_SSL=false" \
      "MINIO_PUBLIC_URL=$LINKSENSE_PUBLIC_BASE_URL" \
      "MINIO_REGION=us-east-1" \
      "LINKSENSE_MAX_CONCURRENT_CONVERSATIONS=${LINKSENSE_MAX_CONCURRENT_CONVERSATIONS:-500}" \
      "LINKSENSE_RUNNER_APP_SERVER_PROCESS_LIMIT=${LINKSENSE_RUNNER_APP_SERVER_PROCESS_LIMIT:-20}" \
      "LINKSENSE_CODEX_APP_SERVER_IDLE_TTL_SECONDS=${LINKSENSE_CODEX_APP_SERVER_IDLE_TTL_SECONDS:-900}" \
      "LINKSENSE_WORKER_IDLE_TTL_SECONDS=${LINKSENSE_WORKER_IDLE_TTL_SECONDS:-900}" \
      "LINKSENSE_WORKER_READY_TIMEOUT_SECONDS=${LINKSENSE_WORKER_READY_TIMEOUT_SECONDS:-180}" \
      "LINKSENSE_WORKER_MEMORY_MB=${LINKSENSE_WORKER_MEMORY_MB:-4096}" \
      "LINKSENSE_WORKER_CPUS=${LINKSENSE_WORKER_CPUS:-2}" \
      "LINKSENSE_WORKER_PIDS_LIMIT=${LINKSENSE_WORKER_PIDS_LIMIT:-4096}" \
      "LINKSENSE_WORKER_TMPFS_MB=${LINKSENSE_WORKER_TMPFS_MB:-4096}" \
      "LINKSENSE_WORKER_SHM_MB=${LINKSENSE_WORKER_SHM_MB:-2048}" \
      "LINKSENSE_BROWSER_SESSION_LIMIT=${LINKSENSE_BROWSER_SESSION_LIMIT:-2}" \
      "LINKSENSE_API_IMAGE=$IMAGE_LINKSENSE_API" \
      "LINKSENSE_WEB_IMAGE=$IMAGE_LINKSENSE_WEB" \
      "LINKSENSE_MIGRATE_IMAGE=$IMAGE_LINKSENSE_MIGRATE" \
      "LINKSENSE_RUNNER_IMAGE=$IMAGE_LINKSENSE_RUNNER" \
      "LINKSENSE_WORKER_IMAGE=$IMAGE_LINKSENSE_WORKER" \
      "LINKSENSE_WORKER_IMAGE_REVISION=$IMAGE_LINKSENSE_WORKER_DIGEST" \
      "POSTGRES_IMAGE=$IMAGE_POSTGRES" \
      "REDIS_IMAGE=$IMAGE_REDIS" \
      "MINIO_IMAGE=$IMAGE_MINIO" \
      "MINIO_CLIENT_IMAGE=$IMAGE_MINIO_CLIENT" \
      "BUSYBOX_IMAGE=$IMAGE_BUSYBOX" \
      "GATEWAY_IMAGE=$IMAGE_GATEWAY" \
      "LINKSENSE_POSTGRES_VOLUME=linksense-postgres" \
      "LINKSENSE_REDIS_VOLUME=linksense-redis" \
      "LINKSENSE_MINIO_VOLUME=linksense-minio" \
      "LINKSENSE_USER_DATA_VOLUME=linksense-user-data" \
      "LINKSENSE_BACKUP_VOLUME=linksense-backups" \
      "LINKSENSE_INTERNAL_NETWORK=linksense-internal" \
      "LINKSENSE_WORKER_CONTROL_NETWORK=linksense-worker-control" \
      "LINKSENSE_WORKER_EGRESS_NETWORK=linksense-worker-egress"
    if [ "${TARGET_SUPPORTS_TELEMETRY:-false}" = true ]; then
      printf '%s\n' \
        "LINKSENSE_TELEMETRY_DISABLED=$telemetry_disabled" \
        "LINKSENSE_TELEMETRY_HOST_OS=$(host_telemetry_os)" \
        "LINKSENSE_TELEMETRY_OWNER=$telemetry_owner"
    fi
    if [ "${TARGET_SUPPORTS_WORLD:-false}" = true ]; then
      # Always persist the explicit mode so MANAGED=false (with empty URL and key
      # ring) survives later upgrades and repairs launched from a clean shell.
      printf '%s\n' "WORKFLOW_POSTGRES_MANAGED=${WORKFLOW_POSTGRES_MANAGED:-false}"
    fi
    if [ "${TARGET_SUPPORTS_WORLD:-false}" = true ] && [ -n "${WORKFLOW_POSTGRES_URL:-}" ]; then
      printf '%s\n' \
        "WORKFLOW_POSTGRES_PASSWORD=${WORKFLOW_POSTGRES_PASSWORD:-}" \
        "WORKFLOW_POSTGRES_URL=$WORKFLOW_POSTGRES_URL" \
        "WORKFLOW_POSTGRES_ENCRYPTION_KEYS=$WORKFLOW_POSTGRES_ENCRYPTION_KEYS" \
        "LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID=$LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID"
    fi
    if [ "$EDITION" = full ]; then
      if [ "${LINKSENSE_CPU_QUOTA_MODE:-strict}" = compatible ]; then
        LINKSENSE_DOCLING_API_CPUS=0
        LINKSENSE_DOCLING_WORKER_CPUS=0
      else
        [ "${LINKSENSE_DOCLING_API_CPUS:-1}" != 0 ] || LINKSENSE_DOCLING_API_CPUS=1
        [ "${LINKSENSE_DOCLING_WORKER_CPUS:-4}" != 0 ] || LINKSENSE_DOCLING_WORKER_CPUS=4
      fi
      printf '%s\n' \
        "LINKSENSE_ELASTICSEARCH_MEMORY_MB=${LINKSENSE_ELASTICSEARCH_MEMORY_MB:-0}" \
        "LINKSENSE_DOCLING_API_CPUS=${LINKSENSE_DOCLING_API_CPUS:-1}" \
        "LINKSENSE_DOCLING_WORKER_CPUS=${LINKSENSE_DOCLING_WORKER_CPUS:-4}" \
        "LINKSENSE_KB_PARSING_CONCURRENCY=${LINKSENSE_KB_PARSING_CONCURRENCY:-4}" \
        "LINKSENSE_KB_CHUNKING_CONCURRENCY=${LINKSENSE_KB_CHUNKING_CONCURRENCY:-8}" \
        "LINKSENSE_KB_PARENTING_CONCURRENCY=${LINKSENSE_KB_PARENTING_CONCURRENCY:-8}" \
        "LINKSENSE_KB_EMBEDDING_CONCURRENCY=${LINKSENSE_KB_EMBEDDING_CONCURRENCY:-8}" \
        "LINKSENSE_KB_INDEXING_CONCURRENCY=${LINKSENSE_KB_INDEXING_CONCURRENCY:-8}" \
        "LINKSENSE_KB_ACTIVATION_CONCURRENCY=${LINKSENSE_KB_ACTIVATION_CONCURRENCY:-16}" \
        "DOCLING_REDIS_URL=redis://:$REDIS_PASSWORD@redis:6379/2" \
        "ELASTICSEARCH_ROOT_PASSWORD=$ELASTICSEARCH_ROOT_PASSWORD" \
        "ELASTICSEARCH_USERNAME=linksense" \
        "ELASTICSEARCH_PASSWORD=$ELASTICSEARCH_PASSWORD" \
        "DOCLING_SERVE_API_KEY=$DOCLING_SERVE_API_KEY" \
        "LINKSENSE_KB_HYBRID_TOKENIZER=/models/tokenizers/Qwen3-Embedding-4B/current" \
        "LINKSENSE_TOKENIZER_MOUNT_PATH=/models/tokenizers/Qwen3-Embedding-4B" \
        "ELASTICSEARCH_IMAGE=$IMAGE_ELASTICSEARCH" \
        "DOCLING_IMAGE=$IMAGE_DOCLING" \
        "LINKSENSE_ELASTICSEARCH_VOLUME=linksense-elasticsearch" \
        "LINKSENSE_TOKENIZER_VOLUME=linksense-tokenizer" \
        "LINKSENSE_KNOWLEDGE_NETWORK=linksense-knowledge-internal"
    fi
  } > "$env_tmp"
  if [ -f "$INSTALL_DIR/.env" ]; then
    # Preserve validated settings while removing obsolete install-time Agent selectors.
    awk -F= '
      $1 ~ /^LINKSENSE_(INSTALLED_)?AI_HARNESS$/ { next }
      NR == FNR && $1 ~ /^LINKSENSE_TELEMETRY_/ { next }
      NR == FNR { if ($0 !~ /^#/ && index($0, "=")) old[$1]=substr($0,index($0,"=")+1); next }
      {
        key=$1; seen[key]=1
        if (key in old && key !~ /_IMAGE$/ && key != "LINKSENSE_WORKER_IMAGE_REVISION" && key !~ /^LINKSENSE_(VERSION|EDITION|PLATFORM|DOCKER_SOCKET_SOURCE|DOCKER_SOCKET_PATH|CPU_QUOTA_MODE|DOCLING_API_CPUS|DOCLING_WORKER_CPUS)$/ && !(old[key] == "" && key ~ /^(WORKFLOW_POSTGRES_|LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID$)/)) print key "=" old[key]
        else print
      }
      END {for (key in old) if (!(key in seen) && key !~ /^LINKSENSE_(INSTALLED_)?AI_HARNESS$/) print key "=" old[key]}
    ' "$INSTALL_DIR/.env" "$env_tmp" > "$env_tmp.merged"
    mv "$env_tmp.merged" "$env_tmp"
  fi
  if [ "${RESOURCE_HOST_ADAPTATION_FORMAT:-0}" != 1 ] || [ "${TARGET_SUPPORTS_WORLD:-false}" != true ]; then
    # Repair reinstalls immutable legacy tools whose runtime parser rejects these keys.
    awk -v host_adaptation="${RESOURCE_HOST_ADAPTATION_FORMAT:-0}" -v world="${TARGET_SUPPORTS_WORLD:-false}" '
      host_adaptation != 1 && /^LINKSENSE_(CPU_QUOTA_MODE|(API|RUNNER)_(MEMORY_MB|NODE_OPTIONS)|(POSTGRES|REDIS|MINIO|ELASTICSEARCH)_MEMORY_MB)=/ { next }
      host_adaptation != 1 && /^LINKSENSE_(KB_(PARSING|CHUNKING|PARENTING|EMBEDDING|INDEXING|ACTIVATION)_CONCURRENCY|DOCLING_(API|WORKER)_CPUS)=/ { next }
      world != "true" && /^(WORKFLOW_POSTGRES_|LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID=)/ { next }
      { print }
    ' "$env_tmp" > "$env_tmp.legacy"
    mv "$env_tmp.legacy" "$env_tmp"
  fi
  chmod 0600 "$env_tmp"
  mv "$env_tmp" "$INSTALL_DIR/.env"
}

write_and_activate_runtime_env() {
  # Resources staged by fetch_release_resources have already passed the release digest checks.
  TARGET_SUPPORTS_TELEMETRY=false
  case "${REQUESTED_TELEMETRY_DISABLED-false}" in true|false) ;; *) host_fail invalid_config LINKSENSE_TELEMETRY_DISABLED ;; esac
  if { [ "${ACTION:-}" != install ] || [ -n "${STATE_STARTED_AT:-}" ]; } &&
     [ -f "$TMP_ROOT/resources/compose.common.yml" ] && grep -Fxq '  telemetry-data:' "$TMP_ROOT/resources/compose.common.yml"; then
    TARGET_SUPPORTS_TELEMETRY=true
    telemetry_disabled=${LINKSENSE_TELEMETRY_DISABLED-false}
    if [ "${REQUESTED_TELEMETRY_DISABLED:-}" = true ] || [ "${STATE_TELEMETRY_DISABLED:-}" = true ] || [ "${UPGRADE_TELEMETRY_DISABLED:-}" = true ]; then
      telemetry_disabled=true
    fi
    if [ "$ACTION" = install ]; then telemetry_started=$STATE_STARTED_AT; else telemetry_started=$STATE_INSTALLED_AT; fi
    telemetry_owner=$(host_installation_id "$telemetry_started") || host_fail invalid_config LINKSENSE_TELEMETRY_OWNER
    telemetry_volumes=$(docker volume ls --format '{{.Name}}') || host_fail invalid_config docker_volume_list
    if printf '%s\n' "$telemetry_volumes" | grep -Fxq linksense-telemetry; then
      telemetry_legacy=false
      if [ "$ACTION" != install ] && [ "${LINKSENSE_TELEMETRY_OWNER-legacy}" = legacy ] &&
         grep -Fxq '  telemetry-data:' "$INSTALL_DIR/compose.common.yml"; then
        telemetry_legacy=true
        telemetry_owner=legacy
      fi
      host_check_data_volume linksense-telemetry "$telemetry_started" "$telemetry_legacy" || host_fail invalid_config linksense-telemetry
    fi
  fi
  TARGET_SUPPORTS_WORLD=false
  if grep -Fxq '  world-init:' "$TMP_ROOT/resources/compose.common.yml" &&
     grep -Fxq '  world-db-init:' "$TMP_ROOT/resources/compose.common.yml"; then
    TARGET_SUPPORTS_WORLD=true
    ensure_harness_world_env
  fi
  write_runtime_env
  load_runtime_env
}

configure_full_resources() {
  [ "$EDITION" = full ] || return 0
  full_cpus=${1:-$(docker info --format '{{.NCPU}}')}
  case "$full_cpus" in ''|*[!0-9]*|0) host_fail invalid_config Docker_NCPU ;; esac
  # Existing Full installations without explicit limits keep the release's
  # defaults. Only a new Full deployment gets the fresh-install profile.
  full_fresh=true
  if [ "${ACTION:-}" = upgrade ] || [ "${ACTION:-}" = repair ] ||
    { [ "${ACTION:-}" = convert ] && full_volume_was_installed linksense-elasticsearch; }; then
    full_fresh=false
  else
    LINKSENSE_ELASTICSEARCH_MEMORY_MB=${LINKSENSE_ELASTICSEARCH_MEMORY_MB:-2048}
  fi
  if [ "${LINKSENSE_CPU_QUOTA_MODE:-strict}" = compatible ]; then
    LINKSENSE_DOCLING_API_CPUS=0
    LINKSENSE_DOCLING_WORKER_CPUS=0
  else
    docling_cpus=4
    [ "$full_cpus" -ge 4 ] || docling_cpus=$full_cpus
    [ "${LINKSENSE_DOCLING_API_CPUS:-0}" != 0 ] || LINKSENSE_DOCLING_API_CPUS=1
    [ "${LINKSENSE_DOCLING_WORKER_CPUS:-0}" != 0 ] || LINKSENSE_DOCLING_WORKER_CPUS=$docling_cpus
    for cpu_key in LINKSENSE_DOCLING_API_CPUS LINKSENSE_DOCLING_WORKER_CPUS; do
      cpu_value=$(eval "printf '%s' \"\${$cpu_key}\"")
      LC_ALL=C awk -v quota="$cpu_value" -v cpus="$full_cpus" 'BEGIN {
        exit !(quota ~ /^[0-9]*([.][0-9]+)?$/ && quota > 0 && quota + 0 <= cpus)
      }' || host_fail invalid_config "$cpu_key"
    done
  fi
  for concurrency_key in PARSING CHUNKING PARENTING EMBEDDING INDEXING ACTIVATION; do
    concurrency_name=LINKSENSE_KB_${concurrency_key}_CONCURRENCY
    concurrency_value=$(eval "printf '%s' \"\${$concurrency_name-}\"")
    if [ -z "$concurrency_value" ]; then
      [ "$full_fresh" = true ] || continue
      concurrency_value=1
    fi
    case "$concurrency_value" in *[!0-9]*) host_fail invalid_config "$concurrency_name" ;; esac
    [ "$concurrency_value" -gt 0 ] && [ "$concurrency_value" -le 9007199254740991 ] || host_fail invalid_config "$concurrency_name"
    export "$concurrency_name=$concurrency_value"
  done
}

configure_fresh_resources() {
  fresh_available_mib=$(host_available_memory_mib)
  api_default_memory=1536
  api_default_heap=1024
  runner_default_memory=512
  minio_default_memory=512
  redis_default_memory=256
  postgres_default_memory=512
  if [ "$EDITION" = full ]; then
    api_default_memory=2048; api_default_heap=1536; redis_default_memory=512; postgres_default_memory=768
  elif [ "$fresh_available_mib" -lt 8192 ]; then
    api_default_memory=1280; api_default_heap=896; runner_default_memory=384
    postgres_default_memory=384; redis_default_memory=192; minio_default_memory=384
  fi
  LINKSENSE_API_MEMORY_MB=${LINKSENSE_API_MEMORY_MB:-$api_default_memory}
  LINKSENSE_API_NODE_OPTIONS=${LINKSENSE_API_NODE_OPTIONS:---max-old-space-size=$api_default_heap}
  LINKSENSE_RUNNER_MEMORY_MB=${LINKSENSE_RUNNER_MEMORY_MB:-$runner_default_memory}
  LINKSENSE_RUNNER_NODE_OPTIONS=${LINKSENSE_RUNNER_NODE_OPTIONS:---max-old-space-size=256}
  LINKSENSE_POSTGRES_MEMORY_MB=${LINKSENSE_POSTGRES_MEMORY_MB:-$postgres_default_memory}
  LINKSENSE_REDIS_MEMORY_MB=${LINKSENSE_REDIS_MEMORY_MB:-$redis_default_memory}
  LINKSENSE_MINIO_MEMORY_MB=${LINKSENSE_MINIO_MEMORY_MB:-$minio_default_memory}
  LINKSENSE_MAX_CONCURRENT_CONVERSATIONS=${LINKSENSE_MAX_CONCURRENT_CONVERSATIONS:-1}
  LINKSENSE_RUNNER_APP_SERVER_PROCESS_LIMIT=${LINKSENSE_RUNNER_APP_SERVER_PROCESS_LIMIT:-2}
  LINKSENSE_CODEX_APP_SERVER_IDLE_TTL_SECONDS=${LINKSENSE_CODEX_APP_SERVER_IDLE_TTL_SECONDS:-60}
  LINKSENSE_WORKER_IDLE_TTL_SECONDS=${LINKSENSE_WORKER_IDLE_TTL_SECONDS:-60}
  cpu_count=$(docker info --format '{{.NCPU}}')
  case "$cpu_count" in ''|*[!0-9]*|0) host_fail invalid_config Docker_NCPU ;; esac
  worker_cpus=2
  [ "$cpu_count" -ge 2 ] || worker_cpus=1
  LINKSENSE_WORKER_CPUS=${LINKSENSE_WORKER_CPUS:-$worker_cpus}
  configure_full_resources "$cpu_count"
  validate_resource_budget fresh "$fresh_available_mib"
}

write_env() {
  configure_fresh_resources
  LINKSENSE_PUBLIC_BASE_URL=$(detect_public_url)
  case "$LINKSENSE_PUBLIC_BASE_URL" in
    https://*) LINKSENSE_PUBLIC_SCHEME=https ;;
    *) LINKSENSE_PUBLIC_SCHEME=http ;;
  esac
  POSTGRES_PASSWORD=$(random_hex)
  REDIS_PASSWORD=$(random_hex)
  MINIO_ROOT_PASSWORD=$(random_hex)
  MINIO_SECRET_KEY=$(random_hex)
  LINKSENSE_JWT_SECRET=$(random_hex)
  LINKSENSE_LOGIN_RATE_LIMIT_HMAC_SECRET=$(random_hex)
  LINKSENSE_PASSWORD_RESET_RATE_LIMIT_HMAC_SECRET=$(random_hex)
  LINKSENSE_CREDENTIAL_MASTER_KEY=$(random_hex)
  LINKSENSE_RUNNER_SHARED_SECRET=$(random_hex)
  LINKSENSE_INITIALIZATION_TOKEN=$(random_hex)
  if [ "$EDITION" = full ]; then
    DOCLING_SERVE_API_KEY=$(random_hex)
    ELASTICSEARCH_ROOT_PASSWORD=$(random_hex)
    ELASTICSEARCH_PASSWORD=$(random_hex)
  fi
  write_and_activate_runtime_env
}

host_available_memory_mib() {
  available_engine_bytes=$(host_engine_memory_bytes) || return 1
  available_mib=$((available_engine_bytes / 1024 / 1024))
  available_host_mib=$available_mib
  if [ "$HOST_OS" = Linux ]; then
    available_host_mib=$(host_mem_available_mib < /proc/meminfo) || host_fail memory MemAvailable_unknown
  elif [ "$HOST_OS" = Darwin ] && [ "${ACTION:-}" = install ]; then
    # Docker Desktop runs the services in its Linux VM. macOS free memory is unrelated.
    pull_image IMAGE_BUSYBOX probe
    vm_memory=$(docker run --pull=never --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges:true --memory 64m --pids-limit 16 "$HOST_PULLED_IMAGE" grep '^MemAvailable:' /proc/meminfo) || host_fail memory Docker_VM_MemAvailable_unknown
    available_host_mib=$(printf '%s\n' "$vm_memory" | host_mem_available_mib) || host_fail memory Docker_VM_MemAvailable_unknown
  fi
  if [ "$available_host_mib" -lt "$available_mib" ]; then available_mib=$available_host_mib; fi
  printf '%s\n' "$available_mib"
}

validate_resource_budget() {
  budget_kind=${1:-existing}
  budget_mib=768
  budget_legacy_limits=true
  budget_keys='LINKSENSE_API_MEMORY_MB LINKSENSE_RUNNER_MEMORY_MB LINKSENSE_POSTGRES_MEMORY_MB LINKSENSE_REDIS_MEMORY_MB LINKSENSE_MINIO_MEMORY_MB'
  if [ "$EDITION" = full ]; then budget_keys="$budget_keys LINKSENSE_ELASTICSEARCH_MEMORY_MB"; fi
  for budget_key in $budget_keys; do
    eval "budget_value=\${$budget_key:-0}"
    printf '%s' "$budget_value" | grep -Eq '^(0|[1-9][0-9]{0,6})$' || host_fail invalid_config "$budget_key"
    if [ "$budget_kind" = fresh ]; then [ "$budget_value" -gt 0 ] || host_fail invalid_config "$budget_key/zero"; fi
    if [ "$budget_value" -ne 0 ]; then budget_legacy_limits=false; fi
    budget_mib=$((budget_mib + budget_value))
  done
  printf '%s' "${LINKSENSE_WORKER_MEMORY_MB:-4096}" | grep -Eq '^[1-9][0-9]{0,6}$' || host_fail invalid_config LINKSENSE_WORKER_MEMORY_MB
  # A task Worker starts on demand. Keep it in capacity planning, not startup.
  budget_startup_mib=$budget_mib
  budget_mib=$((budget_mib + ${LINKSENSE_WORKER_MEMORY_MB:-4096}))
  if [ "$EDITION" = full ]; then
    budget_mib=$((budget_mib + 10240))
    budget_es_limit=${LINKSENSE_ELASTICSEARCH_MEMORY_MB:-0}
    if [ "$budget_es_limit" -ne 0 ]; then
      [ 1024 -le "$((budget_es_limit * 3 / 4))" ] || host_fail memory "Elasticsearch heap_mib=1024 limit_mib=$budget_es_limit"
    fi
  fi
  for budget_service in API RUNNER; do
    eval "budget_limit=\${LINKSENSE_${budget_service}_MEMORY_MB:-0}"
    eval "budget_options=\${LINKSENSE_${budget_service}_NODE_OPTIONS:-}"
    if [ -n "$budget_options" ]; then
      printf '%s' "$budget_options" | grep -Eq '^--max-old-space-size=[1-9][0-9]{0,6}$' || host_fail invalid_config "LINKSENSE_${budget_service}_NODE_OPTIONS"
      budget_heap=${budget_options#*=}
      if [ "$budget_limit" -ne 0 ]; then [ "$budget_heap" -le "$((budget_limit * 3 / 4))" ] || host_fail memory "$budget_service heap_mib=$budget_heap limit_mib=$budget_limit"; fi
    fi
  done
  if [ "$budget_kind" = existing ] && [ "$budget_legacy_limits" = true ]; then
    # Unbounded legacy service limits do not define a new aggregate memory requirement.
    budget_mib=8192
    if [ "$EDITION" = full ]; then budget_mib=10240; fi
  fi
  budget_engine_bytes=$(host_engine_memory_bytes)
  budget_engine_mib=$((budget_engine_bytes / 1024 / 1024))
  # Core must still fit one Worker. Full permits overcommit of its service limits.
  budget_required_mib=$budget_mib
  if [ "$EDITION" = full ]; then budget_required_mib=10240; fi
  [ "$budget_engine_mib" -ge "$budget_required_mib" ] || host_fail memory "engine_mib=$budget_engine_mib required_mib=$budget_required_mib missing_mib=$((budget_required_mib - budget_engine_mib))"

  budget_available_mib=$budget_engine_mib
  if [ "$budget_kind" = fresh ]; then
    # Existing services already occupy memory during repair, resume and upgrade.
    # Cold-start floors include headroom over both native architectures' peaks.
    budget_available_mib=${2:-$(host_available_memory_mib)}
    if [ "$EDITION" = full ]; then budget_startup_mib=6144
    elif [ "$budget_startup_mib" -lt 2048 ]; then budget_startup_mib=2048
    fi
    if [ "${LINKSENSE_MANAGER_EVENTS:-}" = 1 ]; then host_event startup "$budget_available_mib" "$budget_startup_mib"; fi
    host_text memory_plan "$budget_engine_mib" "$budget_available_mib" "$budget_startup_mib" >&2
    [ "$budget_available_mib" -ge "$budget_startup_mib" ] || host_fail memory "available_mib=$budget_available_mib required_mib=$budget_startup_mib missing_mib=$((budget_startup_mib - budget_available_mib))"
  fi
  if [ "$budget_available_mib" -lt "$budget_mib" ]; then
    printf '[LS_HOST_memory_budget_warning] ' >&2
    host_text memory_budget_warning "$budget_available_mib" "$budget_mib" >&2
  fi
}

management_script_paths() {
  printf '%s\n' bin/linksense-cli.sh "bin/repair-$1.sh" bin/upgrade.sh
  # The installed convert entry is checked against the active release manifest.
  if [ "$ACTION" != convert ]; then printf '%s\n' bin/convert.sh; fi
}

install_resources() {
  for resource in LICENSE LICENSE-EXCEPTIONS.md ATTRIBUTION.md TRADEMARK.md NOTICE THIRD-PARTY-NOTICES.md compose.common.yml "compose.$EDITION.yml" gateway.conf.template; do
    install -m 0644 "$TMP_ROOT/resources/$resource" "$INSTALL_DIR/$resource"
  done
  install -m 0644 "$TMP_ROOT/release-manifest.env" "$INSTALL_DIR/release-manifest.env"
  printf '%s  %s\n' "$MANIFEST_SHA256" release-manifest.env > "$INSTALL_DIR/release-manifest.env.sha256"
  chmod 0644 "$INSTALL_DIR/release-manifest.env.sha256"
  install -d -m 0700 "$INSTALL_DIR/bin"
  for resource in $(management_script_paths "$EDITION"); do
    install -m 0755 "$TMP_ROOT/resources/${resource##*/}" "$INSTALL_DIR/$resource"
  done
}

activate_management_cli() {
  launcher_tmp=$TMP_ROOT/linksense-launcher
  {
    printf '%s\n' '#!/bin/sh' '# LinkSense managed launcher; updated by install, repair, and upgrade.'
    if [ "$HOST_OS" = Linux ]; then
      installed_cli=$INSTALL_DIR/bin/linksense-cli.sh
      if grep -qx '# BEGIN LinkSense CLI arguments' "$installed_cli"; then
        sed -n '/^# BEGIN LinkSense CLI arguments$/,/^# END LinkSense CLI arguments$/p' "$installed_cli"
        printf '%s\n' 'linksense_parse_arguments "$@" || exit "$?"'
      fi
      printf '%s\n' \
        'cli_language=${LINKSENSE_CLI_LANGUAGE:-${LC_ALL:-${LC_MESSAGES:-${LANG:-en-US}}}}' \
        'if [ "$(id -u)" -eq 0 ]; then' \
        "  exec env LINKSENSE_INSTALL_DIR=$INSTALL_DIR \"LINKSENSE_CLI_LANGUAGE=\$cli_language\" $INSTALL_DIR/bin/linksense-cli.sh \"\$@\"" \
        'fi' \
        'command -v sudo >/dev/null 2>&1 || {' \
        '  printf "%s\\n" "Managing LinkSense requires root privileges, but sudo is not installed." >&2' \
        '  exit 1' \
        '}' \
        'if [ -n "${LINKSENSE_RELEASE_BASE_URL:-}" ]; then' \
        '  case "$LINKSENSE_RELEASE_BASE_URL" in' \
        '    *[!A-Za-z0-9_./:\[\]-]*) echo "[LS_HOST_invalid_config] LINKSENSE_RELEASE_BASE_URL" >&2; exit 64 ;;' \
        '    https://?*) ;;' \
        '    *) echo "[LS_HOST_invalid_config] LINKSENSE_RELEASE_BASE_URL" >&2; exit 64 ;;' \
        '  esac' \
        "  exec sudo --preserve-env=http_proxy,https_proxy,HTTP_PROXY,HTTPS_PROXY,ALL_PROXY,all_proxy,NO_PROXY,no_proxy env LINKSENSE_INSTALL_DIR=$INSTALL_DIR \"LINKSENSE_CLI_LANGUAGE=\$cli_language\" \"LINKSENSE_IMAGE_MIRROR=\${LINKSENSE_IMAGE_MIRROR:-}\" \"LINKSENSE_TELEMETRY_DISABLED=\${LINKSENSE_TELEMETRY_DISABLED-false}\" \"LINKSENSE_HUGGINGFACE_MIRRORS=\${LINKSENSE_HUGGINGFACE_MIRRORS:-}\" \"LINKSENSE_RELEASE_BASE_URL=\$LINKSENSE_RELEASE_BASE_URL\" $INSTALL_DIR/bin/linksense-cli.sh \"\$@\"" \
        'fi' \
        "exec sudo --preserve-env=http_proxy,https_proxy,HTTP_PROXY,HTTPS_PROXY,ALL_PROXY,all_proxy,NO_PROXY,no_proxy env LINKSENSE_INSTALL_DIR=$INSTALL_DIR \"LINKSENSE_CLI_LANGUAGE=\$cli_language\" \"LINKSENSE_IMAGE_MIRROR=\${LINKSENSE_IMAGE_MIRROR:-}\" \"LINKSENSE_TELEMETRY_DISABLED=\${LINKSENSE_TELEMETRY_DISABLED-false}\" \"LINKSENSE_HUGGINGFACE_MIRRORS=\${LINKSENSE_HUGGINGFACE_MIRRORS:-}\" $INSTALL_DIR/bin/linksense-cli.sh \"\$@\""
      launcher_path=/usr/local/bin/linksense
      install -d -m 0755 /usr/local/bin
    else
      printf '%s\n' \
        "LINKSENSE_INSTALL_DIR=$INSTALL_DIR" \
        'export LINKSENSE_INSTALL_DIR' \
        "exec $INSTALL_DIR/bin/linksense-cli.sh \"\$@\""
      install -d -m 0755 "$HOME/.local/bin"
      launcher_path=$HOME/.local/bin/linksense
    fi
  } > "$launcher_tmp"
  chmod 0755 "$launcher_tmp"
  if [ -e "$launcher_path" ] && [ ! -f "$launcher_path" ]; then
    fail "Refusing to replace a non-file LinkSense command at $launcher_path." invalid_config launcher
  fi
  if [ -f "$launcher_path" ] && ! grep -F 'LinkSense managed launcher' "$launcher_path" >/dev/null 2>&1; then
    fail "Refusing to replace an unmanaged command at $launcher_path." invalid_config launcher
  fi
  install -m 0755 "$launcher_tmp" "$launcher_path"
  log "Management command installed: linksense"
  if [ "$HOST_OS" = Darwin ]; then
    case ":$PATH:" in
      *":$HOME/.local/bin:"*) ;;
      *) log "Add $HOME/.local/bin to PATH to run the linksense command from any directory." ;;
    esac
  fi
}

refresh_legacy_linux_launcher() {
  [ "$HOST_OS" = Linux ] || return 0
  legacy_launcher=/usr/local/bin/linksense
  installed_cli=$INSTALL_DIR/bin/linksense-cli.sh
  [ -f "$legacy_launcher" ] && [ ! -L "$legacy_launcher" ] &&
    grep -Fq '# LinkSense managed launcher;' "$legacy_launcher" &&
    grep -Fq " $installed_cli " "$legacy_launcher" &&
    ! grep -qx '# BEGIN LinkSense CLI arguments' "$legacy_launcher" || return 0
  [ ! -L "$INSTALL_DIR/bin" ] && [ -f "$installed_cli" ] && [ ! -L "$installed_cli" ] ||
    host_fail invalid_config "$INSTALL_DIR/bin"
  verify_file "$installed_cli" "$RESOURCE_CLI_SHA256"
  if grep -qx '# BEGIN LinkSense CLI arguments' "$installed_cli"; then
    activate_management_cli
  fi
}

validate_managed_volume() {
  check_install_volume "$1" required "$2"
}

check_full_users() {
  full_error="$2/ownership (docker $1 inspect $2)"
  full_users=$(docker ps --all --filter "$1=$2" --format '{{.Label "com.docker.compose.project"}}:{{.Label "com.docker.compose.service"}}:{{.Label "com.docker.compose.project.working_dir"}}') ||
    host_fail invalid_config "$2/inspect"
  # Compose's project label is shared by all installations. An empty network
  # has no member whose working directory can prove which one created it.
  [ "$1" != network ] || [ -n "$full_users" ] || host_fail invalid_config "$full_error"
  [ -n "$full_users" ] || return 0
  full_directory=$(cd "$INSTALL_DIR" && pwd) || host_fail invalid_config "$full_error"
  while IFS= read -r full_user; do
    [ "${full_user##*:}" = "$full_directory" ] || host_fail invalid_config "$full_error"
    full_user=${full_user%:*}
    case "$2:$full_user" in
      linksense-elasticsearch:linksense:elasticsearch|linksense-tokenizer:linksense:docling-worker) ;;
      linksense-knowledge-internal:linksense:*)
        case "${full_user#*:}" in
          redis|api|elasticsearch|elasticsearch-init|docling-api|docling-worker) ;;
          *) host_fail invalid_config "$full_error" ;;
        esac ;;
      *) host_fail invalid_config "$full_error" ;;
    esac
  done <<EOF
$full_users
EOF
}

check_install_volume() {
  volume_name=$1
  volume_mode=$2
  volume_role=${3:-${volume_name#linksense-}}
  # A reset to the default name can also point at another installation's data.
  if [ "$volume_name" != "linksense-$volume_role" ]; then
    [ "$ACTION" != install ] && [ -n "${STATE_DATA_VOLUMES:-}" ] || host_fail invalid_config "$volume_role"
  fi
  if [ "$ACTION" = install ]; then volume_started=$STATE_STARTED_AT; else volume_started=$STATE_INSTALLED_AT; fi
  volume_legacy=false
  case "$volume_name" in
    linksense-elasticsearch|linksense-tokenizer)
      if [ "$ACTION" = install ] || full_volume_was_installed "$volume_name"; then
        [ "$ACTION" = install ] || volume_mode=required
        [ "${STATE_FULL_VOLUME_LABELS:-}" = 1 ] || volume_legacy=true
      fi ;;
    *)
      if [ "$ACTION" != install ]; then
        volume_mode=required
        case ",${STATE_DATA_VOLUMES:-}," in
          ,,|*",$volume_name,"*) ;;
          *) host_fail invalid_config STATE_DATA_VOLUMES ;;
        esac
      fi
      [ "${STATE_COMMON_VOLUME_LABELS:-}" = 1 ] || volume_legacy=true ;;
  esac

  # An inspect error alone does not prove absence. A concurrent create can
  # return a pre-existing volume, so always validate the actual result.
  if [ "$volume_mode" != required ]; then
    volume_names=$(docker volume ls --format '{{.Name}}') || host_fail invalid_config "$volume_name/inspect"
    if ! printf '%s\n' "$volume_names" | grep -Fxq "$volume_name"; then
      if [ "$volume_mode" != create ]; then full_targets_complete=false; return 0; fi
      volume_owner=$(host_installation_id "$volume_started") || host_fail invalid_config "$volume_name/identity"
      docker volume create --driver local \
        --label com.linksense.managed-by=linksense-production \
        --label com.linksense.persistence=critical \
        --label "com.linksense.role=${volume_name#linksense-}" \
        --label "com.linksense.installation=$volume_owner" "$volume_name" >/dev/null
      volume_legacy=false
    fi
  fi
  host_check_data_volume "$volume_name" "$volume_started" "$volume_legacy" "$volume_role" ||
    host_fail invalid_config "$volume_name/ownership (docker volume inspect $volume_name)"
  case "$volume_name" in
    linksense-elasticsearch|linksense-tokenizer) check_full_users volume "$volume_name" ;;
  esac
}

check_common_volumes() {
  common_mode=$1
  [ "${LINKSENSE_POSTGRES_VOLUME-linksense-postgres}" = linksense-postgres ] || host_fail invalid_config LINKSENSE_POSTGRES_VOLUME
  [ "${LINKSENSE_REDIS_VOLUME-linksense-redis}" = linksense-redis ] || host_fail invalid_config LINKSENSE_REDIS_VOLUME
  [ "${LINKSENSE_MINIO_VOLUME-linksense-minio}" = linksense-minio ] || host_fail invalid_config LINKSENSE_MINIO_VOLUME
  for volume in linksense-postgres linksense-redis linksense-minio; do check_install_volume "$volume" "$common_mode"; done
  check_install_volume "${LINKSENSE_USER_DATA_VOLUME-linksense-user-data}" "$common_mode" user-data
  check_install_volume "${LINKSENSE_BACKUP_VOLUME-linksense-backups}" "$common_mode" backups
}

check_full_bindings() {
  # write_runtime_env fills absent legacy keys but preserves explicit empty values.
  [ "${LINKSENSE_ELASTICSEARCH_VOLUME-linksense-elasticsearch}" = linksense-elasticsearch ] || host_fail invalid_config LINKSENSE_ELASTICSEARCH_VOLUME
  [ "${LINKSENSE_TOKENIZER_VOLUME-linksense-tokenizer}" = linksense-tokenizer ] || host_fail invalid_config LINKSENSE_TOKENIZER_VOLUME
  [ "${LINKSENSE_KNOWLEDGE_NETWORK-linksense-knowledge-internal}" = linksense-knowledge-internal ] || host_fail invalid_config LINKSENSE_KNOWLEDGE_NETWORK
}

check_full_conversion_targets() {
  check_common_volumes required
  [ "$EDITION" = full ] || return 0
  check_full_bindings
  [ "${COMPOSE_PROJECT_NAME:-linksense}" = linksense ] || host_fail invalid_config COMPOSE_PROJECT_NAME
  full_targets_complete=true
  for full_target in $(full_data_volumes); do check_install_volume "$full_target" "$1"; done
  knowledge_ids=$(docker network ls --no-trunc --filter 'name=^linksense-knowledge-internal$' --format '{{.ID}}') ||
    host_fail invalid_config linksense-knowledge-internal/inspect
  [ -n "$knowledge_ids" ] || return 0
  # An interrupted promotion can already have brought up the knowledge network.
  knowledge_error='linksense-knowledge-internal/ownership (docker network inspect linksense-knowledge-internal)'
  [ "$UPGRADE_PENDING_EXISTED:$full_targets_complete" = true:true ] || host_fail invalid_config "$knowledge_error"
  knowledge_identity=$(docker network inspect --format '{{.Name}}:{{index .Labels "com.docker.compose.project"}}:{{index .Labels "com.docker.compose.network"}}:{{.Internal}}' "$knowledge_ids") ||
    host_fail invalid_config linksense-knowledge-internal/inspect
  [ "$knowledge_identity" = linksense-knowledge-internal:linksense:knowledge-internal:true ] ||
    host_fail invalid_config "$knowledge_error"
  check_full_users network linksense-knowledge-internal
}

create_install_volumes() {
  if [ "$EDITION" = full ]; then check_full_bindings; fi
  if [ "$ACTION" = install ]; then check_common_volumes create; else check_common_volumes required; fi
  if [ "$EDITION" = full ]; then
    for volume in $(full_data_volumes); do check_install_volume "$volume" create; done
    if [ "$ACTION" = convert ] && ! full_volume_was_installed linksense-elasticsearch && ! full_volume_was_installed linksense-tokenizer; then
      STATE_FULL_VOLUME_LABELS=1
    fi
  fi
}

compose() {
  host_compose --project-directory "$INSTALL_DIR" \
    --env-file "$INSTALL_DIR/.env" \
    -f "$INSTALL_DIR/compose.common.yml" \
    -f "$INSTALL_DIR/compose.$EDITION.yml" "$@"
}

pull_images() {
  compose config --quiet
  pull_release_images
  write_and_activate_runtime_env
}

release_image_keys() {
  printf '%s\n' IMAGE_BUSYBOX IMAGE_POSTGRES
  # Start the largest images first so Docker can unpack them while smaller pulls run.
  if [ "$EDITION" = full ]; then printf '%s\n' IMAGE_DOCLING; fi
  printf '%s\n' IMAGE_LINKSENSE_WORKER
  if [ "$EDITION" = full ]; then printf '%s\n' IMAGE_ELASTICSEARCH; fi
  printf '%s\n' IMAGE_LINKSENSE_API IMAGE_LINKSENSE_MIGRATE IMAGE_LINKSENSE_WEB \
    IMAGE_LINKSENSE_RUNNER IMAGE_GATEWAY IMAGE_REDIS IMAGE_MINIO IMAGE_MINIO_CLIENT
}

reuse_installed_image() {
  cached_runtime_key=${1#IMAGE_}_IMAGE
  cached_runtime=$(eval "printf '%s' \"\${$cached_runtime_key:-}\"")
  cached_release=$(eval "printf '%s' \"\${$1}\"")
  [ "$cached_runtime" != "$cached_release" ] || return 1
  [ "${cached_runtime#*@}" = "${cached_release#*@}" ] &&
    host_pinned_image "$cached_runtime" &&
    host_cached_image "$cached_runtime"
}

pull_image() {
  # Probes select a temporary reference. Keep the manifest origin for the batch
  # in case the probe's cached alias disappears before the pull.
  if ! reuse_installed_image "$1"; then
    pull_reference=$(eval "printf '%s' \"\${$1}\"")
    if [ "${ACTION:-}:${LINKSENSE_CONVERT_CHECK:-false}" = convert:true ]; then
      host_pinned_image "$pull_reference" || host_fail invalid_config image_digest
      pull_mirrors=$(host_image_mirrors "$pull_reference")
      host_cached_image "$pull_reference" $pull_mirrors || host_fail convert_check_image_missing "$pull_reference"
    else
      HOST_PULL_LABEL=${1#IMAGE_} host_pull_image "$pull_reference" "${pull_deadline:-$(($(date +%s) + 2700))}" || {
        [ "$?" -ne 130 ] || exit 130
        host_fail pull "$pull_reference"
      }
    fi
  fi
  [ "${2:-}" = probe ] || export "$1=$HOST_PULLED_IMAGE"
}

pull_release_images() {
  pull_deadline=$(($(date +%s) + 2700))
  check_release_storage
  release_keys=$(release_image_keys)
  set -- $release_keys
  pull_total=$#
  pull_index=0
  pull_results=$TMP_ROOT/release-downloads
  mkdir "$pull_results"

  # Check the runtime before application-image extraction can saturate the disk.
  pull_release_batch IMAGE_BUSYBOX IMAGE_POSTGRES
  probe_host_runtime

  set --
  if [ "$ACTION" = install ]; then
    ensure_full_host_map_count
    log_stage "Stage 4/7: download remaining immutable images and edition assets."
    if [ "$EDITION" = full ]; then
      # Publish before bulk image extraction can delay Docker's mount teardown.
      pull_release_batch tokenizer
      publish_tokenizer
    fi
  elif [ "$EDITION" = full ]; then
    set -- tokenizer
  fi
  for release_key in $release_keys; do
    case "$release_key" in
      IMAGE_BUSYBOX|IMAGE_POSTGRES) ;;
      *) set -- "$@" "$release_key" ;;
    esac
  done
  pull_release_batch "$@"
}

# Configuration files are small HTTPS requests. Only Docker transfers use the
# batch stall clock. Both must cancel and reap their clients before unlocking.
run_release_downloads() {
  batch_limit=$1
  shift
  HOST_TRANSFER_ACTIVE_FILE=$TMP_ROOT/active
  : > "$HOST_TRANSFER_ACTIVE_FILE"
  pull_interrupted=false
  # Defer exit until each newly launched child has been registered.
  trap 'pull_interrupted=true' HUP INT TERM
  while [ "$#" -gt 0 ] || [ -n "$RELEASE_DOWNLOAD_JOBS" ]; do
    [ "$pull_interrupted" = false ] || exit 130
    pull_active=
    pull_count=0
    for download_job in $RELEASE_DOWNLOAD_JOBS; do
      if kill -0 "$download_job" 2>/dev/null; then
        pull_active="$pull_active $download_job"
        pull_count=$((pull_count + 1))
      else
        wait "$download_job" || exit "$?"
      fi
    done
    RELEASE_DOWNLOAD_JOBS=$pull_active
    while [ "$#" -gt 0 ] && [ "$pull_count" -lt "$batch_limit" ] && [ "$pull_interrupted" = false ]; do
      release_key=$1
      shift
      case "$release_key" in
        IMAGE_*)
          pull_index=$((pull_index + 1))
          host_text pull_image_index "$pull_index" "$pull_total" >&2 ;;
      esac
      (
        trap - EXIT
        trap '' HUP INT TERM
        case "$release_key" in
          tokenizer) download_tokenizer ;;
          IMAGE_*)
            HOST_PULL_LABEL=${release_key#IMAGE_}
            HOST_PULL_SOURCE=cache
            image_start=$(date +%s)
            pull_image "$release_key"
            host_event image "$HOST_PULL_LABEL" "$HOST_PULL_SOURCE"
            image_seconds=$(( $(date +%s) - image_start ))
            [ "$image_seconds" -ge 0 ] || image_seconds=0
            printf '%s|%s|%s\n' "$HOST_PULLED_IMAGE" "$image_seconds" "$HOST_PULL_SOURCE" > "$pull_results/$release_key" ;;
          *)
            resource=${release_key%:*}
            download_verified "$base/$resource" "$stage/$resource" "${release_key##*:}" ;;
        esac
      ) &
      RELEASE_DOWNLOAD_JOBS="$RELEASE_DOWNLOAD_JOBS $!"
      pull_count=$((pull_count + 1))
    done
    [ -z "$RELEASE_DOWNLOAD_JOBS" ] || /bin/sleep 0.1 || [ "$pull_interrupted" = true ]
  done
  trap 'exit 130' HUP INT TERM
  [ "$pull_interrupted" = false ] || exit 130
  rm -f "$HOST_TRANSFER_ACTIVE_FILE"
  HOST_TRANSFER_ACTIVE_FILE=
}

pull_release_batch() {
  batch_keys=$*
  HOST_PULL_PROGRESS_DIR=$(mktemp -d "$pull_results/progress.XXXXXX")
  export HOST_PULL_PROGRESS_DIR
  run_release_downloads 2 "$@"
  rm -r "$HOST_PULL_PROGRESS_DIR"
  HOST_PULL_PROGRESS_DIR=

  # Install persists selected references only after all downloads succeed.
  for release_key in $batch_keys; do
    [ "$release_key" != tokenizer ] || continue
    IFS='|' read -r pulled_reference image_seconds image_source < "$pull_results/$release_key"
    export "$release_key=$pulled_reference"
    IMAGE_TIMINGS="${IMAGE_TIMINGS:-}TIMINGS_${release_key}_SECONDS=$image_seconds
TIMINGS_${release_key}_SOURCE=$image_source
"
  done
}

tokenizer_value() {
  index=$1
  field=$2
  name="TOKENIZER_FILE_${index}_${field}"
  eval "printf '%s' \"\${$name:-}\""
}

download_tokenizer() (
  [ "$EDITION" = full ] || return 0
  set -f
  token_stage=$TMP_ROOT/tokenizer
  mkdir "$token_stage"
  token_preferred=
  index=1
  while [ "$index" -le "$TOKENIZER_FILE_COUNT" ]; do
    path=$(tokenizer_value "$index" PATH)
    url=$(tokenizer_value "$index" URL)
    expected=$(tokenizer_value "$index" SHA256)
    expected_size=$(tokenizer_value "$index" SIZE)
    printf '%s' "$path" | grep -Eq '^[A-Za-z0-9._-]+$' || fail "Unsafe tokenizer filename in release manifest." invalid_config manifest
    token_sources=$(host_tokenizer_sources "$url") || fail "Invalid tokenizer mirror configuration." invalid_config tokenizer_mirror
    [ -n "$token_sources" ] || fail "Invalid tokenizer source in release manifest." invalid_config manifest
    # Mirrors can use different prefixes on the same host. Match the full base URL.
    token_suffix=${url#https://}
    token_suffix=/${token_suffix#*/}
    token_queue=
    if [ -n "$token_preferred" ]; then
      for token_source in $token_sources; do
        if [ "$token_source" = "$token_preferred$token_suffix" ]; then
          token_queue=$token_source
          break
        fi
      done
    fi
    for token_source in $token_sources; do
      [ "$token_source" != "$token_queue" ] || continue
      token_queue="$token_queue $token_source"
    done
    set -- $token_queue
    token_url=$1
    shift
    download_verified "$token_url" "$token_stage/$path" "$expected" "$@"
    if [ -n "$verified_source" ]; then
      token_preferred=${verified_source%"$token_suffix"}
    fi
    printf '%s' "$expected_size" | grep -Eq '^[0-9]+$' || fail "Invalid tokenizer file size in release manifest." invalid_config manifest
    actual_size=$(wc -c < "$token_stage/$path" | tr -d ' ')
    [ "$actual_size" = "$expected_size" ] || fail "Size mismatch for tokenizer file $path." invalid_config checksum
    index=$((index + 1))
  done
)

publish_tokenizer() {
  [ "$EDITION" = full ] || return 0
  token_stage=$TMP_ROOT/tokenizer
  if [ "$ACTION" = install ]; then
    check_install_volume linksense-tokenizer create
  elif [ "$ACTION" = convert ]; then
    check_full_conversion_targets required
  else
    check_install_volume linksense-tokenizer required
  fi
  if [ "$ACTION" = repair ] || [ "$ACTION" = upgrade ]; then
    compose stop docling-api docling-worker >/dev/null 2>&1 || true
  fi
  docker run --rm --network none \
    -v linksense-tokenizer:/tokenizer \
    -v "$token_stage:/source:ro" \
    "$IMAGE_BUSYBOX" sh -ec '
      revision=$1
      mkdir -p /tokenizer/releases
      rm -rf /tokenizer/releases/.staging /tokenizer/releases/.previous
      mkdir /tokenizer/releases/.staging
      cp -R /source/. /tokenizer/releases/.staging/
      if [ -d "/tokenizer/releases/$revision" ]; then
        mv "/tokenizer/releases/$revision" /tokenizer/releases/.previous
      fi
      mv /tokenizer/releases/.staging "/tokenizer/releases/$revision"
      chmod -R a=rX "/tokenizer/releases/$revision"
      ln -sfn "releases/$revision" /tokenizer/.current
      mv -Tf /tokenizer/.current /tokenizer/current
      rm -rf /tokenizer/releases/.previous
    ' sh "$TOKENIZER_REVISION"
}

full_data_volumes() {
  printf '%s\n' linksense-elasticsearch linksense-tokenizer
}

full_volume_was_installed() {
  [ "${STATE_EDITION:-}" = full ] && return 0
  case ",${STATE_DATA_VOLUMES:-}," in
    *",$1,"*) return 0 ;;
    *) return 1 ;;
  esac
}

recorded_full_volumes() {
  for full_volume in $(full_data_volumes); do
    if full_volume_was_installed "$full_volume"; then printf '%s\n' "$full_volume"; fi
  done
}

common_data_volumes() {
  printf '%s\n' linksense-postgres linksense-redis linksense-minio
  if [ "$ACTION" = install ]; then
    printf '%s\n' linksense-user-data linksense-backups
  else
    printf '%s\n' "${LINKSENSE_USER_DATA_VOLUME-linksense-user-data}" "${LINKSENSE_BACKUP_VOLUME-linksense-backups}"
  fi
}

required_volumes() {
  common_data_volumes
  if [ "$EDITION" = full ]; then
    full_data_volumes
  fi
}

required_networks() {
  printf '%s\n' linksense-internal linksense-worker-control linksense-worker-egress
  if [ "$EDITION" = full ]; then
    printf '%s\n' linksense-knowledge-internal
  fi
}

remove_empty_knowledge_network() {
  knowledge_network_ids=$(docker network ls --no-trunc --filter 'name=^linksense-knowledge-internal$' --format '{{.ID}}') || return 1
  for knowledge_network_id in $knowledge_network_ids; do
    knowledge_network_identity=$(docker network inspect --format '{{.Name}}:{{index .Labels "com.docker.compose.project"}}:{{index .Labels "com.docker.compose.network"}}:{{len .Containers}}' "$knowledge_network_id") || return 1
    if [ "$knowledge_network_identity" = "linksense-knowledge-internal:${COMPOSE_PROJECT_NAME:-linksense}:knowledge-internal:0" ]; then
      docker network rm "$knowledge_network_id" >/dev/null || return 1
    fi
  done
}

verify_existing_volumes() {
  # A failed inspect must stop the operation, including on pre-label deployments.
  check_common_volumes required
  if [ "$EDITION" = full ]; then
    check_full_bindings
    for volume in $(full_data_volumes); do check_install_volume "$volume" required; done
  elif [ "$ACTION:${LINKSENSE_CONVERT_TO:-}" = convert:full ]; then
    for volume in $(recorded_full_volumes); do check_install_volume "$volume" required; done
  fi
}

verify_fresh_targets() {
  existing_volumes=$(docker volume ls --format '{{.Name}}') || host_fail invalid_config docker_volume_list
  for volume in $(required_volumes) linksense-telemetry; do
    if printf '%s\n' "$existing_volumes" | grep -Fxq "$volume"; then
      fail "Docker volume $volume already exists without a trusted LinkSense install state. Move or recover the existing instance before installing." invalid_config volume
    fi
  done
  existing_container=$(docker ps --all --filter label=com.docker.compose.project=linksense --format '{{.ID}}') ||
    host_fail invalid_config docker_container_list
  [ -z "$existing_container" ] || host_fail invalid_config com.docker.compose.project
  existing_networks=$(docker network ls --format '{{.Name}}') || host_fail invalid_config docker_network_list
  for network in $(required_networks); do
    if printf '%s\n' "$existing_networks" | grep -Fxq "$network"; then
      fail "Docker network $network already exists without a trusted LinkSense install state." invalid_config network
    fi
  done
}

start_stack() {
  # Provision the durable harness World, then let Compose migrate PostgreSQL
  # and initialize object storage concurrently. The API depends on both
  # completing successfully.
  prepare_harness_world
  activate_release_services
}

active_operation_count() {
  compose exec -T postgres sh -ec \
    'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atqc "SELECT (SELECT count(*) FROM conversation_turns WHERE status = '\''running'\'') + (SELECT count(*) FROM conversation_turn_start_intents);"'
}

wait_for_active_operations() {
  deadline=$(( $(date +%s) + 600 ))
  while :; do
    active_count=$(active_operation_count)
    case "$active_count" in
      ''|*[!0-9]*) fail "Could not read the active conversation operation count." invalid_config active_tasks ;;
    esac
    [ "$active_count" -ne 0 ] || return 0
    [ "$(date +%s)" -lt "$deadline" ] || fail "Timed out waiting for $active_count active conversation operation(s)." invalid_config active_tasks
    log "Waiting for $active_count active conversation operation(s) to finish."
    sleep 5
  done
}

worker_instance_key() {
  host_worker_instance_key "$LINKSENSE_WORKER_CONTROL_NETWORK" "$LINKSENSE_USER_DATA_VOLUME"
}

remove_installation_workers() {
  expected_instance=$(worker_instance_key) || host_fail invalid_config worker_instance
  worker_ids=$(docker ps -aq \
    --filter 'label=com.linksense.runner.managed=true' \
    --filter "label=com.linksense.runner.instance=$expected_instance")
  [ -n "$worker_ids" ] || return 0
  for worker_id in $worker_ids; do
    actual_managed=$(docker inspect --format '{{ index .Config.Labels "com.linksense.runner.managed" }}' "$worker_id")
    actual_instance=$(docker inspect --format '{{ index .Config.Labels "com.linksense.runner.instance" }}' "$worker_id")
    [ "$actual_managed" = true ] && [ "$actual_instance" = "$expected_instance" ] || \
      fail "Refusing to remove a task worker outside this LinkSense installation: $worker_id" invalid_config project
    docker stop --time 60 "$worker_id" >/dev/null 2>&1 || true
    docker rm "$worker_id" >/dev/null
  done
}

stop_upgrade_runtime() {
  wait_for_active_operations
  host_check_project_directory || host_fail invalid_config com.docker.compose.project.working_dir
  UPGRADE_RUNTIME_STOPPED=true
  compose stop api runner
  remove_installation_workers
  active_count=$(active_operation_count)
  [ "$active_count" = 0 ] || fail "$active_count active conversation operation(s) remained after stopping API and Runner." invalid_config active_tasks
}

# Keep the configured URI on stdin and provide libpq a private service file.
world_backup_service() {
  docker run --pull=never --rm -i --network none --log-driver none --read-only --cap-drop ALL \
    --entrypoint node "$LINKSENSE_RUNNER_IMAGE" -e '
      try {
        const url = new URL(require("node:fs").readFileSync(0, "utf8"));
        const query = Object.fromEntries(url.searchParams);
        const allowed = /^(host|port|user|password|ssl|sslmode|sslrootcert|sslkey|sslcert|uselibpqcompat|application_name|connect_timeout|options)$/u;
        if (!["postgres:", "postgresql:"].includes(url.protocol) ||
            Object.keys(query).some((key) => !allowed.test(key))) throw new Error();
        const options = {
          host: query.host || decodeURIComponent(url.hostname.replace(/^\[|\]$/gu, "")),
          port: query.port || url.port || "5432",
          dbname: decodeURI(url.pathname.slice(1)),
          user: query.user || decodeURIComponent(url.username),
          password: query.password || decodeURIComponent(url.password),
          sslmode: query.sslmode,
          sslrootcert: query.sslrootcert,
          sslkey: query.sslkey,
          sslcert: query.sslcert,
          application_name: query.application_name,
          options: query.options,
        };
        if (!options.host || !options.dbname || !options.user || !/^\d+$/u.test(options.port))
          throw new Error();
        if (options.sslmode === "no-verify" || (!options.sslmode && query.ssl === "no-verify") ||
            (query.uselibpqcompat === "true" && options.sslmode === "prefer"))
          options.sslmode = "require";
        else if (options.sslmode === "allow" ||
                 (query.uselibpqcompat !== "true" && /^(prefer|require|verify-ca)$/u.test(options.sslmode)))
          options.sslmode = "verify-full";
        options.sslmode ||= (query.ssl && query.ssl !== "0") ||
          options.sslrootcert || options.sslcert || options.sslkey ? "verify-full" : "disable";
        if (options.sslmode === "verify-full") options.sslrootcert ||= "system";
        const settings = Object.entries(options).filter(([, value]) => value);
        if (settings.some(([, value]) => /[\x00-\x1f\x7f]|\s$/u.test(value))) throw new Error();
        process.stdout.write("[linksense-world-backup]\n" +
          settings.map(([key, value]) => key + "=" + value + "\n").join(""));
      } catch {
        process.exitCode = 1;
      }
    ' 2>/dev/null
}

world_backup_client() (
  world_client_timeout=$1
  shift
  world_connection=$(printf '%s\n' "$world_backup_url" | world_backup_service) || return 1
  printf '%s\n' "$world_connection" | compose_bounded "$world_client_timeout" exec -T postgres sh -ec '
    umask 077
    PGSERVICEFILE=$(mktemp)
    trap '\''rm -f "$PGSERVICEFILE"'\'' EXIT HUP INT TERM
    cat > "$PGSERVICEFILE"
    export PGSERVICEFILE PGSERVICE=linksense-world-backup PGCONNECT_TIMEOUT=5
    # libpq diagnostics can contain connection parameters supplied by the remote database.
    "$@" 2>/dev/null
  ' sh "$@"
)

check_upgrade_backup_storage() {
  validate_managed_volume "$LINKSENSE_BACKUP_VOLUME" backups
  backup_database_bytes=$(compose_bounded 30 exec -T postgres sh -ec 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SELECT pg_database_size(current_database())"') ||
    host_fail postgres_backup_size "query_exit=$?"
  printf '%s' "$backup_database_bytes" | grep -Eq '^[0-9]{1,15}$' || host_fail postgres_backup_size invalid_result
  world_backup_url=$(read_key "$INSTALL_DIR/.env" WORKFLOW_POSTGRES_URL 2>/dev/null || true)
  if [ -n "$world_backup_url" ]; then
    world_database_bytes=$(world_backup_client 30 psql -XwAtc "SELECT pg_database_size(current_database())") ||
      host_fail postgres_backup_size world_query_failed
    printf '%s' "$world_database_bytes" | grep -Eq '^[0-9]{1,15}$' || host_fail postgres_backup_size invalid_world_result
    backup_database_bytes=$((backup_database_bytes + world_database_bytes))
  fi
  # Both the temporary dump and final backup may share Docker's data filesystem.
  backup_required_kb=$(((backup_database_bytes + 1023) / 1024 * 2 + 262144))
  backup_temporary_stats=$(compose_bounded 30 exec -T postgres sh -ec 'df -Pk /tmp; df -Pi /tmp') || host_fail storage dump_space_unknown
  backup_volume_stats=$(docker run --pull=never --rm --network none --read-only --cap-drop ALL \
    --security-opt no-new-privileges:true --memory 64m --pids-limit 16 \
    --mount "type=volume,src=$LINKSENSE_BACKUP_VOLUME,dst=/backups,readonly,volume-nocopy" \
    "$IMAGE_BUSYBOX" sh -ec 'df -Pk /backups; df -Pi /backups') || host_fail storage backup_space_unknown
  # The temporary dump, destination directory and partial archive can coexist.
  host_check_storage postgres:/tmp "$backup_required_kb" 3 "$backup_temporary_stats"
  host_check_storage backups:/backups "$backup_required_kb" 3 "$backup_volume_stats"
}

create_upgrade_backup() {
  validate_managed_volume "$LINKSENSE_BACKUP_VOLUME" backups
  backup_timestamp=$(date -u '+%Y%m%dT%H%M%SZ')
  backup_name="linksense-preupgrade-${UPGRADE_FROM_VERSION}-to-${RELEASE_VERSION}-${backup_timestamp}.dump"
  world_backup_url=$(read_key "$INSTALL_DIR/.env" WORKFLOW_POSTGRES_URL 2>/dev/null || true)
  UPGRADE_WORLD_BACKUP_SHA256=
  UPGRADE_BACKUP_SHA256=$(archive_upgrade_database "$backup_name" business) || exit "$?"
  UPGRADE_BACKUP_URI="volume://$LINKSENSE_BACKUP_VOLUME/postgres/$backup_name"
  if [ -n "$world_backup_url" ]; then
    UPGRADE_WORLD_BACKUP_SHA256=$(archive_upgrade_database "${backup_name%.dump}-world.dump" world) || exit "$?"
  fi
  UPGRADE_BACKUP_VERIFIED=true
  log "Validated PostgreSQL backup: $UPGRADE_BACKUP_URI"
  [ -z "${UPGRADE_WORLD_BACKUP_SHA256:-}" ] || log "Validated PostgreSQL World backup: ${UPGRADE_BACKUP_URI%.dump}-world.dump"
}

archive_upgrade_database() {
  backup_name=$1
  backup_database=$2
  backup_export_script='
    umask 077
    temporary_dump=$(mktemp)
    trap '\''rm -f "$temporary_dump"'\'' EXIT HUP INT TERM
    pg_dump --format=custom \
      --compress=6 --no-owner --no-privileges --file="$temporary_dump" "$@"
    checksum=$(sha256sum "$temporary_dump")
    bytes=$(wc -c < "$temporary_dump")
    printf "%s %s\n" "${checksum%% *}" "$bytes"
    cat "$temporary_dump"
  '
  # POSIX sh reports only the last pipeline status. The receiver must not publish
  # even a complete dump if the exporting client subsequently exits with an error.
  backup_export_ok=$(mktemp "$TMP_ROOT/backup-export.XXXXXX")
  set -- --rm --network none --mount "type=volume,src=$LINKSENSE_BACKUP_VOLUME,dst=/backups,volume-nocopy" \
    -e "BACKUP_NAME=$backup_name" --entrypoint /bin/sh "$POSTGRES_IMAGE" -ec
  backup_sha=$(
    {
      if [ "$backup_database" = world ]; then
        world_backup_client 1800 sh -ec "$backup_export_script" sh --no-password --lock-wait-timeout=30s
      else
        compose exec -T postgres sh -ec 'set -- -U "$POSTGRES_USER" -d "$POSTGRES_DB"
'"$backup_export_script"
      fi && printf 'ok\n' > "$backup_export_ok"
    } | docker run -i "$@" '
      umask 077
      mkdir -p /backups/postgres
      chmod 0700 /backups /backups/postgres
      partial_path="/backups/postgres/$BACKUP_NAME.partial"
      set -C
      read -r expected_sha expected_bytes
      exec 3>"$partial_path"
      trap '\''rm -f "$partial_path"'\'' EXIT HUP INT TERM
      cat >&3
      exec 3>&-
      test -s "$partial_path"
      test "$(wc -c < "$partial_path")" -eq "$expected_bytes"
      printf "%s\n" "$expected_sha"
      trap - EXIT HUP INT TERM
    '
  ) || host_fail postgres_backup transfer
  if [ ! -s "$backup_export_ok" ] || ! printf '%s' "$backup_sha" | grep -Eq '^[0-9a-f]{64}$'; then
    docker run "$@" 'rm -f "/backups/postgres/$BACKUP_NAME.partial"' || true
    host_fail postgres_backup export
  fi
  docker run "$@" '
    final_path="/backups/postgres/$BACKUP_NAME"
    partial_path="${final_path}.partial"
    trap '\''rm -f "$partial_path"'\'' EXIT HUP INT TERM
    test -f "$partial_path"
    test ! -L "$partial_path"
    checksum=$(sha256sum "$partial_path")
    test "${checksum%% *}" = "$1"
    pg_restore --file=/dev/null "$partial_path"
    test ! -d "$final_path"
    # Hard-linking within the volume publishes atomically without replacing a prior backup.
    ln "$partial_path" "$final_path"
  ' sh "$backup_sha" || host_fail postgres_backup publish
  printf '%s\n' "$backup_sha"
}

verify_upgrade_backup() {
  if [ "${UPGRADE_WORLD_BACKUP_SHA256+x}" != x ] &&
     [ -n "$(read_key "$INSTALL_DIR/.env" WORKFLOW_POSTGRES_URL 2>/dev/null || true)" ]; then
    fail "The interrupted operation has World settings but no verified World backup record." invalid_config checkpoint
  fi
  backup_name=${UPGRADE_BACKUP_URI##*/}
  printf '%s' "$backup_name" | grep -Eq '^linksense-preupgrade-v[0-9]+\.[0-9]+\.[0-9]+-to-v[0-9]+\.[0-9]+\.[0-9]+-[0-9]{8}T[0-9]{6}Z\.dump$' || \
    fail "The interrupted upgrade contains an invalid backup reference." invalid_config checkpoint
  [ "$UPGRADE_BACKUP_URI" = "volume://$LINKSENSE_BACKUP_VOLUME/postgres/$backup_name" ] || \
    fail "The interrupted upgrade backup belongs to a different Docker volume." invalid_config checkpoint
  case "$backup_name" in
    "linksense-preupgrade-$UPGRADE_FROM_VERSION-to-$RELEASE_VERSION-"*) ;;
    *) host_fail postgres_backup version ;;
  esac
  backup_image=$POSTGRES_IMAGE
  set --
  if [ "${ACTION:-}:${LINKSENSE_CONVERT_CHECK:-false}" = convert:true ]; then
    validate_managed_volume "$LINKSENSE_BACKUP_VOLUME" backups
    pull_image IMAGE_POSTGRES
    backup_image=$IMAGE_POSTGRES
    set -- --pull=never --read-only
  fi
  for backup_database in business world; do
    if [ "$backup_database" = world ]; then
      [ -n "${UPGRADE_WORLD_BACKUP_SHA256:-}" ] || break
      backup_name=${backup_name%.dump}-world.dump
    fi
    backup_sha=$(docker run "$@" --rm --network none \
      --mount "type=volume,src=$LINKSENSE_BACKUP_VOLUME,dst=/backups,readonly,volume-nocopy" \
      --entrypoint /bin/sh "$backup_image" -ec '
        test -f "$1" && test ! -L "$1" || exit 1
        pg_restore --file=/dev/null "$1"
        checksum=$(sha256sum "$1")
        printf "%s\n" "${checksum%% *}"
      ' sh "/backups/postgres/$backup_name") || host_fail postgres_backup read
    printf '%s' "$backup_sha" | grep -Eq '^[0-9a-f]{64}$' || host_fail postgres_backup digest
    if [ "$backup_database" = world ]; then
      [ "$UPGRADE_WORLD_BACKUP_SHA256" = "$backup_sha" ] || host_fail postgres_backup checksum
    else
      # A legacy checkpoint has no digest. Bind it on its next write after a full read.
      [ "${UPGRADE_BACKUP_SHA256-$backup_sha}" = "$backup_sha" ] || host_fail postgres_backup checksum
      UPGRADE_BACKUP_SHA256=$backup_sha
    fi
  done
  # Empty means the source installation did not have World configured.
  UPGRADE_WORLD_BACKUP_SHA256=${UPGRADE_WORLD_BACKUP_SHA256:-}
  UPGRADE_BACKUP_VERIFIED=true
}

write_upgrade_pending() {
  migration_started=$1
  pending_tmp=$INSTALL_DIR/upgrade.pending.tmp.$$
  {
    printf '%s\n' \
      "UPGRADE_FORMAT=1" \
      "UPGRADE_EDITION=$EDITION" \
      "UPGRADE_PLATFORM=$LINKSENSE_PLATFORM" \
      "UPGRADE_FROM_VERSION=$UPGRADE_FROM_VERSION" \
      "UPGRADE_TARGET_VERSION=$RELEASE_VERSION" \
      "UPGRADE_TARGET_MANIFEST_SHA256=$MANIFEST_SHA256" \
      "UPGRADE_BACKUP_URI=$UPGRADE_BACKUP_URI" \
      "UPGRADE_BACKUP_SHA256=$UPGRADE_BACKUP_SHA256" \
      "UPGRADE_MIGRATION_STARTED=$migration_started" \
      "UPGRADE_STARTED_AT=$UPGRADE_STARTED_AT"
    if [ "${UPGRADE_WORLD_BACKUP_SHA256+x}" = x ]; then
      printf 'UPGRADE_WORLD_BACKUP_SHA256=%s\n' "$UPGRADE_WORLD_BACKUP_SHA256"
    fi
    if { [ "${REQUESTED_TELEMETRY_DISABLED:-}" = true ] || [ "${UPGRADE_TELEMETRY_DISABLED:-}" = true ]; } &&
       grep -Fxq '  telemetry-data:' "$TMP_ROOT/resources/compose.common.yml"; then
      printf '%s\n' 'UPGRADE_TELEMETRY_DISABLED=true'
    fi
  } > "$pending_tmp"
  chmod 0600 "$pending_tmp"
  mv "$pending_tmp" "$INSTALL_DIR/upgrade.pending"
}

upgrade_management_paths_safe() {
  [ ! -L "$INSTALL_DIR/bin" ] || return 1
  [ ! -e "$INSTALL_DIR/bin" ] || [ -d "$INSTALL_DIR/bin" ] || return 1
  for managed_script in $UPGRADE_PREVIOUS_BIN_FILES; do
    [ ! -L "$INSTALL_DIR/$managed_script" ] || return 1
    [ ! -e "$INSTALL_DIR/$managed_script" ] || [ -f "$INSTALL_DIR/$managed_script" ] || return 1
  done
}

snapshot_upgrade_configuration() {
  UPGRADE_PREVIOUS_DIR=$TMP_ROOT/previous
  UPGRADE_PREVIOUS_EDITION=$EDITION
  target_edition=$EDITION
  if [ "$ACTION" = convert ]; then target_edition=$LINKSENSE_CONVERT_TO; fi
  UPGRADE_PREVIOUS_BIN_FILES=$(management_script_paths "$target_edition")
  upgrade_management_paths_safe || host_fail invalid_config "$INSTALL_DIR/bin"
  mkdir -p "$UPGRADE_PREVIOUS_DIR/bin"
  for current_file in .env LICENSE LICENSE-EXCEPTIONS.md ATTRIBUTION.md TRADEMARK.md NOTICE THIRD-PARTY-NOTICES.md compose.common.yml "compose.$EDITION.yml" gateway.conf.template release-manifest.env release-manifest.env.sha256 $UPGRADE_PREVIOUS_BIN_FILES; do
    [ ! -f "$INSTALL_DIR/$current_file" ] || cp -p "$INSTALL_DIR/$current_file" "$UPGRADE_PREVIOUS_DIR/$current_file"
  done
}

wait_for_health() {
  host_text awaiting_health >&2
  attempts=0
  health_deadline=$(($(date +%s) + 400))
  local_health_url="http://127.0.0.1:$HTTP_PORT/api/v1/system/health/ready"
  while [ "$attempts" -lt 60 ] && [ "$(date +%s)" -lt "$health_deadline" ]; do
    if curl --noproxy '*' --connect-timeout 3 --max-time 5 -fsS "$local_health_url" >/dev/null 2>&1 && \
      curl --noproxy '*' --connect-timeout 3 --max-time 5 -fsS "http://127.0.0.1:$HTTP_PORT/" >/dev/null 2>&1; then
      if [ "$EDITION" = full ]; then
        if ! compose_bounded 10 exec -T elasticsearch curl --max-time 5 -fsS -u "$ELASTICSEARCH_ROOT_USERNAME:$ELASTICSEARCH_ROOT_PASSWORD" http://127.0.0.1:9200/_cluster/health >/dev/null 2>&1 || \
          ! compose_bounded 10 exec -T docling-api python -c 'import os,urllib.request; r=urllib.request.Request("http://127.0.0.1:5001/ready",headers={"X-Api-Key":os.environ["DOCLING_SERVE_API_KEY"]}); urllib.request.urlopen(r,timeout=5).read()' >/dev/null 2>&1; then
          attempts=$((attempts + 1))
          sleep 5
          continue
        fi
      fi
      if host_service_snapshot readiness >/dev/null; then
        verify_service_stability
        return 0
      fi
    fi
    attempts=$((attempts + 1))
    sleep 5
  done
  compose ps >&2 || true
  host_fail stability readiness_deadline
}

run_full_release_probe() {
  [ "$EDITION" = full ] || return 0
  probe_output=$TMP_ROOT/full-release-probe.log
  rm -f "$TMP_ROOT/full-probe-failure.code"
  probe_rc=0
  compose_bounded 900 exec -T api node dist/release/full-installation-probe.js >"$probe_output" 2>&1 || probe_rc=$?
  if [ "$probe_rc" -ne 0 ]; then
    if [ "${ACTION:-}" = install ] && host_transfer_cancelled; then exit 130; fi
    probe_stage=$(LC_ALL=C sed -n 's/^FULL_PROBE_FAILURE stage=\([a-z_]\{1,32\}\) code=[A-Z0-9_]\{1,64\}$/\1/p' "$probe_output" 2>/dev/null | tail -n 1)
    probe_code=$(LC_ALL=C sed -n 's/^FULL_PROBE_FAILURE stage=[a-z_]\{1,32\} code=\([A-Z0-9_]\{1,64\}\)$/\1/p' "$probe_output" 2>/dev/null | tail -n 1)
    case "$probe_stage" in
      contract|ocr_submit|ocr_poll|ocr_result|ocr_verify|hybrid_chunker|unknown) ;;
      *) probe_stage=unknown ;;
    esac
    case "$probe_code" in
      ''|*[!A-Z0-9_]*) probe_code= ;;
    esac
    if [ -n "$probe_code" ]; then
      printf '%s\n' "$probe_code" > "$TMP_ROOT/full-probe-failure.code" 2>/dev/null || true
      fail "Full release probe failed (stage=$probe_stage, code=$probe_code). Inspect Docling and API service logs for details." probe
    fi
    fail "Full release probe failed. Inspect the Docling and API service logs." probe
  fi
  grep -Fx 'Full release probe passed.' "$probe_output" >/dev/null || fail "Full release probe exited without completing its checks." probe
  if [ "${LINKSENSE_MANAGER_EVENTS:-}" = 1 ]; then host_event probe full; fi
  log "Full release probe passed."
}

write_pending_state() {
  timestamp=$(date -u '+%Y-%m-%dT%H:%M:%SZ')
  STATE_STARTED_AT=$timestamp
  STATE_COMMON_VOLUME_LABELS=1
  pending_tmp=$INSTALL_DIR/install.pending.tmp.$$
  {
    printf '%s\n' 'STATE_COMMON_VOLUME_LABELS=1'
    if [ "${REQUESTED_TELEMETRY_DISABLED:-}" = true ]; then printf '%s\n' 'STATE_TELEMETRY_DISABLED=true'; fi
    if [ "$EDITION" = full ]; then
      STATE_FULL_VOLUME_LABELS=1
      printf '%s\n' 'STATE_FULL_VOLUME_LABELS=1'
    fi
    printf '%s\n' \
      "STATE_FORMAT=2" \
      "STATE_EDITION=$EDITION" \
      "STATE_PLATFORM=$LINKSENSE_PLATFORM" \
      "STATE_RELEASE_VERSION=$RELEASE_VERSION" \
      "STATE_MANIFEST_SHA256=$MANIFEST_SHA256" \
      "STATE_STARTED_AT=$timestamp"
  } > "$pending_tmp"
  chmod 0600 "$pending_tmp"
  mv "$pending_tmp" "$INSTALL_DIR/install.pending"
}

write_success_state() {
  installed_at=$1
  timestamp=$(date -u '+%Y-%m-%dT%H:%M:%SZ')
  state_tmp=$INSTALL_DIR/install-state.env.tmp.$$
  case "$EDITION" in
    core) edition_compose_sha=$RESOURCE_COMPOSE_CORE_SHA256 ;;
    full) edition_compose_sha=$RESOURCE_COMPOSE_FULL_SHA256 ;;
  esac
  volumes_csv=
  for volume in $(required_volumes); do
    if [ -n "$volumes_csv" ]; then volumes_csv="$volumes_csv,$volume"; else volumes_csv=$volume; fi
  done
  if [ "$EDITION" = core ] && [ "$ACTION" != install ]; then
    for volume in $(recorded_full_volumes); do volumes_csv="$volumes_csv,$volume"; done
  fi
  if [ "${TARGET_SUPPORTS_TELEMETRY:-false}" = true ]; then volumes_csv="$volumes_csv,linksense-telemetry"; fi
  networks_csv=
  for network in $(required_networks); do
    if [ -n "$networks_csv" ]; then networks_csv="$networks_csv,$network"; else networks_csv=$network; fi
  done
  {
    printf '%s\n' \
      "STATE_FORMAT=2" \
      "STATE_EDITION=$EDITION" \
      "STATE_PLATFORM=$LINKSENSE_PLATFORM" \
      "STATE_RELEASE_VERSION=$RELEASE_VERSION" \
      "STATE_RELEASE_MANIFEST_FORMAT=$MANIFEST_FORMAT" \
      "STATE_MANIFEST_SHA256=$MANIFEST_SHA256" \
      "STATE_INSTALL_DIR=$INSTALL_DIR" \
      "STATE_ENV_FILE=$INSTALL_DIR/.env" \
      "STATE_HTTP_PORT=$HTTP_PORT" \
      "STATE_RELEASE_BASE_URL=$RELEASE_RESOURCE_BASE" \
      "STATE_COMPOSE_COMMON_SHA256=$RESOURCE_COMPOSE_COMMON_SHA256" \
      "STATE_COMPOSE_EDITION_SHA256=$edition_compose_sha" \
      "STATE_GATEWAY_CONFIG_SHA256=$RESOURCE_GATEWAY_SHA256" \
      "STATE_INSTALLED_AT=$installed_at" \
      "STATE_LAST_SUCCESS_AT=$timestamp" \
      "STATE_LINKSENSE_API_IMAGE=$IMAGE_LINKSENSE_API" \
      "STATE_LINKSENSE_WEB_IMAGE=$IMAGE_LINKSENSE_WEB" \
      "STATE_LINKSENSE_MIGRATE_IMAGE=$IMAGE_LINKSENSE_MIGRATE" \
      "STATE_LINKSENSE_RUNNER_IMAGE=$IMAGE_LINKSENSE_RUNNER" \
      "STATE_LINKSENSE_WORKER_IMAGE=$IMAGE_LINKSENSE_WORKER" \
      "STATE_POSTGRES_IMAGE=$IMAGE_POSTGRES" \
      "STATE_REDIS_IMAGE=$IMAGE_REDIS" \
      "STATE_MINIO_IMAGE=$IMAGE_MINIO" \
      "STATE_MINIO_CLIENT_IMAGE=$IMAGE_MINIO_CLIENT" \
      "STATE_BUSYBOX_IMAGE=$IMAGE_BUSYBOX" \
      "STATE_GATEWAY_IMAGE=$IMAGE_GATEWAY" \
      "STATE_DATA_VOLUMES=$volumes_csv" \
      "STATE_NETWORKS=$networks_csv"
    if [ "${STATE_COMMON_VOLUME_LABELS:-}" = 1 ]; then printf '%s\n' 'STATE_COMMON_VOLUME_LABELS=1'; fi
    if [ "${STATE_FULL_VOLUME_LABELS:-}" = 1 ]; then printf '%s\n' 'STATE_FULL_VOLUME_LABELS=1'; fi
    if [ "$EDITION" = full ]; then
      printf '%s\n' \
        "STATE_ELASTICSEARCH_IMAGE=$IMAGE_ELASTICSEARCH" \
        "STATE_DOCLING_IMAGE=$IMAGE_DOCLING" \
        "STATE_TOKENIZER_REVISION=$TOKENIZER_REVISION"
    fi
    if [ "$ACTION" = upgrade ]; then
      printf '%s\n' \
        "STATE_PREVIOUS_RELEASE_VERSION=$UPGRADE_FROM_VERSION" \
        "STATE_LAST_UPGRADE_BACKUP_URI=$UPGRADE_BACKUP_URI" \
        "STATE_LAST_UPGRADE_AT=$timestamp"
    fi
    if [ "$ACTION" = convert ]; then
      printf '%s\n' \
        "STATE_PREVIOUS_EDITION=$CONVERT_FROM_EDITION" \
        "STATE_LAST_CONVERSION_BACKUP_URI=$UPGRADE_BACKUP_URI" \
        "STATE_LAST_CONVERSION_AT=$timestamp"
    fi
    if [ "$ACTION" != upgrade ] && [ "$ACTION" != install ] &&
       [ -n "${STATE_PREVIOUS_RELEASE_VERSION:-}" ] &&
       [ -n "${STATE_LAST_UPGRADE_BACKUP_URI:-}" ] &&
       [ -n "${STATE_LAST_UPGRADE_AT:-}" ]; then
      printf '%s\n' \
        "STATE_PREVIOUS_RELEASE_VERSION=$STATE_PREVIOUS_RELEASE_VERSION" \
        "STATE_LAST_UPGRADE_BACKUP_URI=$STATE_LAST_UPGRADE_BACKUP_URI" \
        "STATE_LAST_UPGRADE_AT=$STATE_LAST_UPGRADE_AT"
    fi
    if [ "$ACTION" != convert ] && [ "$ACTION" != install ] &&
       [ -n "${STATE_PREVIOUS_EDITION:-}" ] &&
       [ -n "${STATE_LAST_CONVERSION_BACKUP_URI:-}" ] &&
       [ -n "${STATE_LAST_CONVERSION_AT:-}" ]; then
      printf '%s\n' \
        "STATE_PREVIOUS_EDITION=$STATE_PREVIOUS_EDITION" \
        "STATE_LAST_CONVERSION_BACKUP_URI=$STATE_LAST_CONVERSION_BACKUP_URI" \
        "STATE_LAST_CONVERSION_AT=$STATE_LAST_CONVERSION_AT"
    fi
    [ -z "${STATE_LAST_PORT_CHANGE_AT:-}" ] || printf '%s\n' "STATE_LAST_PORT_CHANGE_AT=$STATE_LAST_PORT_CHANGE_AT"
  } > "$state_tmp"
  chmod 0600 "$state_tmp"
  mv "$state_tmp" "$INSTALL_DIR/install-state.env"
  rm -f "$INSTALL_DIR/install.pending"
  rm -f "$INSTALL_DIR/upgrade.pending"
}

load_runtime_env() {
  runtime_state_format=${1:-2}
  verify_private_file "$INSTALL_DIR/.env" "The protected environment file"
  load_strict_env "$INSTALL_DIR/.env" runtime
  runtime_cpu_mode=${LINKSENSE_CPU_QUOTA_MODE:-strict}
  LINKSENSE_CPU_QUOTA_MODE=${HOST_CPU_QUOTA_MODE:-${LINKSENSE_CPU_QUOTA_MODE:-strict}}
  if [ "$runtime_cpu_mode" != "$LINKSENSE_CPU_QUOTA_MODE" ]; then
    unset LINKSENSE_DOCLING_API_CPUS LINKSENSE_DOCLING_WORKER_CPUS
    if [ "$EDITION:$LINKSENSE_CPU_QUOTA_MODE" = full:strict ]; then
      runtime_cpu_count=$(docker info --format '{{.NCPU}}')
      case "$runtime_cpu_count" in ''|*[!0-9]*|0) host_fail invalid_config Docker_NCPU ;; esac
      LINKSENSE_DOCLING_API_CPUS=1
      LINKSENSE_DOCLING_WORKER_CPUS=4
      if [ "$runtime_cpu_count" -lt 4 ]; then LINKSENSE_DOCLING_WORKER_CPUS=$runtime_cpu_count; fi
    fi
  fi
  host_cpu_mode
  require_loaded_keys COMPOSE_PROJECT_NAME LINKSENSE_EDITION LINKSENSE_VERSION LINKSENSE_PUBLIC_BASE_URL LINKSENSE_PUBLIC_SCHEME POSTGRES_PASSWORD REDIS_PASSWORD LINKSENSE_JWT_SECRET LINKSENSE_INITIALIZATION_TOKEN LINKSENSE_LOGIN_RATE_LIMIT_HMAC_SECRET LINKSENSE_PASSWORD_RESET_RATE_LIMIT_HMAC_SECRET LINKSENSE_CREDENTIAL_MASTER_KEY LINKSENSE_RUNNER_SHARED_SECRET MINIO_ROOT_PASSWORD MINIO_SECRET_KEY
  [ "$COMPOSE_PROJECT_NAME" = linksense ] || host_fail invalid_config COMPOSE_PROJECT_NAME
  if [ "$runtime_state_format" = 1 ]; then
    [ "$HOST_OS:$docker_platform" = Linux:linux-amd64 ] || fail "Legacy v0.1.0 installations can only be upgraded on their original Linux amd64 platform." invalid_config platform
    LINKSENSE_PLATFORM=$docker_platform
    LINKSENSE_DOCKER_SOCKET_SOURCE=${docker_endpoint#unix://}
    LINKSENSE_DOCKER_SOCKET_PATH=/var/run/docker.sock
  else
    require_loaded_keys LINKSENSE_PLATFORM LINKSENSE_DOCKER_SOCKET_SOURCE LINKSENSE_DOCKER_SOCKET_PATH
    [ "$LINKSENSE_PLATFORM" = "$docker_platform" ] || fail "The installed runtime targets $LINKSENSE_PLATFORM, but the active Docker Engine is $docker_platform." invalid_config platform
    if [ "$HOST_OS" = Darwin ]; then
      expected_docker_socket_source=/var/run/docker.sock
    else
      expected_docker_socket_source=${docker_endpoint#unix://}
    fi
    [ "$LINKSENSE_DOCKER_SOCKET_SOURCE" = "$expected_docker_socket_source" ] || fail "The installed runtime belongs to a different Docker socket." invalid_config docker_context
    [ "$LINKSENSE_DOCKER_SOCKET_PATH" = /var/run/docker.sock ] || fail "The installed runtime contains an unsupported Docker socket target." invalid_config docker_context
  fi
  for required_secret in POSTGRES_PASSWORD REDIS_PASSWORD LINKSENSE_JWT_SECRET LINKSENSE_LOGIN_RATE_LIMIT_HMAC_SECRET LINKSENSE_PASSWORD_RESET_RATE_LIMIT_HMAC_SECRET LINKSENSE_CREDENTIAL_MASTER_KEY LINKSENSE_RUNNER_SHARED_SECRET LINKSENSE_INITIALIZATION_TOKEN MINIO_ROOT_PASSWORD MINIO_SECRET_KEY; do
    eval "secret_value=\${$required_secret:-}"
    [ -n "$secret_value" ] || fail "Required secret $required_secret is missing. Restore the environment file from backup." invalid_config saved_state
  done
  if [ "$EDITION" = full ]; then
    check_full_bindings
    require_loaded_keys ELASTICSEARCH_ROOT_PASSWORD ELASTICSEARCH_PASSWORD DOCLING_SERVE_API_KEY
    for required_secret in ELASTICSEARCH_ROOT_PASSWORD ELASTICSEARCH_PASSWORD DOCLING_SERVE_API_KEY; do
      eval "secret_value=\${$required_secret:-}"
      [ -n "$secret_value" ] || fail "Required Full secret $required_secret is missing. Restore the environment file from backup." invalid_config saved_state
    done
  fi
  validate_http_origin "${LINKSENSE_PUBLIC_BASE_URL:-}"
  case "$LINKSENSE_PUBLIC_BASE_URL:$LINKSENSE_PUBLIC_SCHEME" in
    https://*:https|http://*:http) ;;
    *) fail "The installed public URL and scheme do not match." invalid_config public_url ;;
  esac
  DIAGNOSTICS_READY=true
}

read_install_checkpoint() {
  verify_private_file "$INSTALL_DIR/install.pending" "The interrupted installation state"
  load_strict_env "$INSTALL_DIR/install.pending" state
  require_loaded_keys STATE_FORMAT STATE_EDITION STATE_PLATFORM STATE_RELEASE_VERSION STATE_MANIFEST_SHA256 STATE_STARTED_AT
  [ "$STATE_FORMAT:$STATE_EDITION:$STATE_PLATFORM" = "2:$EDITION:$LINKSENSE_PLATFORM" ] &&
    printf '%s' "$STATE_RELEASE_VERSION" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$' &&
    printf '%s' "$STATE_MANIFEST_SHA256" | grep -Eq '^[0-9a-f]{64}$' || host_fail invalid_config install.pending
}

# Select the interrupted operation only under the installation lock. The
# selected action still verifies the complete state, manifest and backup.
resolve_manager_target() {
  manager_state=$INSTALL_DIR/install-state.env
  manager_fresh=$INSTALL_DIR/install.pending
  manager_pending=$INSTALL_DIR/upgrade.pending
  if [ "$ACTION" = resume ]; then
    if [ -e "$manager_fresh" ] || [ -L "$manager_fresh" ]; then
      [ ! -e "$manager_state" ] && [ ! -L "$manager_state" ] &&
        [ ! -e "$manager_pending" ] && [ ! -L "$manager_pending" ] || host_fail invalid_config conflicting_checkpoints
      verify_private_file "$manager_fresh" install.pending
      EDITION=$(read_key "$manager_fresh" STATE_EDITION) || host_fail invalid_config install.pending
      ACTION=install
      host_event stage 1 7
    else
      [ -f "$manager_pending" ] && ! host_completed_checkpoint "$INSTALL_DIR" || fail "No pending operation." no_checkpoint
      verify_private_file "$manager_state" install-state.env
      verify_private_file "$manager_pending" upgrade.pending
      manager_previous=$(read_key "$manager_state" STATE_EDITION) || host_fail invalid_config install-state.env
      EDITION=$(read_key "$manager_pending" UPGRADE_EDITION) || host_fail invalid_config upgrade.pending
      if [ "$manager_previous" = "$EDITION" ]; then
        ACTION=upgrade
      else
        ACTION=convert
        LINKSENSE_CONVERT_TO=$EDITION
      fi
      host_event stage 1 9
    fi
  elif [ "$ACTION" = repair ]; then
    verify_private_file "$manager_state" install-state.env
    EDITION=$(read_key "$manager_state" STATE_EDITION) || host_fail invalid_config install-state.env
  fi
  case "$EDITION" in core|full) ;; *) host_fail invalid_config edition ;; esac
  PROGRAM="LinkSense $EDITION $ACTION"
  case "$ACTION" in
    repair|convert)
      verify_private_file "$manager_state" install-state.env
      if [ -z "${LINKSENSE_RELEASE_BASE_URL:-}" ]; then
        LINKSENSE_RELEASE_BASE_URL=$(read_key "$manager_state" STATE_RELEASE_BASE_URL) || LINKSENSE_RELEASE_BASE_URL=
      fi ;;
  esac
}

select_pending_release() {
  [ -z "${LINKSENSE_VERSION:-}" ] && [ ! -e "$INSTALL_DIR/install-state.env" ] &&
    [ -f "$INSTALL_DIR/install.pending" ] || return 0
  read_install_checkpoint
  RELEASE_SELECTOR=$STATE_RELEASE_VERSION
}

diagnose_install() {
  validate_install_dir
  if [ -f "$INSTALL_DIR/install-state.env" ]; then
    verify_private_file "$INSTALL_DIR/install-state.env" "The installation state"
    if { [ -e "$INSTALL_DIR/upgrade.pending" ] || [ -L "$INSTALL_DIR/upgrade.pending" ]; } &&
      ! host_completed_checkpoint "$INSTALL_DIR"; then host_text operation_pending; fi
    printf '%s\n' 'linksense diagnose'
    return
  fi
  read_install_checkpoint
  host_text install_incomplete "$STATE_EDITION" "$STATE_RELEASE_VERSION"
  printf 'LINKSENSE_INSTALL_DIR=%s\nLINKSENSE_VERSION=%s\n' "$INSTALL_DIR" "$STATE_RELEASE_VERSION"
  if [ -f "$INSTALL_DIR/install-failure.env" ]; then
    verify_private_file "$INSTALL_DIR/install-failure.env" install-failure.env
    LC_ALL=C grep -E '^(FAILED_STAGE=[1-7]|ELAPSED_SECONDS=[0-9]+|EXIT_CODE=[0-9]{1,3}|FAILED_REASON_CODE=[A-Z0-9_]{1,64})$' "$INSTALL_DIR/install-failure.env" || true
  fi
}

install_action() {
  log_stage "Stage 3/7: validate installation identity, configuration, and container runtime."
  state_file=$INSTALL_DIR/install-state.env
  if [ -f "$state_file" ]; then
    verify_private_file "$state_file" "The installation state"
    load_strict_env "$state_file" state
    require_loaded_keys STATE_FORMAT STATE_EDITION STATE_PLATFORM STATE_RELEASE_VERSION STATE_MANIFEST_SHA256 STATE_INSTALL_DIR STATE_INSTALLED_AT
    [ "$STATE_FORMAT" = 2 ] || fail "Unsupported installation state format." invalid_config saved_state
    [ "$STATE_EDITION" = "$EDITION" ] || fail "This host contains a $STATE_EDITION installation; edition conversion is not supported by install scripts." invalid_config edition
    [ "$STATE_PLATFORM" = "$LINKSENSE_PLATFORM" ] || fail "This installation targets $STATE_PLATFORM, not $LINKSENSE_PLATFORM." invalid_config platform
    [ "$STATE_RELEASE_VERSION" = "$RELEASE_VERSION" ] || fail "Version $STATE_RELEASE_VERSION is already installed; install scripts do not upgrade or downgrade." invalid_config version
    [ "$STATE_MANIFEST_SHA256" = "$MANIFEST_SHA256" ] || fail "The installed manifest does not match the requested immutable release." invalid_config checksum
    [ "$STATE_INSTALL_DIR" = "$INSTALL_DIR" ] || host_fail invalid_config STATE_INSTALL_DIR
    if { [ -e "$INSTALL_DIR/upgrade.pending" ] || [ -L "$INSTALL_DIR/upgrade.pending" ]; } &&
      ! host_completed_checkpoint "$INSTALL_DIR"; then host_fail operation_pending; fi
    load_runtime_env
    [ "$LINKSENSE_VERSION:$LINKSENSE_EDITION" = "$RELEASE_VERSION:$EDITION" ] || host_fail invalid_config installation_identity
    if curl --noproxy '*' --connect-timeout 3 --max-time 5 -fsS "http://127.0.0.1:$HTTP_PORT/api/v1/system/health/ready" >/dev/null 2>&1 &&
      curl --noproxy '*' --connect-timeout 3 --max-time 5 -fsS "http://127.0.0.1:$HTTP_PORT/" >/dev/null 2>&1 &&
      host_service_snapshot >/dev/null; then
      log "$EDITION $RELEASE_VERSION is already installed and healthy at $LINKSENSE_PUBLIC_BASE_URL."
      return
    fi
    fail "The same version is installed but unhealthy. Run repair-$EDITION.sh." invalid_config unhealthy
  fi

  if [ -d "$INSTALL_DIR" ] && [ ! -f "$INSTALL_DIR/install.pending" ]; then
    fail "$INSTALL_DIR already exists without a trusted LinkSense install state. Move it aside or choose a different LINKSENSE_INSTALL_DIR." invalid_config missing_state
  fi
  if [ -f "$INSTALL_DIR/install.pending" ]; then
    read_install_checkpoint
    [ "$STATE_RELEASE_VERSION" = "$RELEASE_VERSION" ] || fail "An interrupted $STATE_RELEASE_VERSION installation exists." invalid_config checkpoint
    [ "$STATE_MANIFEST_SHA256" = "$MANIFEST_SHA256" ] || fail "The interrupted installation belongs to a different release manifest." invalid_config checksum
    load_runtime_env
    [ "$LINKSENSE_VERSION:$LINKSENSE_EDITION" = "$RELEASE_VERSION:$EDITION" ] || host_fail invalid_config installation_identity
    validate_resource_budget
    installed_at=$STATE_STARTED_AT
    install_fresh=false
  else
    verify_fresh_targets
    install_fresh=true
  fi
  if [ "${1:-}" = --plan ]; then
    # Docker Desktop needs a container to read its VM's available memory.
    if [ "$install_fresh" = true ] && [ "$HOST_OS" = Linux ]; then configure_fresh_resources; fi
    check_release_storage --plan
    return
  fi
  if [ "$install_fresh" = true ]; then
    # Publish the protected environment and its checkpoint in one same-filesystem rename.
    # A failed validation must not leave a directory that prevents the next attempt.
    install_target=${INSTALL_DIR%/}
    INSTALL_STAGING_DIR=$(mktemp -d "$install_target.init.XXXXXXXX")
    INSTALL_DIR=$INSTALL_STAGING_DIR
    write_env
    write_pending_state
    installed_at=$STATE_STARTED_AT
    load_runtime_env
    INSTALL_DIR=$install_target
    [ ! -e "$INSTALL_DIR" ] && [ ! -L "$INSTALL_DIR" ] || host_fail invalid_config install_directory_changed
    if [ "$(uname -s)" = Darwin ]; then
      mv -nh "$INSTALL_STAGING_DIR" "$INSTALL_DIR"
    else
      mv -nT "$INSTALL_STAGING_DIR" "$INSTALL_DIR"
    fi
    [ ! -d "$INSTALL_STAGING_DIR" ] && [ -f "$INSTALL_DIR/install.pending" ] || host_fail invalid_config install_directory_changed
    INSTALL_STAGING_DIR=
  fi
  INSTALL_CHECKPOINT_READY=true
  fetch_release_resources
  install_resources
  pull_images
  log_stage "Stage 5/7: prepare persistent volumes."
  create_install_volumes
  log_stage "Stage 6/7: start services and run readiness checks."
  host_text creating_services >&2
  start_stack
  wait_for_health
  log_stage "Stage 7/7: record the verified installation state."
  activate_management_cli
  host_save_tools
  write_success_state "$installed_at"
  rm -f "$INSTALL_DIR/install-failure.env"
  log "Installed LinkSense $EDITION $RELEASE_VERSION successfully."
  print_stage_timings
  write_stage_timings
  host_text baseline
  log "Install directory: $INSTALL_DIR"
  log "Diagnostics: cd $INSTALL_DIR && docker compose --env-file .env -f compose.common.yml -f compose.$EDITION.yml ps"
  print_initialization_credential
  open_public_url
}

repair_action() {
  log_stage "Stage 2/7: load the trusted installation identity."
  if [ -e "$INSTALL_DIR/upgrade.pending" ] || [ -L "$INSTALL_DIR/upgrade.pending" ]; then
    host_text operation_pending >&2
    return 1
  fi
  state_file=$INSTALL_DIR/install-state.env
  [ -f "$state_file" ] || fail "No trusted installation state exists at $state_file; repair will not guess an instance identity." invalid_config missing_state
  verify_private_file "$state_file" "The installation state"
  load_strict_env "$state_file" state
  require_loaded_keys STATE_FORMAT STATE_EDITION STATE_PLATFORM STATE_RELEASE_VERSION STATE_MANIFEST_SHA256 STATE_INSTALL_DIR STATE_INSTALLED_AT
  [ "$STATE_FORMAT" = 2 ] || fail "Unsupported installation state format." invalid_config saved_state
  [ "$STATE_EDITION" = "$EDITION" ] || fail "This is a $STATE_EDITION installation; use repair-$STATE_EDITION.sh." invalid_config edition
  [ "$STATE_PLATFORM" = "$LINKSENSE_PLATFORM" ] || fail "This installation targets $STATE_PLATFORM, not $LINKSENSE_PLATFORM." invalid_config platform
  state_release=$STATE_RELEASE_VERSION
  state_manifest=$STATE_MANIFEST_SHA256
  [ "$STATE_INSTALL_DIR" = "$INSTALL_DIR" ] || fail "The installation state belongs to $STATE_INSTALL_DIR, not $INSTALL_DIR." invalid_config saved_state
  load_runtime_env
  [ "$LINKSENSE_EDITION" = "$EDITION" ] || fail "The environment edition does not match the trusted installation state." invalid_config saved_state
  validate_resource_budget
  [ "$LINKSENSE_VERSION" = "$state_release" ] || fail "The environment version does not match the trusted installation state." invalid_config saved_state
  log_stage "Stage 3/7: verify persistent data and immutable release metadata."
  verify_existing_volumes

  RELEASE_SELECTOR=$state_release
  fetch_manifest "$(release_base)"
  [ "$MANIFEST_SHA256" = "$state_manifest" ] || fail "The published manifest no longer matches the installed immutable version." invalid_config checksum
  if [ "$EDITION:${RESOURCE_HOST_ADAPTATION_FORMAT:-0}" = full:1 ]; then configure_full_resources; fi
  check_full_cpu
  fetch_release_resources
  log_stage "Stage 4/7: download immutable images and edition assets."
  pull_release_images
  verify_existing_volumes
  log_stage "Stage 5/7: repair edition assets without replacing data volumes."
  write_and_activate_runtime_env
  install_resources
  compose config --quiet
  publish_tokenizer
  ensure_full_host_map_count
  log_stage "Stage 6/7: recreate services and run readiness checks."
  start_stack
  wait_for_health
  run_full_release_probe
  log_stage "Stage 7/7: record the verified repair state."
  activate_management_cli
  host_save_tools
  write_success_state "$STATE_INSTALLED_AT"
  log "Repaired LinkSense $EDITION $state_release successfully without changing secrets or data volumes."
  print_stage_timings
  write_stage_timings
  host_text baseline
  log "Open: $LINKSENSE_PUBLIC_BASE_URL"
}

load_upgrade_checkpoint() {
  UPGRADE_PENDING_EXISTED=true
  verify_private_file "$INSTALL_DIR/upgrade.pending" "The interrupted upgrade state"
  load_strict_env "$INSTALL_DIR/upgrade.pending" upgrade
  require_loaded_keys UPGRADE_FORMAT UPGRADE_EDITION UPGRADE_PLATFORM UPGRADE_FROM_VERSION UPGRADE_TARGET_VERSION UPGRADE_TARGET_MANIFEST_SHA256 UPGRADE_BACKUP_URI UPGRADE_MIGRATION_STARTED UPGRADE_STARTED_AT
  [ "$UPGRADE_FORMAT" = 1 ] && [ "$UPGRADE_EDITION" = "$1" ] &&
    [ "$UPGRADE_PLATFORM" = "$LINKSENSE_PLATFORM" ] && [ "$UPGRADE_FROM_VERSION" = "$STATE_RELEASE_VERSION" ] ||
    host_fail invalid_config upgrade.pending
  case "$UPGRADE_MIGRATION_STARTED" in true|false) ;; *) host_fail invalid_config UPGRADE_MIGRATION_STARTED ;; esac
  printf '%s' "$UPGRADE_STARTED_AT" | grep -Eq '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$' || host_fail invalid_config UPGRADE_STARTED_AT
  printf '%s' "$UPGRADE_TARGET_VERSION" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$' || host_fail invalid_config UPGRADE_TARGET_VERSION
  printf '%s' "$UPGRADE_TARGET_MANIFEST_SHA256" | grep -Eq '^[a-f0-9]{64}$' || host_fail invalid_config UPGRADE_TARGET_MANIFEST_SHA256
  if [ "${UPGRADE_BACKUP_SHA256+x}" = x ]; then
    printf '%s' "$UPGRADE_BACKUP_SHA256" | grep -Eq '^[a-f0-9]{64}$' || host_fail invalid_config UPGRADE_BACKUP_SHA256
  fi
  if [ "${UPGRADE_WORLD_BACKUP_SHA256+x}" = x ]; then
    [ -n "${UPGRADE_BACKUP_SHA256:-}" ] || host_fail invalid_config UPGRADE_WORLD_BACKUP_SHA256
    if [ -n "$UPGRADE_WORLD_BACKUP_SHA256" ]; then
      printf '%s' "$UPGRADE_WORLD_BACKUP_SHA256" | grep -Eq '^[a-f0-9]{64}$' || host_fail invalid_config UPGRADE_WORLD_BACKUP_SHA256
    fi
  fi
  if [ "$ACTION" = convert ]; then
    [ "$UPGRADE_TARGET_VERSION" = "$STATE_RELEASE_VERSION" ] || host_fail invalid_config UPGRADE_TARGET_VERSION
  elif [ "${RELEASE_SELECTOR:-latest}" != latest ] && [ "$RELEASE_SELECTOR" != "$UPGRADE_TARGET_VERSION" ]; then
    host_fail invalid_config UPGRADE_TARGET_VERSION
  fi
  RELEASE_SELECTOR=$UPGRADE_TARGET_VERSION
}

upgrade_action() {
  log_stage "Stage 2/9: load the trusted installation identity."
  state_file=$INSTALL_DIR/install-state.env
  [ -f "$state_file" ] || fail "No trusted installation state exists at $state_file; upgrade will not guess an instance identity." invalid_config missing_state
  verify_private_file "$state_file" "The installation state"
  load_strict_env "$state_file" state
  require_loaded_keys STATE_FORMAT STATE_EDITION STATE_RELEASE_VERSION STATE_MANIFEST_SHA256 STATE_INSTALL_DIR STATE_INSTALLED_AT
  case "$STATE_FORMAT" in
    1)
      [ "$STATE_RELEASE_VERSION" = v0.1.0 ] || fail "Only the published v0.1.0 installation state can be upgraded from format 1." invalid_config saved_state
      [ "$LINKSENSE_PLATFORM" = linux-amd64 ] || fail "The v0.1.0 installation state belongs to Linux amd64." invalid_config platform
      ;;
    2)
      require_loaded_keys STATE_PLATFORM
      [ "$STATE_PLATFORM" = "$LINKSENSE_PLATFORM" ] || fail "This installation targets $STATE_PLATFORM, not $LINKSENSE_PLATFORM." invalid_config platform
      ;;
    *) fail "Unsupported installation state format." invalid_config saved_state ;;
  esac
  [ "$STATE_EDITION" = "$EDITION" ] || fail "The trusted installation edition changed while upgrade was starting." invalid_config saved_state
  [ "$STATE_INSTALL_DIR" = "$INSTALL_DIR" ] || fail "The installation state belongs to $STATE_INSTALL_DIR, not $INSTALL_DIR." invalid_config saved_state
  UPGRADE_FROM_VERSION=$STATE_RELEASE_VERSION
  UPGRADE_INSTALLED_AT=$STATE_INSTALLED_AT
  UPGRADE_PREVIOUS_TOKENIZER_REVISION=${STATE_TOKENIZER_REVISION:-}
  current_manifest_sha=$STATE_MANIFEST_SHA256

  if [ -e "$INSTALL_DIR/upgrade.pending" ] || [ -L "$INSTALL_DIR/upgrade.pending" ]; then
    load_upgrade_checkpoint "$EDITION"
  fi

  load_runtime_env "$STATE_FORMAT"
  [ "$LINKSENSE_EDITION" = "$EDITION" ] || host_fail invalid_config LINKSENSE_EDITION
  runtime_version=$LINKSENSE_VERSION
  if [ "$UPGRADE_PENDING_EXISTED" = true ]; then
    case "$runtime_version" in
      "$UPGRADE_FROM_VERSION"|"$UPGRADE_TARGET_VERSION") ;;
      *) fail "The protected environment does not match the interrupted upgrade." invalid_config checkpoint ;;
    esac
  else
    [ "$runtime_version" = "$UPGRADE_FROM_VERSION" ] || fail "The environment version does not match the trusted installation state." invalid_config saved_state
  fi

  log_stage "Stage 3/9: verify persistent data and the target release."
  verify_existing_volumes
  fetch_manifest "$(release_base)"
  [ "$MANIFEST_SHA256" != "$current_manifest_sha" ] || [ "$RELEASE_VERSION" = "$UPGRADE_FROM_VERSION" ] || \
    fail "The target release reuses the installed manifest unexpectedly." invalid_config checksum
  version_ge "$RELEASE_VERSION" "$UPGRADE_FROM_VERSION" || fail "Refusing to downgrade from $UPGRADE_FROM_VERSION to $RELEASE_VERSION." invalid_config downgrade
  if [ "$RELEASE_VERSION" = "$UPGRADE_FROM_VERSION" ]; then
    [ "$MANIFEST_SHA256" = "$current_manifest_sha" ] || fail "The published manifest for installed release $RELEASE_VERSION changed unexpectedly." invalid_config checksum
  fi
  if [ "$UPGRADE_PENDING_EXISTED" = true ]; then
    [ "$RELEASE_VERSION" = "$UPGRADE_TARGET_VERSION" ] || fail "The interrupted upgrade target is no longer available." invalid_config checkpoint
    [ "$MANIFEST_SHA256" = "$UPGRADE_TARGET_MANIFEST_SHA256" ] || fail "The interrupted upgrade manifest changed unexpectedly." invalid_config checksum
    verify_upgrade_backup
  elif [ "$RELEASE_VERSION" = "$UPGRADE_FROM_VERSION" ] && [ "${CPU_MODE_CHANGED:-false}" = false ]; then
    if curl --noproxy '*' --connect-timeout 3 --max-time 5 -fsS "http://127.0.0.1:$HTTP_PORT/api/v1/system/health/ready" >/dev/null 2>&1 && \
      curl --noproxy '*' --connect-timeout 3 --max-time 5 -fsS "http://127.0.0.1:$HTTP_PORT/" >/dev/null 2>&1 &&
      host_service_snapshot >/dev/null; then
      # A frozen old updater can install the new CLI and still write its own launcher.
      refresh_legacy_linux_launcher
      log "LinkSense $EDITION is already running the latest release $RELEASE_VERSION. No backup or restart was needed."
      return
    fi
    fail "The latest release is installed but unhealthy. Run repair-$EDITION.sh." invalid_config unhealthy
  fi
  if [ "$EDITION:${RESOURCE_HOST_ADAPTATION_FORMAT:-0}" = full:1 ]; then configure_full_resources; fi
  validate_resource_budget
  check_full_cpu
  fetch_release_resources

  log_stage "Stage 4/9: pull and verify target images and edition assets."
  pull_release_images
  verify_existing_volumes
  ensure_full_host_map_count

  if [ "$UPGRADE_PENDING_EXISTED" = false ]; then
    check_upgrade_backup_storage
    snapshot_upgrade_configuration
    log_stage "Stage 5/9: drain active work and stop write-producing services."
    stop_upgrade_runtime
    log_stage "Stage 6/9: create and validate the pre-upgrade PostgreSQL backup."
    UPGRADE_STARTED_AT=$(date -u '+%Y-%m-%dT%H:%M:%SZ')
    create_upgrade_backup
    write_upgrade_pending false
  else
    log_stage "Stage 5/9: resume the interrupted upgrade safely."
    stop_upgrade_runtime
    log "Reusing validated backup: $UPGRADE_BACKUP_URI"
    [ -z "${UPGRADE_WORLD_BACKUP_SHA256:-}" ] || log "Reusing validated World backup: ${UPGRADE_BACKUP_URI%.dump}-world.dump"
  fi

  log_stage "Stage 7/9: install target configuration and run database migration."
  UPGRADE_CONFIG_CHANGED=true
  write_and_activate_runtime_env
  install_resources
  publish_tokenizer
  compose config --quiet
  compose up -d postgres redis minio
  compose run --rm minio-init
  UPGRADE_MIGRATION_STARTED=true
  write_upgrade_pending true
  compose run --rm migrate
  prepare_harness_world
  activate_release_services

  log_stage "Stage 8/9: verify service readiness and edition capabilities."
  wait_for_health
  run_full_release_probe
  log_stage "Stage 9/9: record the verified upgrade state."
  activate_management_cli
  host_save_tools
  write_success_state "$UPGRADE_INSTALLED_AT"
  log "Upgraded LinkSense $EDITION from $UPGRADE_FROM_VERSION to $RELEASE_VERSION successfully."
  print_stage_timings
  write_stage_timings
  host_text baseline
  log "Pre-upgrade database backup: $UPGRADE_BACKUP_URI"
  [ -z "${UPGRADE_WORLD_BACKUP_SHA256:-}" ] || log "Pre-upgrade World backup: ${UPGRADE_BACKUP_URI%.dump}-world.dump"
  log "Open: $LINKSENSE_PUBLIC_BASE_URL"
}

generate_full_conversion_secrets() {
  [ "$EDITION" = full ] || return 0
  ELASTICSEARCH_ROOT_PASSWORD=${ELASTICSEARCH_ROOT_PASSWORD:-$(random_hex)}
  ELASTICSEARCH_PASSWORD=${ELASTICSEARCH_PASSWORD:-$(random_hex)}
  DOCLING_SERVE_API_KEY=${DOCLING_SERVE_API_KEY:-$(random_hex)}
}

convert_action() {
  convert_to=${LINKSENSE_CONVERT_TO:-}
  case "$convert_to" in
    full|core) ;;
    *) fail "LINKSENSE_CONVERT_TO must be full or core." invalid_config edition ;;
  esac
  log_stage "Stage 2/9: load the trusted installation identity."
  state_file=$INSTALL_DIR/install-state.env
  [ -f "$state_file" ] || fail "No trusted installation state exists at $state_file; conversion will not guess an instance identity." invalid_config missing_state
  verify_private_file "$state_file" "The installation state"
  load_strict_env "$state_file" state
  require_loaded_keys STATE_FORMAT STATE_EDITION STATE_RELEASE_VERSION STATE_MANIFEST_SHA256 STATE_INSTALL_DIR STATE_INSTALLED_AT
  case "$STATE_FORMAT" in
    2)
      require_loaded_keys STATE_PLATFORM
      [ "$STATE_PLATFORM" = "$LINKSENSE_PLATFORM" ] || fail "This installation targets $STATE_PLATFORM, not $LINKSENSE_PLATFORM." invalid_config platform
      ;;
    *) fail "Unsupported installation state format." invalid_config saved_state ;;
  esac
  CONVERT_FROM_EDITION=$STATE_EDITION
  [ "$CONVERT_FROM_EDITION" != "$convert_to" ] || fail "This installation is already $convert_to." invalid_config edition
  [ "$STATE_INSTALL_DIR" = "$INSTALL_DIR" ] || fail "The installation state belongs to $STATE_INSTALL_DIR, not $INSTALL_DIR." invalid_config saved_state
  CONVERT_FROM_VERSION=$STATE_RELEASE_VERSION
  CONVERT_INSTALLED_AT=$STATE_INSTALLED_AT
  CONVERT_PREVIOUS_TOKENIZER_REVISION=${STATE_TOKENIZER_REVISION:-}
  UPGRADE_FROM_VERSION=$CONVERT_FROM_VERSION
  UPGRADE_PREVIOUS_TOKENIZER_REVISION=$CONVERT_PREVIOUS_TOKENIZER_REVISION
  current_manifest_sha=$STATE_MANIFEST_SHA256

  if { [ -e "$INSTALL_DIR/upgrade.pending" ] || [ -L "$INSTALL_DIR/upgrade.pending" ]; } &&
    ! host_completed_checkpoint "$INSTALL_DIR"; then
    load_upgrade_checkpoint "$convert_to"
  else
    UPGRADE_PENDING_EXISTED=false
  fi

  EDITION=$CONVERT_FROM_EDITION
  load_runtime_env "$STATE_FORMAT"
  [ "$LINKSENSE_EDITION" = "$CONVERT_FROM_EDITION" ] ||
    { [ "$UPGRADE_PENDING_EXISTED" = true ] && [ "$LINKSENSE_EDITION" = "$convert_to" ]; } ||
    host_fail invalid_config LINKSENSE_EDITION
  runtime_version=$LINKSENSE_VERSION
  [ "$runtime_version" = "$CONVERT_FROM_VERSION" ] || fail "The environment version does not match the trusted installation state." invalid_config saved_state

  log_stage "Stage 3/9: verify persistent data and the target edition release."
  verify_existing_volumes
  EDITION=$convert_to
  check_full_conversion_targets check
  RELEASE_SELECTOR=$CONVERT_FROM_VERSION
  fetch_manifest "$(release_base)"
  [ "$RELEASE_VERSION" = "$CONVERT_FROM_VERSION" ] || fail "Conversion must stay on the installed release $CONVERT_FROM_VERSION." invalid_config version
  [ "$MANIFEST_SHA256" = "$current_manifest_sha" ] || fail "The published manifest for installed release $RELEASE_VERSION changed unexpectedly." invalid_config checksum
  if [ "$UPGRADE_PENDING_EXISTED" = true ]; then
    [ "$MANIFEST_SHA256" = "$UPGRADE_TARGET_MANIFEST_SHA256" ] || fail "The interrupted conversion manifest changed unexpectedly." invalid_config checksum
    verify_upgrade_backup
  fi
  configure_full_resources
  validate_resource_budget
  check_full_cpu
  fetch_release_resources
  if [ "${LINKSENSE_CONVERT_CHECK:-false}" = true ]; then
    check_release_storage
    if [ "$UPGRADE_PENDING_EXISTED" = false ]; then
      pull_image IMAGE_BUSYBOX
      EDITION=$CONVERT_FROM_EDITION
      check_upgrade_backup_storage
      EDITION=$convert_to
    fi
    download_tokenizer
    host_text convert_check_ok "$CONVERT_FROM_EDITION" "$convert_to" "$RELEASE_VERSION" \
      "$((disk_target_images - disk_uncached_images))" "$disk_uncached_images"
    return 0
  fi

  log_stage "Stage 4/9: pull target images and edition assets."
  pull_release_images
  check_full_conversion_targets check
  ensure_full_host_map_count

  if [ "$UPGRADE_PENDING_EXISTED" = false ]; then
    EDITION=$CONVERT_FROM_EDITION
    check_upgrade_backup_storage
    snapshot_upgrade_configuration
    log_stage "Stage 5/9: drain active work and stop write-producing services."
    stop_upgrade_runtime
    log_stage "Stage 6/9: create and validate the pre-conversion PostgreSQL backup."
    UPGRADE_STARTED_AT=$(date -u '+%Y-%m-%dT%H:%M:%SZ')
    create_upgrade_backup
    EDITION=$convert_to
    generate_full_conversion_secrets
    write_upgrade_pending false
  else
    EDITION=$CONVERT_FROM_EDITION
    log_stage "Stage 5/9: resume the interrupted conversion safely."
    stop_upgrade_runtime
    EDITION=$convert_to
    generate_full_conversion_secrets
    log "Reusing validated backup: $UPGRADE_BACKUP_URI"
    [ -z "${UPGRADE_WORLD_BACKUP_SHA256:-}" ] || log "Reusing validated World backup: ${UPGRADE_BACKUP_URI%.dump}-world.dump"
  fi

  log_stage "Stage 7/9: install target configuration and run database migration."
  UPGRADE_CONFIG_CHANGED=true
  write_and_activate_runtime_env
  install_resources
  create_install_volumes
  publish_tokenizer
  compose config --quiet
  compose up -d postgres redis minio
  compose run --rm minio-init
  UPGRADE_MIGRATION_STARTED=true
  write_upgrade_pending true
  compose run --rm migrate
  prepare_harness_world
  activate_release_services

  log_stage "Stage 8/9: verify service readiness and edition capabilities."
  wait_for_health
  run_full_release_probe
  if [ "$EDITION" = core ]; then remove_empty_knowledge_network; fi
  log_stage "Stage 9/9: record the verified conversion state."
  activate_management_cli
  host_save_tools
  write_success_state "$CONVERT_INSTALLED_AT"
  log "Converted LinkSense from $CONVERT_FROM_EDITION to $convert_to at $RELEASE_VERSION successfully."
  print_stage_timings
  write_stage_timings
  host_text baseline
  log "Pre-conversion database backup: $UPGRADE_BACKUP_URI"
  [ -z "${UPGRADE_WORLD_BACKUP_SHA256:-}" ] || log "Pre-conversion World backup: ${UPGRADE_BACKUP_URI%.dump}-world.dump"
  log "Open: $LINKSENSE_PUBLIC_BASE_URL"
}

if [ "${LINKSENSE_MANAGER_EVENTS:-}" = 1 ] && [ "$ACTION" = install ] && [ -n "${LINKSENSE_PUBLIC_BASE_URL:-}" ]; then
  case "${1:-}" in --plan|'') validate_http_origin "${LINKSENSE_PUBLIC_BASE_URL%/}" ;; esac
fi

case "${1:-}" in
  --plan)
    # This preview is advisory. Execution always rechecks after locking.
    [ "${LINKSENSE_MANAGER_EVENTS:-}" = 1 ] && [ "$ACTION" = install ] && [ "$#" -eq 1 ] ||
      host_fail invalid_config installer_arguments
    host_event stage 1 7
    validate_install_dir
    TMP_ROOT=$(mktemp -d)
    resolve_http_port
    resolve_cpu_mode
    preflight
    host_event stage 2 7
    select_pending_release
    fetch_manifest "$(release_base)"
    # The full CPU check uses a BusyBox pull and a container, so it runs only
    # after confirmation. Do not enter the normal checkpoint cleanup path.
    install_action --plan
    exit 0 ;;
  --diagnose)
    [ "$ACTION" = install ] && [ "$#" -eq 1 ] || host_fail invalid_config installer_arguments
    diagnose_install
    exit 0 ;;
  --check-network)
    case "$#" in
      1) network_probe_mode=--gateway ;;
      2) [ "$2" = --pull ] || host_fail invalid_config installer_arguments
        network_probe_mode=--api ;;
      *) host_fail invalid_config installer_arguments ;;
    esac
    host_network_diagnostics "$(release_base)" "$network_probe_mode"
    exit $? ;;
  '') ;;
  *) host_fail invalid_config installer_arguments ;;
esac

log_stage "Stage 1: run the read-only host preflight."
validate_install_dir
TMP_ROOT=$(mktemp -d)
host_lock_installation
if [ "${LINKSENSE_MANAGER_EVENTS:-}" = 1 ]; then resolve_manager_target; fi
resolve_http_port
resolve_cpu_mode
preflight

if [ "$ACTION" != install ] && [ "$ACTION:${LINKSENSE_CONVERT_CHECK:-false}" != convert:true ] &&
  host_completed_checkpoint "$INSTALL_DIR"; then
  rm -f "$INSTALL_DIR/upgrade.pending"
fi

if [ "$ACTION" = install ]; then
  log_stage "Stage 2/7: verify immutable release inputs and download configuration."
  select_pending_release
  fetch_manifest "$(release_base)"
  check_full_cpu
  install_action
elif [ "$ACTION" = repair ]; then
  repair_action
elif [ "$ACTION" = convert ]; then
  convert_action
else
  upgrade_action
fi
