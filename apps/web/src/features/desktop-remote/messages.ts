import type { Locale } from "@linksense/shared"

const en = {
  title: "Desktop control",
  webDescription: "Start and manage tasks on a connected computer.",
  disconnected: "No computer connected",
  webSetup:
    "Open Desktop control in the LinkSense desktop app. Choose a folder and sign in here with the same account on the same server.",
  desktopSetup:
    "Choose one folder to let this account send tasks to this computer from LinkSense in a browser. Tasks can change files in that folder.",
  enable: "Choose folder and connect",
  disconnect: "Disconnect",
  openWeb: "Open in browser",
  phoneQr: "QR code for the Desktop control page",
  phoneInstructions: "Scan with your phone and sign in with the same account.",
  connected: "Connected",
  connecting: "Connecting…",
  folder: "Folder",
  noTask: "Ready for a task",
  localApproval: "Review the approval or question on the connected computer.",
  task: {
    running: "Running on the computer",
    waiting: "Waiting for you",
    completed: "Completed",
    failed: "Task failed",
    interrupted: "Stopped",
  },
  start: "Start task",
  continue: "Continue task",
  stop: "Stop task",
  prompt: "Task instructions",
  promptPlaceholder: "What should this computer do?",
  tooLong: "Shorten your instructions to send this task.",
  modelUnavailable: "Configure a model in LinkSense before starting a task.",
  modelsFailed: "Couldn’t load models.",
  unavailable:
    "Desktop control is unavailable. Check the connection and app version.",
  httpsRequired: "Desktop control requires an HTTPS server.",
  refused:
    "The request could not run. Check the connection and current task, then try again.",
  pending: "Sending to the computer…",
  uncertain:
    "Couldn’t confirm the request. Check the task on the computer before sending it again.",
  unlock: "I’ve checked the computer",
}

export const desktopRemoteMessages = {
  "en-US": en,
  "zh-CN": {
    title: "远程控制",
    webDescription: "在已连接的电脑上启动和管理任务。",
    disconnected: "尚未连接电脑",
    webSetup:
      "在 LinkSense 桌面端打开「远程控制」并选择文件夹，再在这里登录同一服务器上的同一账号。",
    desktopSetup:
      "选择一个文件夹后，可用此账号从 LinkSense 网页端向这台电脑派发任务。任务可修改所选文件夹内的文件。",
    enable: "选择文件夹并连接",
    disconnect: "断开连接",
    openWeb: "在浏览器中打开",
    phoneQr: "远程控制页面二维码",
    phoneInstructions: "用手机扫码打开网页，并登录同一账号。",
    connected: "已连接",
    connecting: "正在连接…",
    folder: "文件夹",
    noTask: "可以开始任务",
    localApproval: "请到已连接的电脑上处理审批或回答问题。",
    task: {
      running: "正在电脑上运行",
      waiting: "等待你处理",
      completed: "已完成",
      failed: "任务失败",
      interrupted: "已停止",
    },
    start: "开始任务",
    continue: "继续任务",
    stop: "停止任务",
    prompt: "任务要求",
    promptPlaceholder: "希望这台电脑做什么？",
    tooLong: "请缩短任务要求后再发送。",
    modelUnavailable: "开始任务前，请在 LinkSense 中配置模型。",
    modelsFailed: "无法加载模型。",
    unavailable: "远程控制暂不可用，请检查网络连接和客户端版本。",
    httpsRequired: "远程控制需要通过 HTTPS 连接服务器。",
    refused: "任务请求未执行。请检查连接和任务状态，再重试。",
    pending: "正在发送到电脑…",
    uncertain:
      "暂时无法确认请求结果。请先在电脑上检查任务，再决定是否重新发送。",
    unlock: "我已在电脑上确认",
  },
  "es-ES": {
    title: "Control remoto",
    webDescription: "Inicia y gestiona tareas en un ordenador conectado.",
    disconnected: "No hay ningún ordenador conectado",
    webSetup:
      "Abre Control remoto en la aplicación de escritorio de LinkSense y elige una carpeta. Inicia sesión aquí con la misma cuenta del mismo servidor.",
    desktopSetup:
      "Elige una carpeta para que esta cuenta pueda enviar tareas a este ordenador desde LinkSense en el navegador. Las tareas pueden modificar archivos en esa carpeta.",
    enable: "Elegir carpeta y conectar",
    disconnect: "Desconectar",
    openWeb: "Abrir en el navegador",
    phoneQr: "Código QR de la página de control remoto",
    phoneInstructions:
      "Escanea el código con el móvil e inicia sesión con la misma cuenta.",
    connected: "Conectado",
    connecting: "Conectando…",
    folder: "Carpeta",
    noTask: "Todo listo para empezar",
    localApproval:
      "Responde a la solicitud de permiso o a la pregunta en el ordenador conectado.",
    task: {
      running: "En ejecución en el ordenador",
      waiting: "Esperando tu respuesta",
      completed: "Completada",
      failed: "La tarea ha fallado",
      interrupted: "Detenida",
    },
    start: "Iniciar tarea",
    continue: "Continuar tarea",
    stop: "Detener tarea",
    prompt: "Instrucciones de la tarea",
    promptPlaceholder: "¿Qué debe hacer este ordenador?",
    tooLong: "Acorta las instrucciones para enviar la tarea.",
    modelUnavailable: "Configura un modelo en LinkSense para empezar.",
    modelsFailed: "No se pudieron cargar los modelos.",
    unavailable:
      "El control remoto no está disponible. Comprueba la conexión y la versión de la aplicación.",
    httpsRequired: "El control remoto requiere un servidor HTTPS.",
    refused:
      "No se pudo ejecutar la solicitud. Comprueba la conexión y el estado de la tarea antes de volver a intentarlo.",
    pending: "Enviando al ordenador…",
    uncertain:
      "No se pudo confirmar la solicitud. Comprueba la tarea en el ordenador antes de volver a enviarla.",
    unlock: "Ya lo he comprobado",
  },
  "pt-BR": {
    title: "Controle remoto",
    webDescription: "Inicie e gerencie tarefas em um computador conectado.",
    disconnected: "Nenhum computador conectado",
    webSetup:
      "Abra Controle remoto no aplicativo LinkSense para computador e escolha uma pasta. Entre aqui com a mesma conta no mesmo servidor.",
    desktopSetup:
      "Escolha uma pasta para permitir que esta conta envie tarefas para este computador pelo LinkSense no navegador. As tarefas podem alterar arquivos nessa pasta.",
    enable: "Escolher pasta e conectar",
    disconnect: "Desconectar",
    openWeb: "Abrir no navegador",
    phoneQr: "Código QR da página de controle remoto",
    phoneInstructions:
      "Escaneie o código com o celular e entre com a mesma conta.",
    connected: "Conectado",
    connecting: "Conectando…",
    folder: "Pasta",
    noTask: "Tudo pronto para começar",
    localApproval:
      "Responda à solicitação de aprovação ou à pergunta no computador conectado.",
    task: {
      running: "Em execução no computador",
      waiting: "Aguardando sua resposta",
      completed: "Concluída",
      failed: "A tarefa falhou",
      interrupted: "Interrompida",
    },
    start: "Iniciar tarefa",
    continue: "Continuar tarefa",
    stop: "Parar tarefa",
    prompt: "Instruções da tarefa",
    promptPlaceholder: "O que este computador deve fazer?",
    tooLong: "Encurte as instruções para enviar a tarefa.",
    modelUnavailable: "Configure um modelo no LinkSense para começar.",
    modelsFailed: "Não foi possível carregar os modelos.",
    unavailable:
      "O controle remoto está indisponível. Verifique a conexão e a versão do aplicativo.",
    httpsRequired: "O controle remoto requer um servidor HTTPS.",
    refused:
      "Não foi possível executar a solicitação. Verifique a conexão e o estado da tarefa antes de tentar novamente.",
    pending: "Enviando ao computador…",
    uncertain:
      "Não foi possível confirmar a solicitação. Verifique a tarefa no computador antes de enviá-la novamente.",
    unlock: "Já verifiquei no computador",
  },
  "fr-FR": {
    title: "Contrôle à distance",
    webDescription: "Lancez et gérez des tâches sur un ordinateur connecté.",
    disconnected: "Aucun ordinateur connecté",
    webSetup:
      "Ouvrez Contrôle à distance dans l’application LinkSense et choisissez un dossier. Connectez-vous ici avec le même compte sur le même serveur.",
    desktopSetup:
      "Choisissez un dossier pour autoriser ce compte à envoyer des tâches à cet ordinateur depuis LinkSense dans le navigateur. Les tâches peuvent modifier les fichiers de ce dossier.",
    enable: "Choisir un dossier et se connecter",
    disconnect: "Déconnecter",
    openWeb: "Ouvrir dans le navigateur",
    phoneQr: "Code QR de la page de contrôle à distance",
    phoneInstructions:
      "Scannez le code avec votre téléphone et connectez-vous avec le même compte.",
    connected: "Connecté",
    connecting: "Connexion en cours…",
    folder: "Dossier",
    noTask: "Prêt pour une tâche",
    localApproval:
      "Répondez à la demande d’autorisation ou à la question sur l’ordinateur connecté.",
    task: {
      running: "En cours sur l’ordinateur",
      waiting: "En attente de votre réponse",
      completed: "Terminée",
      failed: "La tâche a échoué",
      interrupted: "Arrêtée",
    },
    start: "Lancer une tâche",
    continue: "Poursuivre la tâche",
    stop: "Arrêter la tâche",
    prompt: "Consignes de la tâche",
    promptPlaceholder: "Que doit faire cet ordinateur ?",
    tooLong: "Raccourcissez les consignes pour envoyer la tâche.",
    modelUnavailable: "Configurez un modèle dans LinkSense pour commencer.",
    modelsFailed: "Impossible de charger les modèles.",
    unavailable:
      "Le contrôle à distance est indisponible. Vérifiez la connexion et la version de l’application.",
    httpsRequired: "Le contrôle à distance nécessite un serveur HTTPS.",
    refused:
      "La demande n’a pas pu être exécutée. Vérifiez la connexion et l’état de la tâche, puis réessayez.",
    pending: "Envoi vers l’ordinateur…",
    uncertain:
      "Impossible de confirmer la demande. Vérifiez la tâche sur l’ordinateur avant de la renvoyer.",
    unlock: "J’ai vérifié sur l’ordinateur",
  },
  "ja-JP": {
    title: "リモート操作",
    webDescription: "接続したコンピューターでタスクを開始、管理できます。",
    disconnected: "コンピューターが接続されていません",
    webSetup:
      "LinkSense のデスクトップアプリで「リモート操作」を開き、フォルダーを選択してください。ここでは同じサーバーに同じアカウントでログインします。",
    desktopSetup:
      "フォルダーを選ぶと、このアカウントからブラウザー版 LinkSense を使ってタスクを送信できます。タスクは選択したフォルダー内のファイルを変更できます。",
    enable: "フォルダーを選択して接続",
    disconnect: "接続を解除",
    openWeb: "ブラウザーで開く",
    phoneQr: "リモート操作ページの QR コード",
    phoneInstructions:
      "スマートフォンで読み取り、同じアカウントでログインしてください。",
    connected: "接続済み",
    connecting: "接続中…",
    folder: "フォルダー",
    noTask: "タスクを開始できます",
    localApproval:
      "接続したコンピューターで承認するか、質問に回答してください。",
    task: {
      running: "コンピューターで実行中",
      waiting: "応答待ち",
      completed: "完了",
      failed: "タスクに失敗しました",
      interrupted: "停止済み",
    },
    start: "タスクを開始",
    continue: "タスクを続ける",
    stop: "タスクを停止",
    prompt: "タスクの指示",
    promptPlaceholder: "このコンピューターに何をさせますか？",
    tooLong: "指示を短くしてから送信してください。",
    modelUnavailable:
      "タスクを開始するには LinkSense でモデルを設定してください。",
    modelsFailed: "モデルを読み込めませんでした。",
    unavailable:
      "リモート操作を利用できません。接続とアプリのバージョンを確認してください。",
    httpsRequired: "リモート操作には HTTPS サーバーが必要です。",
    refused:
      "リクエストを実行できませんでした。接続とタスクの状態を確認して、再試行してください。",
    pending: "コンピューターに送信中…",
    uncertain:
      "リクエストの結果を確認できませんでした。再送信する前に、コンピューターでタスクを確認してください。",
    unlock: "コンピューターで確認しました",
  },
} satisfies Record<Locale, typeof en>
