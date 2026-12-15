package main

import "runtime"

func advice(code string) translations {
	if _, ok := dockerIssues[code]; ok {
		return dockerNextStep(code, runtime.GOOS)
	}
	switch code {
	case "port":
		return translations{"端口已被占用，请选择其他端口。", "Port in use. Choose another port.", "Puerto ocupado. Elige otro.", "Porta em uso. Escolha outra.", "Port occupé. Choisissez un autre port.", "ポートは使用中です。別のポートを選択してください。"}
	case "permissions":
		return translations{"Linux 请用 sudo 运行，macOS 请使用当前账户。", "Use sudo on Linux and your own account on macOS.", "Use sudo en Linux y su cuenta en macOS.", "Use sudo no Linux e sua conta no macOS.", "Utilisez sudo sous Linux et votre compte sous macOS.", "Linux では sudo、macOS では通常のアカウントで実行してください。"}
	case "docker", "tools", "required_command":
		return translations{"确认 Docker 和 Compose 可用，检查 docker info。", "Check Docker and Compose. Run docker info.", "Compruebe Docker y Compose con docker info.", "Confira o Docker e o Compose. Execute docker info.", "Vérifiez Docker et Compose. Lancez docker info.", "Docker と Compose を確認し、docker info を実行してください。"}
	case "credential":
		return translations{"检查 Docker 凭据助手和当前登录账户。", "Check the Docker credential helper and login.", "Revise el asistente de credenciales y la sesión de Docker.", "Confira o assistente de credenciais e o login do Docker.", "Vérifiez l’assistant d’identification et la connexion Docker.", "Docker の認証ヘルパーとログインを確認してください。"}
	case "memory":
		return translations{"检查 Docker 内存上限和当前可用内存。", "Check Docker’s memory limit and free memory.", "Compruebe el límite y la memoria disponible de Docker.", "Verifique o limite e a memória livre do Docker.", "Vérifiez la limite et la mémoire disponible de Docker.", "Docker のメモリ上限と空きメモリを確認してください。"}
	case "storage", "postgres_backup_size":
		return translations{"检查磁盘剩余空间和 inode，保留数据卷。", "Check free space and inodes. Keep data volumes.", "Revise el espacio y los inodos. Conserve los volúmenes.", "Confira o espaço e os inodes. Preserve os volumes.", "Vérifiez l’espace et les inodes. Conservez les volumes.", "空き容量と inode を確認し、データボリュームは残してください。"}
	case "locked":
		return translations{"已有操作持锁，请等待完成。", "An operation holds the lock. Wait for it to finish.", "Otra operación mantiene el bloqueo. Espere.", "Aguarde o fim da operação em curso.", "Patientez jusqu’à la fin de l’opération en cours.", "他の処理の終了を待ってください。"}
	case "stability":
		return translations{"未能确认服务就绪。请先查看状态，再生成诊断包。", "Could not verify service health. Check Status and create a diagnostics archive.", "No se pudo verificar el estado de los servicios. Consulta Estado y genera un diagnóstico.", "Não foi possível verificar os serviços. Consulte Estado e gere um diagnóstico.", "État des services non confirmé. Consultez État et générez un diagnostic.", "サービスの稼働を確認できません。状態を確認して診断ファイルを作成してください。"}
	case "migration_pending", "operation_pending":
		return translations{"先检查诊断信息，再从原检查点继续。请勿删除备份。", "Check diagnostics before resuming. Keep backups.", "Revise el diagnóstico antes de reanudar. Conserve las copias.", "Verifique o diagnóstico antes de retomar. Preserve os backups.", "Consultez le diagnostic avant de reprendre. Conservez les sauvegardes.", "診断を確認してから再開し、バックアップを保持してください。"}
	case "missing", "no_checkpoint":
		return translations{"找不到对应状态，请检查 LINKSENSE_INSTALL_DIR。", "No matching state. Check LINKSENSE_INSTALL_DIR.", "No se encontró el estado. Revise LINKSENSE_INSTALL_DIR.", "Estado não encontrado. Confira LINKSENSE_INSTALL_DIR.", "État introuvable. Vérifiez LINKSENSE_INSTALL_DIR.", "対象の状態が見つかりません。LINKSENSE_INSTALL_DIR を確認してください。"}
	case "download", "pull", "network", "convert_check_image_missing":
		return translations{"请运行 network 检查 HTTPS 和镜像源后重试。", "Run network to check HTTPS and registries, then retry.", "Ejecute network para comprobar HTTPS y los registros antes de reintentar.", "Execute network para conferir HTTPS e registros antes de repetir.", "Exécutez network pour vérifier HTTPS et les registres avant de réessayer.", "network で HTTPS とレジストリを確認して再試行してください。"}
	case "capability", "cpu_required", "sysctl":
		return translations{"检查 Docker 的 CPU、资源限制和内核参数。", "Check Docker CPU, resource limits and kernel settings.", "Revise CPU, límites de recursos y parámetros del núcleo de Docker.", "Confira CPU, limites e parâmetros do kernel do Docker.", "Vérifiez le processeur, les limites et le noyau de Docker.", "Docker の CPU、リソース制限、カーネル設定を確認してください。"}
	case "postgres_backup", "postgres_runtime":
		return translations{"请检查 PostgreSQL 与备份完整性，保留现有数据。", "Check PostgreSQL and backup integrity. Keep existing data.", "Revise PostgreSQL y la copia de seguridad. Conserve los datos.", "Verifique o PostgreSQL e o backup. Preserve os dados.", "Vérifiez PostgreSQL et la sauvegarde. Conservez les données.", "PostgreSQL とバックアップの整合性を確認し、データを保持してください。"}
	case "invalid_config":
		return translations{"检查安装目录、端口和发布版本，重新预检。", "Check the directory, port and release. Run the preview again.", "Revise directorio, puerto y versión. Repita la comprobación.", "Confira pasta, porta e versão. Repita a verificação.", "Vérifiez le dossier, le port et la version. Relancez la vérification.", "ディレクトリ、ポート、バージョンを確認して再チェックしてください。"}
	default:
		return translations{"请检查 status 并用 diagnose 生成诊断包。", "Check status and run diagnose.", "Revise status y ejecute diagnose.", "Confira status e execute diagnose.", "Consultez status puis lancez diagnose.", "status で状態を確認し、diagnose を実行してください。"}
	}
}
