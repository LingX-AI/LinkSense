package main

var uiLabels = map[string]translations{
	"address":       {"查看访问地址", "Show address", "Ver dirección", "Ver endereço", "Afficher l’adresse", "アクセス先を確認"},
	"title":         {"安装与维护", "Setup & maintenance", "Instalación y mantenimiento", "Instalação e manutenção", "Installation et maintenance", "インストールと管理"},
	"core":          {"先预检 · 智能体工作区、任务和应用", "Preview first · Agent workspace, tasks and apps", "Revisión previa · Espacio de agentes, tareas y aplicaciones", "Verificação prévia · Espaço de agentes, tarefas e apps", "Vérification préalable · Agents, tâches et applications", "事前確認 · エージェントのワークスペース、タスク、アプリ"},
	"full":          {"先预检 · 包含 Core 和内置知识库", "Preview first · Core plus the built-in knowledge base", "Revisión previa · Core y base de conocimiento integrada", "Verificação prévia · Core e base de conhecimento integrada", "Vérification préalable · Core et base de connaissances intégrée", "事前確認 · Core の全機能と組み込みナレッジベース"},
	"menu":          {"↑↓ 选择  Enter 继续  q 退出", "↑↓ Move  Enter Select  q Exit", "↑↓ Mover  Enter Elegir  q Salir", "↑↓ Mover  Enter Abrir  q Sair", "↑↓ Choix  Entrée OK  q Quitter", "↑↓ 選択  Enter 決定  q 終了"},
	"review":        {"←→ 选择  Enter 确认  Esc 返回", "←→ Select  Enter OK  Esc Back", "←→ Elegir  Enter OK  Esc Volver", "←→ Escolher  Enter OK  Esc Voltar", "←→ Choix  Entrée OK  Esc Retour", "←→ 選択  Enter 確定  Esc 戻る"},
	"back":          {"返回", "Back", "Volver", "Voltar", "Retour", "戻る"},
	"apply":         {"执行", "Proceed", "Continuar", "Continuar", "Continuer", "実行"},
	"network":       {"会检查 HTTPS 并通过 Docker 拉取测试镜像。", "Tests HTTPS and pulls images with Docker.", "Verifica HTTPS y descarga imágenes con Docker.", "Verifica HTTPS e baixa imagens pelo Docker.", "Vérifie HTTPS et télécharge des images avec Docker.", "HTTPS を確認し、Docker でイメージを取得します。"},
	"check-convert": {"预检可能下载资源。转换前会再次确认。", "The check may download files. Conversion needs separate approval.", "La comprobación puede descargar archivos. La conversión requiere otra confirmación.", "A verificação pode baixar arquivos. Confirme a conversão separadamente.", "Des fichiers peuvent être téléchargés. La conversion exige une autre confirmation.", "確認のためにファイルを取得する場合があります。切り替え前に再度確認します。"},
	"diagnose":      {"生成脱敏的诊断包。", "Create a redacted diagnostics archive.", "Crea un archivo de diagnóstico sin datos sensibles.", "Gera um arquivo de diagnóstico com dados sensíveis ocultos.", "Crée une archive de diagnostic expurgée des données sensibles.", "機密情報をマスクした診断ファイルを作成します。"},
	"downtime":      {"服务可能暂时中断。", "Service may be interrupted.", "El servicio podría interrumpirse.", "O serviço pode ser interrompido.", "Le service peut être interrompu.", "サービスが一時停止する場合があります。"},
	"resume":        {"从已验证的检查点继续。服务可能暂时中断。", "Resume from a verified checkpoint. Service may be interrupted.", "Se reanuda desde un punto verificado. El servicio podría interrumpirse.", "Retoma de um ponto verificado. O serviço pode ser interrompido.", "Reprise depuis un point vérifié. Le service peut être interrompu.", "検証済みのチェックポイントから再開します。サービスが一時停止する場合があります。"},
	"uninstall":     {"将停止服务并移除容器。配置和数据卷会保留。", "Stops services and removes containers. Settings and data volumes are kept.", "Detiene los servicios y elimina los contenedores. Conserva los ajustes y los volúmenes de datos.", "Para os serviços e remove os contêineres. Mantém a configuração e os volumes de dados.", "Arrête les services et supprime les conteneurs. Les paramètres et les volumes de données sont conservés.", "サービスを停止してコンテナを削除します。設定とデータボリュームは残ります。"},
	"verified":      {"已验证镜像", "Verified images", "Imágenes verificadas", "Imagens verificadas", "Images vérifiées", "検証済みイメージ"},
	"stop":          {"Ctrl+C 取消", "Ctrl+C Cancel", "Ctrl+C Cancelar", "Ctrl+C Cancelar", "Ctrl+C Annuler", "Ctrl+C キャンセル"},
	"stopping":      {"正在停止，等待清理完成…", "Stopping and waiting for cleanup…", "Esperando a que finalice la limpieza…", "Aguardando a conclusão da limpeza…", "Arrêt et nettoyage en cours…", "停止と後処理の完了を待っています…"},
	"critical":      {"正在应用变更，请勿中断。", "Applying changes. Please wait.", "Aplicando cambios. Espera.", "Aplicando alterações. Aguarde.", "Modifications en cours. Veuillez patienter.", "変更を適用中です。お待ちください。"},
	"done":          {"Enter 菜单  q 退出", "Enter Menu  q Exit", "Enter Menú  q Salir", "Enter Menu  q Sair", "Entrée Menu  q Quitter", "Enter メニュー  q 終了"},
	"retry":         {"r 重试  Esc 菜单  q 退出", "r Retry  Esc Menu  q Exit", "r Reintentar  Esc Menú  q Salir", "r Repetir  Esc Menu  q Sair", "r Réessayer  Esc Menu  q Quitter", "r 再試行  Esc メニュー  q 終了"},
	"incomplete":    {"结果不完整，请检查诊断信息。", "Incomplete result. Review diagnostics.", "Resultado incompleto. Revisa el diagnóstico.", "Resultado incompleto. Verifique o diagnóstico.", "Résultat incomplet. Consultez le diagnostic.", "結果が不完全です。診断情報を確認してください。"},
	"terminal":      {"终端不可用，请使用纯文本模式。", "Terminal unavailable. Use text mode.", "Terminal no disponible. Usa el modo de texto.", "Terminal indisponível. Use o modo de texto.", "Terminal indisponible. Utilisez le mode texte.", "端末を使用できません。テキストモードを使用してください。"},
	"resize":        {"请放大终端", "Enlarge terminal", "Amplía la terminal", "Amplie o terminal", "Agrandir le terminal", "端末を広げてください"},
}

func (m *managerUI) text(key string) string { return uiLabels[key].get(m.lang) }
