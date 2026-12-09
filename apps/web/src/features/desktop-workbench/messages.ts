import type { Locale } from "@linksense/shared"

const zhCN = {
  skipToMain: "跳到主要内容",
  local: "本机",
  device: "本机",
  cloud: "云端",
  executionLocation: "执行位置",
  deviceExecutionDescription: "在这台电脑上运行，可使用你选中的文件夹。",
  cloudExecutionDescription:
    "在 LinkSense 服务器运行，在桌面和 Web 上继续同一任务。",
  cloudHistory: "云端任务",
  cloudEmpty: "还没有云端任务。",
  cloudLoadFailed: "无法读取云端任务。",
  cloudUnavailable: "此服务器暂未向桌面端提供云端任务。你仍可在 Web 上继续。",
  cloudWebOnly: "请在 Web 中打开此任务，以使用它所需的功能。",
  openCloudInWeb: "在 Web 打开",
  localHistory: "最近任务",
  offlineHistory: "云端连接不可用。暂时只能查看本机的会话。",
  offlineChooseChat: "从侧栏选择一条本机会话。",
  newLocalTask: "新任务",
  noLocalTasks: "还没有任务。",
  homeTitle: "把工作交给 LinkSense",
  homeDescription:
    "选择一个本机文件夹，然后描述你要完成的结果。LinkSense 会拆解任务、执行并汇报进展。",
  starterTitle: "从这些任务开始",
  starterHint: "填入草稿，确认后发送",
  overview: {
    title: "任务概览",
    close: "关闭任务概览",
    execution: "执行环境",
  },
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
  searchTasks: "搜索任务",
  noFilterMatches: "已加载的会话没有匹配项。",
  localLoadFailed: "无法读取本机会话。",
  noMessages: "还没有消息。",
  openFailed: "无法打开系统浏览器。",
  previewFile: "预览 {{name}}",
  codexTitle: {
    missing: "在本机安装 Codex",
    outdated: "需要升级本机 Codex",
    unavailable: "本机 Codex 无法启动",
    sandboxUnavailable: "Windows 沙箱不可用",
  },
  codexMissingDescription: "按官方说明安装 Codex CLI，然后回来检测。",
  codexOutdatedDescription:
    "已检测到 {{current}}，需要 {{minimum}} 或更高版本。升级后重新检测。",
  codexUnavailableDescription:
    "请重新检测，或选择一个可用的 Codex CLI 可执行文件。",
  codexSandboxUnavailableDescription:
    "本机任务需要支持 MXC 的 Windows 11。请安装最新的 Windows 更新后重新检测。如果设备由组织管理，请联系管理员。",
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
  approvalMode: "Codex 审批模式",
  approvalPolicyControl: "Codex 审批模式：{{mode}}",
  approvalPolicyLabel: "按需确认",
  approvalPolicyDescription:
    "在所选文件夹中工作，遇到需要审批的操作时询问。读取或控制窗口需单独批准。",
  approvalSandboxLabel: "仅沙箱内执行",
  approvalSandboxDescription:
    "允许在所选文件夹中工作。需要审批的操作会被拦截，此模式无法使用 Computer Use。",
  approvalModeLocked: "等当前操作结束后，可以调整下一轮的审批模式。",
  computerUseUnavailable:
    "此构建中的 Computer Use 不可用。你仍可使用本机文件和终端工具。",
  running: "运行中",
  historyStatus: { running: "运行中", error: "错误" },
  submitFailed: "无法开始这一轮，请检查会话状态后重试。",
  submitUncertain:
    "这次提交的结果尚未确认。LinkSense 会先检查本机会话历史，不会自动重发。",
  submitRetrySafe: "本机会话历史中没有这次提交。草稿已保留，可以重新发送。",
  checkSubmission: "检查提交状态",
  steerFailed: "无法发送纠偏。内容已保留，请稍后重试。",
  stopFailed: "无法停止当前回合，请重试。",
  promptTooLong: "输入过长，请缩短后再发送。",
  imageFailed: "无法添加图片，请重试。",
  imageInvalid: "请选择 PNG、JPEG、GIF 或 WebP 图片。",
  imageTooLarge: "图片过大。单张图片不能超过 5 MiB。",
  imageLimit: "每次最多添加 4 张图片。",
  imageDimensions:
    "图片像素尺寸过大。请裁剪或缩放后再添加，长宽均不超过 1600 像素即可。",
  imagesTooLarge:
    "本条消息的图片总大小不能超过 8 MiB。请移除部分图片或缩小图片。",
  imageModelUnsupported: "当前模型不支持图片输入，请更换模型或移除图片。",
  images: {
    add: "添加图片",
    attached: "已添加的图片",
    remove: "移除 {{name}}",
    drop: "拖放图片到此处",
    remoteNotice: "图片内容会发送给所选远程模型。",
    message_one: "已发送 1 张图片",
    message_other: "已发送 {{count}} 张图片",
  },
  reviewFailed: "无法开始代码审查，请稍后重试。",
  review: {
    action: "审查改动",
    title: "代码审查",
    running: "正在审查未提交的改动",
    completed: "代码审查已完成",
  },
  sendSteer: "发送纠偏",
  contextUsage: "上下文 {{percent}}% · {{used}} / {{total}}",
  context: {
    folder: "任务目录：{{path}}",
    branch: "Git 分支：{{branch}}",
    dirty: "有未提交改动",
    clean: "工作树干净",
    codex: "Codex {{version}}",
    executable: "Codex 路径：{{path}}",
  },
  command: "终端命令",
  commandApproval: "Codex 请求运行命令",
  commandDetails: "查看命令详情",
  commandAction: {
    read: "读取 {{path}}",
    listFiles: "列出 {{path}} 中的文件",
    listCurrentFolder: "列出当前文件夹中的文件",
    search: "在 {{path}} 中搜索“{{query}}”",
    content: "内容",
    currentFolder: "当前文件夹",
    unknown: "运行终端命令",
  },
  commandOutputTruncated: "只显示最近的命令输出。",
  fileApproval: "Codex 请求修改文件",
  approvalsFailed: "无法读取待审批的操作。",
  approvalFailed: "无法提交决定，请重试。",
  approvalTruncated: "部分命令说明因过长已截断。",
  questionsFailed: "无法读取待回答的问题。",
  questionFailed: "无法提交回答，请重试。",
  questionAnswerTooLong: "回答过长，请缩短后再提交。",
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
    highRisk: "此操作可能发送、发布、删除、购买、安装或授权内容。",
    confirmHighRisk: "我已检查目标，并确认只执行这一次操作。",
  },
  fileChanges: "文件变更",
  localFiles: "Codex 报告的文件变更",
  localPreviewFailed: "无法读取该文件。文件可能已被移动或删除。",
  localPreviewUnsupported: "无法在 LinkSense 内预览此文件。",
  showInFolder: "在文件夹中显示",
  diff: {
    kind: { add: "新增", delete: "删除", update: "修改" },
    latest: "最新变更",
    truncated: "变更内容过长，已显示有限部分。",
  },
  taskActions: "“{{title}}”的任务操作",
  renameTask: "重命名任务",
  renameTaskDescription: "为这条本机任务设置一个新名称。",
  taskName: "任务名称",
  deleteTask: "删除任务",
  deleteTaskDescription: "将删除“{{title}}”的本机会话历史。此操作无法撤销。",
  taskActionFailed: "无法完成任务操作，请重试。",
  plan: {
    title: "任务进度",
    summary: "{{completed}}/{{total}} 已完成",
    status: { pending: "待处理", inProgress: "进行中", completed: "已完成" },
  },
  modelUnavailable: "此任务的模型已不可用，请选择其他模型后继续。",
  serverRecovery: {
    title: "无法连接到服务器",
    description: "请检查网络连接后重试。如果服务器地址已更改，请在这里更新。",
    profileInvalid: "无法验证已保存的 LinkSense 实例。请重新确认服务器地址，或联系管理员。",
    fixedProfileInvalid: "无法验证此地址上已保存的 LinkSense 实例。如果管理员更换了实例，请重新确认连接。",
    reconnect: "确认服务器连接",
    retrying: "正在重新连接服务器…",
  },
  settings: {
    title: "桌面设置",
    sendShortcut: "发送按键",
    sendShortcutDefault: "按任务默认设置",
    sendOnEnter: "按 Enter 发送",
    sendOnModifierEnter: "按 {{key}}+Enter 发送",
    sendShortcutDefaultDescription: "本机任务用 {{key}}+Enter 发送，云端任务用 Enter 发送。Shift+Enter 换行。",
    sendNewlineWithShift: "按 Shift+Enter 换行。",
    sendNewlineWithEnter: "按 Enter 或 Shift+Enter 换行。",
    connection: "LinkSense 连接",
    instance: "实例",
    account: "账号",
    signedIn: "已登录",
    server: "服务器地址",
    changeServer: "更换服务器地址",
    changeServerOpening: "正在打开服务器连接窗口…",
    changeServerOpenFailed: "无法打开服务器连接窗口，请重试。",
    models: "可用模型",
    defaultTaskModel: "新任务默认模型",
    modelSaveFailed: "无法保存默认模型，请重试。",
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
  turnError: {
    contextWindow: "上下文已达到上限。请缩短要求或开始新任务。",
    usageLimit: "当前模型的用量或额度已用尽。请检查远程模型配置或稍后再试。",
    rateLimit: "请求过于频繁。请稍后重新发送。",
    serverOverloaded: "模型服务暂时繁忙。请稍后重试或切换模型。",
    modelNotFound: "所选模型当前不可用。请在设置中选择其他模型。",
    unauthorized: "远程模型授权已失效。请重新登录或检查 Provider 配置。",
    sandbox: "本机沙箱未能执行这一步。请检查文件夹权限后重新发送。",
    transport: "与模型服务的连接中断。请检查网络后重新发送。",
    requestTooLarge:
      "本次请求包含历史内容，体积超过上限。请减少图片、缩短消息或开启新任务。",
    activeTurnNotSteerable:
      "当前运行阶段无法接收纠偏。请先停止，再发送新的指令。",
  },
}

export const desktopWorkbenchMessages = {
  "zh-CN": zhCN,
  "en-US": {
    skipToMain: "Skip to main content",
    local: "On this computer",
    device: "Computer",
    cloud: "Cloud",
    executionLocation: "Run location",
    deviceExecutionDescription:
      "Run on this computer with access to the folder you choose.",
    cloudExecutionDescription:
      "Run on the LinkSense server and continue the same task on desktop or the web.",
    cloudHistory: "Cloud tasks",
    cloudEmpty: "No cloud tasks yet.",
    cloudLoadFailed: "Cloud tasks could not be loaded.",
    cloudUnavailable:
      "This server does not offer cloud tasks in the desktop app yet. You can continue on the web.",
    cloudWebOnly: "Open this task on the web to use its features.",
    openCloudInWeb: "Open on the web",
    localHistory: "Recent tasks",
    offlineHistory:
      "Cloud connection unavailable. You can view chats saved on this computer.",
    offlineChooseChat: "Select a local chat from the sidebar.",
    newLocalTask: "New task",
    noLocalTasks: "No tasks yet.",
    homeTitle: "Give LinkSense a task",
    homeDescription:
      "Choose a local folder, then describe the result you need. LinkSense breaks down the task, executes it, and reports progress.",
    starterTitle: "Start with a task",
    starterHint: "Add to draft",
    overview: {
      title: "Task overview",
      close: "Close task overview",
      execution: "Execution context",
    },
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
    searchTasks: "Search tasks",
    noFilterMatches: "No matching chats in the loaded list.",
    localLoadFailed: "Could not load local chats.",
    noMessages: "No messages yet.",
    openFailed: "Could not open your browser.",
    previewFile: "Preview {{name}}",
    codexTitle: {
      missing: "Install Codex on this computer",
      outdated: "Update Codex on this computer",
      unavailable: "Could not start local Codex",
      sandboxUnavailable: "Windows sandbox unavailable",
    },
    codexMissingDescription:
      "Follow the official instructions to install the Codex CLI, then check again.",
    codexOutdatedDescription:
      "Found {{current}}. Version {{minimum}} or later is required. Check again after updating.",
    codexUnavailableDescription:
      "Check again or choose a working Codex CLI executable.",
    codexSandboxUnavailableDescription:
      "Local tasks require Windows 11 with MXC support. Install the latest Windows updates, then check again. If your device is managed, contact your administrator.",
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
      "Chat history stays on this computer. LinkSense sends prompts and tool results needed for inference to the selected model.",
    approvalMode: "Codex approval mode",
    approvalPolicyControl: "Codex approvals: {{mode}}",
    approvalPolicyLabel: "Ask when needed",
    approvalPolicyDescription:
      "Work in the selected folder and ask when an action needs approval. Reading or controlling a window needs separate approval.",
    approvalSandboxLabel: "Sandbox only",
    approvalSandboxDescription:
      "Work in the selected folder and block actions that need approval. Computer Use is unavailable in this mode.",
    approvalModeLocked:
      "You can change the approval mode for the next turn once the current activity ends.",
    computerUseUnavailable:
      "Computer Use is unavailable in this build. Local file and terminal tools remain available.",
    running: "Running",
    historyStatus: { running: "Running", error: "Error" },
    submitFailed: "Could not start the turn. Check the chat and try again.",
    submitUncertain:
      "The result of this submission is not confirmed yet. LinkSense checks local history and will not resend it automatically.",
    submitRetrySafe:
      "This submission was not found in local history. Your draft is preserved and can be sent again.",
    checkSubmission: "Check submission",
    steerFailed: "Could not send the correction. Your draft was kept.",
    stopFailed: "Could not stop the current turn. Try again.",
    promptTooLong: "Your input is too long. Shorten it before sending.",
    imageFailed: "Could not add the image. Try again.",
    imageInvalid: "Choose a PNG, JPEG, GIF, or WebP image.",
    imageTooLarge: "The image is too large. Each image must be 5 MiB or less.",
    imageLimit: "You can add up to 4 images at a time.",
    imageDimensions:
      "The image dimensions are too large. Crop it or resize it to 1,600 × 1,600 pixels or less before attaching it.",
    imagesTooLarge:
      "Images in one message can total up to 8 MiB. Remove some images or use smaller ones.",
    imageModelUnsupported:
      "The current model does not support image input. Choose another model or remove the images.",
    images: {
      add: "Add images",
      attached: "Attached images",
      remove: "Remove {{name}}",
      drop: "Drop images here",
      remoteNotice: "Image content is sent to the selected remote model.",
      message_one: "Sent 1 image",
      message_other: "Sent {{count}} images",
    },
    reviewFailed: "Could not start the code review. Try again.",
    review: {
      action: "Review changes",
      title: "Code review",
      running: "Reviewing uncommitted changes",
      completed: "Code review complete",
    },
    sendSteer: "Send correction",
    contextUsage: "Context {{percent}}% · {{used}} / {{total}}",
    context: {
      folder: "Task folder: {{path}}",
      branch: "Git branch: {{branch}}",
      dirty: "Uncommitted changes",
      clean: "Working tree clean",
      codex: "Codex {{version}}",
      executable: "Codex path: {{path}}",
    },
    command: "Terminal command",
    commandApproval: "Codex wants to run a command",
    commandDetails: "View command details",
    commandAction: {
      read: "Read {{path}}",
      listFiles: "List files in {{path}}",
      listCurrentFolder: "List files in the current folder",
      search: "Search for “{{query}}” in {{path}}",
      content: "content",
      currentFolder: "the current folder",
      unknown: "Run a terminal command",
    },
    commandOutputTruncated: "Only the most recent command output is shown.",
    fileApproval: "Codex wants to change files",
    approvalsFailed: "Could not load pending approvals.",
    approvalFailed: "Could not submit your decision. Try again.",
    approvalTruncated: "Part of the command explanation was truncated.",
    questionsFailed: "Could not load pending questions.",
    questionFailed: "Could not submit your answers. Try again.",
    questionAnswerTooLong: "This answer is too long. Shorten it and try again.",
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
      highRisk:
        "This action may send, publish, delete, purchase, install, or authorize something.",
      confirmHighRisk: "I checked the target and confirm this one action.",
    },
    fileChanges: "File changes",
    localFiles: "File changes reported by Codex",
    localPreviewFailed:
      "Could not read this file. It may have been moved or deleted.",
    localPreviewUnsupported: "This file can’t be previewed in LinkSense.",
    showInFolder: "Show in folder",
    diff: {
      kind: { add: "Added", delete: "Deleted", update: "Modified" },
      latest: "Latest changes",
      truncated: "The change is too large, so only part of it is shown.",
    },
    taskActions: "Actions for “{{title}}”",
    renameTask: "Rename task",
    renameTaskDescription: "Set a new name for this local task.",
    taskName: "Task name",
    deleteTask: "Delete task",
    deleteTaskDescription:
      "Delete the local history for “{{title}}”. This can’t be undone.",
    taskActionFailed: "Could not complete the task action. Try again.",
    plan: {
      title: "Task progress",
      summary: "{{completed}} of {{total}} complete",
      status: {
        pending: "Pending",
        inProgress: "In progress",
        completed: "Complete",
      },
    },
    modelUnavailable: "Choose another model to continue this task.",
    serverRecovery: {
      title: "Can’t connect to the server",
      description:
        "Check your network connection and try again. If the server address has changed, update it here.",
      profileInvalid:
        "We couldn’t verify the saved LinkSense instance. Confirm the server address again or contact your administrator.",
      fixedProfileInvalid:
        "We couldn’t verify the saved LinkSense instance at this address. If your administrator replaced it, confirm the connection again.",
      reconnect: "Confirm server connection",
      retrying: "Reconnecting to the server…",
    },
    settings: {
      title: "Desktop settings",
      sendShortcut: "Send shortcut",
      sendShortcutDefault: "Use task defaults",
      sendOnEnter: "Enter to send",
      sendOnModifierEnter: "{{key}}+Enter to send",
      sendShortcutDefaultDescription: "Use {{key}}+Enter to send computer tasks and Enter to send cloud tasks. Shift+Enter starts a new line.",
      sendNewlineWithShift: "Press Shift+Enter to start a new line.",
      sendNewlineWithEnter: "Press Enter or Shift+Enter to start a new line.",
      connection: "LinkSense connection",
      instance: "Instance",
      account: "Account",
      signedIn: "Signed in",
      server: "Server address",
      changeServer: "Change server address",
      changeServerOpening: "Opening the server connection window…",
      changeServerOpenFailed:
        "Couldn’t open the server connection window. Try again.",
      models: "Available models",
      defaultTaskModel: "Default model for new tasks",
      modelSaveFailed: "Couldn’t save the default model. Try again.",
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
    turnError: {
      contextWindow:
        "The context window is full. Shorten the request or start a new task.",
      usageLimit:
        "The selected model has reached a usage or spend limit. Check the remote model settings or try again later.",
      rateLimit: "Too many requests were sent. Try again in a moment.",
      serverOverloaded:
        "The model service is busy. Try again later or choose another model.",
      modelNotFound:
        "The selected model is unavailable. Choose another model in Settings.",
      unauthorized:
        "Remote model authorization has expired. Sign in again or check the Provider settings.",
      sandbox:
        "The local sandbox could not complete this step. Check the folder permissions, then send a new turn.",
      transport:
        "The connection to the model service was interrupted. Check the network, then send a new turn.",
      requestTooLarge:
        "This request, including its history, is too large. Use fewer or smaller images, shorten your message, or start a new task.",
      activeTurnNotSteerable:
        "This running phase cannot accept a correction. Stop it first, then send new instructions.",
    },
  },
  "es-ES": {
    skipToMain: "Ir al contenido principal",
    local: "En este equipo",
    device: "Equipo",
    cloud: "Nube",
    executionLocation: "Dónde ejecutar",
    deviceExecutionDescription:
      "Ejecuta la tarea en este equipo con acceso a la carpeta elegida.",
    cloudExecutionDescription:
      "Ejecuta la tarea en el servidor de LinkSense y continúala en la aplicación de escritorio o en la web.",
    cloudHistory: "Tareas en la nube",
    cloudEmpty: "Todavía no hay tareas en la nube.",
    cloudLoadFailed: "No se pudieron cargar las tareas en la nube.",
    cloudUnavailable:
      "Este servidor aún no ofrece tareas en la nube en la aplicación de escritorio. Puedes continuar en la web.",
    cloudWebOnly: "Abre esta tarea en la web para usar sus funciones.",
    openCloudInWeb: "Abrir en la web",
    localHistory: "Tareas recientes",
    offlineHistory:
      "No hay conexión con la nube. Puedes consultar las conversaciones guardadas en este equipo.",
    offlineChooseChat: "Selecciona una conversación local en la barra lateral.",
    newLocalTask: "Nueva tarea",
    noLocalTasks: "Aún no hay tareas.",
    homeTitle: "Deja el trabajo en manos de LinkSense",
    homeDescription:
      "Elige una carpeta local y describe el resultado que necesitas. LinkSense divide la tarea, la ejecuta e informa del avance.",
    starterTitle: "Empieza con una tarea",
    starterHint: "Añadir al borrador",
    overview: {
      title: "Resumen de la tarea",
      close: "Cerrar el resumen de la tarea",
      execution: "Entorno de ejecución",
    },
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
    searchTasks: "Buscar tareas",
    noFilterMatches: "Ninguna conversación cargada coincide.",
    localLoadFailed: "No se pudieron cargar las conversaciones locales.",
    noMessages: "Aún no hay mensajes.",
    openFailed: "No se pudo abrir el navegador.",
    previewFile: "Vista previa de {{name}}",
    codexTitle: {
      missing: "Instala Codex en este equipo",
      outdated: "Actualiza Codex en este equipo",
      unavailable: "No se pudo iniciar Codex localmente",
      sandboxUnavailable: "El entorno aislado de Windows no está disponible",
    },
    codexMissingDescription:
      "Sigue las instrucciones oficiales para instalar la CLI de Codex y vuelve a comprobarlo.",
    codexOutdatedDescription:
      "Se encontró la versión {{current}}. Se requiere la {{minimum}} o posterior. Vuelve a comprobarlo después de actualizar.",
    codexUnavailableDescription:
      "Vuelve a comprobarlo o elige un ejecutable válido de la CLI de Codex.",
    codexSandboxUnavailableDescription:
      "Las tareas locales requieren Windows 11 con compatibilidad con MXC. Instala las últimas actualizaciones de Windows y vuelve a comprobarlo. Si tu dispositivo está administrado por tu organización, contacta con el administrador.",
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
      "El historial se guarda en este equipo. LinkSense envía al modelo seleccionado las instrucciones y los resultados de herramientas necesarios para la inferencia.",
    approvalMode: "Modo de aprobación de Codex",
    approvalPolicyControl: "Aprobaciones de Codex: {{mode}}",
    approvalPolicyLabel: "Confirmar si es necesario",
    approvalPolicyDescription:
      "Trabaja en la carpeta seleccionada y pide confirmación si una acción requiere aprobación. Leer o controlar una ventana requiere una aprobación aparte.",
    approvalSandboxLabel: "Solo en el entorno aislado",
    approvalSandboxDescription:
      "Trabaja en la carpeta seleccionada y bloquea las acciones que requieren aprobación. Computer Use no está disponible en este modo.",
    approvalModeLocked:
      "Podrás cambiar el modo de aprobación para el próximo turno cuando termine la actividad actual.",
    computerUseUnavailable:
      "Computer Use no está disponible en esta compilación. Las herramientas locales de archivos y terminal siguen disponibles.",
    running: "En ejecución",
    historyStatus: { running: "En ejecución", error: "Error" },
    submitFailed:
      "No se pudo iniciar el turno. Comprueba la conversación y vuelve a intentarlo.",
    submitUncertain:
      "El resultado de este envío aún no está confirmado. LinkSense comprobará el historial local y no lo reenviará automáticamente.",
    submitRetrySafe:
      "Este envío no aparece en el historial local. El borrador se ha conservado y puedes volver a enviarlo.",
    checkSubmission: "Comprobar envío",
    steerFailed:
      "No se pudo enviar la corrección. El borrador se ha conservado.",
    stopFailed: "No se pudo detener el turno. Vuelve a intentarlo.",
    promptTooLong: "El texto es demasiado largo. Acórtalo antes de enviarlo.",
    imageFailed: "No se pudo añadir la imagen. Vuelve a intentarlo.",
    imageInvalid: "Elige una imagen PNG, JPEG, GIF o WebP.",
    imageTooLarge:
      "La imagen es demasiado grande. Cada imagen debe ocupar 5 MiB o menos.",
    imageLimit: "Puedes añadir hasta 4 imágenes a la vez.",
    imageDimensions:
      "Las dimensiones de la imagen son demasiado grandes. Recórtala o redúcela a 1600 × 1600 píxeles o menos antes de adjuntarla.",
    imagesTooLarge:
      "Las imágenes de un mensaje no pueden superar los 8 MiB en total. Quita alguna imagen o usa imágenes más pequeñas.",
    imageModelUnsupported:
      "El modelo actual no admite imágenes. Elige otro modelo o elimina las imágenes.",
    images: {
      add: "Añadir imágenes",
      attached: "Imágenes adjuntas",
      remove: "Eliminar {{name}}",
      drop: "Suelta imágenes aquí",
      remoteNotice:
        "El contenido de las imágenes se envía al modelo remoto seleccionado.",
      message_one: "Se envió 1 imagen",
      message_other: "Se enviaron {{count}} imágenes",
    },
    reviewFailed:
      "No se pudo iniciar la revisión de código. Inténtalo de nuevo.",
    review: {
      action: "Revisar cambios",
      title: "Revisión de código",
      running: "Revisando los cambios sin confirmar",
      completed: "Revisión de código completada",
    },
    sendSteer: "Enviar corrección",
    contextUsage: "Contexto {{percent}} % · {{used}} / {{total}}",
    context: {
      folder: "Carpeta de la tarea: {{path}}",
      branch: "Rama de Git: {{branch}}",
      dirty: "Cambios sin confirmar",
      clean: "Árbol de trabajo limpio",
      codex: "Codex {{version}}",
      executable: "Ruta de Codex: {{path}}",
    },
    command: "Comando de terminal",
    commandApproval: "Codex solicita ejecutar un comando",
    commandDetails: "Ver detalles del comando",
    commandAction: {
      read: "Leer {{path}}",
      listFiles: "Enumerar los archivos de {{path}}",
      listCurrentFolder: "Enumerar los archivos de la carpeta actual",
      search: "Buscar «{{query}}» en {{path}}",
      content: "contenido",
      currentFolder: "la carpeta actual",
      unknown: "Ejecutar un comando de terminal",
    },
    commandOutputTruncated:
      "Solo se muestra la parte más reciente de la salida del comando.",
    fileApproval: "Codex solicita modificar archivos",
    approvalsFailed: "No se pudieron cargar las solicitudes pendientes.",
    approvalFailed: "No se pudo enviar tu decisión. Vuelve a intentarlo.",
    approvalTruncated:
      "Se ha truncado una parte de la explicación del comando.",
    questionsFailed: "No se pudieron cargar las preguntas pendientes.",
    questionFailed: "No se pudieron enviar tus respuestas. Inténtalo de nuevo.",
    questionAnswerTooLong:
      "La respuesta es demasiado larga. Acórtala e inténtalo de nuevo.",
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
      highRisk:
        "Esta acción puede enviar, publicar, eliminar, comprar, instalar o autorizar contenido.",
      confirmHighRisk: "He comprobado el destino y confirmo solo esta acción.",
    },
    fileChanges: "Cambios en archivos",
    localFiles: "Cambios de archivos indicados por Codex",
    localPreviewFailed:
      "No se pudo leer el archivo. Es posible que se haya movido o eliminado.",
    localPreviewUnsupported:
      "Este archivo no se puede previsualizar en LinkSense.",
    showInFolder: "Mostrar en la carpeta",
    diff: {
      kind: { add: "Añadido", delete: "Eliminado", update: "Modificado" },
      latest: "Cambios más recientes",
      truncated:
        "El cambio es demasiado grande, por lo que solo se muestra una parte.",
    },
    taskActions: "Acciones de «{{title}}»",
    renameTask: "Cambiar nombre de la tarea",
    renameTaskDescription: "Define un nombre nuevo para esta tarea local.",
    taskName: "Nombre de la tarea",
    deleteTask: "Eliminar tarea",
    deleteTaskDescription:
      "Elimina el historial local de «{{title}}». Esta acción no se puede deshacer.",
    taskActionFailed:
      "No se pudo completar la acción de la tarea. Vuelve a intentarlo.",
    plan: {
      title: "Progreso de la tarea",
      summary: "{{completed}} de {{total}} completados",
      status: {
        pending: "Pendiente",
        inProgress: "En curso",
        completed: "Completado",
      },
    },
    modelUnavailable: "Elige otro modelo para continuar con esta tarea.",
    serverRecovery: {
      title: "No se puede conectar con el servidor",
      description:
        "Comprueba la conexión de red y vuelve a intentarlo. Si ha cambiado la dirección del servidor, actualízala aquí.",
      profileInvalid:
        "No se pudo verificar la instancia de LinkSense guardada. Confirma de nuevo la dirección del servidor o contacta con tu administrador.",
      fixedProfileInvalid:
        "No se pudo verificar la instancia de LinkSense guardada en esta dirección. Si tu administrador la ha sustituido, confirma de nuevo la conexión.",
      reconnect: "Confirmar la conexión con el servidor",
      retrying: "Volviendo a conectar con el servidor…",
    },
    settings: {
      title: "Configuración de escritorio",
      sendShortcut: "Atajo para enviar",
      sendShortcutDefault: "Usar el valor predeterminado de cada tarea",
      sendOnEnter: "Enviar con Intro",
      sendOnModifierEnter: "Enviar con {{key}}+Intro",
      sendShortcutDefaultDescription: "Usa {{key}}+Intro para enviar tareas locales e Intro para enviar tareas en la nube. Mayús+Intro inserta un salto de línea.",
      sendNewlineWithShift: "Pulsa Mayús+Intro para insertar un salto de línea.",
      sendNewlineWithEnter: "Pulsa Intro o Mayús+Intro para insertar un salto de línea.",
      connection: "Conexión con LinkSense",
      instance: "Instancia",
      account: "Cuenta",
      signedIn: "Sesión iniciada",
      server: "Dirección del servidor",
      changeServer: "Cambiar dirección del servidor",
      changeServerOpening: "Abriendo la ventana de conexión con el servidor…",
      changeServerOpenFailed:
        "No se pudo abrir la ventana de conexión con el servidor. Vuelve a intentarlo.",
      models: "Modelos disponibles",
      defaultTaskModel: "Modelo predeterminado para tareas nuevas",
      modelSaveFailed:
        "No se pudo guardar el modelo predeterminado. Vuelve a intentarlo.",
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
    turnError: {
      contextWindow:
        "Se alcanzó el límite de contexto. Acorta la solicitud o inicia una tarea nueva.",
      usageLimit:
        "El modelo seleccionado alcanzó un límite de uso o gasto. Revisa la configuración remota del modelo o inténtalo más tarde.",
      rateLimit:
        "Se enviaron demasiadas solicitudes. Vuelve a intentarlo en un momento.",
      serverOverloaded:
        "El servicio del modelo está ocupado. Inténtalo más tarde o elige otro modelo.",
      modelNotFound:
        "El modelo seleccionado no está disponible. Elige otro en Configuración.",
      unauthorized:
        "La autorización del modelo remoto ha caducado. Inicia sesión de nuevo o revisa la configuración del proveedor.",
      sandbox:
        "El entorno aislado local no pudo completar este paso. Revisa los permisos de la carpeta y envía un turno nuevo.",
      transport:
        "Se interrumpió la conexión con el servicio del modelo. Revisa la red y envía un turno nuevo.",
      requestTooLarge:
        "La solicitud, incluido el historial, es demasiado grande. Usa menos imágenes o imágenes más pequeñas, acorta el mensaje o inicia una tarea nueva.",
      activeTurnNotSteerable:
        "Esta fase en ejecución no admite correcciones. Detenla antes de enviar nuevas instrucciones.",
    },
  },
  "pt-BR": {
    skipToMain: "Ir para o conteúdo principal",
    local: "Neste computador",
    device: "Computador",
    cloud: "Nuvem",
    executionLocation: "Onde executar",
    deviceExecutionDescription:
      "Execute a tarefa neste computador com acesso à pasta escolhida.",
    cloudExecutionDescription:
      "Execute a tarefa no servidor do LinkSense e continue no aplicativo para computador ou na web.",
    cloudHistory: "Tarefas na nuvem",
    cloudEmpty: "Ainda não há tarefas na nuvem.",
    cloudLoadFailed: "Não foi possível carregar as tarefas na nuvem.",
    cloudUnavailable:
      "Este servidor ainda não oferece tarefas na nuvem no aplicativo para computador. Você pode continuar na web.",
    cloudWebOnly: "Abra esta tarefa na web para usar os recursos dela.",
    openCloudInWeb: "Abrir na web",
    localHistory: "Tarefas recentes",
    offlineHistory:
      "A conexão com a nuvem está indisponível. Você pode consultar as conversas salvas neste computador.",
    offlineChooseChat: "Selecione uma conversa local na barra lateral.",
    newLocalTask: "Nova tarefa",
    noLocalTasks: "Ainda não há tarefas.",
    homeTitle: "Entregue o trabalho ao LinkSense",
    homeDescription:
      "Escolha uma pasta local e descreva o resultado que precisa. O LinkSense divide a tarefa, executa o trabalho e informa o progresso.",
    starterTitle: "Comece com uma tarefa",
    starterHint: "Adicionar ao rascunho",
    overview: {
      title: "Visão geral da tarefa",
      close: "Fechar a visão geral da tarefa",
      execution: "Contexto de execução",
    },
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
    searchTasks: "Pesquisar tarefas",
    noFilterMatches: "Nenhuma conversa carregada corresponde ao filtro.",
    localLoadFailed: "Não foi possível carregar as conversas locais.",
    noMessages: "Ainda não há mensagens.",
    openFailed: "Não foi possível abrir o navegador.",
    previewFile: "Pré-visualizar {{name}}",
    codexTitle: {
      missing: "Instale o Codex neste computador",
      outdated: "Atualize o Codex neste computador",
      unavailable: "Não foi possível iniciar o Codex local",
      sandboxUnavailable: "Sandbox do Windows indisponível",
    },
    codexMissingDescription:
      "Siga as instruções oficiais para instalar a CLI do Codex e verifique novamente.",
    codexOutdatedDescription:
      "Versão encontrada: {{current}}. É preciso usar a {{minimum}} ou uma versão posterior. Verifique novamente após atualizar.",
    codexUnavailableDescription:
      "Verifique novamente ou escolha um executável válido da CLI do Codex.",
    codexSandboxUnavailableDescription:
      "As tarefas locais exigem o Windows 11 com suporte a MXC. Instale as atualizações mais recentes do Windows e verifique novamente. Se seu dispositivo for gerenciado, contate a equipe de TI.",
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
      "O histórico fica neste computador. O LinkSense envia ao modelo escolhido as instruções e os resultados de ferramentas necessários para a inferência.",
    approvalMode: "Modo de aprovação do Codex",
    approvalPolicyControl: "Aprovações do Codex: {{mode}}",
    approvalPolicyLabel: "Confirmar se necessário",
    approvalPolicyDescription:
      "Trabalha na pasta selecionada e pede confirmação quando uma ação exige aprovação. Ler ou controlar uma janela exige aprovação separada.",
    approvalSandboxLabel: "Somente no ambiente isolado",
    approvalSandboxDescription:
      "Trabalha na pasta selecionada e bloqueia ações que exigem aprovação. O Computer Use fica indisponível neste modo.",
    approvalModeLocked:
      "Você pode mudar o modo de aprovação da próxima rodada quando a atividade atual terminar.",
    computerUseUnavailable:
      "O Computer Use não está disponível nesta compilação. As ferramentas locais de arquivos e terminal continuam disponíveis.",
    running: "Em execução",
    historyStatus: { running: "Em execução", error: "Erro" },
    submitFailed:
      "Não foi possível iniciar o turno. Confira a conversa e tente novamente.",
    submitUncertain:
      "O resultado deste envio ainda não foi confirmado. O LinkSense verifica o histórico local e não o reenvia automaticamente.",
    submitRetrySafe:
      "Este envio não foi encontrado no histórico local. O rascunho foi mantido e pode ser enviado novamente.",
    checkSubmission: "Verificar envio",
    steerFailed: "Não foi possível enviar a correção. O rascunho foi mantido.",
    stopFailed: "Não foi possível interromper o turno. Tente novamente.",
    promptTooLong: "O texto é muito longo. Encurte-o antes de enviar.",
    imageFailed: "Não foi possível adicionar a imagem. Tente novamente.",
    imageInvalid: "Escolha uma imagem PNG, JPEG, GIF ou WebP.",
    imageTooLarge:
      "A imagem é muito grande. Cada imagem deve ter no máximo 5 MiB.",
    imageLimit: "Você pode adicionar até 4 imagens por vez.",
    imageDimensions:
      "As dimensões da imagem são grandes demais. Recorte-a ou reduza-a para 1.600 × 1.600 pixels ou menos antes de anexá-la.",
    imagesTooLarge:
      "As imagens de uma mensagem podem somar até 8 MiB. Remova algumas imagens ou use versões menores.",
    imageModelUnsupported:
      "O modelo atual não aceita imagens. Escolha outro modelo ou remova as imagens.",
    images: {
      add: "Adicionar imagens",
      attached: "Imagens anexadas",
      remove: "Remover {{name}}",
      drop: "Solte imagens aqui",
      remoteNotice:
        "O conteúdo das imagens é enviado ao modelo remoto selecionado.",
      message_one: "1 imagem enviada",
      message_other: "{{count}} imagens enviadas",
    },
    reviewFailed:
      "Não foi possível iniciar a revisão de código. Tente novamente.",
    review: {
      action: "Revisar alterações",
      title: "Revisão de código",
      running: "Revisando alterações não confirmadas",
      completed: "Revisão de código concluída",
    },
    sendSteer: "Enviar correção",
    contextUsage: "Contexto {{percent}}% · {{used}} / {{total}}",
    context: {
      folder: "Pasta da tarefa: {{path}}",
      branch: "Branch do Git: {{branch}}",
      dirty: "Alterações não confirmadas",
      clean: "Árvore de trabalho limpa",
      codex: "Codex {{version}}",
      executable: "Caminho do Codex: {{path}}",
    },
    command: "Comando do terminal",
    commandApproval: "O Codex solicita executar um comando",
    commandDetails: "Ver detalhes do comando",
    commandAction: {
      read: "Ler {{path}}",
      listFiles: "Listar arquivos em {{path}}",
      listCurrentFolder: "Listar arquivos na pasta atual",
      search: "Pesquisar “{{query}}” em {{path}}",
      content: "conteúdo",
      currentFolder: "a pasta atual",
      unknown: "Executar um comando do terminal",
    },
    commandOutputTruncated:
      "Somente a parte mais recente da saída do comando é exibida.",
    fileApproval: "O Codex solicita alterar arquivos",
    approvalsFailed: "Não foi possível carregar as solicitações pendentes.",
    approvalFailed: "Não foi possível enviar sua decisão. Tente novamente.",
    approvalTruncated:
      "Parte da explicação do comando foi truncada por ser muito longa.",
    questionsFailed: "Não foi possível carregar as perguntas pendentes.",
    questionFailed: "Não foi possível enviar suas respostas. Tente novamente.",
    questionAnswerTooLong:
      "A resposta é longa demais. Encurte-a e tente novamente.",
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
      highRisk:
        "Esta ação pode enviar, publicar, excluir, comprar, instalar ou autorizar algo.",
      confirmHighRisk: "Verifiquei o destino e confirmo apenas esta ação.",
    },
    fileChanges: "Alterações em arquivos",
    localFiles: "Alterações em arquivos relatadas pelo Codex",
    localPreviewFailed:
      "Não foi possível ler o arquivo. Ele pode ter sido movido ou excluído.",
    localPreviewUnsupported:
      "Este arquivo não pode ser visualizado no LinkSense.",
    showInFolder: "Mostrar na pasta",
    diff: {
      kind: { add: "Adicionado", delete: "Excluído", update: "Alterado" },
      latest: "Alterações mais recentes",
      truncated:
        "A alteração é muito grande, portanto apenas parte dela é exibida.",
    },
    taskActions: "Ações de “{{title}}”",
    renameTask: "Renomear tarefa",
    renameTaskDescription: "Defina um novo nome para esta tarefa local.",
    taskName: "Nome da tarefa",
    deleteTask: "Excluir tarefa",
    deleteTaskDescription:
      "Exclua o histórico local de “{{title}}”. Esta ação não pode ser desfeita.",
    taskActionFailed:
      "Não foi possível concluir a ação da tarefa. Tente novamente.",
    plan: {
      title: "Progresso da tarefa",
      summary: "{{completed}} de {{total}} concluídas",
      status: {
        pending: "Pendente",
        inProgress: "Em andamento",
        completed: "Concluída",
      },
    },
    modelUnavailable: "Escolha outro modelo para continuar esta tarefa.",
    serverRecovery: {
      title: "Não foi possível conectar ao servidor",
      description:
        "Verifique a conexão de rede e tente novamente. Se o endereço do servidor mudou, atualize-o aqui.",
      profileInvalid:
        "Não foi possível verificar a instância salva do LinkSense. Confirme o endereço do servidor novamente ou fale com o administrador.",
      fixedProfileInvalid:
        "Não foi possível verificar a instância salva do LinkSense neste endereço. Se o administrador a substituiu, confirme a conexão novamente.",
      reconnect: "Confirmar a conexão com o servidor",
      retrying: "Reconectando ao servidor…",
    },
    settings: {
      title: "Configurações do aplicativo",
      sendShortcut: "Atalho de envio",
      sendShortcutDefault: "Usar o padrão de cada tarefa",
      sendOnEnter: "Enviar com Enter",
      sendOnModifierEnter: "Enviar com {{key}}+Enter",
      sendShortcutDefaultDescription: "Use {{key}}+Enter para enviar tarefas locais e Enter para enviar tarefas na nuvem. Shift+Enter insere uma quebra de linha.",
      sendNewlineWithShift: "Pressione Shift+Enter para inserir uma quebra de linha.",
      sendNewlineWithEnter: "Pressione Enter ou Shift+Enter para inserir uma quebra de linha.",
      connection: "Conexão com o LinkSense",
      instance: "Instância",
      account: "Conta",
      signedIn: "Sessão iniciada",
      server: "Endereço do servidor",
      changeServer: "Alterar endereço do servidor",
      changeServerOpening: "Abrindo a janela de conexão com o servidor…",
      changeServerOpenFailed:
        "Não foi possível abrir a janela de conexão com o servidor. Tente novamente.",
      models: "Modelos disponíveis",
      defaultTaskModel: "Modelo padrão para novas tarefas",
      modelSaveFailed:
        "Não foi possível salvar o modelo padrão. Tente novamente.",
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
    turnError: {
      contextWindow:
        "O limite de contexto foi atingido. Encurte a solicitação ou inicie uma nova tarefa.",
      usageLimit:
        "O modelo selecionado atingiu um limite de uso ou gasto. Verifique as configurações remotas do modelo ou tente mais tarde.",
      rateLimit:
        "Muitas solicitações foram enviadas. Tente novamente em instantes.",
      serverOverloaded:
        "O serviço do modelo está ocupado. Tente mais tarde ou escolha outro modelo.",
      modelNotFound:
        "O modelo selecionado não está disponível. Escolha outro em Configurações.",
      unauthorized:
        "A autorização do modelo remoto expirou. Entre novamente ou verifique as configurações do provedor.",
      sandbox:
        "O ambiente isolado local não concluiu esta etapa. Verifique as permissões da pasta e envie um novo turno.",
      transport:
        "A conexão com o serviço do modelo foi interrompida. Verifique a rede e envie um novo turno.",
      requestTooLarge:
        "A solicitação, incluindo o histórico, é grande demais. Use menos imagens ou imagens menores, encurte a mensagem ou inicie uma nova tarefa.",
      activeTurnNotSteerable:
        "Esta fase em execução não aceita correções. Interrompa-a antes de enviar novas instruções.",
    },
  },
  "fr-FR": {
    skipToMain: "Aller au contenu principal",
    local: "Sur cet ordinateur",
    device: "Ordinateur",
    cloud: "Cloud",
    executionLocation: "Lieu d’exécution",
    deviceExecutionDescription:
      "Exécutez la tâche sur cet ordinateur avec accès au dossier choisi.",
    cloudExecutionDescription:
      "Exécutez la tâche sur le serveur LinkSense et poursuivez-la dans l’application ou sur le Web.",
    cloudHistory: "Tâches dans le cloud",
    cloudEmpty: "Aucune tâche dans le cloud pour le moment.",
    cloudLoadFailed: "Impossible de charger les tâches dans le cloud.",
    cloudUnavailable:
      "Ce serveur ne propose pas encore de tâches dans le cloud dans l’application. Vous pouvez continuer sur le Web.",
    cloudWebOnly:
      "Ouvrez cette tâche sur le Web pour utiliser ses fonctionnalités.",
    openCloudInWeb: "Ouvrir sur le Web",
    localHistory: "Tâches récentes",
    offlineHistory:
      "La connexion au cloud est indisponible. Vous pouvez consulter les conversations enregistrées sur cet ordinateur.",
    offlineChooseChat:
      "Sélectionnez une conversation locale dans la barre latérale.",
    newLocalTask: "Nouvelle tâche",
    noLocalTasks: "Aucune tâche pour le moment.",
    homeTitle: "Confiez le travail à LinkSense",
    homeDescription:
      "Choisissez un dossier local, puis décrivez le résultat attendu. LinkSense décompose la tâche, l’exécute et vous informe de son avancement.",
    starterTitle: "Démarrer avec une tâche",
    starterHint: "Ajouter au brouillon",
    overview: {
      title: "Aperçu de la tâche",
      close: "Fermer l’aperçu de la tâche",
      execution: "Contexte d’exécution",
    },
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
    searchTasks: "Rechercher des tâches",
    noFilterMatches: "Aucune conversation chargée ne correspond.",
    localLoadFailed: "Impossible de charger les conversations locales.",
    noMessages: "Aucun message pour le moment.",
    openFailed: "Impossible d’ouvrir le navigateur.",
    previewFile: "Aperçu de {{name}}",
    codexTitle: {
      missing: "Installez Codex sur cet ordinateur",
      outdated: "Mettez Codex à jour sur cet ordinateur",
      unavailable: "Impossible de démarrer Codex en local",
      sandboxUnavailable: "Bac à sable Windows indisponible",
    },
    codexMissingDescription:
      "Suivez les instructions officielles pour installer la CLI de Codex, puis vérifiez à nouveau.",
    codexOutdatedDescription:
      "Version détectée : {{current}}. La version {{minimum}} ou une version ultérieure est requise. Vérifiez à nouveau après la mise à jour.",
    codexUnavailableDescription:
      "Vérifiez à nouveau ou choisissez un exécutable valide de la CLI de Codex.",
    codexSandboxUnavailableDescription:
      "Les tâches locales nécessitent Windows 11 et la prise en charge de MXC. Installez les dernières mises à jour de Windows, puis vérifiez à nouveau. Si votre appareil est géré par votre organisation, contactez votre administrateur.",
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
      "L’historique reste sur cet ordinateur. LinkSense envoie au modèle choisi les instructions et les résultats d’outils nécessaires à l’inférence.",
    approvalMode: "Mode d’approbation de Codex",
    approvalPolicyControl: "Approbations de Codex : {{mode}}",
    approvalPolicyLabel: "Confirmer si nécessaire",
    approvalPolicyDescription:
      "Travaille dans le dossier sélectionné et demande confirmation si une action l’exige. Lire ou contrôler une fenêtre nécessite une autorisation distincte.",
    approvalSandboxLabel: "Environnement isolé uniquement",
    approvalSandboxDescription:
      "Travaille dans le dossier sélectionné et bloque les actions soumises à approbation. Computer Use est indisponible dans ce mode.",
    approvalModeLocked:
      "Vous pouvez modifier le mode d’approbation du prochain tour dès la fin de l’activité en cours.",
    computerUseUnavailable:
      "Computer Use n’est pas disponible dans cette version. Les outils locaux de fichiers et de terminal restent disponibles.",
    running: "En cours",
    historyStatus: { running: "En cours", error: "Erreur" },
    submitFailed:
      "Impossible de lancer cette étape. Vérifiez la conversation et réessayez.",
    submitUncertain:
      "Le résultat de cet envoi n’est pas encore confirmé. LinkSense vérifie l’historique local et ne le renvoie pas automatiquement.",
    submitRetrySafe:
      "Cet envoi est absent de l’historique local. Le brouillon est conservé et peut être renvoyé.",
    checkSubmission: "Vérifier l’envoi",
    steerFailed:
      "Impossible d’envoyer la correction. Le brouillon a été conservé.",
    stopFailed: "Impossible d’arrêter cette étape. Réessayez.",
    promptTooLong:
      "Le texte est trop long. Raccourcissez-le avant de l’envoyer.",
    imageFailed: "Impossible d’ajouter l’image. Réessayez.",
    imageInvalid: "Choisissez une image PNG, JPEG, GIF ou WebP.",
    imageTooLarge:
      "L’image est trop volumineuse. Chaque image doit faire 5 Mio ou moins.",
    imageLimit: "Vous pouvez ajouter jusqu’à 4 images à la fois.",
    imageDimensions:
      "Les dimensions de l’image sont trop grandes. Recadrez-la ou réduisez-la à 1 600 × 1 600 pixels ou moins avant de la joindre.",
    imagesTooLarge:
      "Les images d’un message sont limitées à 8 Mio au total. Retirez des images ou utilisez des fichiers plus petits.",
    imageModelUnsupported:
      "Le modèle actuel ne prend pas en charge les images. Choisissez un autre modèle ou retirez les images.",
    images: {
      add: "Ajouter des images",
      attached: "Images jointes",
      remove: "Retirer {{name}}",
      drop: "Déposez des images ici",
      remoteNotice:
        "Le contenu des images est envoyé au modèle distant sélectionné.",
      message_one: "1 image envoyée",
      message_other: "{{count}} images envoyées",
    },
    reviewFailed: "Impossible de lancer la revue de code. Réessayez.",
    review: {
      action: "Examiner les modifications",
      title: "Revue de code",
      running: "Examen des modifications non validées",
      completed: "Revue de code terminée",
    },
    sendSteer: "Envoyer la correction",
    contextUsage: "Contexte {{percent}} % · {{used}} / {{total}}",
    context: {
      folder: "Dossier de la tâche : {{path}}",
      branch: "Branche Git : {{branch}}",
      dirty: "Modifications non validées",
      clean: "Arbre de travail propre",
      codex: "Codex {{version}}",
      executable: "Chemin de Codex : {{path}}",
    },
    command: "Commande de terminal",
    commandApproval: "Codex demande à exécuter une commande",
    commandDetails: "Afficher les détails de la commande",
    commandAction: {
      read: "Lire {{path}}",
      listFiles: "Lister les fichiers dans {{path}}",
      listCurrentFolder: "Lister les fichiers du dossier actuel",
      search: "Rechercher « {{query}} » dans {{path}}",
      content: "du contenu",
      currentFolder: "le dossier actuel",
      unknown: "Exécuter une commande de terminal",
    },
    commandOutputTruncated:
      "Seule la partie la plus récente de la sortie est affichée.",
    fileApproval: "Codex demande à modifier des fichiers",
    approvalsFailed: "Impossible de charger les demandes en attente.",
    approvalFailed: "Impossible d’envoyer votre décision. Réessayez.",
    approvalTruncated:
      "Une partie de l’explication de la commande a été tronquée.",
    questionsFailed: "Impossible de charger les questions en attente.",
    questionFailed: "Impossible d’envoyer vos réponses. Réessayez.",
    questionAnswerTooLong:
      "Cette réponse est trop longue. Raccourcissez-la puis réessayez.",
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
      highRisk:
        "Cette action peut envoyer, publier, supprimer, acheter, installer ou autoriser du contenu.",
      confirmHighRisk:
        "J’ai vérifié la cible et je confirme cette action unique.",
    },
    fileChanges: "Modifications de fichiers",
    localFiles: "Modifications de fichiers signalées par Codex",
    localPreviewFailed:
      "Impossible de lire ce fichier. Il a peut-être été déplacé ou supprimé.",
    localPreviewUnsupported:
      "Ce fichier ne peut pas être prévisualisé dans LinkSense.",
    showInFolder: "Afficher dans le dossier",
    diff: {
      kind: { add: "Ajouté", delete: "Supprimé", update: "Modifié" },
      latest: "Dernières modifications",
      truncated:
        "La modification est trop volumineuse. Seule une partie est affichée.",
    },
    taskActions: "Actions pour « {{title}} »",
    renameTask: "Renommer la tâche",
    renameTaskDescription: "Définissez un nouveau nom pour cette tâche locale.",
    taskName: "Nom de la tâche",
    deleteTask: "Supprimer la tâche",
    deleteTaskDescription:
      "Supprimez l’historique local de « {{title}} ». Cette action est irréversible.",
    taskActionFailed:
      "Impossible d’effectuer l’action sur la tâche. Réessayez.",
    plan: {
      title: "Avancement de la tâche",
      summary: "{{completed}} sur {{total}} terminées",
      status: {
        pending: "En attente",
        inProgress: "En cours",
        completed: "Terminée",
      },
    },
    modelUnavailable: "Choisissez un autre modèle pour poursuivre cette tâche.",
    serverRecovery: {
      title: "Impossible de se connecter au serveur",
      description:
        "Vérifiez votre connexion réseau, puis réessayez. Si l’adresse du serveur a changé, mettez-la à jour ici.",
      profileInvalid:
        "Impossible de vérifier l’instance LinkSense enregistrée. Confirmez de nouveau l’adresse du serveur ou contactez votre administrateur.",
      fixedProfileInvalid:
        "Impossible de vérifier l’instance LinkSense enregistrée à cette adresse. Si votre administrateur l’a remplacée, confirmez de nouveau la connexion.",
      reconnect: "Confirmer la connexion au serveur",
      retrying: "Reconnexion au serveur…",
    },
    settings: {
      title: "Paramètres de l’application",
      sendShortcut: "Raccourci d’envoi",
      sendShortcutDefault: "Utiliser le réglage par défaut de chaque tâche",
      sendOnEnter: "Envoyer avec Entrée",
      sendOnModifierEnter: "Envoyer avec {{key}}+Entrée",
      sendShortcutDefaultDescription: "Utilisez {{key}}+Entrée pour envoyer les tâches locales et Entrée pour les tâches dans le cloud. Maj+Entrée insère un saut de ligne.",
      sendNewlineWithShift: "Appuyez sur Maj+Entrée pour insérer un saut de ligne.",
      sendNewlineWithEnter: "Appuyez sur Entrée ou Maj+Entrée pour insérer un saut de ligne.",
      connection: "Connexion à LinkSense",
      instance: "Instance",
      account: "Compte",
      signedIn: "Connecté",
      server: "Adresse du serveur",
      changeServer: "Changer l’adresse du serveur",
      changeServerOpening: "Ouverture de la fenêtre de connexion au serveur…",
      changeServerOpenFailed:
        "Impossible d’ouvrir la fenêtre de connexion au serveur. Réessayez.",
      models: "Modèles disponibles",
      defaultTaskModel: "Modèle par défaut des nouvelles tâches",
      modelSaveFailed:
        "Impossible d’enregistrer le modèle par défaut. Réessayez.",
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
    turnError: {
      contextWindow:
        "La limite de contexte est atteinte. Raccourcissez la demande ou démarrez une nouvelle tâche.",
      usageLimit:
        "Le modèle sélectionné a atteint une limite d’utilisation ou de dépenses. Vérifiez sa configuration distante ou réessayez plus tard.",
      rateLimit:
        "Trop de requêtes ont été envoyées. Réessayez dans quelques instants.",
      serverOverloaded:
        "Le service du modèle est occupé. Réessayez plus tard ou choisissez un autre modèle.",
      modelNotFound:
        "Le modèle sélectionné est indisponible. Choisissez-en un autre dans les réglages.",
      unauthorized:
        "L’autorisation du modèle distant a expiré. Reconnectez-vous ou vérifiez la configuration du fournisseur.",
      sandbox:
        "Le bac à sable local n’a pas pu terminer cette étape. Vérifiez les autorisations du dossier, puis envoyez un nouveau tour.",
      transport:
        "La connexion au service du modèle a été interrompue. Vérifiez le réseau, puis envoyez un nouveau tour.",
      requestTooLarge:
        "La requête, historique compris, est trop volumineuse. Utilisez moins d’images ou des fichiers plus petits, raccourcissez le message ou démarrez une nouvelle tâche.",
      activeTurnNotSteerable:
        "Cette phase en cours n’accepte pas de correction. Arrêtez-la avant d’envoyer de nouvelles instructions.",
    },
  },
  "ja-JP": {
    skipToMain: "メインコンテンツへ移動",
    local: "このコンピューター",
    device: "この端末",
    cloud: "クラウド",
    executionLocation: "実行場所",
    deviceExecutionDescription:
      "この端末で実行し、選択したフォルダーにアクセスします。",
    cloudExecutionDescription:
      "LinkSense サーバーで実行し、デスクトップアプリと Web のどちらからでも同じタスクを続けられます。",
    cloudHistory: "クラウドタスク",
    cloudEmpty: "クラウドタスクはまだありません。",
    cloudLoadFailed: "クラウドタスクを読み込めませんでした。",
    cloudUnavailable:
      "このサーバーはデスクトップアプリのクラウドタスクにまだ対応していません。Web で続けられます。",
    cloudWebOnly: "このタスクの機能を使うには Web で開いてください。",
    openCloudInWeb: "Web で開く",
    localHistory: "最近のタスク",
    offlineHistory:
      "クラウドに接続できません。このコンピューターに保存したチャットを閲覧できます。",
    offlineChooseChat: "サイドバーでローカルのチャットを選択してください。",
    newLocalTask: "新しいタスク",
    noLocalTasks: "タスクはまだありません。",
    homeTitle: "作業を LinkSense に任せる",
    homeDescription:
      "ローカルフォルダーを選び、完成させたい結果を入力してください。LinkSense がタスクを分解し、実行して進捗を報告します。",
    starterTitle: "タスクから始める",
    starterHint: "下書きに追加",
    overview: {
      title: "タスクの概要",
      close: "タスクの概要を閉じる",
      execution: "実行環境",
    },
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
    searchTasks: "タスクを検索",
    noFilterMatches: "読み込み済みの会話に一致するものがありません。",
    localLoadFailed: "ローカルのチャットを読み込めませんでした。",
    noMessages: "メッセージはまだありません。",
    openFailed: "ブラウザーを開けませんでした。",
    previewFile: "{{name}} をプレビュー",
    codexTitle: {
      missing: "このコンピューターに Codex をインストール",
      outdated: "このコンピューターの Codex をアップデート",
      unavailable: "ローカルの Codex を起動できませんでした",
      sandboxUnavailable: "Windows サンドボックスを利用できません",
    },
    codexMissingDescription:
      "公式の手順で Codex CLI をインストールし、再確認してください。",
    codexOutdatedDescription:
      "検出されたバージョンは {{current}} です。{{minimum}} 以降にアップデートし、再確認してください。",
    codexUnavailableDescription:
      "再確認するか、使用できる Codex CLI の実行ファイルを選択してください。",
    codexSandboxUnavailableDescription:
      "ローカルタスクには、MXC に対応した Windows 11 が必要です。Windows を最新版に更新してから再確認してください。組織で管理されている端末の場合は、管理者にお問い合わせください。",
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
      "チャット履歴はこのコンピューターに保存されます。推論に必要なプロンプトとツールの実行結果は、LinkSense 経由で選択したモデルに送信されます。",
    approvalMode: "Codex の承認モード",
    approvalPolicyControl: "Codex の承認モード：{{mode}}",
    approvalPolicyLabel: "必要に応じて確認",
    approvalPolicyDescription:
      "選択したフォルダーで作業し、承認が必要な操作はその都度確認します。ウィンドウの読み取りや操作には別途承認が必要です。",
    approvalSandboxLabel: "サンドボックス内のみ",
    approvalSandboxDescription:
      "選択したフォルダーで作業し、承認が必要な操作はブロックします。このモードでは Computer Use を利用できません。",
    approvalModeLocked:
      "処理が終わると、次のターンの承認モードを切り替えられます。",
    computerUseUnavailable:
      "このビルドでは Computer Use を利用できません。ローカルのファイルツールとターミナルツールは引き続き使用できます。",
    running: "実行中",
    historyStatus: { running: "実行中", error: "エラー" },
    submitFailed:
      "ターンを開始できませんでした。チャットを確認して、もう一度お試しください。",
    submitUncertain:
      "この送信結果はまだ確認できていません。LinkSense はローカル履歴を確認し、自動では再送信しません。",
    submitRetrySafe:
      "この送信はローカル履歴にありません。下書きは保持されているため、再送信できます。",
    checkSubmission: "送信状態を確認",
    steerFailed: "修正指示を送信できませんでした。下書きは保持されています。",
    stopFailed: "ターンを停止できませんでした。もう一度お試しください。",
    promptTooLong: "入力が長すぎます。短くしてから送信してください。",
    imageFailed: "画像を追加できませんでした。もう一度お試しください。",
    imageInvalid: "PNG、JPEG、GIF、または WebP 画像を選択してください。",
    imageTooLarge: "画像が大きすぎます。1 枚あたり 5 MiB 以下にしてください。",
    imageLimit: "一度に追加できる画像は 4 枚までです。",
    imageDimensions:
      "画像のピクセル寸法が大きすぎます。切り抜くか、縦横 1,600 ピクセル以下に縮小してから添付してください。",
    imagesTooLarge:
      "1 件のメッセージに添付できる画像は合計 8 MiB までです。画像を減らすか、ファイルサイズの小さい画像を使用してください。",
    imageModelUnsupported:
      "現在のモデルは画像入力に対応していません。別のモデルを選ぶか、画像を削除してください。",
    images: {
      add: "画像を追加",
      attached: "添付画像",
      remove: "{{name}} を削除",
      drop: "ここに画像をドロップ",
      remoteNotice: "画像の内容は選択したリモートモデルに送信されます。",
      message_one: "画像 1 枚を送信しました",
      message_other: "画像 {{count}} 枚を送信しました",
    },
    reviewFailed:
      "コードレビューを開始できませんでした。もう一度お試しください。",
    review: {
      action: "変更をレビュー",
      title: "コードレビュー",
      running: "未コミットの変更をレビューしています",
      completed: "コードレビューが完了しました",
    },
    sendSteer: "修正指示を送信",
    contextUsage: "コンテキスト {{percent}}% · {{used}} / {{total}}",
    context: {
      folder: "タスクフォルダー：{{path}}",
      branch: "Git ブランチ：{{branch}}",
      dirty: "未コミットの変更あり",
      clean: "作業ツリーはクリーン",
      codex: "Codex {{version}}",
      executable: "Codex のパス：{{path}}",
    },
    command: "ターミナルコマンド",
    commandApproval: "Codex がコマンドの実行を求めています",
    commandDetails: "コマンドの詳細を表示",
    commandAction: {
      read: "{{path}} を読み取る",
      listFiles: "{{path}} のファイル一覧を表示",
      listCurrentFolder: "現在のフォルダーのファイル一覧を表示",
      search: "{{path}} で「{{query}}」を検索",
      content: "内容",
      currentFolder: "現在のフォルダー",
      unknown: "ターミナルコマンドを実行",
    },
    commandOutputTruncated: "コマンド出力の末尾のみを表示しています。",
    fileApproval: "Codex がファイルの変更を求めています",
    approvalsFailed: "保留中の承認リクエストを読み込めませんでした。",
    approvalFailed: "回答を送信できませんでした。もう一度お試しください。",
    approvalTruncated: "コマンドの説明の一部が省略されています。",
    questionsFailed: "回答待ちの質問を読み込めませんでした。",
    questionFailed: "回答を送信できませんでした。もう一度お試しください。",
    questionAnswerTooLong: "回答が長すぎます。短くしてから再送信してください。",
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
      highRisk:
        "この操作は、送信、公開、削除、購入、インストール、または許可を実行する可能性があります。",
      confirmHighRisk:
        "対象を確認し、この 1 回の操作だけを実行することに同意します。",
    },
    fileChanges: "ファイルの変更",
    localFiles: "Codex が報告したファイルの変更",
    localPreviewFailed:
      "ファイルを読み込めませんでした。移動または削除された可能性があります。",
    localPreviewUnsupported:
      "このファイルは LinkSense 内でプレビューできません。",
    showInFolder: "フォルダーで表示",
    diff: {
      kind: { add: "追加", delete: "削除", update: "変更" },
      latest: "最新の変更",
      truncated: "変更が大きいため、一部のみを表示しています。",
    },
    taskActions: "「{{title}}」のタスク操作",
    renameTask: "タスク名を変更",
    renameTaskDescription: "このローカルタスクに新しい名前を設定します。",
    taskName: "タスク名",
    deleteTask: "タスクを削除",
    deleteTaskDescription:
      "「{{title}}」のローカル履歴を削除します。この操作は元に戻せません。",
    taskActionFailed:
      "タスクの操作を完了できませんでした。もう一度お試しください。",
    plan: {
      title: "タスクの進捗",
      summary: "{{total}} 件中 {{completed}} 件完了",
      status: { pending: "未着手", inProgress: "進行中", completed: "完了" },
    },
    modelUnavailable: "このタスクを続けるには、別のモデルを選択してください。",
    serverRecovery: {
      title: "サーバーに接続できません",
      description:
        "ネットワーク接続を確認してから再試行してください。サーバーアドレスが変わった場合は、ここで更新できます。",
      profileInvalid:
        "保存済みの LinkSense インスタンスを確認できませんでした。サーバーアドレスを再確認するか、管理者にお問い合わせください。",
      fixedProfileInvalid:
        "このアドレスに保存されている LinkSense インスタンスを確認できませんでした。管理者がインスタンスを入れ替えた場合は、接続を再確認してください。",
      reconnect: "サーバー接続を確認",
      retrying: "サーバーに再接続しています…",
    },
    settings: {
      title: "デスクトップアプリの設定",
      sendShortcut: "送信ショートカット",
      sendShortcutDefault: "タスクの既定値を使用",
      sendOnEnter: "Enter で送信",
      sendOnModifierEnter: "{{key}}+Enter で送信",
      sendShortcutDefaultDescription: "ローカルタスクは {{key}}+Enter、クラウドタスクは Enter で送信します。Shift+Enter で改行します。",
      sendNewlineWithShift: "Shift+Enter で改行します。",
      sendNewlineWithEnter: "Enter または Shift+Enter で改行します。",
      connection: "LinkSense への接続",
      instance: "インスタンス",
      account: "アカウント",
      signedIn: "ログイン済み",
      server: "サーバーアドレス",
      changeServer: "サーバーアドレスを変更",
      changeServerOpening: "サーバー接続ウィンドウを開いています…",
      changeServerOpenFailed:
        "サーバー接続ウィンドウを開けませんでした。再試行してください。",
      models: "利用可能なモデル",
      defaultTaskModel: "新しいタスクの既定モデル",
      modelSaveFailed: "既定モデルを保存できませんでした。再試行してください。",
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
    turnError: {
      contextWindow:
        "コンテキストの上限に達しました。依頼を短くするか、新しいタスクを開始してください。",
      usageLimit:
        "選択したモデルの使用量または利用上限に達しました。リモートモデルの設定を確認するか、後でもう一度お試しください。",
      rateLimit:
        "リクエストが多すぎます。しばらく待ってからもう一度送信してください。",
      serverOverloaded:
        "モデルサービスが混雑しています。後でもう一度試すか、別のモデルを選択してください。",
      modelNotFound:
        "選択したモデルは利用できません。設定で別のモデルを選択してください。",
      unauthorized:
        "リモートモデルの認証が失効しました。再ログインするか、プロバイダー設定を確認してください。",
      sandbox:
        "ローカルサンドボックスでこの処理を完了できませんでした。フォルダー権限を確認してから、新しいターンを送信してください。",
      transport:
        "モデルサービスとの接続が中断されました。ネットワークを確認してから、新しいターンを送信してください。",
      requestTooLarge:
        "履歴を含むリクエストが大きすぎます。画像の枚数やファイルサイズを減らす、メッセージを短くする、または新しいタスクを開始してください。",
      activeTurnNotSteerable:
        "現在の実行段階では修正指示を受け付けられません。先に停止してから、新しい指示を送信してください。",
    },
  },
} satisfies Record<Locale, typeof zhCN>
