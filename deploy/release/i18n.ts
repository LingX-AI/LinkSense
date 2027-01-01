export const supportedLocales = ["zh-CN", "en-US", "es-ES", "pt-BR", "fr-FR", "ja-JP"] as const
export type Locale = (typeof supportedLocales)[number]

export const actionIds = [
  "install", "status", "doctor", "network", "diagnose", "start", "stop", "restart", "resume", "upgrade", "repair", "convert", "address", "credential", "uninstall",
] as const
export type ActionId = (typeof actionIds)[number]

export interface UiCopy {
  subtitle: string
  live: string
  ready: string
  chooseOperation: string
  edition: string
  core: string
  full: string
  navigation: string
  simulationMode: string
  runningInstaller: string
  preparing: string
  checking: string
  stage: string
  eventUpdates: (count: number) => string
  noChanges: string
  returnMenu: string
  quit: string
  images: (current: number, total: number) => string
  layer: string
  networkPassed: string
  simulationComplete: string
  installationComplete: string
  failure: (message: string) => string
  operation: string
  environment: string
  simulation: string
  production: string
  checklist: [string, string, string, string, string, string]
  metricImages: string
  help: string
  stages: Record<string, string>
  actions: Record<ActionId, { label: string; detail: string }>
}

const actionCopy = (
  install: [string, string], status: [string, string], doctor: [string, string], network: [string, string], diagnose: [string, string],
  start: [string, string], stop: [string, string], restart: [string, string], resume: [string, string], upgrade: [string, string], repair: [string, string],
  convert: [string, string], address: [string, string], credential: [string, string], uninstall: [string, string],
): Record<ActionId, { label: string; detail: string }> => ({
  install: { label: install[0], detail: install[1] }, status: { label: status[0], detail: status[1] }, doctor: { label: doctor[0], detail: doctor[1] },
  network: { label: network[0], detail: network[1] }, diagnose: { label: diagnose[0], detail: diagnose[1] }, start: { label: start[0], detail: start[1] },
  stop: { label: stop[0], detail: stop[1] }, restart: { label: restart[0], detail: restart[1] }, resume: { label: resume[0], detail: resume[1] }, upgrade: { label: upgrade[0], detail: upgrade[1] },
  repair: { label: repair[0], detail: repair[1] }, convert: { label: convert[0], detail: convert[1] }, address: { label: address[0], detail: address[1] },
  credential: { label: credential[0], detail: credential[1] }, uninstall: { label: uninstall[0], detail: uninstall[1] },
})

const copies: Record<Locale, UiCopy> = {
  "zh-CN": {
    subtitle: "原生安装管理器  /  tui", live: "正在安装", ready: "安装完成", chooseOperation: "选择操作", edition: "版本", core: "Core", full: "Full",
    navigation: "↑↓ 选择   enter 确认   r 刷新   L 语言   esc 退出", simulationMode: "模拟模式 · 不修改主机", runningInstaller: "正在运行内置安装器", preparing: "准备中",
    eventUpdates: (count) => `${count} 个事件更新`, noChanges: "未进行任何更改", returnMenu: "enter 返回菜单", quit: "q 退出", images: (current, total) => `镜像  ${current}/${total}`, layer: "层", networkPassed: "网关健康检查通过", stage: "阶段",
    checking: "正在检查", simulationComplete: "模拟完成，主机未被修改", installationComplete: "安装完成", failure: (message) => `失败：${message}`,
    operation: "操作", environment: "模拟环境", simulation: "模拟", production: "生产", checklist: ["预检", "下载", "配置", "健康检查", "启动", "验证"],
    metricImages: "镜像", help: "l 打开语言面板 · c 切换版本 · q 退出",
    stages: { preflight: "检查主机环境", download: "拉取运行时镜像", configure: "写入隔离配置", start: "启动服务" },
    actions: actionCopy(
      ["安装 LinkSense", "Core / Full"], ["服务状态", "查看当前安装状态"], ["健康诊断", "检查主机和服务是否就绪"], ["网络检查", "验证镜像仓库和版本访问"],
      ["生成诊断", "写入脱敏诊断包"], ["启动服务", "启动已有安装"], ["停止服务", "停止服务和活动任务"], ["重启服务", "重启 LinkSense，运行中的任务将中断"], ["继续未完成的操作", "继续已验证的待处理操作"],
      ["升级版本", "应用下一个可用版本"], ["修复版本", "修复部分完成或已停止的安装"], ["转换版本", "在 Core 和 Full 之间切换"], ["访问地址", "显示已配置的公开地址"],
      ["初始化凭证", "读取一次性设置凭证"], ["卸载", "选择是否保留数据"],
    ),
  },
  "en-US": {
    subtitle: "Native install manager  /  tui", live: "Installing", ready: "Installed", chooseOperation: "Choose an operation", edition: "Edition", core: "Core", full: "Full",
    navigation: "↑↓ select   enter open   r refresh   L language   esc quit", simulationMode: "Simulation mode · host untouched", runningInstaller: "Running bundled installer", preparing: "Preparing",
    eventUpdates: (count) => `${count} event updates received`, noChanges: "No changes were made", returnMenu: "enter return to menu", quit: "q quit", images: (current, total) => `Images  ${current}/${total}`, layer: "Layer", networkPassed: "Gateway health check passed", stage: "Stage",
    checking: "Checking", simulationComplete: "Simulation completed without changing this host", installationComplete: "Installation completed", failure: (message) => `Failure: ${message}`,
    operation: "Operation", environment: "Environment", simulation: "simulation", production: "production", checklist: ["Preflight", "Download", "Configure", "Health check", "Start", "Verify"],
    metricImages: "Images", help: "l open language panel · c toggle edition · q quit",
    stages: { preflight: "Checking host readiness", download: "Pulling runtime images", configure: "Writing isolated configuration", start: "Starting services" },
    actions: actionCopy(
      ["Install LinkSense", "Core / Full"], ["Service status", "Inspect the current installation"], ["Health diagnostics", "Check host and service readiness"], ["Network check", "Verify registry and release access"],
      ["Create diagnostics", "Write a redacted diagnostic bundle"], ["Start services", "Start the stopped services"], ["Stop services", "Stop services and active tasks"], ["Restart services", "Restart LinkSense and interrupt active tasks"], ["Resume operation", "Continue a verified pending operation"],
      ["Upgrade release", "Apply the next available release"], ["Repair release", "Reconcile a partial or stopped install"], ["Convert edition", "Switch between Core and Full"], ["Access address", "Show the configured public URL"],
      ["Initialization credential", "Read the one-time setup credential"], ["Uninstall", "Choose what to do with your data"],
    ),
  },
  "es-ES": {
    subtitle: "Gestor de instalación nativo  /  tui", live: "Instalando", ready: "Instalado", chooseOperation: "Elige una operación", edition: "Edición", core: "Core", full: "Full",
    navigation: "↑↓ elegir   enter abrir   r refrescar   L idioma   esc salir", simulationMode: "Modo simulación · el equipo no se modifica", runningInstaller: "Ejecutando el instalador incluido", preparing: "Preparando",
    eventUpdates: (count) => `${count} actualizaciones de eventos recibidas`, noChanges: "No se realizaron cambios", returnMenu: "enter volver al menú", quit: "q salir", images: (current, total) => `Imágenes  ${current}/${total}`, layer: "Capa", networkPassed: "Comprobación de salud de la puerta de enlace correcta", stage: "Etapa",
    checking: "Comprobando", simulationComplete: "La simulación terminó sin modificar el equipo", installationComplete: "Instalación completada", failure: (message) => `Error: ${message}`,
    operation: "Operación", environment: "Entorno", simulation: "simulación", production: "producción", checklist: ["Precomprobación", "Descarga", "Configuración", "Salud", "Inicio", "Verificación"],
    metricImages: "Imágenes", help: "l abrir panel de idioma · c cambiar edición · q salir",
    stages: { preflight: "Comprobando el equipo", download: "Descargando imágenes de ejecución", configure: "Escribiendo la configuración aislada", start: "Iniciando servicios" },
    actions: actionCopy(
      ["Instalar LinkSense", "Core / Full"], ["Estado del servicio", "Consultar la instalación actual"], ["Diagnóstico de salud", "Comprobar el equipo y los servicios"], ["Comprobar red", "Verificar el registro y la versión"],
      ["Crear diagnósticos", "Escribir un paquete de diagnóstico sin secretos"], ["Iniciar servicios", "Iniciar una instalación existente"], ["Detener servicios", "Detener servicios y tareas activas"], ["Reiniciar servicios", "Reiniciar LinkSense e interrumpir las tareas activas"], ["Reanudar operación", "Continuar una operación verificada"],
      ["Actualizar versión", "Aplicar la siguiente versión disponible"], ["Reparar versión", "Reconciliar una instalación parcial o detenida"], ["Convertir edición", "Cambiar entre Core y Full"], ["Dirección de acceso", "Mostrar la URL pública configurada"],
      ["Credencial de inicialización", "Leer la credencial de configuración única"], ["Desinstalar", "Elige si quieres conservar los datos"],
    ),
  },
  "pt-BR": {
    subtitle: "Gerenciador nativo de instalação  /  tui", live: "Instalando", ready: "Instalado", chooseOperation: "Escolha uma operação", edition: "Edição", core: "Core", full: "Full",
    navigation: "↑↓ mover   enter abrir   r atualizar   L idioma   esc sair", simulationMode: "Modo de simulação · o host não será alterado", runningInstaller: "Executando o instalador incluído", preparing: "Preparando",
    eventUpdates: (count) => `${count} atualizações de eventos recebidas`, noChanges: "Nenhuma alteração foi feita", returnMenu: "enter voltar ao menu", quit: "q sair", images: (current, total) => `Imagens  ${current}/${total}`, layer: "Camada", networkPassed: "Verificação de integridade do gateway concluída", stage: "Etapa",
    checking: "Verificando", simulationComplete: "A simulação foi concluída sem alterar este host", installationComplete: "Instalação concluída", failure: (message) => `Falha: ${message}`,
    operation: "Operação", environment: "Ambiente", simulation: "simulação", production: "produção", checklist: ["Pré-verificação", "Download", "Configuração", "Integridade", "Início", "Verificação"],
    metricImages: "Imagens", help: "l abrir painel de idioma · c alternar edição · q sair",
    stages: { preflight: "Verificando o host", download: "Baixando imagens de runtime", configure: "Gravando a configuração isolada", start: "Iniciando serviços" },
    actions: actionCopy(
      ["Instalar o LinkSense", "Core / Full"], ["Status do serviço", "Inspecionar a instalação atual"], ["Diagnóstico de integridade", "Verificar o host e os serviços"], ["Verificação de rede", "Verificar o registro e a versão"],
      ["Criar diagnósticos", "Gravar um pacote de diagnóstico sem segredos"], ["Iniciar serviços", "Iniciar uma instalação existente"], ["Parar serviços", "Parar serviços e tarefas ativas"], ["Reiniciar serviços", "Reiniciar o LinkSense e interromper as tarefas ativas"], ["Retomar operação", "Continuar uma operação verificada"],
      ["Atualizar versão", "Aplicar a próxima versão disponível"], ["Reparar versão", "Reconciliar uma instalação parcial ou parada"], ["Converter edição", "Alternar entre Core e Full"], ["Endereço de acesso", "Mostrar a URL pública configurada"],
      ["Credencial de inicialização", "Ler a credencial única de configuração"], ["Desinstalar", "Escolha se deseja manter os dados"],
    ),
  },
  "fr-FR": {
    subtitle: "Gestionnaire d’installation natif  /  tui", live: "Installation en cours", ready: "Installation terminée", chooseOperation: "Choisissez une opération", edition: "Édition", core: "Core", full: "Full",
    navigation: "↑↓ choix   enter ouvrir   r actualiser   L langue   esc quitter", simulationMode: "Mode simulation · l’hôte reste inchangé", runningInstaller: "Exécution de l’installeur intégré", preparing: "Préparation",
    eventUpdates: (count) => `${count} mises à jour reçues`, noChanges: "Aucune modification effectuée", returnMenu: "enter revenir au menu", quit: "q quitter", images: (current, total) => `Images  ${current}/${total}`, layer: "Couche", networkPassed: "Vérification de santé de la passerelle réussie", stage: "Étape",
    checking: "Vérification", simulationComplete: "Simulation terminée sans modifier cet hôte", installationComplete: "Installation terminée", failure: (message) => `Échec : ${message}`,
    operation: "Opération", environment: "Environnement", simulation: "simulation", production: "production", checklist: ["Précontrôle", "Téléchargement", "Configuration", "Santé", "Démarrage", "Vérification"],
    metricImages: "Images", help: "l ouvrir le panneau de langue · c changer d’édition · q quitter",
    stages: { preflight: "Vérification de l’hôte", download: "Téléchargement des images d’exécution", configure: "Écriture de la configuration isolée", start: "Démarrage des services" },
    actions: actionCopy(
      ["Installer LinkSense", "Core / Full"], ["État du service", "Inspecter l’installation actuelle"], ["Diagnostic de santé", "Vérifier l’hôte et les services"], ["Vérification réseau", "Vérifier le registre et la version"],
      ["Créer un diagnostic", "Écrire un paquet de diagnostic expurgé"], ["Démarrer les services", "Démarrer une installation existante"], ["Arrêter les services", "Arrêter les services et tâches actives"], ["Redémarrer les services", "Redémarrer LinkSense et interrompre les tâches en cours"], ["Reprendre l’opération", "Poursuivre une opération vérifiée"],
      ["Mettre à niveau", "Appliquer la prochaine version disponible"], ["Réparer la version", "Réconcilier une installation partielle ou arrêtée"], ["Convertir l’édition", "Passer de Core à Full ou inversement"], ["Adresse d’accès", "Afficher l’URL publique configurée"],
      ["Identifiant d’initialisation", "Lire l’identifiant de configuration unique"], ["Désinstaller", "Choisir si les données sont conservées"],
    ),
  },
  "ja-JP": {
    subtitle: "ネイティブインストールマネージャー  /  tui", live: "インストール中", ready: "インストール完了", chooseOperation: "操作を選択", edition: "エディション", core: "Core", full: "Full",
    navigation: "↑↓ 選択   enter 決定   r 更新   L 言語   esc 終了", simulationMode: "シミュレーション · ホストは変更されません", runningInstaller: "組み込みインストーラーを実行中", preparing: "準備中",
    eventUpdates: (count) => `${count} 件のイベント更新を受信`, noChanges: "変更はありません", returnMenu: "enter メニューに戻る", quit: "q 終了", images: (current, total) => `イメージ  ${current}/${total}`, layer: "レイヤー", networkPassed: "ゲートウェイのヘルスチェックに成功", stage: "ステージ",
    checking: "確認中", simulationComplete: "シミュレーションが完了しました。ホストは変更されていません", installationComplete: "インストールが完了しました", failure: (message) => `失敗：${message}`,
    operation: "操作", environment: "環境", simulation: "シミュレーション", production: "本番", checklist: ["事前確認", "ダウンロード", "構成", "ヘルスチェック", "起動", "検証"],
    metricImages: "イメージ", help: "l 言語パネルを開く · c エディション切替 · q 終了",
    stages: { preflight: "ホストの準備状態を確認", download: "実行イメージを取得", configure: "分離構成を書き込み", start: "サービスを起動" },
    actions: actionCopy(
      ["LinkSense をインストール", "Core / Full"], ["サービス状態", "現在のインストールを確認"], ["ヘルス診断", "ホストとサービスの準備状態を確認"], ["ネットワーク確認", "レジストリとリリースへの接続を確認"],
      ["診断を作成", "秘匿情報を除いた診断パッケージを作成"], ["サービスを起動", "既存のインストールを起動"], ["サービスを停止", "サービスと実行中のタスクを停止"], ["サービスを再起動", "実行中のタスクを中断して LinkSense を再起動します"], ["操作を再開", "確認済みの保留中操作を続行"],
      ["リリースを更新", "利用可能な次のリリースを適用"], ["リリースを修復", "途中または停止したインストールを修復"], ["エディションを変換", "Core と Full を切り替え"], ["アクセスアドレス", "設定済みの公開 URL を表示"],
      ["初期化資格情報", "一度だけ使う設定資格情報を表示"], ["アンインストール", "データを保持するか選択"],
    ),
  },
}

export interface ScreenCopy {
  editionTitle: string
  stable: string
  coreDetail: string
  fullDetail: string
  keep: string
  purge: string
  purgeWarning: string
  kept: string
  purged: string
  conflictHelp: string
  enlarge: string
  refresh: string
  exit: string
  back: string
  next: string
  recheck: string
  checkingNetwork: string
  probes: { terminal: string; tokenizer: string; docker: string; credentials: string; pull: string }
  openDocker: string
  installDocker: string
  downloadDocker: string
  manualDocker: string
  dockerWait: string
  dockerTimeout: string
  openFailed: string
  resources: string
  engineMissing: string
  engineStopped: string
  startEngine: string
  startingEngine: string
  engineFailed: string
  states: Record<string, string>
  updateFailed: string
  current: string
  checking: string
  operationFailed: string
  operationComplete: string
  updateChecksUnsupported: string
  diagnosticsSaved: string
  welcome: string
  operations: string
  tools: string
  host: string
  notInstalled: string
  installed: string
  pending: string
  installedVersion: string
  installSteps: string[]
  latest: string
  confirmAction: string
  preflightTitle: string
  preflightDescription: string
  readyToInstall: string
  completeTitle: string
  credentialHint: string
  credentialSimulation: string
  copyCredential: string
  copied: string
  openAddress: string
  backHome: string
  errorTitle: string
  retry: string
  languageTitle: string
  languageDescription: string
  applyLanguage: string
  cancel: string
  cancelling: string
  cancelled: string
}

const screenCopies: Record<Locale, ScreenCopy> = {
  "zh-CN": {
    editionTitle: "选择安装版本",
    stable: "最新稳定版",
    coreDetail: "智能体工作区、任务、技能和插件",
    fullDetail: "包含 Core，增加内置知识库的文档解析、索引和检索",
    keep: "卸载并保留数据",
    purge: "卸载并删除全部数据",
    purgeWarning: "将永久删除安装目录、数据卷（含备份）和网络，无法撤销。",
    kept: "服务已移除，安装目录和数据卷已保留。",
    purged: "服务、安装目录和数据卷已删除。",
    conflictHelp: "另一目录也在用 Compose 项目名 linksense。用 docker compose ls --all 核对部署，隔离项目名、数据卷和网络后再刷新。",
    enlarge: "请放大终端后再确认删除。",
    refresh: "刷新状态",
    exit: "退出",
    back: "返回",
    next: "下一页",
    recheck: "重新检查",
    checkingNetwork: "正在检查网络连接",
    probes: { terminal: "发布文件访问", tokenizer: "分词器下载", docker: "Docker 引擎", credentials: "Docker 凭证助手", pull: "镜像拉取" },
    openDocker: "打开 Docker Desktop",
    installDocker: "添加 Docker 官方 APT 源，安装并启动 Docker Engine 和 Compose",
    downloadDocker: "下载官方安装包",
    manualDocker: "打开 Docker.dmg，把 Docker 拖到「应用程序」，然后启动它。",
    dockerWait: "请在 Docker Desktop 中完成首次设置。引擎就绪后会自动继续预检。",
    dockerTimeout: "等待超时。请运行 docker info 检查引擎连接。",
    openFailed: "无法自动打开。请手动打开以下地址或应用。",
    resources: "可用 / 所需",
    engineMissing: "未检测到本机 Docker Engine。",
    engineStopped: "本机 Docker 服务已停止。",
    startEngine: "启动本机 Docker 服务",
    startingEngine: "正在等待 Docker 服务就绪，随后会自动继续预检。",
    engineFailed: "Docker 准备失败。查看上方输出，检查软件源和服务日志。",
    states: {
      "project-conflict-stopped": "已停止 · 项目名冲突",
      "project-conflict-running": "有容器运行 · 项目名冲突",
      "project-conflict": "Compose 项目名冲突",
      "docker-unavailable": "Docker 不可用",
      "docker-context": "Docker 连接不匹配",
      "compose-unavailable": "Compose 不可用",
      "invalid-runtime": "运行配置无效",
      "inventory-unavailable": "容器清单无法核实",
      ready: "运行正常", running: "运行中，未就绪", starting: "正在启动", stopped: "已停止", retained: "数据已保留",
      legacy: "旧版安装", "legacy-pending": "操作未完成", pending: "操作未完成", unknown: "无法确认服务状态" },
    updateFailed: "检查更新失败 · 检查网络，按 R 重试", current: "未发现新版本", checking: "正在检查更新", operationFailed: "操作失败", operationComplete: "操作完成",
    updateChecksUnsupported: "此版本不支持关闭更新检查，设置未生效。",
    diagnosticsSaved: "诊断包已保存",
    welcome: "欢迎使用 LinkSense", operations: "常用操作", tools: "工具", host: "主机状态", notInstalled: "尚未安装", latest: "最新版本",
    installed: "已安装", pending: "安装未完成", installedVersion: "已安装版本",
    installSteps: ["检查主机环境", "校验发布文件", "验证容器运行环境", "拉取镜像", "准备数据卷", "启动并检查服务", "保存安装状态"],
    confirmAction: "确认执行", preflightTitle: "安装前检查", preflightDescription: "确认主机环境和安装参数，然后开始安装。", readyToInstall: "可以开始安装", completeTitle: "安装完成",
    credentialHint: "请保存此凭证，用它创建首位管理员。离开此页面后不再显示。", credentialSimulation: "模拟凭证仅供演示。", copyCredential: "复制凭证", copied: "已复制",
    openAddress: "打开访问地址", backHome: "返回首页", errorTitle: "安装失败", retry: "重试", languageTitle: "选择语言", languageDescription: "使用 ↑↓ 选择语言，按 Enter 应用。", applyLanguage: "应用语言", cancel: "取消", cancelling: "正在取消，请稍候…", cancelled: "安装已取消，可稍后继续。",
  },
  "en-US": {
    editionTitle: "Choose an edition",
    stable: "Latest stable release",
    coreDetail: "Agent workspaces, tasks, skills and plugins",
    fullDetail: "Core plus document parsing, indexing and knowledge base search",
    keep: "Uninstall and keep data",
    purge: "Uninstall and delete all data",
    purgeWarning: "Permanently delete the installation directory, volumes including backups, and networks. This cannot be undone.",
    kept: "Services removed. The installation directory and volumes were kept.",
    purged: "Services, installation directory and volumes deleted.",
    conflictHelp: "Another directory also uses the Compose project name linksense. Check docker compose ls --all. Separate project names, volumes and networks, then refresh.",
    enlarge: "Enlarge the terminal to review deletion.",
    refresh: "Refresh status",
    exit: "Quit",
    back: "Back",
    next: "Next page",
    recheck: "Recheck",
    checkingNetwork: "Checking network access",
    probes: { terminal: "Release files", tokenizer: "Tokenizer download", docker: "Docker Engine", credentials: "Docker credential helper", pull: "Image pull" },
    openDocker: "Open Docker Desktop",
    installDocker: "Add Docker’s official APT source, install Engine and Compose, and start Docker",
    downloadDocker: "Download from Docker",
    manualDocker: "Open Docker.dmg, drag Docker to Applications, then open it.",
    dockerWait: "Finish setup in Docker Desktop. Preflight will resume when the engine is ready.",
    dockerTimeout: "Timed out. Check the engine connection with docker info.",
    openFailed: "Could not open automatically. Open this address or app manually.",
    resources: "Available / required",
    engineMissing: "No local Docker Engine was found.",
    engineStopped: "The local Docker service is stopped.",
    startEngine: "Start the local Docker service",
    startingEngine: "Waiting for Docker. Preflight will resume automatically.",
    engineFailed: "Docker setup failed. Check the output above, package sources and service logs.",
    states: {
      "project-conflict-stopped": "Stopped · project name conflict",
      "project-conflict-running": "Active containers · project conflict",
      "project-conflict": "Compose project name conflict",
      "docker-unavailable": "Docker unavailable",
      "docker-context": "Docker endpoint mismatch",
      "compose-unavailable": "Compose unavailable",
      "invalid-runtime": "Invalid runtime configuration",
      "inventory-unavailable": "Container inventory unverified",
      ready: "Running · healthy", running: "Running · not ready", starting: "Starting", stopped: "Stopped", retained: "Data retained",
      legacy: "Legacy installation", "legacy-pending": "Operation pending", pending: "Operation pending", unknown: "Service state unknown" },
    updateFailed: "Update check failed · R to retry", current: "No newer release", checking: "Checking for updates", operationFailed: "Operation failed", operationComplete: "Operation complete",
    updateChecksUnsupported: "This release cannot disable update checks.",
    diagnosticsSaved: "Diagnostics archive saved",
    welcome: "Welcome to LinkSense", operations: "Operations", tools: "Tools", host: "Host status", notInstalled: "Not installed", latest: "Latest release",
    installed: "Installed", pending: "Setup pending", installedVersion: "Installed version",
    installSteps: ["Check host", "Verify release", "Check container runtime", "Pull images", "Prepare volumes", "Start and check services", "Save installation state"],
    confirmAction: "Confirm action", preflightTitle: "Preflight", preflightDescription: "Review host readiness and install settings before starting.", readyToInstall: "Ready to install", completeTitle: "Installation complete",
    credentialHint: "Save this credential to create the first administrator. It will not be shown again after initialization.", credentialSimulation: "This is a simulate-only example, not a real credential.", copyCredential: "Copy credential", copied: "Copied",
    openAddress: "Open address", backHome: "Return home", errorTitle: "Installation failed", retry: "Retry", languageTitle: "Choose language", languageDescription: "Use ↑↓ to choose a language, then press Enter to apply.", applyLanguage: "Apply language", cancel: "Cancel", cancelling: "Cancelling, please wait…", cancelled: "Installation cancelled. You can resume later.",
  },
  "es-ES": {
    editionTitle: "Elige una edición",
    stable: "Última versión estable",
    coreDetail: "Espacios de agentes, tareas, habilidades y complementos",
    fullDetail: "Core con análisis, indexación y búsqueda en la base de conocimiento",
    keep: "Desinstalar y conservar los datos",
    purge: "Desinstalar y borrar todos los datos",
    purgeWarning: "Se eliminarán la carpeta de instalación, los volúmenes con sus copias de seguridad y las redes. Es irreversible.",
    kept: "Servicios eliminados. Se conservaron la carpeta de instalación y los volúmenes.",
    purged: "Se eliminaron los servicios, la carpeta de instalación y los volúmenes.",
    conflictHelp: "Otro directorio usa el proyecto Compose linksense. Revisa docker compose ls --all. Separa nombres de proyecto, volúmenes y redes, y actualiza.",
    enlarge: "Amplía la terminal para revisar la eliminación.",
    refresh: "Actualizar estado",
    exit: "Salir",
    back: "Volver",
    next: "Página siguiente",
    recheck: "Volver a comprobar",
    checkingNetwork: "Comprobando la conexión de red",
    probes: { terminal: "Archivos de la versión", tokenizer: "Descarga del tokenizador", docker: "Motor de Docker", credentials: "Asistente de credenciales de Docker", pull: "Descarga de imágenes" },
    openDocker: "Abrir Docker Desktop",
    installDocker: "Añadir el repositorio APT oficial de Docker, instalar Engine y Compose e iniciar Docker",
    downloadDocker: "Descargar desde Docker",
    manualDocker: "Abre Docker.dmg, arrastra Docker a Aplicaciones y ábrelo.",
    dockerWait: "Completa la configuración de Docker Desktop. La comprobación continuará al iniciarse el motor.",
    dockerTimeout: "Tiempo agotado. Verifica la conexión con docker info.",
    openFailed: "No se pudo abrir automáticamente. Abre la dirección o la aplicación manualmente.",
    resources: "Disponible / necesario",
    engineMissing: "No se detectó Docker Engine en el equipo.",
    engineStopped: "El servicio Docker local está detenido.",
    startEngine: "Iniciar el servicio Docker local",
    startingEngine: "Esperando a Docker. La comprobación continuará automáticamente.",
    engineFailed: "Falló la preparación de Docker. Revisa la salida anterior, los repositorios y los registros del servicio.",
    states: {
      "project-conflict-stopped": "Detenido · nombre en conflicto",
      "project-conflict-running": "Contenedores activos · conflicto",
      "project-conflict": "Conflicto de proyecto Compose",
      "docker-unavailable": "Docker no disponible",
      "docker-context": "Conexión de Docker incorrecta",
      "compose-unavailable": "Compose no disponible",
      "invalid-runtime": "Configuración de ejecución no válida",
      "inventory-unavailable": "Inventario sin verificar",
      ready: "En ejecución · listo", running: "En ejecución · no disponible", starting: "Iniciando", stopped: "Detenido", retained: "Datos conservados",
      legacy: "Versión anterior", "legacy-pending": "Operación pendiente", pending: "Operación pendiente", unknown: "Estado desconocido" },
    updateFailed: "Error al buscar versiones · R para reintentar", current: "Sin nuevas versiones", checking: "Buscando actualizaciones", operationFailed: "Error en la operación", operationComplete: "Operación completada",
    updateChecksUnsupported: "Esta versión no permite desactivar la búsqueda de actualizaciones.",
    diagnosticsSaved: "Archivo de diagnóstico guardado",
    welcome: "Bienvenido a LinkSense", operations: "Operaciones", tools: "Herramientas", host: "Estado del equipo", notInstalled: "No instalado", latest: "Última versión",
    installed: "Instalado", pending: "Instalación pendiente", installedVersion: "Versión instalada",
    installSteps: ["Comprobar el equipo", "Verificar la versión", "Comprobar el entorno Docker", "Descargar imágenes", "Preparar volúmenes", "Iniciar y comprobar servicios", "Guardar el estado"],
    confirmAction: "Confirmar acción", preflightTitle: "Precomprobación", preflightDescription: "Revisa el equipo y la configuración antes de comenzar.", readyToInstall: "Listo para instalar", completeTitle: "Instalación completada",
    credentialHint: "Guarda esta credencial para crear el primer administrador. No volverá a mostrarse tras la inicialización.", credentialSimulation: "Este es un ejemplo de simulate, no una credencial real.", copyCredential: "Copiar credencial", copied: "Copiada",
    openAddress: "Abrir dirección", backHome: "Volver al inicio", errorTitle: "Error de instalación", retry: "Reintentar", languageTitle: "Elegir idioma", languageDescription: "Usa ↑↓ para elegir un idioma y pulsa Enter para aplicarlo.", applyLanguage: "Aplicar idioma", cancel: "Cancelar", cancelling: "Cancelando, espera…", cancelled: "Instalación cancelada. Puedes reanudarla más tarde.",
  },
  "pt-BR": {
    editionTitle: "Escolha uma edição",
    stable: "Versão estável mais recente",
    coreDetail: "Espaços de agentes, tarefas, habilidades e plugins",
    fullDetail: "Core com análise, indexação e busca na base de conhecimento",
    keep: "Desinstalar e manter os dados",
    purge: "Desinstalar e apagar todos os dados",
    purgeWarning: "A pasta de instalação, os volumes com os backups e as redes serão excluídos permanentemente.",
    kept: "Serviços removidos. A pasta de instalação e os volumes foram mantidos.",
    purged: "Serviços, pasta de instalação e volumes excluídos.",
    conflictHelp: "Outro diretório usa o projeto Compose linksense. Confira docker compose ls --all. Separe nomes de projeto, volumes e redes e atualize.",
    enlarge: "Amplie o terminal para revisar a exclusão.",
    refresh: "Atualizar status",
    exit: "Sair",
    back: "Voltar",
    next: "Próxima página",
    recheck: "Verificar de novo",
    checkingNetwork: "Verificando a conexão de rede",
    probes: { terminal: "Arquivos da versão", tokenizer: "Download do tokenizador", docker: "Motor do Docker", credentials: "Auxiliar de credenciais do Docker", pull: "Download de imagens" },
    openDocker: "Iniciar o Docker Desktop",
    installDocker: "Adicionar o repositório APT oficial do Docker, instalar Engine e Compose e iniciar o Docker",
    downloadDocker: "Baixar do site do Docker",
    manualDocker: "Abra Docker.dmg, arraste Docker para Aplicativos e abra o app.",
    dockerWait: "Conclua a configuração do Docker Desktop. A verificação continuará quando o mecanismo estiver pronto.",
    dockerTimeout: "Tempo esgotado. Verifique a conexão com docker info.",
    openFailed: "Não foi possível abrir. Acesse o endereço ou abra o app manualmente.",
    resources: "Disponível / necessário",
    engineMissing: "O Docker Engine local não foi encontrado.",
    engineStopped: "O serviço Docker local está parado.",
    startEngine: "Iniciar o serviço Docker local",
    startingEngine: "Aguardando o Docker. A verificação continuará automaticamente.",
    engineFailed: "Falha ao preparar o Docker. Confira a saída acima, os repositórios e os logs do serviço.",
    states: {
      "project-conflict-stopped": "Parado · conflito de nome",
      "project-conflict-running": "Contêineres ativos · conflito",
      "project-conflict": "Conflito de projeto Compose",
      "docker-unavailable": "Docker indisponível",
      "docker-context": "Conexão Docker incorreta",
      "compose-unavailable": "Compose indisponível",
      "invalid-runtime": "Configuração de execução inválida",
      "inventory-unavailable": "Inventário não verificado",
      ready: "Em execução · pronto", running: "Em execução · indisponível", starting: "Iniciando", stopped: "Parado", retained: "Dados mantidos",
      legacy: "Instalação antiga", "legacy-pending": "Operação pendente", pending: "Operação pendente", unknown: "Estado desconhecido" },
    updateFailed: "Falha na consulta · R para tentar de novo", current: "Sem novas versões", checking: "Buscando atualizações", operationFailed: "Falha na operação", operationComplete: "Operação concluída",
    updateChecksUnsupported: "Esta versão não permite desativar a busca por atualizações.",
    diagnosticsSaved: "Pacote de diagnóstico salvo",
    welcome: "Bem-vindo ao LinkSense", operations: "Operações", tools: "Ferramentas", host: "Status do host", notInstalled: "Não instalado", latest: "Versão mais recente",
    installed: "Instalado", pending: "Instalação pendente", installedVersion: "Versão instalada",
    installSteps: ["Verificar o host", "Validar a versão", "Verificar o ambiente Docker", "Baixar imagens", "Preparar volumes", "Iniciar e verificar serviços", "Salvar o estado"],
    confirmAction: "Confirmar ação", preflightTitle: "Pré-verificação", preflightDescription: "Revise o host e as configurações antes de iniciar.", readyToInstall: "Pronto para instalar", completeTitle: "Instalação concluída",
    credentialHint: "Salve esta credencial para criar o primeiro administrador. Ela não será exibida novamente após a inicialização.", credentialSimulation: "Este é um exemplo somente do simulate, não uma credencial real.", copyCredential: "Copiar credencial", copied: "Copiada",
    openAddress: "Abrir endereço", backHome: "Voltar ao início", errorTitle: "Falha na instalação", retry: "Tentar novamente", languageTitle: "Escolher idioma", languageDescription: "Use ↑↓ para escolher um idioma e pressione Enter para aplicar.", applyLanguage: "Aplicar idioma", cancel: "Cancelar", cancelling: "Cancelando, aguarde…", cancelled: "Instalação cancelada. Você pode retomá-la mais tarde.",
  },
  "fr-FR": {
    editionTitle: "Choisissez une édition",
    stable: "Dernière version stable",
    coreDetail: "Espaces de travail des agents, tâches, compétences et extensions",
    fullDetail: "Core avec analyse, indexation et recherche dans la base de connaissances",
    keep: "Désinstaller et conserver les données",
    purge: "Désinstaller et supprimer toutes les données",
    purgeWarning: "Le dossier d’installation, les volumes avec leurs sauvegardes et les réseaux seront supprimés définitivement.",
    kept: "Services supprimés. Le dossier d’installation et les volumes sont conservés.",
    purged: "Services, dossier d’installation et volumes supprimés.",
    conflictHelp: "Un autre dossier utilise le projet Compose linksense. Vérifiez docker compose ls --all. Séparez les noms de projet, volumes et réseaux, puis actualisez.",
    enlarge: "Agrandissez le terminal pour vérifier la suppression.",
    refresh: "Actualiser l’état",
    exit: "Quitter",
    back: "Retour",
    next: "Page suivante",
    recheck: "Revérifier",
    checkingNetwork: "Vérification de la connexion réseau",
    probes: { terminal: "Fichiers de version", tokenizer: "Téléchargement du segmenteur", docker: "Moteur Docker", credentials: "Assistant d’identification Docker", pull: "Téléchargement des images" },
    openDocker: "Ouvrir Docker Desktop",
    installDocker: "Ajouter le dépôt APT officiel de Docker, installer Engine et Compose et démarrer Docker",
    downloadDocker: "Télécharger depuis le site de Docker",
    manualDocker: "Ouvrez Docker.dmg, glissez Docker dans Applications et lancez-le.",
    dockerWait: "Terminez la configuration de Docker Desktop. Le contrôle reprendra dès que le moteur sera prêt.",
    dockerTimeout: "Délai dépassé. Vérifiez la connexion avec docker info.",
    openFailed: "Ouverture impossible. Ouvrez cette adresse ou application manuellement.",
    resources: "Disponible / requis",
    engineMissing: "Aucun moteur Docker local détecté.",
    engineStopped: "Le service Docker local est arrêté.",
    startEngine: "Démarrer le service Docker local",
    startingEngine: "En attente de Docker. Le contrôle reprendra automatiquement.",
    engineFailed: "Échec de la préparation de Docker. Vérifiez la sortie ci-dessus, les dépôts et les journaux du service.",
    states: {
      "project-conflict-stopped": "Arrêté · conflit de nom",
      "project-conflict-running": "Conteneurs actifs · conflit",
      "project-conflict": "Conflit de projet Compose",
      "docker-unavailable": "Docker indisponible",
      "docker-context": "Connexion Docker incorrecte",
      "compose-unavailable": "Compose indisponible",
      "invalid-runtime": "Configuration d’exécution incorrecte",
      "inventory-unavailable": "Inventaire non vérifié",
      ready: "En marche · prêt", running: "En marche · indisponible", starting: "Démarrage", stopped: "À l’arrêt", retained: "Données conservées",
      legacy: "Ancienne installation", "legacy-pending": "Opération en attente", pending: "Opération en attente", unknown: "État inconnu" },
    updateFailed: "Échec de la recherche · R pour réessayer", current: "Aucune nouvelle version", checking: "Recherche de mises à jour", operationFailed: "Échec de l’opération", operationComplete: "Opération terminée",
    updateChecksUnsupported: "Cette version ne permet pas de désactiver la recherche de mises à jour.",
    diagnosticsSaved: "Archive de diagnostic enregistrée",
    welcome: "Bienvenue dans LinkSense", operations: "Opérations", tools: "Outils", host: "État de l’hôte", notInstalled: "Non installé", latest: "Dernière version",
    installed: "Installé", pending: "Installation en attente", installedVersion: "Version installée",
    installSteps: ["Vérifier l’hôte", "Valider la version", "Vérifier le moteur Docker", "Télécharger les images", "Préparer les volumes", "Démarrer et vérifier les services", "Enregistrer l’état"],
    confirmAction: "Confirmer l’action", preflightTitle: "Précontrôle", preflightDescription: "Vérifiez l’hôte et les paramètres avant de commencer.", readyToInstall: "Prêt à installer", completeTitle: "Installation terminée",
    credentialHint: "Enregistrez cet identifiant pour créer le premier administrateur. Il ne sera plus affiché après l’initialisation.", credentialSimulation: "Ceci est un exemple de simulation, pas un identifiant réel.", copyCredential: "Copier l’identifiant", copied: "Copié",
    openAddress: "Ouvrir l’adresse", backHome: "Retour à l’accueil", errorTitle: "Échec de l’installation", retry: "Réessayer", languageTitle: "Choisir la langue", languageDescription: "Utilisez ↑↓ puis appuyez sur Entrée pour appliquer.", applyLanguage: "Appliquer la langue", cancel: "Annuler", cancelling: "Annulation en cours…", cancelled: "Installation annulée. Vous pourrez reprendre plus tard.",
  },
  "ja-JP": {
    editionTitle: "インストールするエディションを選択",
    stable: "最新の安定版",
    coreDetail: "エージェントのワークスペース、タスク、スキル、プラグイン",
    fullDetail: "Core に加え、ナレッジベースの文書解析、索引作成、検索に対応",
    keep: "データを残してアンインストール",
    purge: "全データを削除してアンインストール",
    purgeWarning: "インストール先、バックアップを含むボリューム、ネットワークを削除します。元に戻せません。",
    kept: "サービスを削除しました。インストール先とボリュームは保持されています。",
    purged: "サービス、インストール先、ボリュームを削除しました。",
    conflictHelp: "別のディレクトリでも Compose プロジェクト名 linksense を使用中です。docker compose ls --all で確認し、プロジェクト名、ボリューム、ネットワークを分けて再読み込みしてください。",
    enlarge: "削除内容の確認には端末を広げてください。",
    refresh: "状態を更新",
    exit: "終了",
    back: "戻る",
    next: "次のページ",
    recheck: "再確認",
    checkingNetwork: "ネットワーク接続を確認中",
    probes: { terminal: "リリースファイル", tokenizer: "トークナイザーの取得", docker: "Docker エンジン", credentials: "Docker 認証ヘルパー", pull: "イメージの取得" },
    openDocker: "Docker Desktop を開く",
    installDocker: "Docker 公式 APT リポジトリを追加し、Engine と Compose を導入して Docker を起動",
    downloadDocker: "公式インストーラをダウンロード",
    manualDocker: "Docker.dmg を開き、Docker を「アプリケーション」に移して起動してください。",
    dockerWait: "Docker Desktop の初期設定を完了してください。エンジンの起動後に事前確認を再開します。",
    dockerTimeout: "時間切れです。docker info で接続を確認してください。",
    openFailed: "自動で開けませんでした。次のアドレスまたはアプリを手動で開いてください。",
    resources: "利用可能 / 必要量",
    engineMissing: "ローカルの Docker Engine が見つかりません。",
    engineStopped: "ローカルの Docker サービスが停止しています。",
    startEngine: "ローカルの Docker サービスを起動",
    startingEngine: "Docker の起動を待っています。事前確認は自動で再開します。",
    engineFailed: "Docker の準備に失敗しました。上の出力、パッケージの取得先、サービスログを確認してください。",
    states: {
      "project-conflict-stopped": "停止中 · プロジェクト名が重複",
      "project-conflict-running": "稼働中のコンテナあり · 名前重複",
      "project-conflict": "Compose プロジェクト名が重複",
      "docker-unavailable": "Docker を利用できません",
      "docker-context": "Docker の接続先が不一致",
      "compose-unavailable": "Compose を利用できません",
      "invalid-runtime": "実行設定が無効です",
      "inventory-unavailable": "コンテナ一覧を検証できません",
      ready: "稼働中 · 正常", running: "稼働中 · 未準備", starting: "起動中", stopped: "停止中", retained: "データ保持",
      legacy: "旧バージョン", "legacy-pending": "操作が未完了", pending: "操作が未完了", unknown: "状態不明" },
    updateFailed: "更新の確認に失敗 · R で再試行", current: "新しいバージョンなし", checking: "更新を確認中", operationFailed: "操作に失敗しました", operationComplete: "操作完了",
    updateChecksUnsupported: "このバージョンでは更新チェックを無効にできません。",
    diagnosticsSaved: "診断アーカイブを保存しました",
    welcome: "LinkSense へようこそ", operations: "操作", tools: "ツール", host: "ホストの状態", notInstalled: "未インストール", latest: "最新リリース",
    installed: "インストール済み", pending: "インストール保留中", installedVersion: "インストール済みのバージョン",
    installSteps: ["ホストを確認", "リリースを検証", "コンテナ環境を確認", "イメージを取得", "ボリュームを準備", "サービスを起動して確認", "インストール状態を保存"],
    confirmAction: "操作を確認", preflightTitle: "事前確認", preflightDescription: "開始前にホストの準備状態と設定を確認します。", readyToInstall: "インストール可能", completeTitle: "インストール完了",
    credentialHint: "この認証情報を保存して最初の管理者を作成してください。初期化後は再表示されません。", credentialSimulation: "シミュレーション用のサンプルです。", copyCredential: "認証情報をコピー", copied: "コピーしました",
    openAddress: "アドレスを開く", backHome: "ホームに戻る", errorTitle: "インストールに失敗しました", retry: "再試行", languageTitle: "言語を選択", languageDescription: "↑↓ で選択し、Enter で適用します。", applyLanguage: "言語を適用", cancel: "キャンセル", cancelling: "キャンセルしています…", cancelled: "インストールをキャンセルしました。後で再開できます。",
  },
}

export function screenCopy(locale: Locale): ScreenCopy {
  return screenCopies[locale]
}

export function resolveLocale(value?: string): Locale {
  if (value && supportedLocales.includes(value as Locale)) return value as Locale
  const lower = value?.toLowerCase() ?? ""
  if (lower.startsWith("en")) return "en-US"
  if (lower.startsWith("es")) return "es-ES"
  if (lower.startsWith("pt")) return "pt-BR"
  if (lower.startsWith("fr")) return "fr-FR"
  if (lower.startsWith("ja")) return "ja-JP"
  return "zh-CN"
}

export function copyFor(locale: Locale): UiCopy {
  return copies[locale]
}
