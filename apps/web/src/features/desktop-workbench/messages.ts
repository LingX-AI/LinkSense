import type { Locale } from "@linksense/shared"

const zhCN = {
  skipToMain: "跳到主要内容",
  workspaces: "工作区",
  local: "本机",
  cloud: "云端",
  localHistory: "本机会话",
  offlineHistory: "云端连接不可用。暂时只能查看此 Mac 上的会话。",
  offlineChooseChat: "从侧栏选择一条本机会话。",
  newLocalTask: "新建本机任务",
  noLocalTasks: "还没有本机任务。",
  homeTitle: "把工作交给 LinkSense",
  homeDescription:
    "选择一个本机文件夹，然后描述你要完成的结果。LinkSense 会拆解任务、执行并汇报进展。",
  starterTitle: "从这些任务开始",
  starterHint: "点击填入",
  starters: {
    organizeFiles: {
      title: "整理文件夹",
      description: "归纳资料、找出重点，并列出下一步。",
      prompt:
        "整理这个文件夹里的资料，提炼关键结论、风险和我接下来需要处理的事项。",
    },
    research: {
      title: "研究并成稿",
      description: "收集信息、核对要点，生成结构化结果。",
      prompt:
        "研究这个主题，整理关键来源和结论，并生成一份结构清晰、可直接使用的报告。",
    },
    build: {
      title: "开发与修复",
      description: "检查项目、完成改动并验证结果。",
      prompt:
        "检查这个项目，找出最重要的问题，完成必要的修改，并验证改动是否有效。",
    },
  },
  filterLoadedChats: "筛选已加载的会话标题",
  searchCloudChats: "搜索云端会话",
  noFilterMatches: "已加载的会话没有匹配项。",
  notificationsFailed: "无法读取自动化通知。",
  localLoadFailed: "无法读取本机会话。",
  cloudHistory: "云端会话",
  cloudActive: "未归档",
  cloudEmptyTitle: "选择一个云端会话",
  cloudReadOnly: "在桌面查看云端会话和产物。如需继续对话，请在 Web 打开。",
  cloudHomeTitle: "查看云端工作",
  cloudHomeDescription:
    "选择左侧的云端会话查看正文和任务产物。云端会话的后续操作在 Web 中完成。",
  cloudHomeReadTitle: "桌面只读查看",
  cloudHomeReadDescription: "在桌面集中查看云端会话中的沟通、状态和产物。",
  cloudHomeContinueTitle: "在 Web 继续",
  cloudHomeContinueDescription:
    "从当前云端会话直接打开浏览器，继续回复和调整任务。",
  cloudHomeIsolationTitle: "会话边界清楚",
  cloudHomeIsolationDescription: "云端 Web 不会显示这台 Mac 上的本机会话。",
  openWebApp: "打开 Web",
  cloudReadOnlyShort: "云端内容为只读",
  cloudLoadFailed: "无法读取云端会话列表。",
  cloudUnavailable: "无法打开这个云端会话。它可能已删除或你没有访问权限。",
  noCloudConversations: "这里还没有云端会话。",
  noMessages: "还没有消息。",
  openInWeb: "在 Web 打开",
  openFailed: "无法打开系统浏览器。",
  artifacts: "任务产物",
  backToArtifacts: "返回产物列表",
  closeArtifacts: "关闭任务产物",
  saveAs: "另存为",
  saveFailed: "无法保存文件，请重试。",
  previewFile: "预览 {{name}}",
  saveFile: "另存 {{name}}",
  codexTitle: {
    missing: "在本机安装 Codex",
    outdated: "需要升级本机 Codex",
    unavailable: "本机 Codex 无法启动",
  },
  codexMissingDescription:
    "按官方说明安装 Codex CLI，然后回来检测。你可以随时打开云端会话。",
  codexOutdatedDescription:
    "已检测到 {{current}}，需要 {{minimum}} 或更高版本。升级后重新检测。",
  codexUnavailableDescription:
    "请重新检测，或选择一个可用的 Codex CLI 可执行文件。",
  installCodex: "安装 Codex",
  updateCodex: "升级 Codex",
  chooseCodex: "选择 Codex 路径",
  recheckCodex: "重新检测",
  codexVersion: "Codex {{version}}",
  workspaceTitle: "选择任务目录",
  workspaceDescription: "选择 Codex 用于这个任务的本机文件夹。",
  chooseWorkspace: "选择文件夹",
  workspaceFailed: "无法选择目录，请重试。",
  modelsFailed: "无法读取 LinkSense 的模型配置。",
  localInferenceNotice:
    "会话历史保存在本机。推理所需的提示词和工具结果会经 LinkSense 发给所选模型。",
  approvalPolicyLabel: "按需确认",
  approvalPolicyDescription:
    "Codex 在所选文件夹中运行。需要额外权限时会请求确认。读取或操作应用窗口需单独批准。",
  computerUseUnavailable:
    "此构建中的 Computer Use 不可用。你仍可使用本机文件和终端工具。",
  running: "运行中",
  submitFailed: "无法开始这一轮，请检查会话状态后重试。",
  stopFailed: "无法停止当前回合，请重试。",
  promptTooLong: "输入过长，请缩短后再发送。",
  command: "终端命令",
  commandApproval: "Codex 请求运行命令",
  fileApproval: "Codex 请求修改文件",
  approvalsFailed: "无法读取待审批的操作。",
  approvalFailed: "无法提交决定，请重试。",
  allowOnce: "允许一次",
  deny: "拒绝",
  computer: {
    observeApproval: "允许读取窗口内容吗？",
    observeDisclosure:
      "LinkSense 会将所选窗口的辅助功能信息发送给当前模型进行推理。",
    active: "电脑操作 · {{window}}",
    window: "窗口：{{window}}",
    element: "界面元素：{{ref}}",
    inputText: "将输入的文字",
    stop: "停止电脑操作",
    stopFailed: "无法停止电脑操作。请重试。",
    pickerCanceled: "已取消选窗。未读取窗口内容。",
  },
  localFiles: "Codex 报告的文件变更",
  localPreviewFailed: "无法预览该文件。文件可能已被移动、删除，或格式不支持。",
  modelUnavailable: "此任务的模型已不可用，请选择其他模型后继续。",
  settings: {
    title: "桌面设置",
    connection: "LinkSense 连接",
    account: "账号",
    signedIn: "已登录",
    server: "服务器地址",
    models: "可用模型",
    modelsDescription: "本机任务使用当前 LinkSense 实例的模型配置进行推理。",
    refreshModels: "刷新模型列表",
    noModels: "此 LinkSense 实例暂无可用模型。",
    accountModel: "账号当前模型",
    defaultModel: "实例默认模型",
    codex: "本机 Codex",
    version: "版本",
    path: "可执行文件路径",
  },
  role: { user: "你", assistant: "助手", system: "系统" },
  turnStatus: { failed: "本轮运行失败。", interrupted: "本轮已停止。" },
}

export const desktopWorkbenchMessages = {
  "zh-CN": zhCN,
  "en-US": {
    skipToMain: "Skip to main content",
    workspaces: "Workspaces",
    local: "On this Mac",
    cloud: "Cloud",
    localHistory: "Local chats",
    offlineHistory:
      "Cloud connection unavailable. You can view chats saved on this Mac.",
    offlineChooseChat: "Select a local chat from the sidebar.",
    newLocalTask: "New local task",
    noLocalTasks: "No local tasks yet.",
    homeTitle: "Give LinkSense a task",
    homeDescription:
      "Choose a local folder, then describe the result you need. LinkSense breaks down the task, executes it, and reports progress.",
    starterTitle: "Start with a task",
    starterHint: "Click to fill in",
    starters: {
      organizeFiles: {
        title: "Organize a folder",
        description:
          "Summarize the material, surface priorities, and outline next steps.",
        prompt:
          "Organize the material in this folder. Extract the key conclusions and risks, then list what I need to handle next.",
      },
      research: {
        title: "Research and draft",
        description:
          "Collect information, verify the essentials, and produce a structured result.",
        prompt:
          "Research this topic, organize the key sources and conclusions, and produce a clear report I can use directly.",
      },
      build: {
        title: "Build or repair",
        description:
          "Inspect the project, make the needed changes, and verify the result.",
        prompt:
          "Inspect this project, identify the most important problem, make the necessary changes, and verify that the result works.",
      },
    },
    filterLoadedChats: "Filter loaded chats by title",
    searchCloudChats: "Search cloud chats",
    noFilterMatches: "No matching chats in the loaded list.",
    notificationsFailed: "Could not load automation notifications.",
    localLoadFailed: "Could not load local chats.",
    cloudHistory: "Cloud chats",
    cloudActive: "Active",
    cloudEmptyTitle: "Choose a cloud chat",
    cloudReadOnly:
      "View cloud chats and artifacts here. Open the chat in your browser to continue it.",
    cloudHomeTitle: "Review cloud work",
    cloudHomeDescription:
      "Choose a cloud chat on the left to review its conversation and artifacts. Continue cloud work in the Web app.",
    cloudHomeReadTitle: "Read-only on desktop",
    cloudHomeReadDescription:
      "Review cloud conversations, execution status, and artifacts in one place.",
    cloudHomeContinueTitle: "Continue on the Web",
    cloudHomeContinueDescription:
      "Open the current cloud conversation in your browser to reply and adjust the task.",
    cloudHomeIsolationTitle: "Clear conversation boundaries",
    cloudHomeIsolationDescription:
      "The cloud Web app never shows local conversations from this Mac.",
    openWebApp: "Open Web",
    cloudReadOnlyShort: "Cloud content is read-only",
    cloudLoadFailed: "Could not load the cloud chat list.",
    cloudUnavailable:
      "Could not open this cloud chat. It may have been deleted or you may not have access.",
    noCloudConversations: "No cloud chats here yet.",
    noMessages: "No messages yet.",
    openInWeb: "Open in browser",
    openFailed: "Could not open your browser.",
    artifacts: "Task artifacts",
    backToArtifacts: "Back to artifacts",
    closeArtifacts: "Close artifacts",
    saveAs: "Save as",
    saveFailed: "Could not save the file. Try again.",
    previewFile: "Preview {{name}}",
    saveFile: "Save {{name}} as",
    codexTitle: {
      missing: "Install Codex on this Mac",
      outdated: "Update Codex on this Mac",
      unavailable: "Could not start local Codex",
    },
    codexMissingDescription:
      "Follow the official instructions to install the Codex CLI, then check again. You can open cloud chats at any time.",
    codexOutdatedDescription:
      "Found {{current}}. Version {{minimum}} or later is required. Check again after updating.",
    codexUnavailableDescription:
      "Check again or choose a working Codex CLI executable.",
    installCodex: "Install Codex",
    updateCodex: "Update Codex",
    chooseCodex: "Choose Codex path",
    recheckCodex: "Check again",
    codexVersion: "Codex {{version}}",
    workspaceTitle: "Choose a task folder",
    workspaceDescription:
      "Select the local folder Codex should use for this task.",
    chooseWorkspace: "Choose folder",
    workspaceFailed: "Could not select a folder. Try again.",
    modelsFailed: "Could not load your LinkSense model settings.",
    localInferenceNotice:
      "Chat history stays on this Mac. LinkSense sends prompts and tool results needed for inference to the selected model.",
    approvalPolicyLabel: "Ask when needed",
    approvalPolicyDescription:
      "Codex runs in the selected folder and asks before using additional permissions. Reading or controlling an app window requires separate approval.",
    computerUseUnavailable:
      "Computer Use is unavailable in this build. Local file and terminal tools remain available.",
    running: "Running",
    submitFailed: "Could not start the turn. Check the chat and try again.",
    stopFailed: "Could not stop the current turn. Try again.",
    promptTooLong: "Your input is too long. Shorten it before sending.",
    command: "Terminal command",
    commandApproval: "Codex wants to run a command",
    fileApproval: "Codex wants to change files",
    approvalsFailed: "Could not load pending approvals.",
    approvalFailed: "Could not submit your decision. Try again.",
    allowOnce: "Allow once",
    deny: "Deny",
    computer: {
      observeApproval: "Allow reading the window?",
      observeDisclosure:
        "LinkSense sends accessibility information from the selected window to the current model for inference.",
      active: "Computer Use · {{window}}",
      window: "Window: {{window}}",
      element: "Interface element: {{ref}}",
      inputText: "Text to type",
      stop: "Stop Computer Use",
      stopFailed: "Could not stop Computer Use. Try again.",
      pickerCanceled: "Window selection canceled. No window content was read.",
    },
    localFiles: "File changes reported by Codex",
    localPreviewFailed:
      "This file may have been moved or deleted, or its format may not support previews.",
    modelUnavailable: "Choose another model to continue this task.",
    settings: {
      title: "Desktop settings",
      connection: "LinkSense connection",
      account: "Account",
      signedIn: "Signed in",
      server: "Server address",
      models: "Available models",
      modelsDescription:
        "Local tasks use your LinkSense instance’s model settings for inference.",
      refreshModels: "Refresh models",
      noModels: "No models are available on this LinkSense instance.",
      accountModel: "Current account model",
      defaultModel: "Instance default",
      codex: "Local Codex",
      version: "Version",
      path: "Executable path",
    },
    role: { user: "You", assistant: "Assistant", system: "System" },
    turnStatus: {
      failed: "This turn failed.",
      interrupted: "This turn was stopped.",
    },
  },
  "es-ES": {
    skipToMain: "Ir al contenido principal",
    workspaces: "Espacios",
    local: "En este Mac",
    cloud: "Nube",
    localHistory: "Conversaciones locales",
    offlineHistory:
      "No hay conexión con la nube. Puedes consultar las conversaciones guardadas en este Mac.",
    offlineChooseChat: "Selecciona una conversación local en la barra lateral.",
    newLocalTask: "Nueva tarea local",
    noLocalTasks: "Aún no hay tareas locales.",
    homeTitle: "Deja el trabajo en manos de LinkSense",
    homeDescription:
      "Elige una carpeta local y describe el resultado que necesitas. LinkSense divide la tarea, la ejecuta e informa del avance.",
    starterTitle: "Empieza con una tarea",
    starterHint: "Haz clic para completar",
    starters: {
      organizeFiles: {
        title: "Organizar una carpeta",
        description:
          "Resume el material, destaca lo importante y propone los siguientes pasos.",
        prompt:
          "Organiza el material de esta carpeta. Extrae las conclusiones y los riesgos principales y enumera lo que debo resolver después.",
      },
      research: {
        title: "Investigar y redactar",
        description:
          "Recopila información, verifica lo esencial y crea un resultado estructurado.",
        prompt:
          "Investiga este tema, organiza las fuentes y conclusiones clave y crea un informe claro que pueda usar directamente.",
      },
      build: {
        title: "Desarrollar o reparar",
        description:
          "Revisa el proyecto, aplica los cambios necesarios y verifica el resultado.",
        prompt:
          "Revisa este proyecto, identifica el problema más importante, aplica los cambios necesarios y verifica que el resultado funcione.",
      },
    },
    filterLoadedChats: "Filtrar por título las conversaciones cargadas",
    searchCloudChats: "Buscar conversaciones en la nube",
    noFilterMatches: "Ninguna conversación cargada coincide.",
    notificationsFailed:
      "No se pudieron cargar las notificaciones de automatización.",
    localLoadFailed: "No se pudieron cargar las conversaciones locales.",
    cloudHistory: "Conversaciones en la nube",
    cloudActive: "Activas",
    cloudEmptyTitle: "Elige una conversación en la nube",
    cloudReadOnly:
      "Consulta aquí las conversaciones y sus archivos. Abre la conversación en el navegador para continuarla.",
    cloudHomeTitle: "Revisa el trabajo en la nube",
    cloudHomeDescription:
      "Elige una conversación en la nube a la izquierda para revisar la conversación y sus archivos. Continúa el trabajo en la aplicación web.",
    cloudHomeReadTitle: "Solo lectura en el escritorio",
    cloudHomeReadDescription:
      "Consulta en un mismo lugar las conversaciones, el estado de ejecución y los archivos de la nube.",
    cloudHomeContinueTitle: "Continuar en la Web",
    cloudHomeContinueDescription:
      "Abre la conversación actual en el navegador para responder y ajustar la tarea.",
    cloudHomeIsolationTitle: "Límites claros entre conversaciones",
    cloudHomeIsolationDescription:
      "La aplicación web en la nube nunca muestra las conversaciones locales de este Mac.",
    openWebApp: "Abrir la Web",
    cloudReadOnlyShort: "El contenido de la nube es de solo lectura",
    cloudLoadFailed: "No se pudo cargar la lista de conversaciones en la nube.",
    cloudUnavailable:
      "No se pudo abrir esta conversación en la nube. Puede que se haya eliminado o que no tengas acceso.",
    noCloudConversations: "Aún no hay conversaciones en la nube aquí.",
    noMessages: "Aún no hay mensajes.",
    openInWeb: "Abrir en el navegador",
    openFailed: "No se pudo abrir el navegador.",
    artifacts: "Archivos de la tarea",
    backToArtifacts: "Volver a los archivos",
    closeArtifacts: "Cerrar los archivos de la tarea",
    saveAs: "Guardar como",
    saveFailed: "No se pudo guardar el archivo. Vuelve a intentarlo.",
    previewFile: "Vista previa de {{name}}",
    saveFile: "Guardar una copia de {{name}}",
    codexTitle: {
      missing: "Instala Codex en este Mac",
      outdated: "Actualiza Codex en este Mac",
      unavailable: "No se pudo iniciar Codex localmente",
    },
    codexMissingDescription:
      "Sigue las instrucciones oficiales para instalar la CLI de Codex y vuelve a comprobarlo. Puedes abrir las conversaciones en la nube en cualquier momento.",
    codexOutdatedDescription:
      "Se encontró la versión {{current}}. Se requiere la {{minimum}} o posterior. Vuelve a comprobarlo después de actualizar.",
    codexUnavailableDescription:
      "Vuelve a comprobarlo o elige un ejecutable válido de la CLI de Codex.",
    installCodex: "Instalar Codex",
    updateCodex: "Actualizar Codex",
    chooseCodex: "Elegir la ruta de Codex",
    recheckCodex: "Volver a comprobar",
    codexVersion: "Codex {{version}}",
    workspaceTitle: "Elige una carpeta para la tarea",
    workspaceDescription:
      "Selecciona la carpeta local que Codex debe usar para esta tarea.",
    chooseWorkspace: "Elegir carpeta",
    workspaceFailed: "No se pudo seleccionar la carpeta. Vuelve a intentarlo.",
    modelsFailed: "No se pudo cargar la configuración de modelos de LinkSense.",
    localInferenceNotice:
      "El historial se guarda en este Mac. LinkSense envía al modelo seleccionado las instrucciones y los resultados de herramientas necesarios para la inferencia.",
    approvalPolicyLabel: "Pedir confirmación cuando sea necesario",
    approvalPolicyDescription:
      "Codex se ejecuta en la carpeta seleccionada y pide confirmación cuando necesita permisos adicionales. Leer o controlar una ventana requiere una aprobación aparte.",
    computerUseUnavailable:
      "Computer Use no está disponible en esta compilación. Las herramientas locales de archivos y terminal siguen disponibles.",
    running: "En ejecución",
    submitFailed:
      "No se pudo iniciar el turno. Comprueba la conversación y vuelve a intentarlo.",
    stopFailed: "No se pudo detener el turno. Vuelve a intentarlo.",
    promptTooLong: "El texto es demasiado largo. Acórtalo antes de enviarlo.",
    command: "Comando de terminal",
    commandApproval: "Codex solicita ejecutar un comando",
    fileApproval: "Codex solicita modificar archivos",
    approvalsFailed: "No se pudieron cargar las solicitudes pendientes.",
    approvalFailed: "No se pudo enviar tu decisión. Vuelve a intentarlo.",
    allowOnce: "Permitir una vez",
    deny: "Denegar",
    computer: {
      observeApproval: "¿Permitir la lectura de la ventana?",
      observeDisclosure:
        "LinkSense envía la información de accesibilidad de la ventana seleccionada al modelo actual para la inferencia.",
      active: "Uso del equipo · {{window}}",
      window: "Ventana: {{window}}",
      element: "Elemento de la interfaz: {{ref}}",
      inputText: "Texto que se escribirá",
      stop: "Detener el uso del equipo",
      stopFailed: "No se pudo detener el uso del equipo. Vuelve a intentarlo.",
      pickerCanceled:
        "Se canceló la selección de ventana. No se leyó su contenido.",
    },
    localFiles: "Cambios de archivos indicados por Codex",
    localPreviewFailed:
      "Es posible que se haya movido o eliminado el archivo, o que su formato no permita la vista previa.",
    modelUnavailable: "Elige otro modelo para continuar con esta tarea.",
    settings: {
      title: "Configuración de escritorio",
      connection: "Conexión con LinkSense",
      account: "Cuenta",
      signedIn: "Sesión iniciada",
      server: "Dirección del servidor",
      models: "Modelos disponibles",
      modelsDescription:
        "Las tareas locales usan la configuración de modelos de tu instancia de LinkSense para la inferencia.",
      refreshModels: "Actualizar modelos",
      noModels: "No hay modelos disponibles en esta instancia de LinkSense.",
      accountModel: "Modelo actual de la cuenta",
      defaultModel: "Modelo predeterminado de la instancia",
      codex: "Codex local",
      version: "Versión",
      path: "Ruta del ejecutable",
    },
    role: { user: "Tú", assistant: "Asistente", system: "Sistema" },
    turnStatus: {
      failed: "Este turno ha fallado.",
      interrupted: "Se ha detenido este turno.",
    },
  },
  "pt-BR": {
    skipToMain: "Ir para o conteúdo principal",
    workspaces: "Espaços",
    local: "Neste Mac",
    cloud: "Nuvem",
    localHistory: "Conversas locais",
    offlineHistory:
      "A conexão com a nuvem está indisponível. Você pode consultar as conversas salvas neste Mac.",
    offlineChooseChat: "Selecione uma conversa local na barra lateral.",
    newLocalTask: "Nova tarefa local",
    noLocalTasks: "Ainda não há tarefas locais.",
    homeTitle: "Entregue o trabalho ao LinkSense",
    homeDescription:
      "Escolha uma pasta local e descreva o resultado que precisa. O LinkSense divide a tarefa, executa o trabalho e informa o progresso.",
    starterTitle: "Comece com uma tarefa",
    starterHint: "Clique para preencher",
    starters: {
      organizeFiles: {
        title: "Organizar uma pasta",
        description:
          "Resuma o material, destaque as prioridades e liste os próximos passos.",
        prompt:
          "Organize o material desta pasta. Extraia as principais conclusões e riscos e liste o que preciso resolver em seguida.",
      },
      research: {
        title: "Pesquisar e redigir",
        description:
          "Reúna informações, confirme os pontos essenciais e produza um resultado estruturado.",
        prompt:
          "Pesquise este tema, organize as principais fontes e conclusões e produza um relatório claro que eu possa usar diretamente.",
      },
      build: {
        title: "Desenvolver ou corrigir",
        description:
          "Inspecione o projeto, faça as alterações necessárias e valide o resultado.",
        prompt:
          "Inspecione este projeto, identifique o problema mais importante, faça as alterações necessárias e valide o resultado.",
      },
    },
    filterLoadedChats: "Filtrar conversas carregadas pelo título",
    searchCloudChats: "Pesquisar conversas na nuvem",
    noFilterMatches: "Nenhuma conversa carregada corresponde ao filtro.",
    notificationsFailed:
      "Não foi possível carregar as notificações de automação.",
    localLoadFailed: "Não foi possível carregar as conversas locais.",
    cloudHistory: "Conversas na nuvem",
    cloudActive: "Ativas",
    cloudEmptyTitle: "Escolha uma conversa na nuvem",
    cloudReadOnly:
      "Veja aqui as conversas na nuvem e seus arquivos. Para continuar uma conversa, abra-a no navegador.",
    cloudHomeTitle: "Revise o trabalho na nuvem",
    cloudHomeDescription:
      "Escolha uma conversa na nuvem à esquerda para revisar a conversa e os arquivos. Continue o trabalho na Web.",
    cloudHomeReadTitle: "Leitura no aplicativo",
    cloudHomeReadDescription:
      "Revise em um só lugar as conversas, o estado de execução e os arquivos da nuvem.",
    cloudHomeContinueTitle: "Continuar na Web",
    cloudHomeContinueDescription:
      "Abra a conversa atual no navegador para responder e ajustar a tarefa.",
    cloudHomeIsolationTitle: "Limites claros entre conversas",
    cloudHomeIsolationDescription:
      "A aplicação Web na nuvem nunca mostra as conversas locais deste Mac.",
    openWebApp: "Abrir a Web",
    cloudReadOnlyShort: "O conteúdo da nuvem é somente leitura",
    cloudLoadFailed: "Não foi possível carregar a lista de conversas na nuvem.",
    cloudUnavailable:
      "Não foi possível abrir esta conversa na nuvem. Ela pode ter sido excluída ou você pode não ter acesso.",
    noCloudConversations: "Ainda não há conversas na nuvem aqui.",
    noMessages: "Ainda não há mensagens.",
    openInWeb: "Abrir no navegador",
    openFailed: "Não foi possível abrir o navegador.",
    artifacts: "Arquivos da tarefa",
    backToArtifacts: "Voltar aos arquivos",
    closeArtifacts: "Fechar os arquivos da tarefa",
    saveAs: "Salvar como",
    saveFailed: "Não foi possível salvar o arquivo. Tente novamente.",
    previewFile: "Pré-visualizar {{name}}",
    saveFile: "Salvar uma cópia de {{name}}",
    codexTitle: {
      missing: "Instale o Codex neste Mac",
      outdated: "Atualize o Codex neste Mac",
      unavailable: "Não foi possível iniciar o Codex local",
    },
    codexMissingDescription:
      "Siga as instruções oficiais para instalar a CLI do Codex e verifique novamente. Você pode abrir conversas na nuvem a qualquer momento.",
    codexOutdatedDescription:
      "Versão encontrada: {{current}}. É preciso usar a {{minimum}} ou uma versão posterior. Verifique novamente após atualizar.",
    codexUnavailableDescription:
      "Verifique novamente ou escolha um executável válido da CLI do Codex.",
    installCodex: "Instalar Codex",
    updateCodex: "Atualizar Codex",
    chooseCodex: "Escolher caminho do Codex",
    recheckCodex: "Verificar novamente",
    codexVersion: "Codex {{version}}",
    workspaceTitle: "Escolha a pasta da tarefa",
    workspaceDescription:
      "Selecione a pasta local que o Codex deve usar nesta tarefa.",
    chooseWorkspace: "Escolher pasta",
    workspaceFailed: "Não foi possível selecionar a pasta. Tente novamente.",
    modelsFailed:
      "Não foi possível carregar as configurações de modelos do LinkSense.",
    localInferenceNotice:
      "O histórico fica neste Mac. O LinkSense envia ao modelo escolhido as instruções e os resultados de ferramentas necessários para a inferência.",
    approvalPolicyLabel: "Pedir confirmação quando necessário",
    approvalPolicyDescription:
      "O Codex é executado na pasta selecionada e pede confirmação quando precisa de permissões adicionais. Ler ou controlar a janela de um aplicativo exige uma aprovação separada.",
    computerUseUnavailable:
      "O Computer Use não está disponível nesta compilação. As ferramentas locais de arquivos e terminal continuam disponíveis.",
    running: "Em execução",
    submitFailed:
      "Não foi possível iniciar o turno. Confira a conversa e tente novamente.",
    stopFailed: "Não foi possível interromper o turno. Tente novamente.",
    promptTooLong: "O texto é muito longo. Encurte-o antes de enviar.",
    command: "Comando do terminal",
    commandApproval: "O Codex solicita executar um comando",
    fileApproval: "O Codex solicita alterar arquivos",
    approvalsFailed: "Não foi possível carregar as solicitações pendentes.",
    approvalFailed: "Não foi possível enviar sua decisão. Tente novamente.",
    allowOnce: "Permitir uma vez",
    deny: "Negar",
    computer: {
      observeApproval: "Permitir a leitura da janela?",
      observeDisclosure:
        "O LinkSense envia informações de acessibilidade da janela selecionada ao modelo atual para inferência.",
      active: "Uso do computador · {{window}}",
      window: "Janela: {{window}}",
      element: "Elemento da interface: {{ref}}",
      inputText: "Texto a ser digitado",
      stop: "Parar o uso do computador",
      stopFailed:
        "Não foi possível parar o uso do computador. Tente novamente.",
      pickerCanceled:
        "A seleção da janela foi cancelada. Nenhum conteúdo da janela foi lido.",
    },
    localFiles: "Alterações em arquivos relatadas pelo Codex",
    localPreviewFailed:
      "O arquivo pode ter sido movido ou excluído, ou o formato pode não oferecer prévia.",
    modelUnavailable: "Escolha outro modelo para continuar esta tarefa.",
    settings: {
      title: "Configurações do aplicativo",
      connection: "Conexão com o LinkSense",
      account: "Conta",
      signedIn: "Sessão iniciada",
      server: "Endereço do servidor",
      models: "Modelos disponíveis",
      modelsDescription:
        "As tarefas locais usam as configurações de modelos da sua instância do LinkSense para a inferência.",
      refreshModels: "Atualizar modelos",
      noModels: "Não há modelos disponíveis nesta instância do LinkSense.",
      accountModel: "Modelo atual da conta",
      defaultModel: "Modelo padrão da instância",
      codex: "Codex local",
      version: "Versão",
      path: "Caminho do executável",
    },
    role: { user: "Você", assistant: "Assistente", system: "Sistema" },
    turnStatus: {
      failed: "O turno falhou.",
      interrupted: "O turno foi interrompido.",
    },
  },
  "fr-FR": {
    skipToMain: "Aller au contenu principal",
    workspaces: "Espaces",
    local: "Sur ce Mac",
    cloud: "Cloud",
    localHistory: "Conversations locales",
    offlineHistory:
      "La connexion au cloud est indisponible. Vous pouvez consulter les conversations enregistrées sur ce Mac.",
    offlineChooseChat:
      "Sélectionnez une conversation locale dans la barre latérale.",
    newLocalTask: "Nouvelle tâche locale",
    noLocalTasks: "Aucune tâche locale pour le moment.",
    homeTitle: "Confiez le travail à LinkSense",
    homeDescription:
      "Choisissez un dossier local, puis décrivez le résultat attendu. LinkSense décompose la tâche, l’exécute et vous informe de son avancement.",
    starterTitle: "Démarrer avec une tâche",
    starterHint: "Cliquez pour remplir",
    starters: {
      organizeFiles: {
        title: "Organiser un dossier",
        description:
          "Résumez les documents, faites ressortir les priorités et préparez la suite.",
        prompt:
          "Organise les documents de ce dossier. Extrais les conclusions et les risques principaux, puis liste ce que je dois traiter ensuite.",
      },
      research: {
        title: "Rechercher et rédiger",
        description:
          "Rassemblez les informations, vérifiez les points essentiels et produisez un résultat structuré.",
        prompt:
          "Effectue des recherches sur ce sujet, organise les sources et conclusions principales, puis produis un rapport clair directement exploitable.",
      },
      build: {
        title: "Développer ou réparer",
        description:
          "Inspectez le projet, effectuez les changements nécessaires et vérifiez le résultat.",
        prompt:
          "Inspecte ce projet, identifie le problème le plus important, effectue les changements nécessaires et vérifie que le résultat fonctionne.",
      },
    },
    filterLoadedChats: "Filtrer par titre les conversations chargées",
    searchCloudChats: "Rechercher des conversations dans le cloud",
    noFilterMatches: "Aucune conversation chargée ne correspond.",
    notificationsFailed:
      "Impossible de charger les notifications d’automatisation.",
    localLoadFailed: "Impossible de charger les conversations locales.",
    cloudHistory: "Conversations dans le cloud",
    cloudActive: "Actives",
    cloudEmptyTitle: "Choisissez une conversation dans le cloud",
    cloudReadOnly:
      "Consultez ici les conversations dans le cloud et leurs fichiers. Ouvrez une conversation dans le navigateur pour la poursuivre.",
    cloudHomeTitle: "Consulter le travail dans le cloud",
    cloudHomeDescription:
      "Choisissez une conversation cloud à gauche pour consulter son contenu et ses fichiers. Poursuivez le travail dans l’application Web.",
    cloudHomeReadTitle: "Lecture seule sur le bureau",
    cloudHomeReadDescription:
      "Consultez au même endroit les conversations, l’état d’exécution et les fichiers du cloud.",
    cloudHomeContinueTitle: "Continuer sur le Web",
    cloudHomeContinueDescription:
      "Ouvrez la conversation cloud actuelle dans le navigateur pour répondre et ajuster la tâche.",
    cloudHomeIsolationTitle: "Des limites claires entre conversations",
    cloudHomeIsolationDescription:
      "L’application Web cloud n’affiche jamais les conversations locales de ce Mac.",
    openWebApp: "Ouvrir le Web",
    cloudReadOnlyShort: "Le contenu cloud est en lecture seule",
    cloudLoadFailed:
      "Impossible de charger la liste des conversations dans le cloud.",
    cloudUnavailable:
      "Impossible d’ouvrir cette conversation. Elle a peut-être été supprimée ou vous n’y avez pas accès.",
    noCloudConversations:
      "Aucune conversation dans le cloud ici pour le moment.",
    noMessages: "Aucun message pour le moment.",
    openInWeb: "Ouvrir dans le navigateur",
    openFailed: "Impossible d’ouvrir le navigateur.",
    artifacts: "Fichiers de la tâche",
    backToArtifacts: "Revenir à la liste des fichiers",
    closeArtifacts: "Fermer les fichiers de la tâche",
    saveAs: "Enregistrer sous",
    saveFailed: "Impossible d’enregistrer le fichier. Réessayez.",
    previewFile: "Aperçu de {{name}}",
    saveFile: "Enregistrer une copie de {{name}}",
    codexTitle: {
      missing: "Installez Codex sur ce Mac",
      outdated: "Mettez Codex à jour sur ce Mac",
      unavailable: "Impossible de démarrer Codex en local",
    },
    codexMissingDescription:
      "Suivez les instructions officielles pour installer la CLI de Codex, puis vérifiez à nouveau. Vous pouvez ouvrir vos conversations dans le cloud à tout moment.",
    codexOutdatedDescription:
      "Version détectée : {{current}}. La version {{minimum}} ou une version ultérieure est requise. Vérifiez à nouveau après la mise à jour.",
    codexUnavailableDescription:
      "Vérifiez à nouveau ou choisissez un exécutable valide de la CLI de Codex.",
    installCodex: "Installer Codex",
    updateCodex: "Mettre Codex à jour",
    chooseCodex: "Choisir le chemin de Codex",
    recheckCodex: "Vérifier à nouveau",
    codexVersion: "Codex {{version}}",
    workspaceTitle: "Choisissez le dossier de la tâche",
    workspaceDescription:
      "Sélectionnez le dossier local que Codex doit utiliser pour cette tâche.",
    chooseWorkspace: "Choisir un dossier",
    workspaceFailed: "Impossible de sélectionner un dossier. Réessayez.",
    modelsFailed:
      "Impossible de charger les paramètres de modèles de LinkSense.",
    localInferenceNotice:
      "L’historique reste sur ce Mac. LinkSense envoie au modèle choisi les instructions et les résultats d’outils nécessaires à l’inférence.",
    approvalPolicyLabel: "Demander confirmation si nécessaire",
    approvalPolicyDescription:
      "Codex s’exécute dans le dossier sélectionné et demande confirmation si des autorisations supplémentaires sont nécessaires. Lire ou contrôler une fenêtre nécessite une approbation distincte.",
    computerUseUnavailable:
      "Computer Use n’est pas disponible dans cette version. Les outils locaux de fichiers et de terminal restent disponibles.",
    running: "En cours",
    submitFailed:
      "Impossible de lancer cette étape. Vérifiez la conversation et réessayez.",
    stopFailed: "Impossible d’arrêter cette étape. Réessayez.",
    promptTooLong:
      "Le texte est trop long. Raccourcissez-le avant de l’envoyer.",
    command: "Commande de terminal",
    commandApproval: "Codex demande à exécuter une commande",
    fileApproval: "Codex demande à modifier des fichiers",
    approvalsFailed: "Impossible de charger les demandes en attente.",
    approvalFailed: "Impossible d’envoyer votre décision. Réessayez.",
    allowOnce: "Autoriser une fois",
    deny: "Refuser",
    computer: {
      observeApproval: "Autoriser la lecture de la fenêtre ?",
      observeDisclosure:
        "LinkSense transmet les informations d’accessibilité de la fenêtre sélectionnée au modèle actuel pour l’inférence.",
      active: "Utilisation de l’ordinateur · {{window}}",
      window: "Fenêtre : {{window}}",
      element: "Élément de l’interface : {{ref}}",
      inputText: "Texte à saisir",
      stop: "Arrêter l’utilisation de l’ordinateur",
      stopFailed:
        "Impossible d’arrêter l’utilisation de l’ordinateur. Réessayez.",
      pickerCanceled:
        "Sélection de la fenêtre annulée. Aucun contenu de la fenêtre n’a été lu.",
    },
    localFiles: "Modifications de fichiers signalées par Codex",
    localPreviewFailed:
      "Le fichier a peut-être été déplacé ou supprimé, ou son format ne permet pas l’aperçu.",
    modelUnavailable: "Choisissez un autre modèle pour poursuivre cette tâche.",
    settings: {
      title: "Paramètres de l’application",
      connection: "Connexion à LinkSense",
      account: "Compte",
      signedIn: "Connecté",
      server: "Adresse du serveur",
      models: "Modèles disponibles",
      modelsDescription:
        "Les tâches locales utilisent la configuration des modèles de votre instance LinkSense pour l’inférence.",
      refreshModels: "Actualiser les modèles",
      noModels: "Aucun modèle n’est disponible sur cette instance LinkSense.",
      accountModel: "Modèle actuel du compte",
      defaultModel: "Modèle par défaut de l’instance",
      codex: "Codex local",
      version: "Version",
      path: "Chemin de l’exécutable",
    },
    role: { user: "Vous", assistant: "Assistant", system: "Système" },
    turnStatus: {
      failed: "Cette étape a échoué.",
      interrupted: "Cette étape a été arrêtée.",
    },
  },
  "ja-JP": {
    skipToMain: "メインコンテンツへ移動",
    workspaces: "ワークスペース",
    local: "この Mac",
    cloud: "クラウド",
    localHistory: "ローカルのチャット",
    offlineHistory:
      "クラウドに接続できません。この Mac に保存したチャットを閲覧できます。",
    offlineChooseChat: "サイドバーでローカルのチャットを選択してください。",
    newLocalTask: "新しいローカルタスク",
    noLocalTasks: "ローカルタスクはまだありません。",
    homeTitle: "作業を LinkSense に任せる",
    homeDescription:
      "ローカルフォルダーを選び、完成させたい結果を入力してください。LinkSense がタスクを分解し、実行して進捗を報告します。",
    starterTitle: "タスクから始める",
    starterHint: "クリックして入力",
    starters: {
      organizeFiles: {
        title: "フォルダーを整理",
        description: "資料を要約し、重要な点と次に必要な作業を整理します。",
        prompt:
          "このフォルダーの資料を整理してください。重要な結論とリスクを抽出し、次に対応すべきことを一覧にしてください。",
      },
      research: {
        title: "調査して文書化",
        description:
          "情報を集め、要点を確認し、構造化された成果物を作成します。",
        prompt:
          "このテーマを調査し、主要な情報源と結論を整理して、そのまま利用できる明確なレポートを作成してください。",
      },
      build: {
        title: "開発・修正",
        description:
          "プロジェクトを確認し、必要な変更を加えて結果を検証します。",
        prompt:
          "このプロジェクトを確認し、最も重要な問題を特定して必要な変更を加え、結果が正しく動くことを検証してください。",
      },
    },
    filterLoadedChats: "読み込み済みの会話をタイトルで絞り込む",
    searchCloudChats: "クラウドの会話を検索",
    noFilterMatches: "読み込み済みの会話に一致するものがありません。",
    notificationsFailed: "自動化通知を読み込めませんでした。",
    localLoadFailed: "ローカルのチャットを読み込めませんでした。",
    cloudHistory: "クラウドのチャット",
    cloudActive: "アーカイブ前",
    cloudEmptyTitle: "クラウドのチャットを選択してください",
    cloudReadOnly:
      "クラウドのチャットや成果物をここで確認できます。チャットを続けるにはブラウザーで開いてください。",
    cloudHomeTitle: "クラウドの作業を確認",
    cloudHomeDescription:
      "左側のクラウドチャットを選ぶと、会話と成果物を確認できます。作業を続ける場合は Web アプリを使用します。",
    cloudHomeReadTitle: "デスクトップでは閲覧のみ",
    cloudHomeReadDescription:
      "クラウドの会話、実行状態、成果物を一か所で確認できます。",
    cloudHomeContinueTitle: "Web で続ける",
    cloudHomeContinueDescription:
      "現在のクラウドチャットをブラウザーで開き、返信やタスクの調整を続けます。",
    cloudHomeIsolationTitle: "会話の境界を明確に",
    cloudHomeIsolationDescription:
      "クラウドの Web アプリに、この Mac のローカル会話は表示されません。",
    openWebApp: "Web を開く",
    cloudReadOnlyShort: "クラウドの内容は閲覧のみ",
    cloudLoadFailed: "クラウドのチャット一覧を読み込めませんでした。",
    cloudUnavailable:
      "クラウドのチャットを開けませんでした。削除されたか、アクセス権がない可能性があります。",
    noCloudConversations: "ここにはクラウドのチャットがまだありません。",
    noMessages: "メッセージはまだありません。",
    openInWeb: "ブラウザーで開く",
    openFailed: "ブラウザーを開けませんでした。",
    artifacts: "タスクの成果物",
    backToArtifacts: "成果物一覧に戻る",
    closeArtifacts: "成果物を閉じる",
    saveAs: "名前を付けて保存",
    saveFailed: "ファイルを保存できませんでした。もう一度お試しください。",
    previewFile: "{{name}} をプレビュー",
    saveFile: "{{name}} を名前を付けて保存",
    codexTitle: {
      missing: "この Mac に Codex をインストール",
      outdated: "この Mac の Codex をアップデート",
      unavailable: "ローカルの Codex を起動できませんでした",
    },
    codexMissingDescription:
      "公式の手順で Codex CLI をインストールし、再確認してください。クラウドのチャットはいつでも開けます。",
    codexOutdatedDescription:
      "検出されたバージョンは {{current}} です。{{minimum}} 以降にアップデートし、再確認してください。",
    codexUnavailableDescription:
      "再確認するか、使用できる Codex CLI の実行ファイルを選択してください。",
    installCodex: "Codex をインストール",
    updateCodex: "Codex をアップデート",
    chooseCodex: "Codex のパスを選択",
    recheckCodex: "再確認",
    codexVersion: "Codex {{version}}",
    workspaceTitle: "タスクのフォルダーを選択",
    workspaceDescription:
      "このタスクで Codex が使うローカルフォルダーを選択してください。",
    chooseWorkspace: "フォルダーを選択",
    workspaceFailed:
      "フォルダーを選択できませんでした。もう一度お試しください。",
    modelsFailed: "LinkSense のモデル設定を読み込めませんでした。",
    localInferenceNotice:
      "チャット履歴はこの Mac に保存されます。推論に必要なプロンプトとツールの実行結果は、LinkSense 経由で選択したモデルに送信されます。",
    approvalPolicyLabel: "必要に応じて確認",
    approvalPolicyDescription:
      "Codex は選択したフォルダで動作し、追加の権限が必要な場合は確認を求めます。アプリのウィンドウを読み取ったり操作したりするには、別途承認が必要です。",
    computerUseUnavailable:
      "このビルドでは Computer Use を利用できません。ローカルのファイルツールとターミナルツールは引き続き使用できます。",
    running: "実行中",
    submitFailed:
      "ターンを開始できませんでした。チャットを確認して、もう一度お試しください。",
    stopFailed: "ターンを停止できませんでした。もう一度お試しください。",
    promptTooLong: "入力が長すぎます。短くしてから送信してください。",
    command: "ターミナルコマンド",
    commandApproval: "Codex がコマンドの実行を求めています",
    fileApproval: "Codex がファイルの変更を求めています",
    approvalsFailed: "保留中の承認リクエストを読み込めませんでした。",
    approvalFailed: "回答を送信できませんでした。もう一度お試しください。",
    allowOnce: "今回のみ許可",
    deny: "拒否",
    computer: {
      observeApproval: "ウィンドウの読み取りを許可しますか？",
      observeDisclosure:
        "LinkSense は推論のために、選択したウィンドウのアクセシビリティ情報を現在のモデルに送信します。",
      active: "コンピューター操作 · {{window}}",
      window: "ウィンドウ：{{window}}",
      element: "画面要素：{{ref}}",
      inputText: "入力するテキスト",
      stop: "コンピューター操作を停止",
      stopFailed:
        "コンピューター操作を停止できませんでした。もう一度お試しください。",
      pickerCanceled:
        "ウィンドウの選択をキャンセルしました。ウィンドウの内容は読み取られていません。",
    },
    localFiles: "Codex が報告したファイルの変更",
    localPreviewFailed:
      "ファイルが移動または削除されたか、プレビューに対応していない形式です。",
    modelUnavailable: "このタスクを続けるには、別のモデルを選択してください。",
    settings: {
      title: "デスクトップアプリの設定",
      connection: "LinkSense への接続",
      account: "アカウント",
      signedIn: "ログイン済み",
      server: "サーバーアドレス",
      models: "利用可能なモデル",
      modelsDescription:
        "ローカルタスクの推論には、接続先の LinkSense インスタンスのモデル設定が使われます。",
      refreshModels: "モデル一覧を更新",
      noModels: "この LinkSense インスタンスには利用可能なモデルがありません。",
      accountModel: "アカウントで使用中のモデル",
      defaultModel: "インスタンスの既定モデル",
      codex: "ローカルの Codex",
      version: "バージョン",
      path: "実行ファイルのパス",
    },
    role: { user: "あなた", assistant: "アシスタント", system: "システム" },
    turnStatus: {
      failed: "ターンの実行に失敗しました。",
      interrupted: "ターンは停止されました。",
    },
  },
} satisfies Record<Locale, typeof zhCN>
