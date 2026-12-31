import type { DesktopHandoffStatus, Locale } from "@linksense/shared"

const enUS = {
  title: "Local tasks",
  local: "Local",
  description:
    "Open a synced conversation and continue it on the computer where it started.",
  empty: "No synced local tasks",
  emptyDescription:
    "Enable Web handoff in the desktop app, then start a local task on that computer.",
  unavailable: "This local task is unavailable.",
  newer: "Newer tasks",
  older: "Older tasks",
  listUnavailable: "Local tasks could not be loaded.",
  online: "Online",
  offline: "Offline",
  readOnly: "The computer is offline. You can read the last synced messages.",
  readUnavailable:
    "The connection could not be checked. You can read the last synced messages.",
  approvalOnDevice: "Waiting for approval on the original computer.",
  inProgress:
    "The original computer is working. You can draft a message while you wait.",
  history: "Synced messages",
  partialHistory: "Showing the most recent synced messages.",
  noMessages: "There are no synced messages yet.",
  you: "You",
  assistant: "Assistant",
  followup: "Follow-up message",
  placeholder: "Continue this task on the original computer",
  send: "Send",
  received: "Received by the original computer.",
  awaiting: "Waiting for the original computer to receive your message…",
  verify:
    "Delivery could not be checked. Check the original request before sending again.",
  retry:
    "The server did not record this message. You can send this request again.",
  rejected: "The message was not accepted. Your draft is still here.",
  unconfirmed:
    "Delivery was not confirmed. Check the conversation on the original computer before sending again.",
  checkDelivery: "Check delivery",
  clearAttempt: "Unlock draft",
  count: "{{count}} / {{limit}} characters",
  status: {
    idle: "Ready",
    running: "Running",
    waiting_for_approval: "Needs approval",
    completed: "Completed",
    interrupted: "Interrupted",
    failed: "Failed",
  } satisfies Record<DesktopHandoffStatus, string>,
}

export const desktopHandoffMessages = {
  "en-US": enUS,
  "zh-CN": {
    title: "本机任务",
    local: "本机",
    description: "打开已同步的会话，在创建任务的电脑上继续执行。",
    empty: "没有已同步的本机任务",
    emptyDescription:
      "在桌面应用中开启 Web 接力，然后在那台电脑上新建本机任务。",
    unavailable: "无法打开此本机任务。",
    newer: "较新的任务",
    older: "较早的任务",
    listUnavailable: "无法加载本机任务。",
    online: "在线",
    offline: "离线",
    readOnly: "电脑已离线，可以查看上次同步的消息。",
    readUnavailable: "暂时无法确认连接，可以查看上次同步的消息。",
    approvalOnDevice: "正在等待原电脑上的审批。",
    inProgress:
      "原电脑正在执行任务。等待期间可以先写好下一条消息。",
    history: "已同步的消息",
    partialHistory: "正在显示最近同步的消息。",
    noMessages: "暂时没有已同步的消息。",
    you: "你",
    assistant: "助手",
    followup: "续聊消息",
    placeholder: "让原电脑继续处理这个任务",
    send: "发送",
    received: "原电脑已接收消息。",
    awaiting: "正在等待原电脑接收消息…",
    verify: "暂时无法核实投递情况。请先检查原请求，再决定是否重发。",
    retry: "服务端没有记录此消息，可以再次发送同一请求。",
    rejected: "消息未被接收，草稿已保留。",
    unconfirmed: "投递结果未确认。重新发送前，请先在原电脑上查看会话。",
    checkDelivery: "检查投递",
    clearAttempt: "解锁草稿",
    count: "{{count}} / {{limit}} 字符",
    status: {
      idle: "就绪",
      running: "运行中",
      waiting_for_approval: "等待审批",
      completed: "已完成",
      interrupted: "已中断",
      failed: "失败",
    },
  },
  "es-ES": {
    title: "Tareas locales",
    local: "Local",
    description:
      "Abre una conversación sincronizada y retómala en el ordenador donde se inició.",
    empty: "No hay tareas locales sincronizadas",
    emptyDescription:
      "Activa la continuación desde la web en la aplicación de escritorio e inicia una tarea local en ese ordenador.",
    unavailable: "Esta tarea local no está disponible.",
    newer: "Tareas más recientes",
    older: "Tareas más antiguas",
    listUnavailable: "No se han podido cargar las tareas locales.",
    online: "En línea",
    offline: "Sin conexión",
    readOnly:
      "El ordenador está sin conexión. Puedes leer los últimos mensajes sincronizados.",
    readUnavailable:
      "No se ha podido verificar la conexión. Puedes leer los últimos mensajes sincronizados.",
    approvalOnDevice: "Pendiente de aprobación en el ordenador de origen.",
    inProgress:
      "El ordenador de origen está trabajando. Puedes preparar un mensaje mientras esperas.",
    history: "Mensajes sincronizados",
    partialHistory: "Se muestran los últimos mensajes sincronizados.",
    noMessages: "Aún no hay mensajes sincronizados.",
    you: "Tú",
    assistant: "Asistente",
    followup: "Mensaje de seguimiento",
    placeholder: "Continúa esta tarea en el ordenador de origen",
    send: "Enviar",
    received: "El ordenador de origen ha recibido el mensaje.",
    awaiting: "Esperando a que el ordenador de origen reciba el mensaje…",
    verify:
      "No se ha podido verificar la entrega. Comprueba la solicitud original antes de volver a enviarla.",
    retry:
      "El servidor no ha registrado este mensaje. Puedes volver a enviar la misma solicitud.",
    rejected: "No se ha aceptado el mensaje. Se conserva el borrador.",
    unconfirmed:
      "No se ha confirmado la entrega. Comprueba la conversación en el ordenador de origen antes de volver a enviar.",
    checkDelivery: "Comprobar entrega",
    clearAttempt: "Desbloquear borrador",
    count: "{{count}} / {{limit}} caracteres",
    status: {
      idle: "Lista",
      running: "En curso",
      waiting_for_approval: "Requiere aprobación",
      completed: "Completada",
      interrupted: "Interrumpida",
      failed: "Fallida",
    },
  },
  "pt-BR": {
    title: "Tarefas locais",
    local: "Local",
    description:
      "Abra uma conversa sincronizada e continue no computador em que ela começou.",
    empty: "Nenhuma tarefa local sincronizada",
    emptyDescription:
      "Ative a opção de continuar pela web no aplicativo para computador e inicie uma tarefa local naquele dispositivo.",
    unavailable: "Esta tarefa local não está disponível.",
    newer: "Tarefas mais recentes",
    older: "Tarefas mais antigas",
    listUnavailable: "Não foi possível carregar as tarefas locais.",
    online: "Online",
    offline: "Offline",
    readOnly:
      "O computador está offline. Você pode ler as últimas mensagens sincronizadas.",
    readUnavailable:
      "Não foi possível verificar a conexão. Você pode ler as últimas mensagens sincronizadas.",
    approvalOnDevice: "Aguardando aprovação no computador de origem.",
    inProgress:
      "O computador de origem está trabalhando. Enquanto espera, você pode preparar uma mensagem.",
    history: "Mensagens sincronizadas",
    partialHistory: "Exibindo as mensagens sincronizadas mais recentes.",
    noMessages: "Ainda não há mensagens sincronizadas.",
    you: "Você",
    assistant: "Assistente",
    followup: "Mensagem para continuar",
    placeholder: "Continue esta tarefa no computador de origem",
    send: "Enviar",
    received: "O computador de origem recebeu a mensagem.",
    awaiting: "Aguardando o computador de origem receber a mensagem…",
    verify:
      "Não foi possível verificar a entrega. Confira a solicitação original antes de reenviar.",
    retry:
      "O servidor não registrou esta mensagem. Você pode reenviar a mesma solicitação.",
    rejected: "A mensagem não foi aceita. Seu rascunho foi mantido.",
    unconfirmed:
      "A entrega não foi confirmada. Confira a conversa no computador de origem antes de reenviar.",
    checkDelivery: "Verificar entrega",
    clearAttempt: "Desbloquear rascunho",
    count: "{{count}} / {{limit}} caracteres",
    status: {
      idle: "Pronta",
      running: "Em andamento",
      waiting_for_approval: "Requer aprovação",
      completed: "Concluída",
      interrupted: "Interrompida",
      failed: "Falhou",
    },
  },
  "fr-FR": {
    title: "Tâches locales",
    local: "Locale",
    description:
      "Ouvrez une conversation synchronisée et poursuivez-la sur l’ordinateur où elle a démarré.",
    empty: "Aucune tâche locale synchronisée",
    emptyDescription:
      "Activez la reprise depuis le Web dans l’application de bureau, puis lancez une tâche locale sur cet ordinateur.",
    unavailable: "Cette tâche locale est indisponible.",
    newer: "Tâches plus récentes",
    older: "Tâches plus anciennes",
    listUnavailable: "Impossible de charger les tâches locales.",
    online: "En ligne",
    offline: "Hors ligne",
    readOnly:
      "L’ordinateur est hors ligne. Vous pouvez lire les derniers messages synchronisés.",
    readUnavailable:
      "Impossible de vérifier la connexion. Vous pouvez lire les derniers messages synchronisés.",
    approvalOnDevice: "En attente d’approbation sur l’ordinateur d’origine.",
    inProgress:
      "L’ordinateur d’origine travaille. Vous pouvez rédiger un message en attendant.",
    history: "Messages synchronisés",
    partialHistory: "Affichage des derniers messages synchronisés.",
    noMessages: "Aucun message n’a encore été synchronisé.",
    you: "Vous",
    assistant: "Assistant",
    followup: "Message de suivi",
    placeholder: "Poursuivez cette tâche sur l’ordinateur d’origine",
    send: "Envoyer",
    received: "L’ordinateur d’origine a reçu le message.",
    awaiting: "En attente de réception par l’ordinateur d’origine…",
    verify:
      "Impossible de vérifier la livraison. Vérifiez la demande initiale avant de renvoyer le message.",
    retry:
      "Le serveur n’a pas enregistré ce message. Vous pouvez renvoyer la même demande.",
    rejected: "Le message n’a pas été accepté. Votre brouillon a été conservé.",
    unconfirmed:
      "La livraison n’a pas été confirmée. Consultez la conversation sur l’ordinateur d’origine avant de renvoyer le message.",
    checkDelivery: "Vérifier la livraison",
    clearAttempt: "Déverrouiller le brouillon",
    count: "{{count}} / {{limit}} caractères",
    status: {
      idle: "Prête",
      running: "En cours",
      waiting_for_approval: "Approbation nécessaire",
      completed: "Terminée",
      interrupted: "Interrompue",
      failed: "En échec",
    },
  },
  "ja-JP": {
    title: "ローカルタスク",
    local: "ローカル",
    description:
      "同期された会話を開き、開始したコンピューターでタスクを続けます。",
    empty: "同期済みのローカルタスクはありません",
    emptyDescription:
      "デスクトップアプリで Web からの引き継ぎを有効にし、そのコンピューターでローカルタスクを開始してください。",
    unavailable: "このローカルタスクは利用できません。",
    newer: "新しいタスク",
    older: "古いタスク",
    listUnavailable: "ローカルタスクを読み込めませんでした。",
    online: "オンライン",
    offline: "オフライン",
    readOnly:
      "コンピューターはオフラインです。最後に同期されたメッセージを閲覧できます。",
    readUnavailable:
      "接続を確認できません。最後に同期されたメッセージを閲覧できます。",
    approvalOnDevice: "元のコンピューターでの承認を待っています。",
    inProgress:
      "元のコンピューターで実行中です。待っている間にメッセージの下書きができます。",
    history: "同期されたメッセージ",
    partialHistory: "直近に同期されたメッセージを表示しています。",
    noMessages: "同期されたメッセージはまだありません。",
    you: "あなた",
    assistant: "アシスタント",
    followup: "追加メッセージ",
    placeholder: "元のコンピューターでこのタスクを続ける",
    send: "送信",
    received: "元のコンピューターがメッセージを受信しました。",
    awaiting: "元のコンピューターによる受信を待っています…",
    verify:
      "配信を確認できませんでした。再送信する前に元のリクエストを確認してください。",
    retry:
      "サーバーにメッセージが記録されていません。同じリクエストを再送信できます。",
    rejected: "メッセージは受け付けられませんでした。下書きは残っています。",
    unconfirmed:
      "配信を確認できませんでした。再送信する前に元のコンピューターで会話を確認してください。",
    checkDelivery: "配信を確認",
    clearAttempt: "下書きのロックを解除",
    count: "{{count}} / {{limit}} 文字",
    status: {
      idle: "準備完了",
      running: "実行中",
      waiting_for_approval: "承認待ち",
      completed: "完了",
      interrupted: "中断",
      failed: "失敗",
    },
  },
} satisfies Record<Locale, typeof enUS>
