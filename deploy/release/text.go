package main

import (
	"fmt"
	"slices"
	"strings"
)

var languages = [...]string{"zh-CN", "en-US", "es-ES", "pt-BR", "fr-FR", "ja-JP"}

type translations [len(languages)]string

func matchLanguage(value string) string {
	short, _, _ := strings.Cut(strings.ToLower(value), ".")
	short, _, _ = strings.Cut(short, "-")
	short, _, _ = strings.Cut(short, "_")
	for _, lang := range languages {
		if lang[:2] == short {
			return lang
		}
	}
	return ""
}

func locale(value string) string {
	if lang := matchLanguage(value); lang != "" {
		return lang
	}
	return languages[0]
}

func (t translations) get(lang string) string {
	return t[max(0, slices.Index(languages[:], lang))]
}

var actionNames = map[string]translations{
	"check-purge":   {"核对卸载范围", "Check removal scope", "Verificar los recursos", "Verificar recursos", "Vérifier les éléments", "削除対象の確認"},
	"purge":         {"卸载并删除数据", "Uninstall and delete data", "Desinstalar y borrar datos", "Desinstalar e excluir dados", "Désinstaller et supprimer les données", "データも削除してアンインストール"},
	"install":       {"安装", "Install", "Instalar", "Instalar", "Installer", "インストール"},
	"plan":          {"安装预检", "Installation preview", "Comprobación previa", "Verificação prévia", "Vérification préalable", "インストール前の確認"},
	"status":        {"查看状态", "Status", "Estado", "Estado", "État", "状態の確認"},
	"doctor":        {"Doctor · 本机检查", "Doctor · System check", "Doctor · Revisar el sistema", "Doctor · Verificar o sistema", "Doctor · Vérifier le système", "Doctor · システムの確認"},
	"network":       {"检查网络", "Test network", "Probar red", "Testar rede", "Tester le réseau", "ネットワーク確認"},
	"repair":        {"修复服务", "Repair services", "Reparar servicios", "Reparar serviços", "Réparer les services", "サービスの修復"},
	"upgrade":       {"升级", "Upgrade", "Actualizar", "Atualizar", "Mettre à niveau", "アップグレード"},
	"resume":        {"继续未完成的操作", "Resume interrupted operation", "Reanudar operación interrumpida", "Retomar operação interrompida", "Reprendre une opération interrompue", "中断した操作を再開"},
	"diagnose":      {"生成诊断包", "Create diagnostics archive", "Generar diagnóstico", "Gerar diagnóstico", "Générer le diagnostic", "診断ファイルを作成"},
	"check-convert": {"检查版本转换", "Check edition change", "Comprobar cambio de edición", "Verificar troca de edição", "Vérifier le changement d’édition", "エディション切り替えを確認"},
	"convert":       {"转换版本", "Change edition", "Cambiar edición", "Trocar edição", "Changer d’édition", "エディションの切り替え"},
	"uninstall":     {"卸载并保留数据", "Uninstall and keep data", "Desinstalar y conservar datos", "Desinstalar e manter os dados", "Désinstaller en conservant les données", "データを残してアンインストール"},
	"start":         {"启动服务", "Start services", "Iniciar servicios", "Iniciar serviços", "Démarrer les services", "サービスを起動"},
	"stop":          {"停止服务", "Stop services", "Detener servicios", "Parar serviços", "Arrêter les services", "サービスを停止"},
}

func actionLabel(lang, action string) string { return actionNames[action].get(lang) }

var labels = map[string]translations{
	"cleanup":               {"镜像  已移除 %d  ·  共用保留 %d  ·  未核实 %d", "Images  Removed %d  ·  Shared %d  ·  Unverified %d", "Imágenes  Eliminadas %d  ·  Compartidas %d  ·  Sin verificar %d", "Imagens  Removidas %d  ·  Compartilhadas %d  ·  Não verificadas %d", "Images  Supprimées %d  ·  Partagées %d  ·  Non vérifiées %d", "イメージ  削除 %d  ·  共有 %d  ·  未確認 %d"},
	"hostOK":                {"Docker 和 Compose 可用，选择版本后进行预检。", "Docker and Compose available. Choose an edition for preflight.", "Docker y Compose disponibles. Elige una edición para comprobarla.", "Docker e Compose disponíveis. Escolha a edição para verificar.", "Docker et Compose disponibles. Choisissez une édition à vérifier.", "Docker と Compose が使えます。エディションを選ぶと事前確認します。"},
	"installedOK":           {"已检测到现有安装，服务已就绪。", "Existing installation found. Services are ready.", "Instalación detectada. Los servicios están listos.", "Instalação encontrada. Os serviços estão prontos.", "Installation détectée. Les services sont prêts.", "既存のインストールを検出しました。サービスは稼働中です。"},
	"host":                  {"检查主机环境", "Check host", "Comprobar equipo", "Verificar máquina", "Vérifier l’hôte", "ホストを確認"},
	"release":               {"目标版本", "Target version", "Versión de destino", "Versão de destino", "Version cible", "対象バージョン"},
	"identity":              {"核对安装信息", "Check installation identity", "Verificar instalación", "Conferir instalação", "Vérifier l’installation", "インストール情報を確認"},
	"inputs":                {"验证发布清单", "Verify release manifest", "Verificar manifiesto", "Verificar manifesto", "Vérifier le manifeste", "マニフェストを検証"},
	"state":                 {"检查配置与数据", "Check configuration and data", "Comprobar configuración y datos", "Verificar configuração e dados", "Vérifier la configuration et les données", "設定とデータを確認"},
	"images":                {"下载并验证镜像", "Fetch and verify images", "Descargar y verificar imágenes", "Baixar e verificar imagens", "Télécharger et vérifier les images", "イメージを取得して検証"},
	"volumes":               {"准备持久化存储", "Prepare persistent storage", "Preparar almacenamiento persistente", "Preparar armazenamento persistente", "Préparer le stockage persistant", "永続ストレージを準備"},
	"readyCheck":            {"启动并检查服务", "Start and verify services", "Iniciar y verificar servicios", "Iniciar e verificar serviços", "Démarrer et vérifier les services", "サービスを起動して確認"},
	"commit":                {"保存已验证的状态", "Save verified state", "Guardar estado verificado", "Salvar estado verificado", "Enregistrer l’état vérifié", "検証済みの状態を保存"},
	"stop":                  {"等待任务结束并停止写入", "Drain tasks and pause writes", "Finalizar tareas y pausar escrituras", "Finalizar tarefas e pausar gravações", "Terminer les tâches et suspendre les écritures", "タスク終了を待ち書き込みを停止"},
	"backup":                {"创建并验证数据库备份", "Create and verify database backup", "Crear y verificar copia de seguridad", "Criar e verificar backup", "Créer et vérifier la sauvegarde", "バックアップを作成して検証"},
	"migrate":               {"应用配置并执行迁移", "Apply configuration and migrate", "Aplicar configuración y migrar", "Aplicar configuração e migrar", "Appliquer la configuration et migrer", "設定を適用して移行"},
	"port":                  {"访问端口", "HTTP port", "Puerto HTTP", "Porta HTTP", "Port HTTP", "HTTP ポート"},
	"memory":                {"Docker 内存", "Docker memory", "Memoria de Docker", "Memória do Docker", "Mémoire Docker", "Docker メモリ"},
	"startup":               {"当前可用内存", "Available memory", "Memoria disponible", "Memória disponível", "Mémoire disponible", "空きメモリ"},
	"shortfall":             {"还差", "Short by", "Faltan", "Faltam", "Il manque", "不足"},
	"storage":               {"可用磁盘", "Free disk", "Disco libre", "Disco livre", "Disque libre", "ディスク空き容量"},
	"required":              {"需要", "required", "necesarios", "necessários", "requis", "必要"},
	"deferred":              {"安装时检查虚拟机可用内存和磁盘", "VM free memory and disk checked during installation", "La memoria y el disco libres de la VM se comprobarán al instalar", "A memória e o disco livres da VM serão verificados na instalação", "La mémoire et le disque disponibles dans la VM seront vérifiés à l’installation", "仮想マシンの空きメモリとディスクはインストール時に確認"},
	"missing":               {"需要下载的镜像", "Images to fetch", "Imágenes por descargar", "Imagens para baixar", "Images à télécharger", "取得するイメージ"},
	"mirror":                {"镜像源", "Mirror", "Réplica", "Espelho", "Miroir", "ミラー"},
	"origin":                {"原仓库", "Origin", "Origen", "Origem", "Origine", "配布元"},
	"cache":                 {"复用缓存", "Cached", "En caché", "Em cache", "En cache", "キャッシュ"},
	"ready":                 {"服务已就绪", "Ready", "Disponible", "Disponível", "Prêt", "準備完了"},
	"pending":               {"上次操作未完成", "Operation pending", "Operación pendiente", "Operação pendente", "Opération en attente", "処理が未完了です"},
	"unavailable":           {"服务未就绪", "Not ready", "No disponible", "Indisponível", "Indisponible", "準備未完了"},
	"cancelled":             {"已中断，请检查状态后重试", "Interrupted. Check status before retrying.", "Interrumpido. Compruebe el estado antes de reintentar.", "Interrompido. Verifique o estado antes de tentar novamente.", "Interrompu. Vérifiez l’état avant de réessayer.", "中断しました。状態を確認してから再試行してください"},
	"done":                  {"操作已完成", "Completed", "Completado", "Concluído", "Terminé", "完了"},
	"failed":                {"操作失败", "Failed", "Error", "Falha", "Échec", "失敗"},
	"pass":                  {"通过", "Passed", "Correcto", "Aprovado", "Réussi", "成功"},
	"terminal":              {"终端 HTTPS", "Terminal HTTPS", "HTTPS del terminal", "HTTPS do terminal", "HTTPS du terminal", "端末の HTTPS"},
	"credentials":           {"Docker 凭据", "Docker credentials", "Credenciales de Docker", "Credenciais do Docker", "Identifiants Docker", "Docker 認証情報"},
	"pull":                  {"拉取镜像", "Image pull", "Descarga de imágenes", "Download de imagens", "Téléchargement d’images", "イメージ取得"},
	"tokenizer":             {"分词器", "Tokenizer", "Tokenizador", "Tokenizador", "Segmenteur", "トークナイザー"},
	"docker":                {"Docker Engine", "Docker Engine", "Docker Engine", "Docker Engine", "Docker Engine", "Docker Engine"},
	"credential":            {"请在私密终端运行 linksense credential 获取初始化凭据。", "Run linksense credential in a private terminal for the initialization credential.", "Ejecute linksense credential en una terminal privada para obtener la credencial inicial.", "Execute linksense credential em um terminal privado para obter a credencial inicial.", "Lancez linksense credential dans un terminal privé pour obtenir le code initial.", "初期認証情報は非公開の端末で linksense credential を実行して取得してください。"},
	"credentialTitle":       {"一次性初始化凭据", "One-time initialization credential", "Credencial de inicialización de un solo uso", "Credencial de inicialização de uso único", "Identifiant d’initialisation à usage unique", "初回初期化用の一度限りの認証情報"},
	"credentialRetrieve":    {"在私密终端查看初始化凭据", "View the initialization credential in a private terminal", "Consultar la credencial de inicialización en una terminal privada", "Consultar a credencial de inicialização em um terminal privado", "Afficher le code d’initialisation dans un terminal privé", "非公開の端末で初期認証情報を確認する"},
	"credentialExpires":     {"创建首个管理员后立即失效。请立即保存，不要分享。", "Create the first administrator with it. It expires immediately afterward. Save it now and do not share it.", "Cree el primer administrador con esta credencial. Caduca inmediatamente después. Guárdela ahora y no la comparta.", "Crie o primeiro administrador com esta credencial. Ela expira imediatamente depois. Salve-a agora e não a compartilhe.", "Créez le premier administrateur avec cet identifiant. Il expire immédiatement après. Enregistrez-le maintenant et ne le partagez pas.", "最初の管理者を作成すると直ちに無効になります。今すぐ保存し、共有しないでください。"},
	"credentialExpired":     {"系统已完成初始化，该一次性凭据已失效。", "This system is already initialized. The one-time credential has expired.", "El sistema ya está inicializado. La credencial de un solo uso ha caducado.", "O sistema já foi inicializado. A credencial de uso único expirou.", "Le système est déjà initialisé. L’identifiant à usage unique a expiré.", "システムは初期化済みです。一度限りの認証情報は無効になりました。"},
	"credentialNotRequired": {"当前部署不需要一次性初始化凭据。", "This deployment does not require a one-time initialization credential.", "Esta implementación no requiere una credencial de inicialización de un solo uso.", "Esta implantação não exige uma credencial de inicialização de uso único.", "Ce déploiement ne nécessite pas d’identifiant d’initialisation à usage unique.", "このデプロイでは一度限りの初期化認証情報は不要です。"},
}

func stageKey(e event) string {
	if e.Total == 9 {
		return [...]string{"", "host", "identity", "state", "images", "stop", "backup", "migrate", "readyCheck", "commit"}[e.Step]
	}
	if e.Step == 2 && e.Action == "repair" {
		return "identity"
	}
	return [...]string{"", "host", "inputs", "state", "images", "volumes", "readyCheck", "commit"}[e.Step]
}

func formatEvent(lang string, e event) string {
	t := func(key string) string { return labels[key].get(lang) }
	switch e.Type {
	case "doctor":
		if e.Code == "installed" {
			return t("installedOK")
		}
		return t("hostOK")
	case "start":
		return strings.TrimSpace(actionLabel(lang, e.Action) + " " + e.Edition)
	case "stage":
		return fmt.Sprintf("%d/%d  %s", e.Step, e.Total, t(stageKey(e)))
	case "memory", "startup", "storage":
		if e.Required > e.Available {
			return fmt.Sprintf("%s  %s %d MiB  ·  %d/%d MiB", t(e.Type), t("shortfall"), e.Required-e.Available, e.Available, e.Required)
		}
		return fmt.Sprintf("%s  %d MiB  ·  %s %d MiB", t(e.Type), e.Available, t("required"), e.Required)
	case "release":
		return t("release") + "  " + e.Version
	case "port":
		return fmt.Sprintf("%s  %d", t("port"), e.Port)
	case "deferred":
		return t("deferred")
	case "images":
		return fmt.Sprintf("%s  %d/%d", t("missing"), e.Missing, e.Total)
	case "cleanup":
		return fmt.Sprintf(t("cleanup"), e.Removed, e.Shared, e.Unverified)
	case "pull", "image":
		mark := "↓"
		if e.Type == "image" {
			mark = "✓"
		}
		return mark + " " + e.Image + "  ·  " + t(e.Source)
	case "layer":
		s := fmt.Sprintf("%s  %s  %.1f/%.1f MiB", e.Image, e.Layer, float64(e.Bytes)/(1<<20), float64(e.Size)/(1<<20))
		if e.Rate > 0 {
			s += fmt.Sprintf("  %.2f MiB/s", float64(e.Rate)/(1<<20))
			if remaining := (e.Size - e.Bytes) / e.Rate; remaining > 0 {
				s += fmt.Sprintf("  ~%ds", remaining)
			}
		}
		return s
	case "network":
		key := e.Source
		if key == "fail" {
			key = "failed"
		}
		return t(e.Code) + "  ·  " + t(key)
	case "probe":
		return "Full · OCR · Docling  ✓"
	case "installed":
		return t("credential")
	case "credential":
		switch e.Code {
		case "expired":
			return t("credentialExpired")
		case "not_required":
			return t("credentialNotRequired")
		default:
			return t("credential")
		}
	case "archive":
		return e.Archive
	case "status":
		return fmt.Sprintf("%s %s  ·  %s  ·  %s %d", e.Edition, e.Version, t(e.Code), t("port"), e.Port)
	case "failure":
		return fmt.Sprintf("[%s] %s", e.Code, advice(e.Code).get(lang))
	case "finish":
		switch e.Exit {
		case 0:
			return t("done")
		case 130:
			return t("cancelled")
		default:
			return fmt.Sprintf("%s (%d)", t("failed"), e.Exit)
		}
	}
	return ""
}
