# Shared by the installer and management CLI; release bundles inline this file.
host_discover_docker_tools() {
  [ "${HOST_OS:-$(uname -s)}" = Darwin ] || return 0
  for host_bin in "${HOME:-}/.docker/bin" /Applications/Docker.app/Contents/Resources/bin "${HOME:-}/Applications/Docker.app/Contents/Resources/bin" /usr/local/bin; do
    [ -d "$host_bin" ] || continue
    case ":$PATH:" in *":$host_bin:"*) ;; *) PATH=$PATH:$host_bin ;; esac
  done
  export PATH
}
host_discover_docker_tools
SYSTEM_DOCKER_CLI=$(command -v docker || true)
DOCKER_CLI=$SYSTEM_DOCKER_CLI
COMPOSE_CLI=
HOST_TRANSFER_ACTIVE_FILE=
HOST_LOCK_HELD=false
HOST_UPGRADE_CHECKPOINT_FIELDS='FORMAT EDITION PLATFORM FROM_VERSION TARGET_VERSION TARGET_MANIFEST_SHA256 BACKUP_URI BACKUP_SHA256 WORLD_BACKUP_SHA256 MIGRATION_STARTED STARTED_AT TELEMETRY_DISABLED UPDATE_CHECK_DISABLED'

activate_release_services() {
  # Pulling images or draining work may take minutes. Check again before removing orphans.
  host_check_project_directory "$@" || host_fail invalid_config com.docker.compose.project.working_dir
  compose up -d --remove-orphans || return
  # An empty project had no gateway that could retain an old upstream address.
  if [ "${ACTION:-}" = install ] && [ -z "$host_project_users" ]; then return 0; fi
  # Existing gateways retain startup DNS and rendered templates after Web replacement.
  compose up -d --no-deps --force-recreate gateway
}

prepare_harness_world() {
  grep -Eq '^(WORKFLOW_POSTGRES_MANAGED=true|WORKFLOW_POSTGRES_(URL|ENCRYPTION_KEYS)=.+)$' "$INSTALL_DIR/.env" || return 0
  harness_world_services=$(compose --profile world config --services) || return
  printf '%s\n' "$harness_world_services" | grep -qx world-db-init || return 0
  printf '%s\n' "$harness_world_services" | grep -qx world-init || return 0
  if grep -Fxq WORKFLOW_POSTGRES_MANAGED=true "$INSTALL_DIR/.env" &&
     ! compose --profile world run --rm world-db-init; then
    host_text world_unavailable >&2
  elif ! compose --profile world run --rm world-init; then
    host_text world_unavailable >&2
  fi
}

# Converge legacy .env files (for example after upgrading through an older
# installed bin/upgrade.sh that predates the managed World default) to enable the
# durable World without overriding explicit opt-outs or external URLs.
# Sets WORLD_ENV_CHANGED=true only when .env is updated.
ensure_default_world_env() {
  WORLD_ENV_CHANGED=false
  [ -f "$INSTALL_DIR/compose.common.yml" ] || return 0
  grep -Fxq '  world-init:' "$INSTALL_DIR/compose.common.yml" || return 0
  grep -Fxq '  world-db-init:' "$INSTALL_DIR/compose.common.yml" || return 0
  [ -f "$INSTALL_DIR/.env" ] || return 0

  dw_env_managed=$(read_key "$INSTALL_DIR/.env" WORKFLOW_POSTGRES_MANAGED 2>/dev/null || true)
  dw_env_url=$(read_key "$INSTALL_DIR/.env" WORKFLOW_POSTGRES_URL 2>/dev/null || true)
  case "$dw_env_managed" in
    ''|true|false) ;;
    *) host_fail invalid_config WORKFLOW_POSTGRES_MANAGED ;;
  esac
  # An existing external or already persisted World URL is authoritative.
  [ -z "$dw_env_url" ] || return 0
  # Explicit opt-out: MANAGED=false with no external URL or encryption keys.
  if [ "$dw_env_managed" = false ] &&
     [ -z "$(read_key "$INSTALL_DIR/.env" WORKFLOW_POSTGRES_ENCRYPTION_KEYS 2>/dev/null || true)" ]; then
    return 0
  fi

  dw_env_password=$(read_key "$INSTALL_DIR/.env" WORKFLOW_POSTGRES_PASSWORD 2>/dev/null || true)
  if [ -z "$dw_env_password" ]; then
    dw_env_password=$(openssl rand -hex 32 2>/dev/null || od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
  fi
  case "$dw_env_password" in
    ''|*[!A-Za-z0-9_-]*) host_fail invalid_config WORKFLOW_POSTGRES_PASSWORD ;;
  esac
  dw_env_url="postgresql://linksense_world:${dw_env_password}@postgres:5432/linksense_world"
  dw_env_keys=$(read_key "$INSTALL_DIR/.env" WORKFLOW_POSTGRES_ENCRYPTION_KEYS 2>/dev/null || true)
  if [ -z "$dw_env_keys" ]; then
    dw_env_b64=$(openssl rand -base64 32 2>/dev/null | tr -d '\n')
    if [ -z "$dw_env_b64" ]; then
      dw_env_b64=$(dd if=/dev/urandom bs=32 count=1 2>/dev/null | base64 | tr -d '\n')
    fi
    dw_env_from=$(date -u '+%Y-%m-%dT%H:%M:%SZ')
    dw_env_keys="[{\"id\":\"world-v1\",\"from\":\"$dw_env_from\",\"key\":\"$dw_env_b64\"}]"
  fi
  dw_env_deployment=$(read_key "$INSTALL_DIR/.env" LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID 2>/dev/null || true)
  [ -n "$dw_env_deployment" ] || dw_env_deployment=linksense-harness-v1

  dw_env_tmp="$INSTALL_DIR/.env.world.$$"
  if ! (
    awk \
      -v p="$dw_env_password" -v u="$dw_env_url" -v k="$dw_env_keys" -v d="$dw_env_deployment" '
    function starts(s, prefix) { return substr(s, 1, length(prefix)) == prefix }
    {
      if (starts($0, "WORKFLOW_POSTGRES_MANAGED=")) { if (!sm) { print "WORKFLOW_POSTGRES_MANAGED=true"; sm=1 } next }
      if (starts($0, "WORKFLOW_POSTGRES_PASSWORD=")) { if (!sp) { print "WORKFLOW_POSTGRES_PASSWORD=" p; sp=1 } next }
      if (starts($0, "WORKFLOW_POSTGRES_URL=")) { if (!su) { print "WORKFLOW_POSTGRES_URL=" u; su=1 } next }
      if (starts($0, "WORKFLOW_POSTGRES_ENCRYPTION_KEYS=")) { if (!sk) { print "WORKFLOW_POSTGRES_ENCRYPTION_KEYS=" k; sk=1 } next }
      if (starts($0, "LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID=")) { if (!sd) { print "LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID=" d; sd=1 } next }
      print
    }
    END {
      if (!sm) print "WORKFLOW_POSTGRES_MANAGED=true"
      if (!sp) print "WORKFLOW_POSTGRES_PASSWORD=" p
      if (!su) print "WORKFLOW_POSTGRES_URL=" u
      if (!sk) print "WORKFLOW_POSTGRES_ENCRYPTION_KEYS=" k
      if (!sd) print "LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID=" d
    }
  ' "$INSTALL_DIR/.env" > "$dw_env_tmp" &&
      chmod 0600 "$dw_env_tmp" &&
      mv "$dw_env_tmp" "$INSTALL_DIR/.env"
  ); then
    rm -f "$dw_env_tmp"
    host_fail invalid_config WORKFLOW_POSTGRES_URL
  fi
  unset dw_env_managed dw_env_url dw_env_password dw_env_keys dw_env_deployment dw_env_b64 dw_env_from dw_env_tmp
  WORLD_ENV_CHANGED=true
}

host_text() {
  host_key=$1
  shift
  case "${LINKSENSE_CLI_LANGUAGE:-${LC_ALL:-${LC_MESSAGES:-${LANG:-zh-CN}}}}" in
    en*|EN*) host_locale=en-US ;; es*|ES*) host_locale=es-ES ;;
    pt*|PT*) host_locale=pt-BR ;; fr*|FR*) host_locale=fr-FR ;;
    ja*|JA*) host_locale=ja-JP ;; *) host_locale=zh-CN ;;
  esac
  case "$host_key:$host_locale" in
    update_checks_unsupported:zh-CN) host_message='目标版本不支持 LINKSENSE_UPDATE_CHECK_DISABLED，未保存该设置。' ;;
    update_checks_unsupported:en-US) host_message='The target release does not support LINKSENSE_UPDATE_CHECK_DISABLED. The setting was not saved.' ;;
    update_checks_unsupported:es-ES) host_message='La versión de destino no admite LINKSENSE_UPDATE_CHECK_DISABLED. No se guardó el ajuste.' ;;
    update_checks_unsupported:pt-BR) host_message='A versão de destino não aceita LINKSENSE_UPDATE_CHECK_DISABLED. A configuração não foi salva.' ;;
    update_checks_unsupported:fr-FR) host_message='La version cible ne prend pas en charge LINKSENSE_UPDATE_CHECK_DISABLED. Le paramètre n’a pas été enregistré.' ;;
    update_checks_unsupported:ja-JP) host_message='対象バージョンは LINKSENSE_UPDATE_CHECK_DISABLED に対応していないため、設定を保存しませんでした。' ;;
    world_unavailable:zh-CN) host_message='Durable World 初始化失败。服务将继续启动，请查看 Runner 就绪状态。' ;;
    world_unavailable:en-US) host_message='Durable World initialization failed and World may be unavailable. Startup will continue. See Runner readiness.' ;;
    world_unavailable:es-ES) host_message='Falló la inicialización de Durable World. El inicio continuará. Consulte el estado del Runner.' ;;
    world_unavailable:pt-BR) host_message='A inicialização do Durable World falhou. A inicialização dos serviços continuará. Consulte o estado do Runner.' ;;
    world_unavailable:fr-FR) host_message='L’initialisation de Durable World a échoué. Les services vont démarrer. Consultez l’état du Runner.' ;;
    world_unavailable:ja-JP) host_message='Durable World の初期化に失敗しました。サービスの起動を続行します。Runner の準備状況を確認してください。' ;;
    required_command:zh-CN) host_message='缺少必需的宿主命令：%s。请通过系统包管理器安装后重试；Linux 的 cmp 由 diffutils 提供。' ;;
    required_command:en-US) host_message='Required host command is unavailable: %s. Install it with the system package manager and retry; Linux provides cmp in diffutils.' ;;
    required_command:es-ES) host_message='Falta un comando necesario del sistema anfitrión: %s. Instálelo con el gestor de paquetes y vuelva a intentarlo; en Linux, cmp pertenece a diffutils.' ;;
    required_command:pt-BR) host_message='Um comando obrigatório do sistema hospedeiro está indisponível: %s. Instale-o com o gerenciador de pacotes e tente novamente; no Linux, cmp faz parte do diffutils.' ;;
    required_command:fr-FR) host_message='Une commande requise du système hôte est indisponible : %s. Installez-la avec le gestionnaire de paquets puis réessayez ; sous Linux, cmp est fourni par diffutils.' ;;
    required_command:ja-JP) host_message='ホストに必要なコマンドがありません：%s。システムのパッケージマネージャーでインストールして再試行してください。Linux の cmp は diffutils に含まれています。' ;;
    credential:zh-CN) host_message='Docker 凭证助手不可用：%s。macOS 请启动 Docker Desktop，并执行 export PATH="/Applications/Docker.app/Contents/Resources/bin:$HOME/.docker/bin:$PATH" 后重试。保留 Docker 登录配置。' ;;
    credential:en-US) host_message='Docker credential helper is unavailable: %s. On macOS, start Docker Desktop and run export PATH="/Applications/Docker.app/Contents/Resources/bin:$HOME/.docker/bin:$PATH", then retry. Keep the Docker login configuration.' ;;
    credential:es-ES) host_message='El asistente de credenciales de Docker no está disponible: %s. En macOS, inicie Docker Desktop y ejecute export PATH="/Applications/Docker.app/Contents/Resources/bin:$HOME/.docker/bin:$PATH"; vuelva a intentarlo. Conserve la configuración de acceso de Docker.' ;;
    credential:pt-BR) host_message='O auxiliar de credenciais do Docker está indisponível: %s. No macOS, inicie o Docker Desktop e execute export PATH="/Applications/Docker.app/Contents/Resources/bin:$HOME/.docker/bin:$PATH"; tente novamente. Preserve a configuração de login do Docker.' ;;
    credential:fr-FR) host_message='L’assistant d’identification Docker est indisponible : %s. Sur macOS, démarrez Docker Desktop et exécutez export PATH="/Applications/Docker.app/Contents/Resources/bin:$HOME/.docker/bin:$PATH", puis réessayez. Conservez la configuration de connexion Docker.' ;;
    credential:ja-JP) host_message='Docker 認証ヘルパーを利用できません：%s。macOS では Docker Desktop を起動し、export PATH="/Applications/Docker.app/Contents/Resources/bin:$HOME/.docker/bin:$PATH" を実行して再試行してください。Docker のログイン設定は保持してください。' ;;
    network_pass:zh-CN) host_message='PASS %s：检查通过。' ;;
    network_pass:en-US) host_message='PASS %s: check passed.' ;;
    network_pass:es-ES) host_message='PASS %s: comprobación correcta.' ;;
    network_pass:pt-BR) host_message='PASS %s: verificação concluída.' ;;
    network_pass:fr-FR) host_message='PASS %s : vérification réussie.' ;;
    network_pass:ja-JP) host_message='PASS %s：チェック成功。' ;;
    network_fail:zh-CN) host_message='FAIL %s：检查失败，其他项目继续检查。' ;;
    network_fail:en-US) host_message='FAIL %s: check failed; remaining checks continue.' ;;
    network_fail:es-ES) host_message='FAIL %s: falló la comprobación; las demás continúan.' ;;
    network_fail:pt-BR) host_message='FAIL %s: a verificação falhou; as demais continuam.' ;;
    network_fail:fr-FR) host_message='FAIL %s : échec ; les autres vérifications continuent.' ;;
    network_fail:ja-JP) host_message='FAIL %s：チェック失敗。他の項目の確認は続行します。' ;;
    image_source:zh-CN) host_message='正在拉取 %s。' ;;
    image_source:en-US) host_message='Pulling %s.' ;;
    image_source:es-ES) host_message='Descargando %s.' ;;
    image_source:pt-BR) host_message='Baixando %s.' ;;
    image_source:fr-FR) host_message='Téléchargement de %s.' ;;
    image_source:ja-JP) host_message='%s を取得中です。' ;;
    image_retry:zh-CN) host_message='当前来源失败或超时，尝试下一个可用来源；保留已验证镜像。' ;;
    image_retry:en-US) host_message='Source failed or timed out; trying the next available source and retaining verified images.' ;;
    image_retry:es-ES) host_message='El origen falló o agotó el tiempo; se probará el siguiente conservando las imágenes verificadas.' ;;
    image_retry:pt-BR) host_message='A origem falhou ou excedeu o tempo; tentando a próxima e preservando imagens verificadas.' ;;
    image_retry:fr-FR) host_message='Échec ou délai dépassé ; essai de la source suivante en conservant les images vérifiées.' ;;
    image_retry:ja-JP) host_message='取得元で失敗またはタイムアウトしました。検証済みイメージを保持して次の取得元を試します。' ;;
    pull_image_index:zh-CN) host_message='镜像 %s/%s' ;;
    pull_image_index:en-US) host_message='Image %s/%s' ;;
    pull_image_index:es-ES) host_message='Imagen %s/%s' ;;
    pull_image_index:pt-BR) host_message='Imagem %s/%s' ;;
    pull_image_index:fr-FR) host_message='Image %s/%s' ;;
    pull_image_index:ja-JP) host_message='イメージ %s/%s' ;;
    pull_progress:zh-CN) host_message='下载进度（%s 秒）：%s' ;;
    pull_progress:en-US) host_message='Progress after %ss: %s' ;;
    pull_progress:es-ES) host_message='Progreso tras %ss: %s' ;;
    pull_progress:pt-BR) host_message='Progresso após %ss: %s' ;;
    pull_progress:fr-FR) host_message='Progression après %ss : %s' ;;
    pull_progress:ja-JP) host_message='進捗（%s 秒）：%s' ;;
    duration_seconds:zh-CN) host_message='%s 秒' ;;
    duration_seconds:en-US) host_message='%ss' ;;
    duration_seconds:es-ES) host_message='%s s' ;;
    duration_seconds:pt-BR) host_message='%s s' ;;
    duration_seconds:fr-FR) host_message='%s s' ;;
    duration_seconds:ja-JP) host_message='%s秒' ;;
    duration_minutes:zh-CN) host_message='%d 分 %02d 秒' ;;
    duration_minutes:en-US) host_message='%dm %02ds' ;;
    duration_minutes:es-ES) host_message='%d min %02d s' ;;
    duration_minutes:pt-BR) host_message='%d min %02d s' ;;
    duration_minutes:fr-FR) host_message='%d min %02d s' ;;
    duration_minutes:ja-JP) host_message='%d分%02d秒' ;;
    stage_elapsed:zh-CN) host_message='%s（已用时 %s）' ;;
    stage_elapsed:en-US) host_message='%s (elapsed %s)' ;;
    stage_elapsed:es-ES) host_message='%s (tiempo transcurrido: %s)' ;;
    stage_elapsed:pt-BR) host_message='%s (tempo decorrido: %s)' ;;
    stage_elapsed:fr-FR) host_message='%s (temps écoulé : %s)' ;;
    stage_elapsed:ja-JP) host_message='%s（経過時間：%s）' ;;
    stage_timings:zh-CN) host_message='各阶段用时：' ;;
    stage_timings:en-US) host_message='Stage timings:' ;;
    stage_timings:es-ES) host_message='Tiempos por etapa:' ;;
    stage_timings:pt-BR) host_message='Tempos por etapa:' ;;
    stage_timings:fr-FR) host_message='Durées par étape :' ;;
    stage_timings:ja-JP) host_message='各ステージの所要時間：' ;;
    stage_duration:zh-CN) host_message='  %s：%s' ;;
    stage_duration:en-US) host_message='  %s: %s' ;;
    stage_duration:es-ES) host_message='  %s: %s' ;;
    stage_duration:pt-BR) host_message='  %s: %s' ;;
    stage_duration:fr-FR) host_message='  %s : %s' ;;
    stage_duration:ja-JP) host_message='  %s：%s' ;;
    total_elapsed:zh-CN) host_message='总用时：%s' ;;
    total_elapsed:en-US) host_message='Total elapsed: %s' ;;
    total_elapsed:es-ES) host_message='Tiempo total: %s' ;;
    total_elapsed:pt-BR) host_message='Tempo total: %s' ;;
    total_elapsed:fr-FR) host_message='Temps total : %s' ;;
    total_elapsed:ja-JP) host_message='合計所要時間：%s' ;;
    failure_elapsed:zh-CN) host_message='已用时：%s' ;;
    failure_elapsed:en-US) host_message='Elapsed: %s' ;;
    failure_elapsed:es-ES) host_message='Tiempo transcurrido: %s' ;;
    failure_elapsed:pt-BR) host_message='Tempo decorrido: %s' ;;
    failure_elapsed:fr-FR) host_message='Temps écoulé : %s' ;;
    failure_elapsed:ja-JP) host_message='経過時間：%s' ;;
    checking_assets:zh-CN) host_message='正在并行下载并校验安装文件。' ;;
    checking_assets:en-US) host_message='Downloading and verifying installation files in parallel.' ;;
    checking_assets:es-ES) host_message='Descargando y verificando archivos de instalación en paralelo.' ;;
    checking_assets:pt-BR) host_message='Baixando e verificando os arquivos de instalação em paralelo.' ;;
    checking_assets:fr-FR) host_message='Téléchargement et vérification en parallèle des fichiers nécessaires.' ;;
    checking_assets:ja-JP) host_message='インストールファイルを並行してダウンロードし、検証しています。' ;;
    creating_services:zh-CN) host_message='镜像已验证。正在等待 Docker 创建并启动服务。' ;;
    creating_services:en-US) host_message='Images verified. Waiting for Docker to create and start services.' ;;
    creating_services:es-ES) host_message='Imágenes verificadas. Esperando a que Docker cree e inicie los servicios.' ;;
    creating_services:pt-BR) host_message='Imagens verificadas. Aguardando o Docker criar e iniciar os serviços.' ;;
    creating_services:fr-FR) host_message='Images vérifiées. En attente de la création et du démarrage des services par Docker.' ;;
    creating_services:ja-JP) host_message='イメージの検証が完了しました。Docker によるサービスの作成と起動を待っています。' ;;
    awaiting_health:zh-CN) host_message='正在检查首页、API 和各服务实例的健康状态。' ;;
    awaiting_health:en-US) host_message='Checking the homepage, API and all service instances.' ;;
    awaiting_health:es-ES) host_message='Comprobando la página de inicio, la API y todas las instancias de los servicios.' ;;
    awaiting_health:pt-BR) host_message='Verificando a página inicial, a API e todas as instâncias dos serviços.' ;;
    awaiting_health:fr-FR) host_message='Vérification de la page principale, des points de terminaison API et de chaque instance des services.' ;;
    awaiting_health:ja-JP) host_message='ホームページ、API、各サービスの全インスタンスを確認しています。' ;;
    observing_services:zh-CN) host_message='健康检查通过。正在观察服务是否稳定运行 %s 秒。' ;;
    observing_services:en-US) host_message='Health checks passed. Monitoring service stability for %s seconds.' ;;
    observing_services:es-ES) host_message='Comprobaciones superadas. Observando la estabilidad de los servicios durante %s segundos.' ;;
    observing_services:pt-BR) host_message='Verificações concluídas. Monitorando a estabilidade dos serviços por %s segundos.' ;;
    observing_services:fr-FR) host_message='Vérifications réussies. Surveillance de la stabilité des services pendant %s secondes.' ;;
    observing_services:ja-JP) host_message='ヘルスチェックに合格しました。サービスの安定性を %s 秒間確認しています。' ;;
    full_probe_start:zh-CN) host_message='基础健康检查已通过。正在验证 Full 版功能，可能需要几分钟。' ;;
    full_probe_start:en-US) host_message='Basic health checks passed. Running the Full capability probe (this can take a few minutes)...' ;;
    full_probe_start:es-ES) host_message='Se han superado las comprobaciones básicas de estado. La comprobación de las funciones de la edición Full puede tardar unos minutos.' ;;
    full_probe_start:pt-BR) host_message='As verificações básicas de integridade foram concluídas com sucesso. A verificação dos recursos da edição Full pode levar alguns minutos.' ;;
    full_probe_start:fr-FR) host_message='Les contrôles de santé de base ont réussi. La vérification des fonctionnalités de l’édition Full peut prendre quelques minutes.' ;;
    full_probe_start:ja-JP) host_message='基本的なヘルスチェックに合格しました。Full 版の機能を確認しています。数分かかることがあります。' ;;
    full_probe_warmup:zh-CN) host_message='首次运行需加载并预热 Docling OCR 与分块模型；低内存主机上的模型预热与内存换页可能耗时较长，探针会在总时间预算内自动重试瞬时轮询超时。' ;;
    full_probe_warmup:en-US) host_message='The first run loads and warms up Docling OCR and chunker models. Model warm-up and memory swapping on low-memory hosts can take a while; transient poll timeouts are retried within the overall probe budget.' ;;
    full_probe_warmup:es-ES) host_message='La primera ejecución carga y precalienta los modelos OCR y de fragmentación de Docling. El precalentamiento y la paginación en equipos con poca memoria pueden tardar; los tiempos de espera transitorios del sondeo se reintentan dentro del presupuesto total.' ;;
    full_probe_warmup:pt-BR) host_message='A primeira execução carrega e aquece os modelos de OCR e chunking do Docling. O aquecimento e a troca de memória em hosts com pouca memória podem demorar; tempos limite transitórios de sondagem são repetidos dentro do orçamento total.' ;;
    full_probe_warmup:fr-FR) host_message='Le premier lancement charge et préchauffe les modèles OCR et de découpage de Docling. Le préchauffage et le swap sur des hôtes à faible mémoire peuvent prendre du temps ; les délais de sondage transitoires sont retentés dans le budget global.' ;;
    full_probe_warmup:ja-JP) host_message='初回実行では Docling OCR とチャンカーのモデルを読み込み、ウォームアップします。メモリの少ないホストではモデルの初期化やスワップに時間がかかることがあります。一時的なポーリングタイムアウトは全体の予算内で自動再試行されます。' ;;
    image_mirror_help:zh-CN) host_message='无法下载所需的 Docker 镜像。启用镜像加速时，安装器会先尝试镜像仓库，失败后回退到原始仓库。设置 LINKSENSE_IMAGE_MIRROR=off 可只使用原始仓库。仍会校验摘要和 TLS，不会重启 Docker。' ;;
    image_mirror_help:en-US) host_message='Unable to download the required Docker image. When enabled, the mirror is tried before the original registry. Set LINKSENSE_IMAGE_MIRROR=off to use only the original registry. Digest verification and TLS remain enabled. Docker is not restarted.' ;;
    image_mirror_help:es-ES) host_message='No se pudo descargar la imagen Docker requerida. Si hay un espejo habilitado, se prueba antes del registro original. Usa LINKSENSE_IMAGE_MIRROR=off para usar solo el registro original. La verificación del digest y TLS siguen activos. Docker no se reinicia.' ;;
    image_mirror_help:pt-BR) host_message='Não foi possível baixar a imagem Docker necessária. Se houver um espelho habilitado, ele será usado antes do registro original. Defina LINKSENSE_IMAGE_MIRROR=off para usar apenas o registro original. A verificação de digest e o TLS permanecem ativos. O Docker não é reiniciado.' ;;
    image_mirror_help:fr-FR) host_message='Impossible de télécharger l’image Docker requise. Si un miroir est activé, il est essayé avant le registre d’origine. Définissez LINKSENSE_IMAGE_MIRROR=off pour utiliser uniquement le registre d’origine. La vérification de l’empreinte et TLS restent actifs. Docker n’est pas redémarré.' ;;
    image_mirror_help:ja-JP) host_message='必要な Docker イメージを取得できません。ミラーが有効な場合は、元のレジストリより先にミラーを試します。元のレジストリのみを使うには LINKSENSE_IMAGE_MIRROR=off を設定してください。ダイジェスト検証と TLS は有効なままで、Docker は再起動されません。' ;;
    docker_engine_help:zh-CN) host_message='Docker CLI 或引擎不可用。macOS 请安装并启动 Docker Desktop；Linux 请检查 Docker Engine 服务和当前账号的访问权限。确认 docker info 成功后重试。' ;;
    docker_engine_help:en-US) host_message='Docker CLI or Engine is unavailable. On macOS, install and start Docker Desktop. On Linux, check the Docker Engine service and current account permissions. Retry after docker info succeeds.' ;;
    docker_engine_help:es-ES) host_message='Docker CLI o Engine no está disponible. En macOS, instale e inicie Docker Desktop. En Linux, compruebe el servicio Docker Engine y los permisos de la cuenta actual. Vuelva a intentarlo cuando docker info funcione.' ;;
    docker_engine_help:pt-BR) host_message='Docker CLI ou Engine está indisponível. No macOS, instale e inicie o Docker Desktop. No Linux, verifique o serviço Docker Engine e as permissões da conta atual. Tente novamente após docker info funcionar.' ;;
    docker_engine_help:fr-FR) host_message='Docker CLI ou Engine est indisponible. Sur macOS, installez et démarrez Docker Desktop. Sur Linux, vérifiez le service Docker Engine et les permissions du compte actuel. Réessayez après le succès de docker info.' ;;
    docker_engine_help:ja-JP) host_message='Docker CLI または Engine を利用できません。macOS では Docker Desktop をインストールして起動してください。Linux では Docker Engine サービスと現在のアカウントのアクセス権限を確認してください。docker info が成功してから再試行してください。' ;;
    terminal_help:zh-CN) host_message='检查终端的 https_proxy / ALL_PROXY、代理监听端口和协议。SOCKS5 可用 socks5h:// 让代理解析域名。两步安装与网络配置：https://github.com/LingX-AI/linksense/blob/main/deploy/release/HOST-ADAPTATION.md#network-and-proxies' ;;
    terminal_help:en-US) host_message='Check terminal https_proxy / ALL_PROXY, the listening port and proxy scheme. socks5h:// resolves names through the proxy. Download instructions: https://github.com/LingX-AI/linksense/blob/main/deploy/release/HOST-ADAPTATION.md#network-and-proxies' ;;
    terminal_help:es-ES) host_message='Compruebe https_proxy / ALL_PROXY, el puerto y el protocolo del proxy en la terminal. socks5h:// resuelve nombres mediante el proxy. Instrucciones: https://github.com/LingX-AI/linksense/blob/main/deploy/release/HOST-ADAPTATION.md#network-and-proxies' ;;
    terminal_help:pt-BR) host_message='Verifique https_proxy / ALL_PROXY, a porta e o protocolo do proxy no terminal. socks5h:// resolve nomes pelo proxy. Instruções: https://github.com/LingX-AI/linksense/blob/main/deploy/release/HOST-ADAPTATION.md#network-and-proxies' ;;
    terminal_help:fr-FR) host_message='Vérifiez https_proxy / ALL_PROXY, le port et le protocole du proxy dans le terminal. socks5h:// résout les noms via le proxy. Instructions : https://github.com/LingX-AI/linksense/blob/main/deploy/release/HOST-ADAPTATION.md#network-and-proxies' ;;
    terminal_help:ja-JP) host_message='ターミナルの https_proxy / ALL_PROXY、待受ポート、プロキシの方式を確認してください。socks5h:// はプロキシ側で名前を解決します。手順：https://github.com/LingX-AI/linksense/blob/main/deploy/release/HOST-ADAPTATION.md#network-and-proxies' ;;
    tokenizer_help:zh-CN) host_message='无法访问 Full tokenizer 资产源。可通过 LINKSENSE_HUGGINGFACE_MIRRORS="huggingface.co=镜像域名" 指定可访问且可信的镜像（仍按清单 SHA-256 校验），或为终端设置 https_proxy / ALL_PROXY；说明：https://github.com/LingX-AI/linksense/blob/main/deploy/release/HOST-ADAPTATION.md#network-and-proxies' ;;
    tokenizer_help:en-US) host_message='The Full tokenizer asset source is unreachable. Provide an accessible, trusted mirror with LINKSENSE_HUGGINGFACE_MIRRORS="huggingface.co=mirror-host" (files are still verified against the manifest SHA-256), or set the terminal https_proxy / ALL_PROXY: https://github.com/LingX-AI/linksense/blob/main/deploy/release/HOST-ADAPTATION.md#network-and-proxies' ;;
    tokenizer_help:es-ES) host_message='No se puede acceder al origen de activos tokenizer de Full. Proporcione un espejo accesible y de confianza con LINKSENSE_HUGGINGFACE_MIRRORS="huggingface.co=servidor" (los archivos se siguen verificando con el SHA-256 del manifiesto), o configure https_proxy / ALL_PROXY en la terminal: https://github.com/LingX-AI/linksense/blob/main/deploy/release/HOST-ADAPTATION.md#network-and-proxies' ;;
    tokenizer_help:pt-BR) host_message='Não é possível acessar a origem dos ativos de tokenizer do Full. Forneça um espelho acessível e confiável com LINKSENSE_HUGGINGFACE_MIRRORS="huggingface.co=servidor" (os arquivos continuam verificados pelo SHA-256 do manifesto), ou configure https_proxy / ALL_PROXY no terminal: https://github.com/LingX-AI/linksense/blob/main/deploy/release/HOST-ADAPTATION.md#network-and-proxies' ;;
    tokenizer_help:fr-FR) host_message='La source des ressources tokenizer de Full est inaccessible. Fournissez un miroir accessible et fiable via LINKSENSE_HUGGINGFACE_MIRRORS="huggingface.co=hôte" (les fichiers restent vérifiés par le SHA-256 du manifeste), ou configurez https_proxy / ALL_PROXY dans le terminal : https://github.com/LingX-AI/linksense/blob/main/deploy/release/HOST-ADAPTATION.md#network-and-proxies' ;;
    tokenizer_help:ja-JP) host_message='Full の tokenizer アセット取得元に接続できません。LINKSENSE_HUGGINGFACE_MIRRORS="huggingface.co=ミラーホスト" で利用可能な信頼できるミラーを指定するか（ファイルは引き続きマニフェストの SHA-256 で検証されます）、ターミナルに https_proxy / ALL_PROXY を設定してください：https://github.com/LingX-AI/linksense/blob/main/deploy/release/HOST-ADAPTATION.md#network-and-proxies' ;;
    docker_network_help:zh-CN) host_message='macOS：Docker Desktop → Settings → Resources → Proxies 单独配置代理；SOCKS5 需要 Business 订阅，可改用代理软件的 HTTP 端口。Linux：检查 daemon 代理。保留已有 Engine 配置，仅使用可信 registry-mirrors；镜像仓库的认证或限流也会导致拉取失败。' ;;
    docker_network_help:en-US) host_message='macOS: configure Docker Desktop → Settings → Resources → Proxies separately. SOCKS5 requires Business; use an HTTP proxy port otherwise. Linux: check the daemon proxy. Preserve Engine settings and use trusted registry-mirrors only; registry authentication or rate limits can also block pulls.' ;;
    docker_network_help:es-ES) host_message='macOS: configure por separado Docker Desktop → Settings → Resources → Proxies. SOCKS5 requiere Business; puede usar un puerto de proxy HTTP. Linux: compruebe el proxy del daemon. Conserve la configuración del Engine y use solo registry-mirrors de confianza; la autenticación o los límites del registro también pueden impedir descargas.' ;;
    docker_network_help:pt-BR) host_message='macOS: configure separadamente Docker Desktop → Settings → Resources → Proxies. SOCKS5 exige Business; use uma porta de proxy HTTP como alternativa. Linux: verifique o proxy do daemon. Preserve as configurações do Engine e use apenas registry-mirrors confiáveis; autenticação ou limites do registro também podem impedir downloads.' ;;
    docker_network_help:fr-FR) host_message='macOS : configurez séparément Docker Desktop → Settings → Resources → Proxies. SOCKS5 exige Business ; utilisez sinon un port de proxy HTTP. Linux : vérifiez le proxy du daemon. Conservez les réglages Engine et utilisez uniquement des registry-mirrors fiables ; l’authentification ou les limites du registre peuvent aussi bloquer les téléchargements.' ;;
    docker_network_help:ja-JP) host_message='macOS：Docker Desktop → Settings → Resources → Proxies で別途設定してください。SOCKS5 には Business が必要です。代わりに HTTP プロキシのポートを利用できます。Linux：daemon のプロキシを確認してください。Engine の設定を保持し、信頼できる registry-mirrors のみを使ってください。レジストリの認証や利用制限でも取得が失敗します。' ;;
    postgres_runtime:zh-CN) host_message='发布版 PostgreSQL 的隔离初始化检查失败。请检查主机容器运行时及 libseccomp 的兼容性，并保留 seccomp 隔离。阶段：%s' ;;
    postgres_runtime:en-US) host_message='The release PostgreSQL image failed its isolated initialization test. Check the host container runtime and libseccomp compatibility; keep seccomp enabled. Phase: %s' ;;
    postgres_runtime:es-ES) host_message='La imagen publicada de PostgreSQL no superó la prueba de inicialización aislada. Compruebe la compatibilidad del entorno de ejecución de contenedores y libseccomp del servidor; mantenga seccomp activado. Fase: %s' ;;
    postgres_runtime:pt-BR) host_message='A imagem publicada do PostgreSQL falhou no teste de inicialização isolada. Verifique a compatibilidade do runtime de contêineres e do libseccomp do host; mantenha o seccomp ativado. Etapa: %s' ;;
    postgres_runtime:fr-FR) host_message='L’image publiée de PostgreSQL a échoué au test d’initialisation isolée. Vérifiez la compatibilité du moteur d’exécution des conteneurs et de libseccomp sur l’hôte ; conservez seccomp activé. Étape : %s' ;;
    postgres_runtime:ja-JP) host_message='リリース版 PostgreSQL イメージの隔離初期化テストに失敗しました。ホストのコンテナランタイムと libseccomp の互換性を確認し、seccomp は有効のままにしてください。段階：%s' ;;
    engine:zh-CN) host_message='Docker Engine API %s 过旧；需要 API %s 或更新版本。请先安排服务端升级；更新客户端不能升级 Docker Engine。' ;;
    engine:en-US) host_message='Docker Engine API %s is too old; API %s or newer is required. Arrange a server upgrade first; updating the client does not upgrade Docker Engine.' ;;
    engine:es-ES) host_message='La API %s de Docker Engine es demasiado antigua; se requiere la API %s o posterior. Planifique primero la actualización del servidor; actualizar el cliente no actualiza Docker Engine.' ;;
    engine:pt-BR) host_message='A API %s do Docker Engine é antiga demais; é necessária a API %s ou posterior. Planeje primeiro a atualização do servidor; atualizar o cliente não atualiza o Docker Engine.' ;;
    engine:fr-FR) host_message='L’API %s de Docker Engine est trop ancienne ; l’API %s ou ultérieure est requise. Planifiez d’abord la mise à niveau du serveur ; mettre à jour le client ne met pas à niveau Docker Engine.' ;;
    engine:ja-JP) host_message='Docker Engine API %s は古すぎます。API %s 以降が必要です。先にサーバーの更新を計画してください。クライアントの更新では Docker Engine は更新されません。' ;;
    legacy_docker_os:zh-CN) host_message='%s 已不在 Docker 官方维护的 CentOS 安装范围内。请规划迁移到受支持的系统后再升级 Docker Engine；不要直接运行当前的一键 Docker 安装命令。官方要求：%s' ;;
    legacy_docker_os:en-US) host_message='%s is outside the maintained CentOS versions supported by Docker installation packages. Plan a migration to a supported OS before upgrading Docker Engine; do not run the current Docker convenience installer directly. Official requirements: %s' ;;
    legacy_docker_os:es-ES) host_message='%s no está entre las versiones de CentOS mantenidas que admiten los paquetes de instalación de Docker. Planifique la migración a un sistema compatible antes de actualizar Docker Engine; no ejecute directamente el instalador automatizado actual de Docker. Requisitos oficiales: %s' ;;
    legacy_docker_os:pt-BR) host_message='%s está fora das versões mantidas do CentOS compatíveis com os pacotes de instalação do Docker. Planeje a migração para um sistema compatível antes de atualizar o Docker Engine; não execute diretamente o instalador automático atual do Docker. Requisitos oficiais: %s' ;;
    legacy_docker_os:fr-FR) host_message='%s ne fait pas partie des versions maintenues de CentOS prises en charge par les paquets Docker. Planifiez une migration vers un système pris en charge avant de mettre à niveau Docker Engine ; n’exécutez pas directement le script d’installation automatisée actuel de Docker. Conditions officielles : %s' ;;
    legacy_docker_os:ja-JP) host_message='%s は Docker のインストールパッケージが対応する保守中の CentOS バージョンに含まれません。Docker Engine の更新前に対応 OS への移行を計画し、現在の Docker 自動インストールスクリプトをそのまま実行しないでください。公式要件：%s' ;;
    cpu_required:zh-CN) host_message='主机不支持 CPU 配额。修复内核，或显式设置 LINKSENSE_CPU_QUOTA_MODE=compatible 接受取消 CPU 配额。' ;;
    cpu_required:en-US) host_message='CPU quotas are unavailable. Repair the kernel or explicitly set LINKSENSE_CPU_QUOTA_MODE=compatible to accept unrestricted CPU use.' ;;
    cpu_required:es-ES) host_message='Las cuotas de CPU no están disponibles. Repare el kernel o establezca explícitamente LINKSENSE_CPU_QUOTA_MODE=compatible para aceptar el uso de CPU sin límite.' ;;
    cpu_required:pt-BR) host_message='As cotas de CPU não estão disponíveis. Corrija o kernel ou defina explicitamente LINKSENSE_CPU_QUOTA_MODE=compatible para aceitar o uso de CPU sem limite.' ;;
    cpu_required:fr-FR) host_message='Les quotas CPU sont indisponibles. Corrigez le noyau ou définissez explicitement LINKSENSE_CPU_QUOTA_MODE=compatible pour accepter une utilisation CPU sans limite.' ;;
    cpu_required:ja-JP) host_message='CPU クォータを利用できません。カーネルを修復するか、CPU 使用量の制限解除を承認して LINKSENSE_CPU_QUOTA_MODE=compatible を明示的に設定してください。' ;;
    cpu_warning:zh-CN) host_message='警告：此安装显式使用 CPU 兼容模式，不限制 CPU 时间；内存、PID 和其他隔离限制仍然保留。' ;;
    cpu_warning:en-US) host_message='Warning: this installation explicitly uses CPU compatibility mode without CPU time limits; memory, PID and other isolation limits remain enabled.' ;;
    cpu_warning:es-ES) host_message='Advertencia: esta instalación usa explícitamente el modo compatible sin límites de tiempo de CPU; conserva los límites de memoria, PID y demás medidas de aislamiento.' ;;
    cpu_warning:pt-BR) host_message='Aviso: esta instalação usa explicitamente o modo compatível sem limites de tempo de CPU; os limites de memória, PID e demais medidas de isolamento continuam ativos.' ;;
    cpu_warning:fr-FR) host_message='Attention : cette installation utilise explicitement le mode compatible sans limite de temps CPU ; les limites de mémoire, de PID et les autres protections restent actives.' ;;
    cpu_warning:ja-JP) host_message='警告：このインストールは CPU 時間を制限しない互換モードを明示的に使用しています。メモリ、PID、その他の分離制限は維持されます。' ;;
    capability:zh-CN) host_message='主机缺少必要的隔离能力。修复 Docker 或内核后重试：%s' ;;
    capability:en-US) host_message='Required isolation capabilities are unavailable. Repair Docker or the kernel and retry: %s' ;;
    capability:es-ES) host_message='Faltan capacidades de aislamiento necesarias. Repare Docker o el kernel y vuelva a intentarlo: %s' ;;
    capability:pt-BR) host_message='Faltam recursos de isolamento necessários. Corrija o Docker ou o kernel e tente novamente: %s' ;;
    capability:fr-FR) host_message='Des fonctions nécessaires à l’isolation sont indisponibles. Corrigez Docker ou le noyau, puis réessayez : %s' ;;
    capability:ja-JP) host_message='必要な分離機能がありません。Docker またはカーネルを修復して再実行してください：%s' ;;
    invalid_config:zh-CN) host_message='部署配置无效，或与已有安装不一致：%s' ;;
    invalid_config:en-US) host_message='The deployment configuration is invalid or conflicts with the existing installation: %s' ;;
    invalid_config:es-ES) host_message='La configuración de despliegue no es válida o contradice la instalación existente: %s' ;;
    invalid_config:pt-BR) host_message='A configuração de implantação é inválida ou conflita com a instalação existente: %s' ;;
    invalid_config:fr-FR) host_message='La configuration est invalide ou incompatible avec l’installation existante : %s' ;;
    invalid_config:ja-JP) host_message='デプロイ設定が無効か、既存のインストールと一致しません：%s' ;;
    download:zh-CN) host_message='下载失败，已达到重试或时间上限。检查网络与 HTTPS 代理后重新执行：%s' ;;
    download:en-US) host_message='Download failed within the retry/time limit. Check connectivity and the HTTPS proxy, then rerun: %s' ;;
    download:es-ES) host_message='La descarga falló dentro del límite de tiempo o reintentos. Compruebe la red y el proxy HTTPS y vuelva a ejecutar: %s' ;;
    download:pt-BR) host_message='A descarga falhou dentro do limite de tempo ou tentativas. Verifique a rede e o proxy HTTPS e execute novamente: %s' ;;
    download:fr-FR) host_message='Le téléchargement a échoué dans la limite de temps ou de tentatives. Vérifiez le réseau et le proxy HTTPS, puis relancez : %s' ;;
    download:ja-JP) host_message='時間または再試行の上限内にダウンロードできませんでした。接続と HTTPS プロキシを確認して再実行してください：%s' ;;
    pull:zh-CN) host_message='镜像拉取失败。Docker daemon 的代理与脚本代理独立；检查其网络、代理和磁盘后重试。不会自动重启 Docker：%s' ;;
    pull:en-US) host_message='Image pull failed. The Docker daemon proxy is separate from the script proxy; check its network, proxy and disk, then retry. Docker will not be restarted automatically: %s' ;;
    pull:es-ES) host_message='Falló la descarga de la imagen. El proxy del daemon Docker es independiente del proxy del script; compruebe su red, proxy y disco y reintente. Docker no se reiniciará automáticamente: %s' ;;
    pull:pt-BR) host_message='Falha ao baixar a imagem. O proxy do daemon Docker é separado do proxy do script; verifique rede, proxy e disco e tente novamente. O Docker não será reiniciado automaticamente: %s' ;;
    pull:fr-FR) host_message='Échec du téléchargement de l’image. Le proxy du daemon Docker est distinct de celui du script ; vérifiez son réseau, son proxy et son disque. Docker ne sera pas redémarré automatiquement : %s' ;;
    pull:ja-JP) host_message='イメージ取得に失敗しました。Docker daemon のプロキシはスクリプトのプロキシとは別です。接続、プロキシ、ディスクを確認してください。Docker は自動再起動しません：%s' ;;
    pull_dns:zh-CN) host_message='Docker 无法解析镜像仓库域名。请检查 Docker 主机的 DNS 和守护进程代理，修复后用 --check-network 重试。' ;;
    pull_dns:en-US) host_message='Docker could not resolve a registry name. Check the Docker host DNS and daemon proxy, then retry with --check-network.' ;;
    pull_dns:es-ES) host_message='Docker no pudo resolver el nombre del registro. Revise el DNS del host y el proxy del daemon de Docker y repita la prueba con --check-network.' ;;
    pull_dns:pt-BR) host_message='O Docker não conseguiu resolver o nome do registro. Confira o DNS do host e o proxy do daemon do Docker e tente novamente com --check-network.' ;;
    pull_dns:fr-FR) host_message='Docker ne peut pas résoudre le nom du registre. Vérifiez la configuration DNS du serveur et le proxy du démon Docker, puis réessayez avec --check-network.' ;;
    pull_dns:ja-JP) host_message='Docker がレジストリの名前を解決できません。Docker ホストの DNS とデーモンのプロキシを確認し、--check-network で再試行してください。' ;;
    pull_detail:zh-CN) host_message='Docker 拉取输出的最后几行（%s）：' ;;
    pull_detail:en-US) host_message='Last lines of the Docker pull output (%s):' ;;
    pull_detail:es-ES) host_message='Últimas líneas de la salida de descarga de Docker (%s):' ;;
    pull_detail:pt-BR) host_message='Últimas linhas da saída de download do Docker (%s):' ;;
    pull_detail:fr-FR) host_message='Dernières lignes de la sortie de téléchargement Docker (%s) :' ;;
    pull_detail:ja-JP) host_message='Docker の取得出力の最終行（%s）：' ;;
    postgres_backup:zh-CN) host_message='无法创建或验证 PostgreSQL 备份（%s）。请保留现有备份，检查可用空间和 Docker 连接后重试。' ;;
    postgres_backup:en-US) host_message='Could not create or verify the PostgreSQL backup (%s). Keep existing backups and check free space and the Docker connection before retrying.' ;;
    postgres_backup:es-ES) host_message='No se pudo crear o verificar la copia de seguridad de PostgreSQL (%s). Conserve las copias existentes y compruebe el espacio libre y la conexión a Docker antes de volver a intentarlo.' ;;
    postgres_backup:pt-BR) host_message='Não foi possível criar ou verificar o backup do PostgreSQL (%s). Mantenha os backups existentes e confira o espaço livre e a conexão com o Docker antes de tentar novamente.' ;;
    postgres_backup:fr-FR) host_message='Impossible de créer ou de vérifier la sauvegarde PostgreSQL (%s). Conservez les sauvegardes existantes et vérifiez la place disponible et la connexion à Docker avant de réessayer.' ;;
    postgres_backup:ja-JP) host_message='PostgreSQL のバックアップを作成または検証できませんでした（%s）。既存のバックアップを保持し、空き容量と Docker の接続を確認してから再試行してください。' ;;
    postgres_backup_size:zh-CN) host_message='无法读取用于备份的 PostgreSQL 数据库大小。请确认当前安装的 PostgreSQL 服务能响应查询后重试（%s）。' ;;
    postgres_backup_size:en-US) host_message='Could not read the PostgreSQL database size for the backup. Verify that the installed PostgreSQL service responds to queries, then retry (%s).' ;;
    postgres_backup_size:es-ES) host_message='No se pudo leer el tamaño de la base de datos PostgreSQL para la copia de seguridad. Compruebe que el servicio PostgreSQL instalado responde a las consultas y vuelva a intentarlo (%s).' ;;
    postgres_backup_size:pt-BR) host_message='Não foi possível ler o tamanho do banco de dados PostgreSQL para o backup. Verifique se o serviço PostgreSQL instalado responde a consultas e tente novamente (%s).' ;;
    postgres_backup_size:fr-FR) host_message='Impossible de lire la taille de la base de données PostgreSQL pour la sauvegarde. Vérifiez que le service PostgreSQL installé répond aux requêtes, puis réessayez (%s).' ;;
    postgres_backup_size:ja-JP) host_message='バックアップに必要な PostgreSQL データベースのサイズを取得できませんでした。インストール済みの PostgreSQL サービスがクエリに応答することを確認してから、再試行してください（%s）。' ;;
    storage_plan:zh-CN) host_message='待下载镜像 %s/%s，预计需预留 %s MiB 磁盘空间和 %s 个 inode。' ;;
    storage_plan:en-US) host_message='Images to download %s/%s. Reserve %s MiB of disk space and %s inodes.' ;;
    storage_plan:es-ES) host_message='Imágenes por descargar %s/%s. Reserve %s MiB de espacio en disco y %s inodos.' ;;
    storage_plan:pt-BR) host_message='Imagens a baixar %s/%s. Reserve %s MiB de espaço em disco e %s inodes.' ;;
    storage_plan:fr-FR) host_message='Images à télécharger %s/%s. Prévoyez %s MiB d’espace disque et %s inœuds.' ;;
    storage_plan:ja-JP) host_message='ダウンロードが必要なイメージは %s/%s 件です。ディスクの空き容量 %s MiB と inode %s 個を確保してください。' ;;
    storage:zh-CN) host_message='Docker 存储空间或 inode 不足，或无法读取。不会删除现有数据或镜像：%s' ;;
    storage:en-US) host_message='Docker storage space/inodes are insufficient or unreadable. Existing data and images will not be deleted: %s' ;;
    storage:es-ES) host_message='El espacio o los inodos de Docker son insuficientes o no se pueden leer. No se eliminarán datos ni imágenes existentes: %s' ;;
    storage:pt-BR) host_message='O espaço ou os inodes do Docker são insuficientes ou ilegíveis. Dados e imagens existentes não serão removidos: %s' ;;
    storage:fr-FR) host_message='L’espace ou les inodes de Docker sont insuffisants ou illisibles. Les données et images existantes ne seront pas supprimées : %s' ;;
    storage:ja-JP) host_message='Docker の空き容量または inode が不足しているか、読み取れません。既存のデータやイメージは削除しません：%s' ;;
    memory_plan:zh-CN) host_message='Docker 内存共 %s MiB，当前可用 %s MiB，首次启动需 %s MiB。' ;;
    memory_plan:en-US) host_message='Docker has %s MiB of memory, %s MiB available. First startup requires %s MiB.' ;;
    memory_plan:es-ES) host_message='Docker tiene %s MiB de memoria y %s MiB disponibles. El primer inicio requiere %s MiB.' ;;
    memory_plan:pt-BR) host_message='O Docker tem %s MiB de memória e %s MiB disponíveis. A primeira inicialização requer %s MiB.' ;;
    memory_plan:fr-FR) host_message='Docker dispose de %s MiB de mémoire, dont %s MiB disponibles. Le premier démarrage nécessite %s MiB.' ;;
    memory_plan:ja-JP) host_message='Docker のメモリは合計 %s MiB、現在の空きは %s MiB です。初回起動には %s MiB 必要です。' ;;
    memory:zh-CN) host_message='内存检查未通过。请检查 Docker 内存分配、当前负载和服务内存配置后重试。%s' ;;
    memory:en-US) host_message='Memory check failed. Check Docker memory, current load and service limits before retrying. %s' ;;
    memory:es-ES) host_message='Falló la comprobación de memoria. Revise la memoria de Docker, la carga actual y los límites de los servicios antes de reintentar. %s' ;;
    memory:pt-BR) host_message='A verificação de memória falhou. Confira a memória do Docker, a carga atual e os limites dos serviços antes de tentar novamente. %s' ;;
    memory:fr-FR) host_message='Échec de la vérification de la mémoire. Vérifiez la mémoire de Docker, la charge actuelle et les limites des services avant de réessayer. %s' ;;
    memory:ja-JP) host_message='メモリの確認に失敗しました。Docker のメモリ割り当て、現在の負荷、各サービスの制限を確認して再試行してください。%s' ;;
    memory_budget_warning:zh-CN) host_message='警告：当前可用内存为 %s MiB，低于服务内存上限合计及预留余量 %s MiB。将继续，但并发任务或大文档处理可能因内存不足失败；建议降低负载或扩容。' ;;
    memory_budget_warning:en-US) host_message='Warning: %s MiB is available, below the combined service memory limits and headroom of %s MiB. Continuing, but concurrent tasks or large documents may run out of memory. Reduce the workload or add memory.' ;;
    memory_budget_warning:es-ES) host_message='Advertencia: hay %s MiB disponibles, menos que los límites de memoria de los servicios y el margen de %s MiB. Se continuará, pero las tareas simultáneas o los documentos grandes pueden agotar la memoria. Reduzca la carga o amplíe la memoria.' ;;
    memory_budget_warning:pt-BR) host_message='Aviso: há %s MiB disponíveis, abaixo dos limites de memória dos serviços e da margem de %s MiB. A operação continuará, mas tarefas simultâneas ou documentos grandes podem esgotar a memória. Reduza a carga ou amplie a memória.' ;;
    memory_budget_warning:fr-FR) host_message='Attention : %s MiB sont disponibles, en dessous des limites mémoire cumulées des services et de la marge de %s MiB. L’opération continue, mais des tâches simultanées ou de gros documents peuvent épuiser la mémoire. Réduisez la charge ou ajoutez de la mémoire.' ;;
    memory_budget_warning:ja-JP) host_message='警告：利用可能なメモリは %s MiB で、サービスのメモリ上限の合計と余裕分の %s MiB を下回っています。処理は続行しますが、同時タスクや大きな文書の処理でメモリ不足になる可能性があります。負荷を減らすか、メモリを増やしてください。' ;;
    tools:zh-CN) host_message='私有 Docker 工具不可用或校验失败。不会覆盖系统工具；修复工具或重新运行安装器：%s' ;;
    tools:en-US) host_message='Private Docker tools are unavailable or failed verification. System tools will not be overwritten; repair the tools or rerun the installer: %s' ;;
    tools:es-ES) host_message='Las herramientas privadas de Docker no están disponibles o falló su verificación. No se sobrescribirán las del sistema; repárelas o vuelva a ejecutar el instalador: %s' ;;
    tools:pt-BR) host_message='As ferramentas privadas do Docker estão indisponíveis ou falharam na verificação. As ferramentas do sistema não serão sobrescritas; corrija-as ou execute o instalador novamente: %s' ;;
    tools:fr-FR) host_message='Les outils Docker privés sont indisponibles ou ont échoué à la vérification. Les outils système ne seront pas remplacés ; corrigez-les ou relancez l’installateur : %s' ;;
    tools:ja-JP) host_message='専用 Docker ツールを利用できないか、検証に失敗しました。システムのツールは上書きしません。修復またはインストーラーを再実行してください：%s' ;;
    sysctl:zh-CN) host_message='Elasticsearch 要求 vm.max_map_count 至少为 262144。请调整 Docker 所在主机或虚拟机后重试：%s' ;;
    sysctl:en-US) host_message='Elasticsearch requires vm.max_map_count >= 262144. Adjust the Docker host or VM, then retry: %s' ;;
    sysctl:es-ES) host_message='Elasticsearch requiere vm.max_map_count >= 262144. Ajuste el host o la máquina virtual de Docker y vuelva a intentarlo: %s' ;;
    sysctl:pt-BR) host_message='O Elasticsearch exige vm.max_map_count >= 262144. Ajuste o host ou a máquina virtual do Docker e tente novamente: %s' ;;
    sysctl:fr-FR) host_message='Elasticsearch exige vm.max_map_count >= 262144. Ajustez l’hôte ou la VM Docker, puis réessayez : %s' ;;
    sysctl:ja-JP) host_message='Elasticsearch には vm.max_map_count >= 262144 が必要です。Docker ホストまたは VM を調整して再実行してください：%s' ;;
    probe:zh-CN) host_message='真实容器能力检查失败；不会继续启动业务服务。检查 Docker 或内核配置后重试：%s' ;;
    probe:en-US) host_message='The real container capability probe failed; application startup is blocked. Check Docker or kernel settings and retry: %s' ;;
    probe:es-ES) host_message='Falló la comprobación real de capacidades del contenedor; se bloquea el inicio de la aplicación. Compruebe Docker o el kernel y reintente: %s' ;;
    probe:pt-BR) host_message='A verificação real dos recursos do contêiner falhou; a aplicação não será iniciada. Verifique o Docker ou o kernel e tente novamente: %s' ;;
    probe:fr-FR) host_message='La vérification réelle des capacités du conteneur a échoué ; le démarrage est bloqué. Vérifiez Docker ou le noyau : %s' ;;
    probe:ja-JP) host_message='実コンテナによる機能確認に失敗したため、アプリケーションの起動を中止します。Docker またはカーネルの設定を確認してください：%s' ;;
    stability:zh-CN) host_message='服务稳定性检查失败，检测到重启、OOM 或未就绪服务。状态已保留，检查日志后重跑对应脚本；已有安装可运行 linksense doctor：%s' ;;
    stability:en-US) host_message='Service stability checks detected a restart, OOM or unready service. State was preserved; review logs and rerun the matching script. Existing installations can use linksense doctor: %s' ;;
    stability:es-ES) host_message='La comprobación de estabilidad detectó un reinicio, OOM o servicio no listo. Se conservó el estado; revise los registros y vuelva a ejecutar el script correspondiente. Las instalaciones existentes pueden usar linksense doctor: %s' ;;
    stability:pt-BR) host_message='A verificação de estabilidade detectou reinício, OOM ou serviço não pronto. O estado foi preservado; verifique os logs e execute novamente o script correspondente. Instalações existentes podem usar linksense doctor: %s' ;;
    stability:fr-FR) host_message='La vérification de stabilité a détecté un redémarrage, un OOM ou un service indisponible. L’état est conservé ; consultez les journaux et relancez le script correspondant. Les installations existantes peuvent utiliser linksense doctor : %s' ;;
    stability:ja-JP) host_message='安定性チェックで再起動、OOM、または準備未完了のサービスを検出しました。状態は保持されています。ログを確認して対応するスクリプトを再実行してください。既存インストールでは linksense doctor を使用できます：%s' ;;
    port:zh-CN) host_message='默认端口已占用，首次安装改用 TCP %s；所选端口将被保存。' ;;
    port:en-US) host_message='The default port is occupied; this fresh installation will use TCP %s and preserve that choice.' ;;
    port:es-ES) host_message='El puerto predeterminado está ocupado; esta nueva instalación usará TCP %s y conservará esa elección.' ;;
    port:pt-BR) host_message='A porta padrão está ocupada; esta nova instalação usará TCP %s e manterá essa escolha.' ;;
    port:fr-FR) host_message='Le port par défaut est occupé ; cette nouvelle installation utilisera TCP %s et conservera ce choix.' ;;
    port:ja-JP) host_message='既定のポートは使用中です。新規インストールは TCP %s を使用し、この設定を保存します。' ;;
    locked:zh-CN) host_message='另一个部署或管理操作正在运行，或锁文件不可信。等待操作结束后重试：%s' ;;
    locked:en-US) host_message='Another deployment/management operation is running, or its lock is untrusted. Wait for it to finish, then retry: %s' ;;
    locked:es-ES) host_message='Hay otra operación de despliegue o gestión en curso, o su bloqueo no es fiable. Espere a que termine y vuelva a intentarlo: %s' ;;
    locked:pt-BR) host_message='Outra operação de implantação ou gerenciamento está em andamento, ou o bloqueio não é confiável. Aguarde o término e tente novamente: %s' ;;
    locked:fr-FR) host_message='Une autre opération de déploiement ou de gestion est en cours, ou son verrou n’est pas fiable. Attendez sa fin, puis réessayez : %s' ;;
    locked:ja-JP) host_message='別のデプロイまたは管理操作が実行中か、ロックを信頼できません。完了後に再実行してください：%s' ;;
    baseline:zh-CN) host_message='基础部署检查已完成。如尚未配置模型，请在后台配置后另行验证真实 AI 任务。' ;;
    baseline:en-US) host_message='Base deployment checks are complete. If models are not configured, configure them in administration before verifying real AI tasks.' ;;
    baseline:es-ES) host_message='Las comprobaciones básicas del despliegue están completas. Si no hay modelos configurados, configúrelos en administración antes de verificar tareas reales de IA.' ;;
    baseline:pt-BR) host_message='As verificações básicas da implantação foram concluídas. Se os modelos ainda não estiverem configurados, configure-os na administração antes de verificar tarefas reais de IA.' ;;
    baseline:fr-FR) host_message='Les vérifications de base du déploiement sont terminées. Si les modèles ne sont pas configurés, configurez-les dans l’administration avant de vérifier des tâches IA réelles.' ;;
    baseline:ja-JP) host_message='基本デプロイの確認が完了しました。モデルが未設定の場合は、管理画面で設定してから実際の AI タスクを別途検証してください。' ;;
    diagnose_created:zh-CN) host_message='诊断包已生成：%s' ;;
    diagnose_created:en-US) host_message='Diagnostics archive created: %s' ;;
    diagnose_created:es-ES) host_message='Archivo de diagnóstico creado: %s' ;;
    diagnose_created:pt-BR) host_message='Pacote de diagnóstico criado: %s' ;;
    diagnose_created:fr-FR) host_message='Archive de diagnostic créée : %s' ;;
    diagnose_created:ja-JP) host_message='診断アーカイブを作成しました：%s' ;;
    diagnose_logs_warning:zh-CN) host_message='已包含服务日志。日志可能含用户内容或凭据，分享前请先检查。' ;;
    diagnose_logs_warning:en-US) host_message='Service logs were included. They may contain user content or credentials; review the archive before sharing.' ;;
    diagnose_logs_warning:es-ES) host_message='Se incluyeron registros de servicios. Pueden contener contenido de usuario o credenciales; revise el archivo antes de compartirlo.' ;;
    diagnose_logs_warning:pt-BR) host_message='Os logs dos serviços foram incluídos. Eles podem conter conteúdo do usuário ou credenciais; revise o pacote antes de compartilhar.' ;;
    diagnose_logs_warning:fr-FR) host_message='Les journaux des services ont été inclus. Ils peuvent contenir du contenu utilisateur ou des identifiants ; vérifiez l’archive avant de la partager.' ;;
    diagnose_logs_warning:ja-JP) host_message='サービスのログを含めました。ユーザー内容や認証情報が含まれる可能性があります。共有前に確認してください。' ;;
    diagnose_failed:zh-CN) host_message='无法生成诊断包。' ;;
    diagnose_failed:en-US) host_message='Could not create the diagnostics archive.' ;;
    diagnose_failed:es-ES) host_message='No se pudo crear el archivo de diagnóstico.' ;;
    diagnose_failed:pt-BR) host_message='Não foi possível criar o pacote de diagnóstico.' ;;
    diagnose_failed:fr-FR) host_message='Impossible de créer l’archive de diagnostic.' ;;
    diagnose_failed:ja-JP) host_message='診断アーカイブを作成できませんでした。' ;;
    stage_hint_install:zh-CN) host_message='%s 请先解决上面的错误，再用原命令重试。若有未完成的安装，请保留安装目录并使用 --diagnose 检查状态。' ;;
    stage_hint_install:en-US) host_message='%s Resolve the error above and retry the same command. For an interrupted install, keep the directory and use --diagnose to inspect its state.' ;;
    stage_hint_install:es-ES) host_message='%s Corrija el error indicado y repita el comando. Si se interrumpió la instalación, conserve el directorio y use --diagnose para comprobar su estado.' ;;
    stage_hint_install:pt-BR) host_message='%s Corrija o erro acima e repita o comando. Se a instalação foi interrompida, mantenha o diretório e use --diagnose para verificar o estado.' ;;
    stage_hint_install:fr-FR) host_message='%s Corrigez l’erreur ci-dessus et relancez la même commande. En cas d’interruption, conservez le répertoire et vérifiez l’état avec --diagnose.' ;;
    stage_hint_install:ja-JP) host_message='%s 上記のエラーを解消して、同じコマンドを再実行してください。インストールが中断した場合はディレクトリを残し、--diagnose で状態を確認してください。' ;;
    proxy_hint:zh-CN) host_message='检测到本机代理 %s 可用。重试时设置 https_proxy 和 HTTPS_PROXY 为该地址；Docker Engine 的代理需单独配置。' ;;
    proxy_hint:en-US) host_message='A local proxy is available at %s. Retry with https_proxy and HTTPS_PROXY set to that address; the Docker Engine proxy is configured separately.' ;;
    proxy_hint:es-ES) host_message='Hay un proxy local disponible en %s. Reintente con https_proxy y HTTPS_PROXY establecidos en esa dirección; el proxy de Docker Engine se configura por separado.' ;;
    proxy_hint:pt-BR) host_message='Há um proxy local disponível em %s. Tente novamente com https_proxy e HTTPS_PROXY definidos para esse endereço; o proxy do Docker Engine é configurado separadamente.' ;;
    proxy_hint:fr-FR) host_message='Un proxy local est disponible à l’adresse %s. Réessayez avec https_proxy et HTTPS_PROXY définis sur cette adresse ; le proxy de Docker Engine se configure séparément.' ;;
    proxy_hint:ja-JP) host_message='ローカルプロキシ %s が利用できます。https_proxy と HTTPS_PROXY をこのアドレスに設定して再試行してください。Docker Engine のプロキシは別途設定が必要です。' ;;
    convert_check_ok:zh-CN) host_message='%s → %s（版本 %s）的转换预检已通过。目标镜像中，本地已缓存 %d 个，正式转换时需拉取 %d 个。转换会等待正在执行的任务结束，并创建或复用已验证的 PostgreSQL 备份。' ;;
    convert_check_ok:en-US) host_message='Conversion preflight passed for %s → %s at %s. Target image counts are %d cached locally and %d to pull during conversion. Conversion waits for active work to finish and creates or reuses a verified PostgreSQL backup.' ;;
    convert_check_ok:es-ES) host_message='Se completó la verificación previa de %s → %s en la versión %s. De las imágenes de destino, %d están en la caché local y quedan %d por descargar durante la conversión. La conversión espera a que terminen las tareas activas y crea o reutiliza una copia de seguridad de PostgreSQL verificada.' ;;
    convert_check_ok:pt-BR) host_message='A verificação prévia de %s → %s na versão %s foi concluída com sucesso. Das imagens de destino, %d estão no cache local e %d precisam ser baixadas durante a conversão. A conversão aguarda a conclusão das tarefas em andamento e cria ou reutiliza um backup verificado do PostgreSQL.' ;;
    convert_check_ok:fr-FR) host_message='La vérification préalable de %s → %s pour la version %s a réussi. Pour les images cibles, %d sont en cache local et %d restent à télécharger pendant la conversion. La conversion attend la fin des tâches en cours et crée ou réutilise une sauvegarde PostgreSQL vérifiée.' ;;
    convert_check_ok:ja-JP) host_message='%s → %s（バージョン %s）の事前確認に合格しました。切り替え先のイメージは %d 件がローカルにキャッシュされており、残り %d 件は変換時に取得が必要です。変換では実行中の処理が完了してから、検証済みの PostgreSQL バックアップを作成または再利用します。' ;;
    convert_check_image_missing:zh-CN) host_message='请将预检所需的固定摘要镜像 %s 加入 Docker 本地缓存，然后重新运行预检。' ;;
    convert_check_image_missing:en-US) host_message='Cache the pinned probe image %s locally in Docker, then rerun the conversion preflight.' ;;
    convert_check_image_missing:es-ES) host_message='Guarde localmente en Docker la imagen de comprobación %s, identificada por su resumen, y vuelva a ejecutar la verificación previa.' ;;
    convert_check_image_missing:pt-BR) host_message='Carregue a imagem de verificação %s, fixada por digest, no cache local do Docker e execute novamente a verificação prévia.' ;;
    convert_check_image_missing:fr-FR) host_message='Ajoutez l’image de vérification %s, épinglée par son empreinte, au cache local de Docker, puis relancez la vérification préalable.' ;;
    convert_check_image_missing:ja-JP) host_message='ダイジェストで固定された検査用イメージ %s を Docker のローカルキャッシュに用意してから、事前確認を再実行してください。' ;;
    stage_hint_repair:zh-CN) host_message='阶段 %s 失败。先运行 linksense diagnose 生成诊断包；修复后重新运行 linksense repair，已有数据和卷不会被删除。' ;;
    stage_hint_repair:en-US) host_message='Stage %s failed. Run linksense diagnose to create a support bundle, then rerun linksense repair; existing data and volumes are preserved.' ;;
    stage_hint_repair:es-ES) host_message='La etapa %s falló. Ejecute linksense diagnose para crear un paquete de diagnóstico y después vuelva a ejecutar linksense repair; los datos y volúmenes existentes se conservan.' ;;
    stage_hint_repair:pt-BR) host_message='A etapa %s falhou. Execute linksense diagnose para criar um pacote de diagnóstico e depois execute linksense repair novamente; os dados e volumes existentes são preservados.' ;;
    stage_hint_repair:fr-FR) host_message='L’étape %s a échoué. Exécutez linksense diagnose pour créer une archive de diagnostic, puis relancez linksense repair ; les données et volumes existants sont conservés.' ;;
    stage_hint_repair:ja-JP) host_message='ステージ %s で失敗しました。linksense diagnose で診断アーカイブを作成し、linksense repair を再実行してください。既存のデータとボリュームは保持されます。' ;;
    stage_hint_upgrade:zh-CN) host_message='阶段 %s 失败。先运行 linksense diagnose；备份和 upgrade.pending 状态会保留，修复后重新运行 linksense upgrade 可续跑。' ;;
    stage_hint_upgrade:en-US) host_message='Stage %s failed. Run linksense diagnose first; the backup and upgrade.pending state are preserved, then rerun linksense upgrade to resume.' ;;
    stage_hint_upgrade:es-ES) host_message='La etapa %s falló. Ejecute linksense diagnose primero; la copia de seguridad y el estado upgrade.pending se conservan, después vuelva a ejecutar linksense upgrade para reanudar.' ;;
    stage_hint_upgrade:pt-BR) host_message='A etapa %s falhou. Execute linksense diagnose primeiro; o backup e o estado upgrade.pending são preservados, depois execute linksense upgrade novamente para retomar.' ;;
    stage_hint_upgrade:fr-FR) host_message='L’étape %s a échoué. Exécutez d’abord linksense diagnose ; la sauvegarde et l’état upgrade.pending sont conservés, puis relancez linksense upgrade pour reprendre.' ;;
    stage_hint_upgrade:ja-JP) host_message='ステージ %s で失敗しました。まず linksense diagnose を実行してください。バックアップと upgrade.pending の状態は保持されるため、linksense upgrade を再実行して続行できます。' ;;
    stage_hint_convert:zh-CN) host_message='阶段 %s 失败。运行 linksense diagnose，排除故障后重新运行同一个 linksense convert 命令。' ;;
    stage_hint_convert:en-US) host_message='Stage %s failed. Run linksense diagnose, resolve the failure, and rerun the same linksense convert command.' ;;
    stage_hint_convert:es-ES) host_message='La etapa %s falló. Ejecute linksense diagnose, resuelva el problema y vuelva a ejecutar el mismo comando linksense convert.' ;;
    stage_hint_convert:pt-BR) host_message='A etapa %s falhou. Execute linksense diagnose, corrija o problema e execute novamente o mesmo comando linksense convert.' ;;
    stage_hint_convert:fr-FR) host_message='L’étape %s a échoué. Exécutez linksense diagnose, corrigez le problème, puis relancez la même commande linksense convert.' ;;
    stage_hint_convert:ja-JP) host_message='ステージ %s で失敗しました。linksense diagnose を実行し、原因を解消してから同じ linksense convert コマンドを再実行してください。' ;;
    operation_pending:zh-CN) host_message='请先继续未完成的升级或版型转换，再更改服务。' ;;
    operation_pending:en-US) host_message='Resume the upgrade or edition conversion before changing services.' ;;
    operation_pending:es-ES) host_message='Reanude la actualización o el cambio de edición antes de modificar los servicios.' ;;
    operation_pending:pt-BR) host_message='Retome a atualização ou a mudança de edição antes de alterar os serviços.' ;;
    operation_pending:fr-FR) host_message='Reprenez la mise à niveau ou le changement d’édition avant de modifier les services.' ;;
    operation_pending:ja-JP) host_message='サービスを変更する前に、中断したアップグレードまたはエディションの切り替えを再開してください。' ;;
    install_incomplete:zh-CN) host_message='安装尚未完成。请在原目录继续运行 install-%s.sh，使用版本 %s。' ;;
    install_incomplete:en-US) host_message='Installation is incomplete. Rerun install-%s.sh in the same directory with version %s.' ;;
    install_incomplete:es-ES) host_message='La instalación está incompleta. Vuelva a ejecutar install-%s.sh en el mismo directorio con la versión %s.' ;;
    install_incomplete:pt-BR) host_message='A instalação está incompleta. Execute novamente install-%s.sh no mesmo diretório com a versão %s.' ;;
    install_incomplete:fr-FR) host_message='Installation incomplète. Relancez install-%s.sh dans le même répertoire avec la version %s.' ;;
    install_incomplete:ja-JP) host_message='インストールが完了していません。同じディレクトリで install-%s.sh をバージョン %s で再実行してください。' ;;
    backup_list_failed:zh-CN) host_message='无法读取备份清单。请检查备份卷和 Docker 状态。' ;;
    backup_list_failed:en-US) host_message='Could not read the backup list. Check the backup volume and Docker.' ;;
    backup_list_failed:es-ES) host_message='No se pudo leer la lista de copias de seguridad. Compruebe el volumen de copias de seguridad y Docker.' ;;
    backup_list_failed:pt-BR) host_message='Não foi possível ler a lista de backups. Verifique o volume de backups e o Docker.' ;;
    backup_list_failed:fr-FR) host_message='Lecture de la liste des sauvegardes impossible. Vérifiez le volume de sauvegarde et Docker.' ;;
    backup_list_failed:ja-JP) host_message='バックアップ一覧を読み取れません。バックアップボリュームと Docker を確認してください。' ;;
    backup_quick:zh-CN) host_message='已检查备份目录。运行 linksense backup list --verify 可完整读取备份。' ;;
    backup_quick:en-US) host_message='Only archive directories were checked. Run linksense backup list --verify for a full read.' ;;
    backup_quick:es-ES) host_message='Solo se revisaron los índices. Ejecute linksense backup list --verify para leer las copias completas.' ;;
    backup_quick:pt-BR) host_message='Somente os índices foram verificados. Execute linksense backup list --verify para ler os backups por completo.' ;;
    backup_quick:fr-FR) host_message='Seuls les index ont été vérifiés. Exécutez linksense backup list --verify pour lire les sauvegardes en entier.' ;;
    backup_quick:ja-JP) host_message='目次のみを確認しました。全体を読み取るには linksense backup list --verify を実行してください。' ;;
    backup_invalid:zh-CN) host_message='检测到未完成或无法读取的备份。请检查备份卷中的 postgres 目录。' ;;
    backup_invalid:en-US) host_message='Incomplete or unreadable backup detected. Check the postgres directory on the backup volume.' ;;
    backup_invalid:es-ES) host_message='Se detectó una copia incompleta o ilegible. Compruebe el directorio postgres del volumen de copias.' ;;
    backup_invalid:pt-BR) host_message='Foi detectado um backup incompleto ou ilegível. Verifique o diretório postgres no volume de backups.' ;;
    backup_invalid:fr-FR) host_message='Sauvegarde incomplète ou illisible. Vérifiez le répertoire postgres du volume de sauvegarde.' ;;
    backup_invalid:ja-JP) host_message='未完了または読み取れないバックアップがあります。バックアップボリュームの postgres ディレクトリを確認してください。' ;;
    diagnostics_omitted:zh-CN) host_message='脱敏失败，诊断包已排除 %s。' ;;
    diagnostics_omitted:en-US) host_message='Redaction failed. The diagnostics archive omits %s.' ;;
    diagnostics_omitted:es-ES) host_message='No se pudieron ocultar los datos confidenciales. Se omitió %s del archivo de diagnóstico.' ;;
    diagnostics_omitted:pt-BR) host_message='Falha ao ocultar dados confidenciais. O pacote de diagnóstico omitiu %s.' ;;
    diagnostics_omitted:fr-FR) host_message='Le masquage des données sensibles a échoué. Le fichier %s a été exclu des diagnostics.' ;;
    diagnostics_omitted:ja-JP) host_message='機密情報をマスクできなかったため、診断アーカイブから %s を除外しました。' ;;
    purge_blocked:zh-CN) host_message='已停止清除。无法确认 %s 的归属或使用状态，请核对 Docker 资源和安装记录后重试。' ;;
    purge_blocked:en-US) host_message='Purge stopped. Ownership or usage of %s could not be verified. Check Docker resources and installation records before retrying.' ;;
    purge_blocked:es-ES) host_message='El borrado se detuvo. No se pudo verificar la propiedad o el uso de %s. Compruebe los recursos de Docker y los registros de instalación antes de reintentar.' ;;
    purge_blocked:pt-BR) host_message='A exclusão foi interrompida. Não foi possível verificar a propriedade ou o uso de %s. Confira os recursos do Docker e os registros de instalação antes de tentar novamente.' ;;
    purge_blocked:fr-FR) host_message='Suppression interrompue. Impossible de confirmer à qui appartient %s ou son utilisation. Vérifiez les ressources Docker et la configuration enregistrée avant de réessayer.' ;;
    purge_blocked:ja-JP) host_message='削除を中止しました。%s の所有者または使用状況を確認できません。Docker リソースとインストール記録を確認してから再試行してください。' ;;
    uninstall_images:zh-CN) host_message='镜像已移除 %s 个，共用 %s 个未删，无法核实 %s 项。' ;;
    uninstall_images:en-US) host_message='Images removed %s, shared %s, unverified %s.' ;;
    uninstall_images:es-ES) host_message='Imágenes eliminadas %s, compartidas %s, sin verificar %s.' ;;
    uninstall_images:pt-BR) host_message='Imagens removidas %s, compartilhadas %s, não verificadas %s.' ;;
    uninstall_images:fr-FR) host_message='Images supprimées %s, partagées %s, non vérifiées %s.' ;;
    uninstall_images:ja-JP) host_message='削除したイメージ %s、共有中 %s、未確認 %s。' ;;
    purge_scope:zh-CN) host_message='将删除目录 %s、数据卷（含备份）%s 和网络 %s。' ;;
    purge_scope:en-US) host_message='This will remove directory %s, volumes (including backups) %s and networks %s.' ;;
    purge_scope:es-ES) host_message='Se eliminarán el directorio %s, los volúmenes (incluidas las copias de seguridad) %s y las redes %s.' ;;
    purge_scope:pt-BR) host_message='Serão excluídos o diretório %s, os volumes (incluindo os backups) %s e as redes %s.' ;;
    purge_scope:fr-FR) host_message='Le répertoire %s, les volumes (sauvegardes comprises) %s et les réseaux %s seront supprimés.' ;;
    purge_scope:ja-JP) host_message='ディレクトリ %s、バックアップを含むボリューム %s、ネットワーク %s を削除します。' ;;
    rollback_failed:zh-CN) host_message='无法验证原版服务已恢复。请保留续跑文件 %s（如存在）和数据库备份，先运行 linksense diagnose。' ;;
    rollback_failed:en-US) host_message='Could not verify that the previous services recovered. Keep the checkpoint at %s if present and the database backup, then run linksense diagnose.' ;;
    rollback_failed:es-ES) host_message='No se pudo verificar que los servicios anteriores se recuperaran. Conserve el archivo %s si existe y la copia de seguridad de la base de datos, y ejecute linksense diagnose.' ;;
    rollback_failed:pt-BR) host_message='Não foi possível verificar se os serviços anteriores voltaram a funcionar. Guarde o arquivo %s, se existir, e o backup do banco de dados, depois execute linksense diagnose.' ;;
    rollback_failed:fr-FR) host_message='Impossible de vérifier le rétablissement des services précédents. Conservez le fichier %s s’il existe et la sauvegarde de la base de données, puis exécutez linksense diagnose.' ;;
    rollback_failed:ja-JP) host_message='以前のサービスが復旧したことを確認できませんでした。再開用ファイル %s がある場合はデータベースのバックアップとともに保存し、linksense diagnose を実行してください。' ;;
    *) host_message='%s' ;;
  esac
  printf "$host_message\n" "$@"
}

# FD 3 is an optional manager pipe. Send only small, public fields in one
# write so concurrent workers cannot mix records. Losing the observer must
# never interrupt a backup, migration, or recovery.
host_event() {
  [ "${LINKSENSE_MANAGER_EVENTS:-}" = 1 ] || return 0
  case "$1:$#" in
    installed:1) ;;
    warning:2) [ "$2" = update_checks_unsupported ] || return 0 ;;
    cleanup:4)
      case "$2$3$4" in ''|*[!0-9]*) return 0 ;; esac ;;
    stage:3|memory:3|startup:3|storage:3|images:3|port:2)
      case "$2${3:-}" in ''|*[!0-9]*) return 0 ;; esac ;;
    release:3)
      case "$2" in *[!v0-9.]*) return 0 ;; esac
      case "$3" in *[!0-9a-f]*) return 0 ;; esac
      [ "${#2}" -le 64 ] && [ "${#3}" -eq 64 ] || return 0 ;;
    reason:2)
      case "$2" in
        http_port|saved_port|port_change|public_url|install_dir|release_url|image_mirror|tokenizer_mirror|cpu_mode|cpu_change) ;;
        missing_state|saved_state|private_file|checkpoint|version|edition|manifest|checksum|invalid_args|platform|full_cpu|launcher|cache) ;;
        resources|compose|project|volume|network|active_tasks|unhealthy|downgrade|uninstall|curl|cmp|script) ;;
        docker|credential|docker_context|docker_unreachable|docker_api) ;;
        *) return 0 ;;
      esac ;;
    failure:2)
      case "$2" in
        docker_mount|docker_missing|docker_context|docker_unreachable|docker_client|docker_api|compose_missing|compose_old|setup_credential) ;;
        capability|convert_check_image_missing|cpu_required|credential|download|engine|invalid_config|locked|memory|missing|no_checkpoint|operation_pending|port|postgres_backup|postgres_backup_size|postgres_runtime|probe|pull|required_command|stability|storage|sysctl|tools|permissions|docker|migration_pending) ;;
        *) return 0 ;;
      esac ;;
    probe:2) [ "$2" = full ] || return 0 ;;
    doctor:2) case "$2" in host|installed) ;; *) return 0 ;; esac ;;
    deferred:2) [ "$2" = storage ] || return 0 ;;
    network:3)
      case "$2" in terminal|docker|credentials|pull|tokenizer) ;; *) return 0 ;; esac
      case "$3" in pass|fail) ;; *) return 0 ;; esac ;;
    image:3|pull:3|layer:5)
      case "$2" in
        LINKSENSE_API|LINKSENSE_WEB|LINKSENSE_MIGRATE|LINKSENSE_RUNNER|LINKSENSE_WORKER|POSTGRES|REDIS|MINIO|MINIO_CLIENT|BUSYBOX|GATEWAY|ELASTICSEARCH|DOCLING) ;;
        *) return 0 ;;
      esac
      if [ "$1" = layer ]; then
        case "$3" in ''|*[!0-9a-f]*) return 0 ;; esac
        case "$4$5" in ''|*[!0-9]*) return 0 ;; esac
      else
        case "$3" in origin|mirror|cache) ;; *) return 0 ;; esac
      fi ;;
    *) return 0 ;;
  esac
  # Redirect the whole subshell. On macOS sh a failed builtin printf can
  # otherwise flush buffered bytes to the original stdout after EPIPE.
  (trap '' PIPE; IFS=' '; printf '%s\n' "$*") 2>/dev/null >&3 || :
}

host_report_missing_state() {
  # A damaged or incomplete instance must not be offered as an empty target.
  if [ -e "$INSTALL_DIR" ] || [ -L "$INSTALL_DIR" ]; then host_event reason missing_state; host_event failure invalid_config
  else host_event failure missing; fi
}

host_config_failure() {
  # Convert internal field names and checks to public reasons. Never send their values.
  case "$1" in
    LINKSENSE_INSTALL_DIR|installation_root|install_directory_changed) host_event reason install_dir ;;
    LINKSENSE_RELEASE_BASE_URL) host_event reason release_url ;;
    LINKSENSE_IMAGE_MIRROR) host_event reason image_mirror ;;
    LINKSENSE_HUGGINGFACE_MIRRORS) host_event reason tokenizer_mirror ;;
    LINKSENSE_CPU_QUOTA_MODE) host_event reason cpu_mode ;;
    CPU_mode_change_requires_upgrade|release_has_no_CPU_compatibility_support) host_event reason cpu_change ;;
    LINKSENSE_MANAGER_MANIFEST|image_digest) host_event reason checksum ;;
    RESOURCE_*|TOKENIZER_FILE_*|image_reserve=*) host_event reason manifest ;;
    edition|LINKSENSE_EDITION) host_event reason edition ;;
    installer_arguments) host_event reason invalid_args ;;
    cache_*) host_event reason cache ;;
    Docker_credsStore) host_event reason credential ;;
    Docker_NCPU|docker_*_list|*/inspect) host_event reason docker ;;
    LINKSENSE_*_MEMORY_MB*|LINKSENSE_*_NODE_OPTIONS|LINKSENSE_DOCLING_*_CPUS|LINKSENSE_KB_*_CONCURRENCY) host_event reason resources ;;
    linksense-knowledge-internal/*|LINKSENSE_KNOWLEDGE_NETWORK) host_event reason network ;;
    LINKSENSE_*_VOLUME|STATE_DATA_VOLUMES|*/ownership*|*/identity|backups|user-data) host_event reason volume ;;
    COMPOSE_PROJECT_NAME|com.docker.compose.project*|worker_instance) host_event reason project ;;
    STATE_*|install-state.env|installation_identity) host_event reason saved_state ;;
    UPGRADE_*|*.pending|conflicting_checkpoints) host_event reason checkpoint ;;
    purge_*) host_event reason uninstall ;;
    */bin) host_event reason launcher ;;
  esac
  host_event failure invalid_config
}

host_fail() {
  host_error=$1
  shift
  if [ "${LINKSENSE_MANAGER_EVENTS:-}" = 1 ]; then
    case "$host_error:${1:-}" in
      invalid_config:*) host_config_failure "${1:-}" ;;
      required_command:*) host_event reason "${1%% *}"; host_event failure required_command ;;
      tools:DockerDesktop)
        if [ -z "$DOCKER_CLI" ]; then host_event failure docker_missing
        else host_event failure docker_client; fi ;;
      engine:*) host_event failure docker_api ;;
      pull:*) host_event failure "${host_pull_failure:-pull}" ;;
      *) host_event failure "$host_error" ;;
    esac
  fi
  printf '[LS_HOST_%s] ' "$host_error" >&2
  host_text "$host_error" "$@" >&2
  exit 1
}

host_check_docker_credentials() (
  [ "${HOST_OS:-$(uname -s)}" = Darwin ] || return 0
  host_config=${DOCKER_CONFIG:-${HOME:-}/.docker}/config.json
  [ -f "$host_config" ] || return 0
  # Registry-specific helpers override credsStore; let each pull select its helper.
  host_helpers=$(plutil -extract credHelpers raw -expect dictionary -o - "$host_config" 2>/dev/null || true)
  [ -z "$host_helpers" ] || return 0
  if ! host_store=$(plutil -extract credsStore raw -expect string -o - "$host_config" 2>/dev/null); then return 0; fi
  [ -n "$host_store" ] || return 0
  case "$host_store" in *[!A-Za-z0-9_.-]*) host_fail invalid_config Docker_credsStore ;; esac
  command -v "docker-credential-$host_store" >/dev/null 2>&1 || host_fail credential "docker-credential-$host_store"
)

read_key() {
  file=$1
  expected=$2
  awk -F= -v expected="$expected" '
    $1 == expected {
      count += 1
      value = substr($0, length($1) + 2)
    }
    END {
      if (count != 1) exit 1
      print value
    }
  ' "$file"
}

host_completed_checkpoint() {
  [ -f "$1/upgrade.pending" ] || return 1
  checkpoint_uid=$(id -u) || return 1
  for checkpoint_file in "$1/upgrade.pending" "$1/install-state.env" "$1/.env"; do
    [ -f "$checkpoint_file" ] && [ ! -L "$checkpoint_file" ] && [ -r "$checkpoint_file" ] &&
      [ "$(file_owner_uid "$checkpoint_file" 2>/dev/null)" = "$checkpoint_uid" ] &&
      [ "$(file_mode "$checkpoint_file" 2>/dev/null)" = 600 ] || return 1
  done
  # The verified state is committed before the checkpoint is deleted.
  LC_ALL=C awk -v install_dir="$1" -v known="$HOST_UPGRADE_CHECKPOINT_FIELDS" '
    BEGIN {
      split(known, fields, " ")
      for (field in fields) allowed["UPGRADE_" fields[field]]=1
    }
    /^#/ || /^$/ { next }
    {
      separator=index($0, "=")
      key=substr($0, 1, separator - 1)
      value=substr($0, separator + 1)
      safe_value=(value ~ /^[][A-Za-z0-9_.\/:@?&=+,-]*$/)
      if (FILENAME == ARGV[3] && key == "WORKFLOW_POSTGRES_ENCRYPTION_KEYS")
        safe_value=(value ~ /^[][A-Za-z0-9_.\/:=+,"{} -]*$/)
      if (FILENAME == ARGV[3] && key == "WORKFLOW_POSTGRES_URL")
        safe_value=(value ~ /^[A-Za-z0-9_.\/:@?&=+,%-]*$/)
      if (!separator || key !~ /^[A-Z][A-Z0-9_]*$/ || seen[FILENAME, key]++ || !safe_value) invalid=1
      if (FILENAME == ARGV[1]) {
        if (!(key in allowed)) invalid=1
        pending[key]=value
      } else if (FILENAME == ARGV[2]) {
        state[key]=value
      } else {
        runtime[key]=value
      }
    }
    END {
      edition=state["STATE_EDITION"]
      platform=state["STATE_PLATFORM"]
      version=state["STATE_RELEASE_VERSION"]
      digest=state["STATE_MANIFEST_SHA256"]
      source=pending["UPGRADE_FROM_VERSION"]
      if ("UPGRADE_UPDATE_CHECK_DISABLED" in pending && pending["UPGRADE_UPDATE_CHECK_DISABLED"] != "true") exit 1
      if ("UPGRADE_TELEMETRY_DISABLED" in pending && pending["UPGRADE_TELEMETRY_DISABLED"] != "true") exit 1
      backup=pending["UPGRADE_BACKUP_URI"]
      if ("UPGRADE_BACKUP_SHA256" in pending && (length(pending["UPGRADE_BACKUP_SHA256"]) != 64 ||
          pending["UPGRADE_BACKUP_SHA256"] !~ /^[0-9a-f]+$/)) exit 1
      if ("UPGRADE_WORLD_BACKUP_SHA256" in pending && (!("UPGRADE_BACKUP_SHA256" in pending) ||
          (pending["UPGRADE_WORLD_BACKUP_SHA256"] != "" &&
           (length(pending["UPGRADE_WORLD_BACKUP_SHA256"]) != 64 ||
            pending["UPGRADE_WORLD_BACKUP_SHA256"] !~ /^[0-9a-f]+$/)))) exit 1
      backup_volume=runtime["LINKSENSE_BACKUP_VOLUME"]
      completed=state["STATE_LAST_SUCCESS_AT"]
      started=pending["UPGRADE_STARTED_AT"]
      # Use explicit digit groups for older mawk releases.
      digits="[0-9][0-9]"
      timestamp="^" digits digits "-" digits "-" digits "T" digits ":" digits ":" digits "Z$"
      tag="^v[0-9]+[.][0-9]+[.][0-9]+$"
      if (invalid || pending["UPGRADE_FORMAT"] != "1" || pending["UPGRADE_MIGRATION_STARTED"] != "true" ||
          started !~ timestamp || completed !~ timestamp || started > completed ||
          state["STATE_FORMAT"] != "2" || state["STATE_INSTALL_DIR"] != install_dir ||
          edition !~ /^(core|full)$/ || platform !~ /^linux-(amd64|arm64)$/ ||
          version !~ tag || source !~ tag || length(digest) != 64 || digest !~ /^[0-9a-f]+$/ ||
          pending["UPGRADE_EDITION"] != edition || pending["UPGRADE_PLATFORM"] != platform ||
          pending["UPGRADE_TARGET_VERSION"] != version || pending["UPGRADE_TARGET_MANIFEST_SHA256"] != digest ||
          runtime["LINKSENSE_EDITION"] != edition || runtime["LINKSENSE_VERSION"] != version ||
          runtime["LINKSENSE_PLATFORM"] != platform || backup_volume !~ /^[A-Za-z0-9_.-]+$/) exit 1

      prefix="volume://" backup_volume "/postgres/linksense-preupgrade-" source "-to-" version "-"
      backup_suffix="^" digits digits digits digits "T" digits digits digits "Z[.]dump$"
      if (substr(backup, 1, length(prefix)) != prefix ||
          substr(backup, length(prefix) + 1) !~ backup_suffix) exit 1

      previous=state["STATE_PREVIOUS_EDITION"]
      if (source == version && previous ~ /^(core|full)$/ && previous != edition &&
          backup == state["STATE_LAST_CONVERSION_BACKUP_URI"] && completed == state["STATE_LAST_CONVERSION_AT"]) exit 0

      exit !(source == state["STATE_PREVIOUS_RELEASE_VERSION"] &&
             backup == state["STATE_LAST_UPGRADE_BACKUP_URI"] && completed == state["STATE_LAST_UPGRADE_AT"])
    }
  ' "$1/upgrade.pending" "$1/install-state.env" "$1/.env" 2>/dev/null
}

# Never echo an untrusted release path, userinfo or signed query into diagnostic output.
host_public_release_origin() (
  host_origin=$1
  case "$host_origin" in
    https://*) ;;
    *) return 1 ;;
  esac
  host_authority=${host_origin#https://}
  host_authority=${host_authority%%/*}
  case "$host_authority" in *[!A-Za-z0-9.:[\]-]*) return 1 ;; esac
  printf '%s' "$host_authority" | grep -Eq '^(\[[0-9A-Fa-f:]+\]|[A-Za-z0-9.-]+)(:[0-9]{1,5})?$' || return 1
  printf 'https://%s\n' "$host_authority"
)

host_validate_release_base() {
  case "$1" in
    *[!A-Za-z0-9_./:\[\]-]*) host_fail invalid_config LINKSENSE_RELEASE_BASE_URL ;;
  esac
  host_public_release_origin "$1" >/dev/null || host_fail invalid_config LINKSENSE_RELEASE_BASE_URL
}

host_redact_diagnostics() {
  # Discard the whole authorization value, including auth schemes and multiword values.
  LC_ALL=C sed -E \
    -e 's#([A-Za-z][A-Za-z0-9+.-]*://)[^/[:space:]]+@#\1[redacted]@#g' \
    -e 's|([A-Za-z][A-Za-z0-9+.-]*://[^?#[:space:]]+)[?#][^[:space:]]*|\1?[redacted]|g' \
    -e 's/([Aa][Uu][Tt][Hh][Oo][Rr][Ii][Zz][Aa][Tt][Ii][Oo][Nn]"?[[:space:]]*[=:][[:space:]]*).*/\1[redacted]/g' \
    -e 's/([Bb][Ee][Aa][Rr][Ee][Rr][[:space:]]+)[^[:space:]]+/\1[redacted]/g' \
    -e 's/(([Pp][Aa][Ss][Ss][Ww][Oo][Rr][Dd]|[Tt][Oo][Kk][Ee][Nn]|[Cc][Oo][Oo][Kk][Ii][Ee]|[Ss][Ee][Cc][Rr][Ee][Tt]([_-]?[Kk][Ee][Yy])?|([Aa][Pp][Ii]|[Aa][Cc][Cc][Ee][Ss][Ss]|[Mm][Aa][Ss][Tt][Ee][Rr])[_-]?[Kk][Ee][Yy])"?[[:space:]]*[=:][[:space:]]*).*/\1[redacted]/g'
}

host_network_request() (
  host_network_url=$1
  host_network_target=${2:-/dev/null}
  host_network_status=0
  curl --proto '=https' --proto-redir '=https' --tlsv1.2 --connect-timeout 10 --max-time 30 -fsSL -o "$host_network_target" "$host_network_url" >/dev/null 2>&1 || host_network_status=$?
  case "$host_network_status" in
    0) return 0 ;;
    16|92) curl --http1.1 --proto '=https' --proto-redir '=https' --tlsv1.2 --connect-timeout 10 --max-time 30 -fsSL -o "$host_network_target" "$host_network_url" >/dev/null 2>&1 ;;
    *) return "$host_network_status" ;;
  esac
)

host_proxy_hint() {
  [ "${LINKSENSE_PROXY_HINT:-auto}" != off ] || return 0
  for host_proxy_port in 7890 10808 10809; do
    host_proxy_url=http://127.0.0.1:$host_proxy_port
    if curl --noproxy '' --connect-timeout 2 --max-time 6 -sS -o /dev/null \
      -x "$host_proxy_url" https://github.com >/dev/null 2>&1; then
      host_text proxy_hint "$host_proxy_url"
      return 0
    fi
  done
  return 0
}

host_network_diagnostics() (
  set -f
  host_network_base=${1%/}
  host_validate_release_base "$host_network_base"
  host_image_mirrors >/dev/null || return 1
  shift
  case "${1:-}" in
    --gateway|--api) host_network_mode=$1; shift ;;
    *) host_network_mode=--api ;;
  esac
  host_network_failed=0
  host_network_tmp=$(mktemp -d)
  trap 'rm -r "$host_network_tmp"' EXIT
  TMP_ROOT=$host_network_tmp
  host_network_release_ok=false
  if host_network_request "$host_network_base/release-manifest.env" "$host_network_tmp/manifest"; then
    host_network_release_ok=true
    host_text network_pass terminal-release
  else
    host_text network_fail terminal-release
    host_text terminal_help
    host_network_failed=1
  fi
  case "$host_network_base" in
    https://github.com/LingX-AI/linksense/releases/*)
      if host_network_request https://linksense.org/raw/LingX-AI/linksense/main/deploy/install/install-core.sh ||
        host_network_request https://raw.githubusercontent.com/LingX-AI/linksense/main/deploy/install/install-core.sh; then
        host_text network_pass terminal-bootstrap
      else
        host_text network_fail terminal-bootstrap
        host_text terminal_help
        host_network_failed=1
      fi ;;
  esac
  if [ "$#" -eq 0 ]; then
    host_network_images_valid=false
    if [ "$host_network_release_ok" = true ] && host_network_request "$host_network_base/release-manifest.env.sha256" "$host_network_tmp/checksum"; then
      host_network_expected=$(awk 'NF { print $1; exit }' "$host_network_tmp/checksum")
      host_network_busybox=$(read_key "$host_network_tmp/manifest" IMAGE_BUSYBOX 2>/dev/null || true)
      host_network_api=$(read_key "$host_network_tmp/manifest" IMAGE_LINKSENSE_API 2>/dev/null || true)
      host_network_probe_image=$host_network_api
      # Fall back to the API only when the legacy manifest has no Gateway key.
      if [ "$host_network_mode" = --gateway ] && grep -Eq '^IMAGE_GATEWAY(=|$)' "$host_network_tmp/manifest"; then
        host_network_probe_image=$(read_key "$host_network_tmp/manifest" IMAGE_GATEWAY) || host_network_probe_image=
      fi
      if printf '%s' "$host_network_expected" | grep -Eq '^[0-9a-f]{64}$' &&
        [ "$(host_sha256 "$host_network_tmp/manifest")" = "$host_network_expected" ] &&
        host_pinned_image "$host_network_busybox" &&
        host_pinned_image "$host_network_api" &&
        host_pinned_image "$host_network_probe_image"; then
        set -- "$host_network_busybox" "$host_network_probe_image"
        host_network_images_valid=true
        host_text network_pass release-images
      fi
    fi
    if [ "$host_network_images_valid" != true ]; then
      host_text network_fail release-images
      host_text terminal_help
      host_network_failed=1
      set -- hello-world:latest
    fi
  fi
  if [ "$host_network_failed" = 0 ]; then host_event network terminal pass
  else host_event network terminal fail; fi
  if [ "${EDITION:-}" = full ] && [ "$host_network_release_ok" = true ]; then
    host_network_tokenizer_count=$(read_key "$host_network_tmp/manifest" TOKENIZER_FILE_COUNT 2>/dev/null) || host_network_tokenizer_count=
    host_network_tokenizer_url=$(read_key "$host_network_tmp/manifest" TOKENIZER_FILE_1_URL 2>/dev/null) || host_network_tokenizer_url=
    case "$host_network_tokenizer_count:$host_network_tokenizer_url" in
      [1-9]*:https://*)
        host_network_tokenizer_sources=$(host_tokenizer_sources "$host_network_tokenizer_url") || host_network_tokenizer_sources=
        host_network_tokenizer_source=
        for host_network_candidate in $host_network_tokenizer_sources; do
          if host_network_request "$host_network_candidate" "$host_network_tmp/tokenizer"; then
            host_network_tokenizer_source=${host_network_candidate#https://}
            host_network_tokenizer_source=${host_network_tokenizer_source%%/*}
            break
          fi
        done
        if [ -n "$host_network_tokenizer_source" ]; then
          host_event network tokenizer pass
          host_text network_pass "terminal-tokenizer:$host_network_tokenizer_source"
        else
          host_event network tokenizer fail
          host_text network_fail terminal-tokenizer
          host_text tokenizer_help
          host_network_failed=1
        fi ;;
    esac
  fi
  if [ -z "$DOCKER_CLI" ] || ! docker info >/dev/null 2>&1; then
    host_event network docker fail
    host_text network_fail docker-engine
    host_text docker_engine_help
    return 1
  fi
  host_event network docker pass
  host_text network_pass docker-engine
  host_text network_pass "docker-cli:$DOCKER_CLI"
  if (host_check_docker_credentials); then
    host_event network credentials pass
    host_text network_pass docker-credentials
  else
    host_event network credentials fail
    host_network_failed=1
  fi
  host_network_pulls=pass
  for host_network_image in "$@"; do
    HOST_PULLED_IMAGE=$host_network_image
    if case "$host_network_image" in
      hello-world:latest) host_bounded 120 "$DOCKER_CLI" pull "$host_network_image" >/dev/null 2>&1 ;;
      *) host_pull_image "$host_network_image" "$(($(date +%s) + 120))" probe ;;
    esac; then
      host_text network_pass "docker-pull:$HOST_PULLED_IMAGE"
    else
      [ "$?" -ne 130 ] || return 130
      host_text network_fail "docker-pull:$host_network_image"
      host_text docker_network_help
      host_network_pulls=fail
      host_network_failed=1
    fi
  done
  host_event network pull "$host_network_pulls"
  if [ "$host_network_failed" -ne 0 ]; then
    host_proxy_hint
  fi
  return "$host_network_failed"
)

host_sha256() {
  # A pipeline ending in awk would hide a checksum tool's read error.
  if command -v sha256sum >/dev/null 2>&1; then
    host_hash_line=$(sha256sum "$1") || return 1
  else
    host_hash_line=$(shasum -a 256 "$1") || return 1
  fi
  host_hash=${host_hash_line%% *}
  [ "${#host_hash}" -eq 64 ] || return 1
  case "$host_hash" in *[!a-f0-9]*) return 1 ;; esac
  printf '%s\n' "$host_hash"
}

# Keep this byte-for-byte aligned with controllerInstanceKey in the Runner.
host_worker_instance_key() {
  host_instance_hash=$(printf '["linksense-runner-storage-domain","%s","volume","%s"]' "$1" "$2" | host_sha256 -) || return 1
  printf '%.32s\n' "$host_instance_hash"
}

host_pinned_image() {
  case "$1" in *[!a-z0-9./_:@-]*|*//*|*..*) return 1 ;; esac
  printf '%s\n' "$1" | grep -Eq '^[a-z0-9][a-z0-9.-]*(:[0-9]{1,5})?/[a-z0-9][a-z0-9._/-]*@sha256:[0-9a-f]{64}$'
}

host_mirror_mappings() (
  # Validate one origin=mirror configuration and print its entries, one per line.
  host_mapping_config=$1
  host_mapping_name=$2
  [ "$host_mapping_config" != off ] || return 0
  [ "${#host_mapping_config}" -le 1024 ] || host_fail invalid_config "$host_mapping_name"
  case "$host_mapping_config" in
    *[!a-z0-9._:/=\;-]*|\;*|*\;|*\;\;*) host_fail invalid_config "$host_mapping_name" ;;
  esac
  host_mapping_count=0
  IFS=';'
  set -f
  for host_mapping in $host_mapping_config; do
    host_mapping_mirror=${host_mapping#*=}
    printf '%s\n' "$host_mapping" | grep -Eq '^[a-z0-9][a-z0-9.-]*=[a-z0-9][a-z0-9.-]*(:[0-9]{1,5})?(/[a-z0-9][a-z0-9._-]*)*$' ||
      host_fail invalid_config "$host_mapping_name"
    case "$host_mapping_mirror" in *..*) host_fail invalid_config "$host_mapping_name" ;; esac
    case "${host_mapping_mirror%%/*}" in *.*|*:*) ;; *) host_fail invalid_config "$host_mapping_name" ;; esac
    host_mapping_count=$((host_mapping_count + 1))
    [ "$host_mapping_count" -le 8 ] || host_fail invalid_config "$host_mapping_name"
    printf '%s\n' "$host_mapping"
  done
)

host_image_mirrors() (
  host_repository=${LINKSENSE_IMAGE_MIRROR:-auto}
  case "$host_repository" in
    off) return 0 ;;
    auto) host_repository=linksense-registry.cn-shenzhen.cr.aliyuncs.com/rainbow/linksense ;;
    *)
      # The mirror publisher stores every digest under one repository. Docker
      # would treat an unqualified team/name as a Docker Hub namespace.
      case "$host_repository" in *[!a-z0-9._:/-]*) host_fail invalid_config LINKSENSE_IMAGE_MIRROR ;; esac
      printf '%s\n' "$host_repository" | LC_ALL=C awk -F/ '
        NF < 2 || length($0) > 255 { exit 1 }
        {
          count = split($1, registry, ":")
          if (registry[1] == "" || count > 2) exit 1
          if (count == 2 && (registry[2] !~ /^[1-9][0-9]*$/ || registry[2] + 0 > 65535)) exit 1
          labels = split(registry[1], host, /[.]/)
          if (count == 1 && labels == 1 && registry[1] != "localhost") exit 1
          numeric = registry[1] ~ /^[0-9.]+$/
          if (numeric && labels != 4) exit 1
          for (i = 1; i <= labels; i++) {
            if (length(host[i]) > 63 || host[i] !~ /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/) exit 1
            if (numeric && (host[i] ~ /^0[0-9]/ || host[i] + 0 > 255)) exit 1
          }
          for (i = 2; i <= NF; i++) if ($i !~ /^[a-z0-9]+(([._]|__|-+)[a-z0-9]+)*$/) exit 1
        }' || host_fail invalid_config LINKSENSE_IMAGE_MIRROR
      ;;
  esac
  # A call without an image validates the setting during preflight.
  [ "$#" -gt 0 ] || return 0
  [ "${1%@*}" != "$host_repository" ] || return 0
  printf '%s@%s\n' "$host_repository" "${1##*@}"
)

host_tokenizer_sources() (
  # Print the pinned tokenizer URL and its mirrors in try order. Mirrors only
  # change where a file is fetched from; its manifest SHA-256 remains the trust
  # anchor.
  host_tokenizer_url=$1
  host_public_release_origin "$host_tokenizer_url" >/dev/null || return 1
  case "$host_tokenizer_url" in *[[:space:]]*) return 1 ;; esac
  host_tokenizer_rest=${host_tokenizer_url#https://}
  host_tokenizer_origin=${host_tokenizer_rest%%/*}
  host_tokenizer_path=${host_tokenizer_rest#*/}
  if [ -z "${LINKSENSE_HUGGINGFACE_MIRRORS:-}" ] && [ "$host_tokenizer_origin" = huggingface.co ]; then
    # Prefer the company static mirror, then the public mirror, then the
    # verified origin as the last resort.
    printf 'https://linksense.org/hf/%s\n' "$host_tokenizer_path"
    printf 'https://hf-mirror.com/%s\n' "$host_tokenizer_path"
    printf '%s\n' "$host_tokenizer_url"
    return 0
  fi
  host_tokenizer_mirrors=${LINKSENSE_HUGGINGFACE_MIRRORS:-}
  [ -n "$host_tokenizer_mirrors" ] || host_tokenizer_mirrors=off
  host_tokenizer_mappings=$(host_mirror_mappings "$host_tokenizer_mirrors" LINKSENSE_HUGGINGFACE_MIRRORS) || return 1
  printf '%s\n' "$host_tokenizer_url"
  for host_tokenizer_mapping in $host_tokenizer_mappings; do
    host_tokenizer_map_origin=${host_tokenizer_mapping%%=*}
    host_tokenizer_map_mirror=${host_tokenizer_mapping#*=}
    if [ "$host_tokenizer_map_origin" = "$host_tokenizer_origin" ] && [ "$host_tokenizer_map_mirror" != "$host_tokenizer_origin" ]; then
      printf 'https://%s/%s\n' "$host_tokenizer_map_mirror" "$host_tokenizer_path"
    fi
  done
)

host_cached_image() {
  for host_cached_candidate do
    if docker image inspect "$host_cached_candidate" >/dev/null 2>&1; then
      HOST_PULLED_IMAGE=$host_cached_candidate
      return 0
    fi
  done
  return 1
}

host_transfer_cancelled() {
  [ -n "$HOST_TRANSFER_ACTIVE_FILE" ] && [ ! -f "$HOST_TRANSFER_ACTIVE_FILE" ]
}

host_stop_transfer_client() {
  if kill -TERM "$1" 2>/dev/null && kill -0 "$1" 2>/dev/null; then
    /bin/sleep 1
    kill -KILL "$1" 2>/dev/null || true
  fi
}

# While a batch pulls concurrently, each attempt records its own last progress
# time in a file of its own. A pull is then cancelled only when no pull of the
# batch has progressed for the stall budget, so a pull that is merely waiting
# for shared bandwidth is not mistaken for a dead source.
host_batch_progress() {
  printf '%s\n' "$host_now" > "$host_progress_file" || true
}

host_batch_stalled() {
  [ -n "${HOST_PULL_PROGRESS_DIR:-}" ] || return 1
  host_batch_latest=0
  for host_batch_file in "$HOST_PULL_PROGRESS_DIR"/*; do
    [ -f "$host_batch_file" ] || continue
    IFS= read -r host_batch_time < "$host_batch_file" || continue
    [ "$host_batch_time" -le "$host_batch_latest" ] 2>/dev/null || host_batch_latest=$host_batch_time
  done
  [ $((host_now - host_batch_latest)) -ge "$host_seconds" ]
}

# The bytes of the newest line of each layer, as one stable text. Docker
# redraws a downloading layer every 100ms even when its byte count has not
# moved, and queued or already-complete layers print lines that say nothing
# about the source, so only downloaded or extracted bytes count as progress.
host_pull_progress_bytes() {
  tr '\r' '\n' < "$host_log" 2>/dev/null |
    LC_ALL=C sed -E "s/$(printf '\033')\\[[0-?]*[ -/]*[@-~]//g" | tr -d '\000-\011\013-\037' |
    grep -E ': (Downloading([[:space:]]*\[[^]]*\])?[[:space:]]+([1-9][0-9.]*|0\.[0-9]*[1-9][0-9]*)[kMGTPE]?i?B|Download complete|Extracting[[:space:]])' 2>/dev/null |
    awk '{ line[$1] = $0 } END { for (id in line) print line[id] }' | LC_ALL=C sort
}

host_pull_progress_bytes_changed() {
  host_progress_bytes=$(host_pull_progress_bytes)
  [ "$host_progress_bytes" != "${host_progress_seen:-}" ] || return 1
  host_progress_seen=$host_progress_bytes
}

# Reuse the stall detector's per-layer samples, never the raw terminal log.
# Docker's human-readable counters are rounded. Ignore unsupported formats,
# missing totals and extraction bytes instead of inventing a global percent.
host_report_layers() {
  printf '%s\n' "$host_progress_seen" | LC_ALL=C awk '
    function bytes(text, unit, base, power) {
      if (text !~ /^[0-9]+([.][0-9]+)?([kKMGT]i?)?B$/) return -1
      unit = text
      sub(/^[0-9.]+/, "", unit)
      base = unit ~ /iB$/ ? 1024 : 1000
      power = index("KMGT", toupper(substr(unit, 1, 1)))
      return (text + 0) * base ^ power
    }
    $1 ~ /^[a-f0-9]+:$/ && length($1) == 13 && $2 == "Downloading" {
      id = substr($1, 1, 12)
      if (split($NF, pair, "/") != 2) next
      current = bytes(pair[1])
      total = bytes(pair[2])
      if (current > 0 && current <= total && total < 1e16) printf "%s %.0f %.0f\n", id, current, total
    }' | while read -r layer_id layer_current layer_total; do
      host_event layer "${HOST_PULL_LABEL:-}" "$layer_id" "$layer_current" "$layer_total"
    done || :
}

host_pull_attempt() (
  host_reference=$1
  host_seconds=$2
  host_log=$3
  command -v script >/dev/null 2>&1 || host_fail required_command 'script (util-linux)'
  host_work=$(mktemp -d "${TMP_ROOT:-${TMPDIR:-/tmp}}/linksense-pull.XXXXXX") || return 1
  host_cancel_pull() {
    # A child that passed the launch gate has already published its PID.
    rm -f "$host_work/active"
    if [ -s "$host_work/pid" ] && IFS= read -r host_client_pid < "$host_work/pid"; then
      host_stop_transfer_client "$host_client_pid"
    fi
    # Allow the PTY wrapper to reap its child before stopping the wrapper itself.
    if kill -0 "$host_script_pid" 2>/dev/null; then
      /bin/sleep 0.1
      kill -KILL "$host_script_pid" 2>/dev/null || true
    fi
    wait "$host_script_pid" 2>/dev/null || true
  }
  host_interrupted=false
  trap 'host_interrupted=true' INT TERM HUP
  host_progress_file=
  trap 'rm -r "$host_work"; if [ -n "$host_progress_file" ]; then rm -f "$host_progress_file"; fi' EXIT
  host_transfer_cancelled && return 130
  : > "$host_work/active" || return 1
  if [ -n "${HOST_PULL_PROGRESS_DIR:-}" ]; then
    # Register before launch so a pull that is still starting counts as alive,
    # and record the progress lines left in the log by an earlier source: they
    # were not downloaded by this pull, so they must not count as its progress.
    host_now=$(date +%s)
    host_progress_file=$(mktemp "$HOST_PULL_PROGRESS_DIR/progress.XXXXXX") || return 1
    host_batch_progress
    host_progress_seen=$(host_pull_progress_bytes)
  fi
  export LINKSENSE_PULL_DOCKER="$DOCKER_CLI" LINKSENSE_PULL_IMAGE="$host_reference"
  export LINKSENSE_PULL_PID="$host_work/pid" LINKSENSE_PULL_ACTIVE="$host_work/active"
  # Docker suppresses byte progress without a PTY. exec keeps the client PID cancellable.
  host_command='printf "%s\n" "$$" > "$LINKSENSE_PULL_PID" || exit 1
    [ -f "$LINKSENSE_PULL_ACTIVE" ] || exit 130
    exec "$LINKSENSE_PULL_DOCKER" pull "$LINKSENSE_PULL_IMAGE"'
  if [ "${HOST_OS:-$(uname -s)}" = Darwin ]; then
    script -q -t 0 /dev/null /bin/sh -c "$host_command" </dev/null >"$host_log" 2>&1 &
  else
    SHELL=/bin/sh script -q -f -e -c "$host_command" /dev/null </dev/null >"$host_log" 2>&1 &
  fi
  host_script_pid=$!
  host_start=$(date +%s)
  host_progress_last=0
  while kill -0 "$host_script_pid" 2>/dev/null; do
    /bin/sleep 1
    kill -0 "$host_script_pid" 2>/dev/null || break
    if [ "$host_interrupted" = true ] || host_transfer_cancelled; then
      host_cancel_pull
      return 130
    fi
    host_elapsed=$(($(date +%s) - host_start))
    # Reading the whole pull log is expensive once it holds many redrawn lines,
    # so progress is sampled every five seconds for both the displayed line and
    # the batch clock; a 20-minute budget does not need a finer resolution.
    if [ "$host_elapsed" -le 2 ] || [ $((host_elapsed - host_progress_last)) -ge 5 ]; then
      # Strip terminal redraw sequences only from the displayed progress.
      host_progress_line=$(tr '\r' '\n' < "$host_log" 2>/dev/null |
        grep -E '(Downloading|Extracting|Verifying Checksum|Download complete|Pull complete)' 2>/dev/null |
        tail -n 1 | LC_ALL=C sed -E "s/$(printf '\033')\\[[0-?]*[ -/]*[@-~]//g" |
        tr -d '\000-\011\013-\037' | host_redact_diagnostics) || host_progress_line=
      host_progress_line=$(printf '%s' "$host_progress_line" | cut -c1-160)
      if [ -n "$host_progress_line" ]; then
        host_text pull_progress "$host_elapsed" "${HOST_PULL_LABEL:+[$HOST_PULL_LABEL] }$host_progress_line" >&2
        host_progress_last=$host_elapsed
      fi
      if [ -n "${host_progress_file:-}" ] && host_pull_progress_bytes_changed; then
        host_now=$(date +%s)
        host_batch_progress
        if [ "${LINKSENSE_MANAGER_EVENTS:-}" = 1 ]; then host_report_layers; fi
      fi
    fi
    if [ -n "${host_progress_file:-}" ]; then
      # The batch stall budget is the only early cancel; the phase deadline
      # passed as the fourth argument still bounds the whole stage.
      host_now=$(date +%s)
      if [ "$host_now" -ge "${4:-0}" ] || host_batch_stalled; then
        host_cancel_pull
        return 124
      fi
    elif [ "$host_elapsed" -ge "$host_seconds" ]; then
      host_cancel_pull
      return 124
    fi
  done
  host_status=0
  wait "$host_script_pid" || host_status=$?
  if [ "$host_interrupted" = true ] || host_transfer_cancelled; then return 130; fi
  return "$host_status"
)

host_pull_image() {
  host_pull_reference=$1
  host_pull_failure=pull
  host_pull_deadline=${2:-$(($(date +%s) + 2700))}
  host_pull_mode=${3:-cached}
  host_transfer_cancelled && return 130
  host_pinned_image "$host_pull_reference" || host_fail invalid_config image_digest
  host_pull_mirror=$(host_image_mirrors "$host_pull_reference") || return 1
  if [ "$host_pull_mode" = cached ] && host_cached_image "$host_pull_reference" $host_pull_mirror; then
    return 0
  fi
  host_pull_log=$(mktemp "${TMP_ROOT:-${TMPDIR:-/tmp}}/linksense-pull-log.XXXXXX") || return 1
  host_pull_missing_helper=
  host_pull_dns=false
  host_pull_tries=0
  # Ordered fallback: the configured mirror first, then the original registry.
  for host_pull_candidate in $host_pull_mirror $host_pull_reference; do
    if host_transfer_cancelled; then rm -f "$host_pull_log"; return 130; fi
    host_pull_remaining=$((host_pull_deadline - $(date +%s)))
    [ "$host_pull_remaining" -gt 0 ] || break
    [ "$host_pull_remaining" -le 1200 ] || host_pull_remaining=1200
    [ "$host_pull_tries" -eq 0 ] || host_text image_retry >&2
    host_text image_source "$host_pull_candidate" >&2
    if [ "$host_pull_candidate" = "$host_pull_reference" ]; then host_attempt_source=origin
    else host_attempt_source=mirror; fi
    host_event pull "${HOST_PULL_LABEL:-}" "$host_attempt_source"
    host_pull_tries=$((host_pull_tries + 1))
    host_pull_status=0
    host_pull_attempt "$host_pull_candidate" "$host_pull_remaining" "$host_pull_log" "$host_pull_deadline" || host_pull_status=$?
    case "$host_pull_status" in
      129|130|143) rm -f "$host_pull_log"; return 130 ;;
    esac
    if [ "$host_pull_status" = 0 ] && host_cached_image "$host_pull_candidate"; then
      export HOST_PULL_SOURCE=$host_attempt_source
      rm -f "$host_pull_log"
      return 0
    fi
    if LC_ALL=C grep -Eq 'failed to mount .*containerd-mount|failed to mount overlay|error creating overlay mount' "$host_pull_log"; then
      host_pull_failure=docker_mount
    fi
    if LC_ALL=C grep -Eq 'dial (tcp|udp).*lookup |no such host|Temporary failure in name resolution' "$host_pull_log"; then
      host_pull_dns=true
    fi
    host_pull_helper=$(sed -nE 's/.*(docker-credential-[a-zA-Z0-9_.-]+).*executable file not found.*/\1/p' "$host_pull_log" | head -n 1)
    if [ -z "$host_pull_helper" ]; then
      # The output of a failed source is the only evidence of why the pull
      # failed, so show its tail before the next source replaces it in the
      # log. A missing credential helper gets its own, fuller message instead.
      # macOS `script` records the end-of-file echo of a client that stopped
      # reading as "^D" followed by backspaces; drop that artefact as well.
      host_pull_tail=$(tr '\r' '\n' < "$host_pull_log" | LC_ALL=C sed -E "s/$(printf '\033')\\[[0-?]*[ -/]*[@-~]//g" |
        tr -d '\000-\010\013-\014\016-\037' | sed -E 's/^\^D//' |
        grep -v '^[[:space:]]*$' | tail -n 8 | host_redact_diagnostics) || host_pull_tail=
      if [ -n "$host_pull_tail" ]; then
        host_text pull_detail "$host_pull_candidate" >&2
        printf '%s\n' "$host_pull_tail" | cut -c1-200 | sed 's/^/  /' >&2
      fi
    fi
    host_pull_missing_helper=${host_pull_helper:-$host_pull_missing_helper}
  done
  rm -f "$host_pull_log"
  if [ -n "$host_pull_missing_helper" ]; then
    if [ "$host_pull_mode" = probe ]; then
      (host_fail credential "$host_pull_missing_helper") || return 1
    fi
    host_fail credential "$host_pull_missing_helper"
  fi
  if [ "$host_pull_dns" = true ]; then
    printf '[LS_HOST_pull_dns] ' >&2
    host_text pull_dns >&2
  fi
  host_text image_mirror_help >&2
  host_text docker_network_help >&2
  return 1
}

host_version_ge() {
  awk -v current="${1#v}" -v required="${2#v}" 'BEGIN {
    a=split(current,c,"."); b=split(required,r,"."); n=a>b?a:b
    for(i=1;i<=n;i++){if(c[i]+0>r[i]+0)exit 0;if(c[i]+0<r[i]+0)exit 1}exit 0
  }'
}

# Pass an executable, rather than a shell function, so the deadline kills the client too.
host_bounded() (
  host_seconds=$1
  shift
  if [ -n "$HOST_TRANSFER_ACTIVE_FILE" ]; then
    host_interrupted=false
    trap 'host_interrupted=true' TERM INT HUP
    host_transfer_cancelled && return 130
    host_deadline=$(($(date +%s) + host_seconds))
  else
    # A Bash watchdog can outlive a fast client and wait the full deadline.
    # Keep the client in the manager's process group and its stdin untouched.
    if host_timeout_version=$(LC_ALL=C command timeout --version </dev/null 2>/dev/null 3>&-); then
      case "$host_timeout_version" in
        'timeout (GNU coreutils) '[0-9]*)
          trap - TERM HUP
          exec timeout --foreground -k 2 "$host_seconds" "$@" 3>&- ;;
      esac
    fi
    host_watchdog_ready=$(mktemp)
    trap 'rm -f "$host_watchdog_ready"' EXIT
  fi
  # dash redirects background stdin before redirections; preserve the backup stream separately.
  exec 3<&0
  (trap - TERM HUP; exec "$@") <&3 3<&- &
  host_command_pid=$!
  exec 3<&-
  if [ -n "$HOST_TRANSFER_ACTIVE_FILE" ]; then
    while kill -0 "$host_command_pid" 2>/dev/null; do
      if [ "$host_interrupted" = true ] || host_transfer_cancelled; then
        host_status=130
      elif [ "$(date +%s)" -ge "$host_deadline" ]; then
        host_status=124
      else
        /bin/sleep 0.1
        continue
      fi
      host_stop_transfer_client "$host_command_pid"
      wait "$host_command_pid" 2>/dev/null || true
      return "$host_status"
    done
    host_status=0
    wait "$host_command_pid" || host_status=$?
    if [ "$host_interrupted" = true ] || host_transfer_cancelled; then return 130; fi
    return "$host_status"
  fi
  (
    /bin/sleep "$host_seconds" & host_timer_pid=$!
    trap 'kill "$host_timer_pid" 2>/dev/null || true; wait "$host_timer_pid" 2>/dev/null || true; exit 0' TERM INT HUP
    printf 'ready\n' > "$host_watchdog_ready"
    wait "$host_timer_pid"
    kill -TERM "$host_command_pid" 2>/dev/null || true
    sleep 2
    kill -KILL "$host_command_pid" 2>/dev/null || true
  ) >/dev/null 2>&1 &
  host_watchdog_pid=$!
  host_status=0
  wait "$host_command_pid" || host_status=$?
  # Bash can miss a stop signal sent before the background handler is installed.
  while [ ! -s "$host_watchdog_ready" ] && kill -0 "$host_watchdog_pid" 2>/dev/null; do /bin/sleep 0.01; done
  kill "$host_watchdog_pid" 2>/dev/null || true
  wait "$host_watchdog_pid" 2>/dev/null || true
  return "$host_status"
)

host_download() (
  # Both report modes identify a successful range request after retries.
  # report-terminal keeps the normal download diagnostics for a single URL.
  host_url=$1
  host_target=$2
  host_resume=${3:-}
  host_attempts=${4:-3}
  host_output=${5:-}
  host_attempt=0
  host_protocol=
  while [ "$host_attempt" -lt "$host_attempts" ]; do
    host_transfer_cancelled && return 130
    host_attempt=$((host_attempt + 1))
    host_result=0
    host_range=
    if [ "$host_resume" = resume ] && [ -s "$host_target.part" ]; then host_range='--continue-at -'; fi
    set -- curl --proto '=https' --proto-redir '=https' --tlsv1.2 --connect-timeout 15 \
      --max-time 300 --speed-limit 1024 --speed-time 30 -fsSL $host_protocol \
      $host_range "$host_url" -o "$host_target.part"
    if [ -n "$HOST_TRANSFER_ACTIVE_FILE" ]; then set -- host_bounded 301 "$@"; fi
    "$@" 2>"$host_target.error" || host_result=$?
    case "$host_result" in
      124) host_result=28 ;;
      129|130|143) rm -f "$host_target.error"; return 130 ;;
    esac
    if host_transfer_cancelled; then rm -f "$host_target.error"; return 130; fi
    if [ "$host_result" = 0 ]; then
      mv "$host_target.part" "$host_target" || return "$?"
      rm -f "$host_target.error"
      if [ -n "$host_range" ]; then
        case "$host_output" in report|report-terminal) printf '%s\n' resumed ;; esac
      fi
      return 0
    fi
    if [ "$host_result" = 22 ] && [ -n "$host_range" ] &&
      grep -Eq '(^|[^0-9])416([^0-9]|$)' "$host_target.error"; then
      host_result=33
    fi
    case "$host_result" in
      16|92) host_protocol=--http1.1 ;;
      33|36) [ -n "$host_range" ] || break; rm -f "$host_target.part" || return "$?"
        [ ! -e "$host_target.part" ] || break; host_attempt=$((host_attempt - 1)) ;;
      5|6|7|18|28|35|52|55|56) ;;
      22) grep -Eq '(^|[^0-9])(408|429|500|502|503|504)([^0-9]|$)' "$host_target.error" || break ;;
      *) break ;;
    esac
    [ "$host_attempt" -ge "$host_attempts" ] || sleep "$host_attempt"
  done
  [ "$host_resume" = resume ] || rm -f "$host_target.part"
  rm -f "$host_target.error"
  case "$host_output" in quiet|report) return "$host_result" ;; esac
  host_text terminal_help >&2
  host_fail download "curl_exit=$host_result attempts=$host_attempt"
)

host_cpu_mode() {
  case "${LINKSENSE_CPU_QUOTA_MODE:-strict}" in
    strict|compatible) ;;
    *) host_fail invalid_config LINKSENSE_CPU_QUOTA_MODE ;;
  esac
  if [ "${LINKSENSE_CPU_QUOTA_MODE:-strict}" = compatible ]; then host_text cpu_warning >&2; fi
}

host_capabilities() {
  host_cpu_mode
  host_memory=$(docker info --format '{{.MemoryLimit}}' 2>/dev/null || true)
  host_pids=$(docker info --format '{{.PidsLimit}}' 2>/dev/null || true)
  [ "$host_memory:$host_pids" = true:true ] || host_fail capability "MemoryLimit=$host_memory PidsLimit=$host_pids"
  host_quota=$(docker info --format '{{.CPUCfsQuota}}' 2>/dev/null || true)
  host_period=$(docker info --format '{{.CPUCfsPeriod}}' 2>/dev/null || true)
  if [ "${LINKSENSE_CPU_QUOTA_MODE:-strict}" = strict ]; then
    [ "$host_quota:$host_period" = true:true ] || host_fail cpu_required
  fi
}

docker() {
  [ -n "$DOCKER_CLI" ] || host_fail tools docker
  case "$1" in
    info|version|context|inspect|ps|image|volume|create|rm) host_bounded 30 "$DOCKER_CLI" "$@" ;;
    run|start|stop|network|compose) host_bounded 1800 "$DOCKER_CLI" "$@" ;;
    *) "$DOCKER_CLI" "$@" ;;
  esac
}

host_compose() {
  if [ -n "$COMPOSE_CLI" ]; then host_bounded 1800 "$COMPOSE_CLI" "$@"
  else docker compose "$@"; fi
}

host_tool_pin() {
  case "$1:$HOST_OS:$LINKSENSE_PLATFORM" in
    docker:Linux:linux-amd64) TOOL_URL=https://download.docker.com/linux/static/stable/x86_64/docker-26.1.4.tgz; TOOL_SHA=a9cede81aa3337f310132c2c920dba2edc8d29b7d97065b63ba41cf47ae1ca4f ;;
    docker:Linux:linux-arm64) TOOL_URL=https://download.docker.com/linux/static/stable/aarch64/docker-26.1.4.tgz; TOOL_SHA=6f1a5fb161aef875d305ee4f79e65492b3c13e90dbe0a339df2ad6515e4f6849 ;;
    compose:Linux:linux-amd64) TOOL_SHA=dba9d98e1ba5bfe11d88c99b9bd32fc4a0624a30fafe68eea34d61a3e42fd372; TOOL_ARCH=linux-x86_64 ;;
    compose:Linux:linux-arm64) TOOL_SHA=d26373b19e89160546d15407516cc59f453030d9bc5b43ba7faf16f7b4980137; TOOL_ARCH=linux-aarch64 ;;
    compose:Darwin:linux-amd64) TOOL_SHA=53528ecff0182546d92d7cc3f50dc78f9b387c3da68b4a3fd0cf2c48dab77133; TOOL_ARCH=darwin-x86_64 ;;
    compose:Darwin:linux-arm64) TOOL_SHA=8cd7eb5f95bacb536cc407111662e2c205d67d9abfea5dcb8400be8418db60d1; TOOL_ARCH=darwin-aarch64 ;;
    *) host_fail tools "$1/$HOST_OS/$LINKSENSE_PLATFORM" ;;
  esac
  if [ "$1" = compose ]; then TOOL_URL=https://github.com/docker/compose/releases/download/v2.40.3/docker-compose-$TOOL_ARCH; fi
}

host_install_tool() {
  host_tool=$1
  host_tool_pin "$host_tool"
  host_tool_directory=$TMP_ROOT/tools
  mkdir -p "$host_tool_directory"
  host_download "$TOOL_URL" "$host_tool_directory/$host_tool.download"
  [ "$(host_sha256 "$host_tool_directory/$host_tool.download")" = "$TOOL_SHA" ] || host_fail tools "$host_tool/checksum"
  if [ "$host_tool" = docker ]; then
    tar -xzf "$host_tool_directory/docker.download" -C "$host_tool_directory" docker/docker
    mv "$host_tool_directory/docker/docker" "$host_tool_directory/docker-cli"
    rmdir "$host_tool_directory/docker"
    DOCKER_CLI=$host_tool_directory/docker-cli
  else
    mv "$host_tool_directory/compose.download" "$host_tool_directory/compose-cli"
    COMPOSE_CLI=$host_tool_directory/compose-cli
  fi
  rm -f "$host_tool_directory/$host_tool.download"
  chmod 0700 "$host_tool_directory/"*-cli
}

host_use_saved_tools() {
  if [ -e "$INSTALL_DIR/tools" ] || [ -L "$INSTALL_DIR/tools" ]; then
    [ -d "$INSTALL_DIR/tools" ] && [ ! -L "$INSTALL_DIR/tools" ] || host_fail tools directory
    host_directory_owner=$(stat -c '%u' "$INSTALL_DIR/tools" 2>/dev/null || stat -f '%u' "$INSTALL_DIR/tools")
    host_directory_mode=$(stat -c '%a' "$INSTALL_DIR/tools" 2>/dev/null || stat -f '%Lp' "$INSTALL_DIR/tools")
    [ "$host_directory_owner:$host_directory_mode" = "$(id -u):700" ] || host_fail tools directory_permissions
  fi
  for host_tool in docker compose; do
    host_saved=$INSTALL_DIR/tools/$host_tool-cli
    if [ -e "$host_saved" ] || [ -L "$host_saved" ]; then
      [ -f "$host_saved" ] && [ ! -L "$host_saved" ] && [ -x "$host_saved" ] || host_fail tools "$host_tool/type"
      host_owner=$(stat -c '%u' "$host_saved" 2>/dev/null || stat -f '%u' "$host_saved")
      [ "$host_owner" = "$(id -u)" ] || host_fail tools "$host_tool/owner"
      [ -f "$host_saved.sha256" ] && [ ! -L "$host_saved.sha256" ] || host_fail tools "$host_tool/checksum"
      [ "$(host_sha256 "$host_saved")" = "$(cat "$host_saved.sha256")" ] || host_fail tools "$host_tool/checksum"
      if [ "$host_tool" = docker ]; then DOCKER_CLI=$host_saved; else COMPOSE_CLI=$host_saved; fi
    fi
  done
}

host_prepare_tools() {
  host_use_saved_tools
  host_client_api=
  [ -z "$DOCKER_CLI" ] || host_client_api=$(docker version --format '{{.Client.APIVersion}}' 2>/dev/null || true)
  if [ -z "$host_client_api" ] || ! host_version_ge "$host_client_api" 1.45; then
    if [ "$HOST_OS" = Darwin ]; then host_fail tools DockerDesktop; fi
    host_install_tool docker
  fi
  host_compose_version=$(host_compose version --short 2>/dev/null || true)
  if [ -z "$host_compose_version" ] || ! host_version_ge "$host_compose_version" 2.24.4; then host_install_tool compose; fi
}

host_save_tools() {
  [ -d "$TMP_ROOT/tools" ] || return 0
  [ ! -L "$INSTALL_DIR/tools" ] || host_fail tools symlink
  install -d -m 0700 "$INSTALL_DIR/tools"
  for host_tool in docker compose; do
    if [ -f "$TMP_ROOT/tools/$host_tool-cli" ]; then
      install -m 0700 "$TMP_ROOT/tools/$host_tool-cli" "$INSTALL_DIR/tools/$host_tool-cli"
      host_sha256 "$INSTALL_DIR/tools/$host_tool-cli" > "$INSTALL_DIR/tools/$host_tool-cli.sha256"
      chmod 0600 "$INSTALL_DIR/tools/$host_tool-cli.sha256"
    fi
  done
}

host_engine_memory_bytes() {
  host_engine_bytes=$(docker info --format '{{.MemTotal}}' 2>/dev/null) || host_fail memory Docker_memory_unknown
  case "$host_engine_bytes" in ''|0*|*[!0-9]*) host_fail memory Docker_memory_unknown ;; esac
  [ "${#host_engine_bytes}" -le 18 ] || host_fail memory Docker_memory_unknown
  printf '%s\n' "$host_engine_bytes"
}

host_mem_available_mib() {
  LC_ALL=C awk '
    $1 == "MemAvailable:" {
      if (++seen != 1 || NF != 3 || $2 !~ /^[0-9]+$/ || length($2) > 15 || $3 != "kB") bad=1
      kib=$2
    }
    END {
      if (bad || !seen) exit 1
      printf "%.0f\n", int(kib / 1024)
    }'
}

# Per-image allowance for unpacked files plus compressed layers, rounded up
# across both architectures. Count shared layers conservatively on cache misses.
# The native installer smoke workflow measures these roles on every release test.
host_image_reserve() {
  case "$1" in
    IMAGE_BUSYBOX) host_image_mib=8; host_image_inodes=256 ;;
    IMAGE_POSTGRES) host_image_mib=448; host_image_inodes=5000 ;;
    IMAGE_LINKSENSE_API) host_image_mib=2048; host_image_inodes=70000 ;;
    IMAGE_LINKSENSE_MIGRATE) host_image_mib=1024; host_image_inodes=24000 ;;
    IMAGE_LINKSENSE_WEB) host_image_mib=256; host_image_inodes=5000 ;;
    IMAGE_LINKSENSE_RUNNER) host_image_mib=1792; host_image_inodes=80000 ;;
    IMAGE_LINKSENSE_WORKER) host_image_mib=4864; host_image_inodes=90000 ;;
    IMAGE_GATEWAY) host_image_mib=128; host_image_inodes=3000 ;;
    IMAGE_REDIS) host_image_mib=80; host_image_inodes=2000 ;;
    IMAGE_MINIO) host_image_mib=160; host_image_inodes=2000 ;;
    IMAGE_MINIO_CLIENT) host_image_mib=80; host_image_inodes=1500 ;;
    IMAGE_ELASTICSEARCH) host_image_mib=2304; host_image_inodes=5000 ;;
    IMAGE_DOCLING) host_image_mib=8192; host_image_inodes=130000 ;;
    *) host_fail invalid_config "image_reserve=$1" ;;
  esac
}

host_storage() {
  # Keep df's exit status. A failed probe can still have printed a data row.
  host_disk_stats=$(LC_ALL=C df -Pk "$1" 2>/dev/null && LC_ALL=C df -Pi "$1" 2>/dev/null) ||
    host_fail storage "path=$1 space_or_inodes=unknown"
  host_check_storage "$1" "$2" "$3" "$host_disk_stats"
}

host_check_storage() {
  host_storage_path=$1
  host_required_kb=$2
  host_required_inodes=$3
  host_free_kb=$(printf '%s\n' "$4" | awk 'NR == 2 { print $4 }')
  host_free_inodes=$(printf '%s\n' "$4" | awk 'NR == 4 { print $4 }')
  case "$host_free_kb" in ''|*[!0-9]*) host_fail storage "path=$host_storage_path space=unknown" ;; esac
  if [ "${LINKSENSE_MANAGER_EVENTS:-}" = 1 ]; then
    host_event storage "$((host_free_kb / 1024))" "$(((host_required_kb + 1023) / 1024))"
  fi
  [ "$host_free_kb" -ge "$host_required_kb" ] || host_fail storage "path=$host_storage_path available_kib=$host_free_kb required_kib=$host_required_kb missing_mib=$(((host_required_kb - host_free_kb + 1023) / 1024))"
  # Filesystems without a finite inode count must not be rejected for reporting '-'.
  case "$host_free_inodes" in
    -) ;;
    ''|*[!0-9]*) host_fail storage "path=$host_storage_path inodes=unknown" ;;
    *) [ "$host_free_inodes" -ge "$host_required_inodes" ] || host_fail storage "path=$host_storage_path available_inodes=$host_free_inodes required_inodes=$host_required_inodes missing_inodes=$((host_required_inodes - host_free_inodes))" ;;
  esac
}

# Docker gives an explicit context precedence over DOCKER_HOST. Resolve it
# once so a context change cannot redirect later commands to another daemon.
host_pin_docker_endpoint() {
  if [ -n "${DOCKER_CONTEXT:-}" ] || [ -z "${DOCKER_HOST:-}" ]; then
    docker_endpoint=$(docker context inspect --format '{{.Endpoints.docker.Host}}') || return 1
  else
    docker_endpoint=$DOCKER_HOST
  fi
  case "$docker_endpoint" in unix:///*) ;; *) return 1 ;; esac
  unset DOCKER_CONTEXT
  export DOCKER_HOST=$docker_endpoint
}

host_check_project_directory() {
  # Include stopped services and orphans that Compose could remove on up/down.
  host_install_root "$INSTALL_DIR" || return 1
  host_project_users=$(docker ps --all --filter "label=com.docker.compose.project=${1:-linksense}" \
    --format '{{.ID}}:{{.Label "com.docker.compose.project.working_dir"}}') || return 1
  [ -n "$host_project_users" ] || return 0
  while IFS=: read -r host_project_id host_project_dir; do
    [ -n "$host_project_id" ] || return 1
    [ "$host_project_dir" = "$install_root" ] || return 2
  done <<EOF
$host_project_users
EOF
}

host_service_snapshot() {
  host_snapshot_mode=${1:-stable}
  host_snapshot_ready=true
  host_snapshot_active=false
  host_snapshot_starting=false
  host_services='postgres redis minio runner api web gateway'
  [ "$EDITION" != full ] || host_services="$host_services elasticsearch docling-api docling-worker"
  # Sample all replicas together. A failed client can still emit partial stdout.
  host_ids=$(compose ps --all -q $host_services) || host_fail stability compose_ps
  # A retained installation can have no containers after uninstall --keep-data.
  if [ "$host_snapshot_mode" = overview ] && [ -z "$host_ids" ]; then
    [ -z "${host_project_users:-}" ] || return 1
    printf 'retained\n'
    return
  fi
  set -- $host_ids
  [ "$#" -gt 0 ] || host_fail stability services/missing
  host_expected_ids=" $* "
  host_states=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project"}} {{index .Config.Labels "com.docker.compose.service"}} {{.Id}} {{.State.StartedAt}} {{.RestartCount}} {{.State.Running}} {{.State.OOMKilled}} {{with index .State "Health"}}{{.Status}}{{else}}none{{end}}' "$@") ||
    host_fail stability inspect
  host_seen_services=
  host_seen_ids=
  while read -r host_project host_service host_id host_started host_restarts host_running host_oom host_health; do
    [ "$host_project" = linksense ] || host_fail stability project
    case "$host_expected_ids" in *" $host_id "*) ;; *) host_fail stability inspect ;; esac
    case " $host_services " in *" $host_service "*) ;; *) host_fail stability service/unknown ;; esac
    case " $host_seen_ids " in *" $host_id "*) host_fail stability "$host_service/duplicate" ;; esac
    [ -n "$host_id" ] && [ "$#" -gt 0 ] || host_fail stability inspect
    shift
    host_seen_ids="$host_seen_ids $host_id"
    host_seen_services="$host_seen_services $host_service"
    if [ "$host_snapshot_mode" = overview ]; then
      [ -n "$host_started" ] || return 1
      case "$host_restarts" in ''|*[!0-9]*) return 1 ;; esac
      case "$host_health" in healthy|none|starting|unhealthy) ;; *) return 1 ;; esac
    fi
    case "$host_running:$host_oom:$host_health" in
      true:false:healthy|true:false:none) host_snapshot_active=true ;;
      true:false:starting)
        # HTTP can precede the first scheduled Docker healthcheck.
        case "$host_snapshot_mode" in readiness|overview) ;; *) host_fail stability "$host_service/unready" ;; esac
        host_snapshot_active=true
        host_snapshot_starting=true
        host_snapshot_ready=false ;;
      true:false:unhealthy|true:true:*)
        [ "$host_snapshot_mode" = overview ] || host_fail stability "$host_service/unready"
        host_snapshot_active=true
        host_snapshot_ready=false ;;
      false:false:*|false:true:*)
        [ "$host_snapshot_mode" = overview ] || host_fail stability "$host_service/unready"
        host_snapshot_ready=false ;;
      *) host_fail stability "$host_service/unready" ;;
    esac
  done <<EOF
$host_states
EOF
  for host_service in $host_services; do
    case " $host_seen_services " in
      *" $host_service "*) ;;
      *)
        [ "$host_snapshot_mode:$host_snapshot_active" = overview:true ] || host_fail stability "$host_service/missing"
        host_snapshot_ready=false ;;
    esac
  done
  [ "$#" -eq 0 ] || host_fail stability inspect
  if [ "$host_snapshot_mode" = overview ]; then
    if [ "$host_snapshot_active" = false ]; then printf 'stopped\n'
    elif [ "$host_snapshot_starting" = true ]; then printf 'starting\n'
    elif [ "$host_snapshot_ready" = true ]; then printf 'ready\n'
    else printf 'running\n'; fi
    return
  fi
  printf '%s\n' "$host_states" | LC_ALL=C sort || host_fail stability sort
  [ "$host_snapshot_ready" = true ]
}

# Bind newly provisioned volumes to a stable, non-secret installation identity.
# The first successful install keeps its pending start time as STATE_INSTALLED_AT.
host_installation_id() {
  [ -n "$1" ] || return 1
  host_identity=$(printf '%s\n%s\n' "$INSTALL_DIR" "$1" | host_sha256 -) || return 1
  [ "${#host_identity}" -eq 64 ] || return 1
  case "$host_identity" in *[!a-f0-9]*) return 1 ;; esac
  printf '%s\n' "$host_identity"
}

host_check_data_volume() {
  host_volume_role=${1#linksense-}
  case "$1" in
    linksense-postgres|linksense-redis|linksense-minio|linksense-user-data|linksense-backups|linksense-elasticsearch|linksense-tokenizer|linksense-telemetry) ;;
    *)
      # Only these two roles were previously supported with custom names and role labels.
      case "${4:-}" in user-data|backups) host_volume_role=$4 ;; *) return 1 ;; esac
      case "$1" in ''|[!A-Za-z0-9]*|*[!A-Za-z0-9_.-]*) return 1 ;; esac ;;
  esac
  [ "$host_volume_role" = "${4-$host_volume_role}" ] || return 1
  host_volume_record=$(docker volume inspect --format '{{.Name}}:{{.Driver}}:{{json .Options}}:{{if .Labels}}{{index .Labels "com.linksense.managed-by"}}:{{index .Labels "com.linksense.persistence"}}:{{index .Labels "com.linksense.role"}}:{{or (index .Labels "com.linksense.installation") ""}}:{{or (index .Labels "com.docker.compose.project") ""}}:{{or (index .Labels "com.docker.compose.volume") ""}}{{end}}' "$1") || return 1
  case "$host_volume_record" in "$1:local:null:"*|"$1:local:{}:"*) ;; *) return 1 ;; esac
  host_volume_labels=${host_volume_record#*:*:*:}
  if [ "$host_volume_role" = telemetry ]; then
    host_volume_owner=$(host_installation_id "$2") || return 1
    [ "$host_volume_labels" = "linksense-production:critical:telemetry:$host_volume_owner:linksense:telemetry-data" ]
    return
  fi
  # Legacy data volumes lack labels. Permit them only with trusted prior state.
  if [ "$3" = true ]; then
    case "$host_volume_role" in
      user-data|backups)
        [ "$host_volume_labels" != "linksense-production:critical:$host_volume_role:::" ] || return 0 ;;
      *) [ -n "$host_volume_labels" ] || return 0 ;;
    esac
  fi
  host_volume_owner=$(host_installation_id "$2") || return 1
  [ "$host_volume_labels" = "linksense-production:critical:$host_volume_role:$host_volume_owner::" ]
}

host_install_root() {
  case "$1" in
    *[!A-Za-z0-9._/-]*) return 1 ;;
    /*) ;;
    *) return 1 ;;
  esac
  case "/${1#/}/" in */../*|*/./*) return 1 ;; esac
  install_root=$1
  while [ "${install_root%/}" != "$install_root" ]; do install_root=${install_root%/}; done
  [ -n "$install_root" ] && [ ! -L "$install_root" ]
}

host_use_recorded_directory() {
  # Match only trailing separators. Keep the exact stored path for the volume identity.
  host_install_root "$INSTALL_DIR" || return 1
  host_requested_root=$install_root
  host_install_root "$1" && [ "$install_root" = "$host_requested_root" ] || return 1
  INSTALL_DIR=$1
}

host_recover_stale_lock() (
  # Pin the directory before inspecting its owner. Another contender can remove
  # this directory and acquire a new lock at the same path before our claim.
  [ -d "$HOST_LOCK_DIR" ] && [ ! -L "$HOST_LOCK_DIR" ] || host_fail locked "$HOST_LOCK_DIR"
  cd -P "$HOST_LOCK_DIR" || host_fail locked "$HOST_LOCK_DIR"
  host_lock_owner=$(stat -c '%u' . 2>/dev/null || stat -f '%u' .)
  host_lock_mode=$(stat -c '%a' . 2>/dev/null || stat -f '%Lp' .)
  [ "$host_lock_owner:$host_lock_mode" = "$(id -u):700" ] && [ -f owner ] && [ ! -L owner ] || host_fail locked "$HOST_LOCK_DIR"
  host_lock_pid=$(sed -n '1p' owner)
  host_lock_started=$(sed -n '2p' owner)
  [ -n "$host_lock_started" ] || host_fail locked "$HOST_LOCK_DIR"
  printf '%s' "$host_lock_pid" | grep -Eq '^[1-9][0-9]*$' || host_fail locked "$HOST_LOCK_DIR"
  host_lock_current=$(TZ=UTC LC_ALL=C ps -p "$host_lock_pid" -o lstart= 2>/dev/null || true)
  if [ -z "$host_lock_current" ] && kill -0 "$host_lock_pid" 2>/dev/null; then host_fail locked "pid=$host_lock_pid/status_unknown"; fi
  if [ -n "$host_lock_current" ] && [ "$host_lock_current" = "$host_lock_started" ]; then host_fail locked "pid=$host_lock_pid"; fi
  [ "$(ls -A .)" = owner ] || host_fail locked "$HOST_LOCK_DIR"
  ln owner recovering 2>/dev/null || host_fail locked "$HOST_LOCK_DIR"
  if ! printf '%s\n' "$host_lock_pid" "$host_lock_started" | cmp -s - recovering || [ ! owner -ef recovering ]; then
    rm -f recovering
    host_fail locked "$HOST_LOCK_DIR"
  fi
  rm -f owner recovering || host_fail locked "$HOST_LOCK_DIR"
)

host_lock_installation() {
  host_install_root "$INSTALL_DIR" || host_fail invalid_config installation_root
  HOST_LOCK_DIR=$install_root.install-lock
  HOST_LOCK_STARTED=$(TZ=UTC LC_ALL=C ps -p $$ -o lstart=) || host_fail locked process_start_unknown
  [ -n "$HOST_LOCK_STARTED" ] || host_fail locked process_start_unknown
  mkdir -p "$(dirname "$HOST_LOCK_DIR")"
  if ! (umask 077; mkdir "$HOST_LOCK_DIR") 2>/dev/null; then
    host_recover_stale_lock || exit 1
    rmdir "$HOST_LOCK_DIR" || host_fail locked "$HOST_LOCK_DIR"
    (umask 077; mkdir "$HOST_LOCK_DIR") 2>/dev/null || host_fail locked "$HOST_LOCK_DIR"
  fi
  if ! (umask 077; printf '%s\n' "$$" "$HOST_LOCK_STARTED" > "$HOST_LOCK_DIR/owner"); then
    rm -f "$HOST_LOCK_DIR/owner"
    rmdir "$HOST_LOCK_DIR"
    host_fail locked "$HOST_LOCK_DIR"
  fi
  HOST_LOCK_HELD=true
}

host_unlock_installation() {
  [ "${HOST_LOCK_HELD:-false}" = true ] || return 0
  if [ ! -L "$HOST_LOCK_DIR" ] && [ "$(sed -n '1p' "$HOST_LOCK_DIR/owner" 2>/dev/null)" = "$$" ] && [ "$(sed -n '2p' "$HOST_LOCK_DIR/owner" 2>/dev/null)" = "$HOST_LOCK_STARTED" ]; then
    rm -f "$HOST_LOCK_DIR/owner"
    rmdir "$HOST_LOCK_DIR"
  fi
  HOST_LOCK_HELD=false
}
