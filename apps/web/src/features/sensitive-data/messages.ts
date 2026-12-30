import type { Locale } from "@linksense/shared"

const en = {
  preferences: "Local processing",
  organization: "Organization data security rules",
  mandatory:
    "These rules apply to everyone. Personal rules can add protection but cannot override them.",
  mode: "Processing mode",
  rules: "Rule engine only",
  classifier: "Local detection model only",
  hybrid: "Rule engine and local detection model",
  local: "Run tasks only on local models",
  localAction: "Local only",
  classifierHelp:
    "The local detection model reads the original text without masking or rule checks. Approved content can be sent unchanged. Sensitive or uncertain tasks stay local.",
  classifierUserDescription:
    "Set detection criteria, choose a local model for tasks and review how your data was handled.",
  rulesHelp:
    "The rule engine checks text. Content it cannot check, such as images, requires an approved local model.",
  hybridHelp:
    "The rule engine masks, blocks or keeps content local first. The local detection model then checks what can be sent externally.",
  localHelp:
    "Only approved local models run tasks. They receive the original content without rule checks, masking or review by a detection model.",
  localUserDescription:
    "Choose a local task model, check web search and public sharing permissions, and review activity.",
  local_search_allowed: "Built-in web search",
  local_share_allowed: "New public shares",
  localSearchHelp:
    "Search terms are sent to the search service without masking. Web search must also be enabled in system settings.",
  localShareHelp:
    "Anyone with the link can view the shared content without masking. Turning this off does not revoke existing links.",
  allowed: "Allowed",
  denied: "Denied",
  rulesOnlyHelp:
    "No local model is configured. Requests that need local processing will be blocked.",
  terms: "Protected terms",
  termsHelp:
    "One per line, at least two characters. Matches parts of text regardless of case.",
  termAction: "When a term matches",
  outbound: "Web searches and new public shares",
  inspect: "Check before allowing",
  deny: "Always deny",
  outboundHelp:
    "Sensitive content, local-only tasks and content that cannot be checked are blocked. This setting does not control other tools’ network access.",
  ruleCount: "Protected terms {{terms}} · Custom rules {{rules}}",
  remaining: "{{seconds}} s left",
  search: "Web search",
  share: "Public share",
  version: "Policy version {{revision}}",
  action_forward: "Allowed",
  action_mask: "Masked",
  action_local: "Processed locally",
  action_blocked: "Blocked",
  action_warn: "Warning",
  outcome_not_sent: "Not sent",
  outcome_unknown: "Delivery unknown",
  outcome_accepted: "Accepted by service",
  outcome_rejected: "Rejected by service",
  reviewModel:
    "The service changed. Verify its address and select it again to approve.",
  manageLinks: "Manage links",
  lifetime: "Link lifetime",
  noExpiry: "No expiry",
  oneDay: "1 day",
  sevenDays: "7 days",
  thirtyDays: "30 days",
  endsAt: "Expires {{time}}",
  revokeLink: "Revoke link",
  revokeConfirm: "Confirm revocation",
  revokeHelp: "Revoking a link stops future access. Saved copies remain.",
  noLinks: "No active links for this task.",
  expired: "Local model selection expired. Submit again and choose a model.",
  unavailable:
    "The required local model is unavailable. Ask an administrator to check the model and service address.",
  policy_changed:
    "The policy changed. Submit the task again to apply the new rules.",
  personalVersion: "Personal rules version {{revision}}",
  model: "Task model",
  source: "Destination",
  outcome: "Delivery status",
  action: "Action",
  personal_revision: "Personal rules version",
  revision: "Policy version",
  masked_count: "Masked values",
  request_id: "Request ID",
  turn_id: "Turn ID",
  title: "Data security",
  keywords: "Privacy, masking, sensitive data, local models",
  adminDescription:
    "Set rules for everyone in your organization. Choose what can be sent to external models, used in web searches or shared publicly.",
  userDescription:
    "Review your organization’s rules, add personal rules, choose a local model and see how your data was handled.",
  enabled: "Enable data security rules",
  saved: "Data security settings saved.",
  enabledHelp:
    "Turning this off stops checks and masking for regular tasks from the next turn. Web searches and new public shares also skip these checks. Local-only tasks stay local.",
  localModels: "Local task models",
  localModelsHelp:
    "Select models on your trusted network that can run tasks locally.",
  noModels: "Add a conversation model in Model settings first.",
  defaultModel: "Default local task model",
  systemDefault: "Use the administrator’s default",
  chooseDefault: "Choose a default local task model",
  timing: "When to check",
  atTurnStart: "At the start of each turn",
  atTurnStartHelp:
    "Check the start of the turn and check again for tool results. Other requests may reuse the decision for this turn.",
  everyRequest: "Before each request to an external model",
  everyRequestHelp:
    "Check the content before each external request, including information read during a task. Tasks may take longer.",
  decisionModel: "Local detection model",
  detectionPrompt: "Custom detection prompt",
  organizationPromptHelp:
    "Describe extra data to protect for everyone in your organization. This field is optional.",
  personalPromptHelp:
    "Describe extra data to protect in your tasks, such as internal project codenames. Leave blank to use the organization-wide rules.",
  endpoint: "Local detection service URL",
  endpointHelp:
    "Use a trusted local detection service within your organization. Only System One compatible interfaces are supported.",
  modelId: "Local detection model ID",
  key: "API_KEY",
  keySaved:
    "An API key is saved. Leave this blank to keep it for the same service and model.",
  keyOptional: "Enter the API key if required by the local detection service.",
  invalidSettings:
    "Check the rules and the models and services required for this mode.",
  disabled:
    "Your administrator has turned off data security rules. Your personal settings are saved but inactive. Local-only tasks still use local models.",
  selection: "When a task needs a local model",
  ask: "Ask every time",
  askHelp: "Choose a model the first time each task needs local processing.",
  useDefault: "Use the default model",
  useDefaultHelp:
    "Use your preferred model, or the administrator’s default if yours is unavailable.",
  dialogTitle: "Choose a local model",
  dialogDescription: "Choose an approved local model to continue this task.",
  remember: "Remember my choice for future tasks",
  choose: "Continue with this model",
  later: "Choose later",
  processingLocally: "Local · {{model}}",
  switchLocalModel: "Switch local model. Currently using {{model}}",
  nextTurnLocalModel: "The next turn will use {{model}}",
  localModelNoticeTitle: "This task requires a local model",
  switchedToLocalModel: "Switched to the local model {{model}}",
  hideLocalModelNotice: "Don’t show again",
}

export const sensitiveDataMessages = {
  "en-US": en,
  "zh-CN": {
    preferences: "本地处理",
    organization: "组织数据安全规则",
    mandatory:
      "组织规则适用于所有成员。个人规则可以加强保护，不能取消组织要求。",
    mode: "处理方式",
    rules: "仅规则引擎检测",
    classifier: "仅用本地大模型检测",
    hybrid: "规则引擎与本地大模型联合检测",
    local: "仅用本地大模型执行任务",
    localAction: "仅本地处理",
    classifierHelp:
      "本地检测模型直接读取未脱敏的原文，判定通过后可原样外发。此模式不执行组织和个人的脱敏或拦截规则。敏感或无法判定的任务转为本地处理。",
    classifierUserDescription:
      "补充需要检测的敏感信息类型，选择本地任务模型并查看处理记录。",
    rulesHelp:
      "由规则引擎检查文本。图片等无法检测的内容需由获准的本地模型处理。",
    hybridHelp:
      "先由规则引擎执行脱敏、拦截或转为本地处理，再由本地检测模型判定其余内容能否外发。",
    localHelp:
      "任务只由获准的本地大模型执行，直接处理原文，不做规则检测或脱敏，也不调用检测模型。",
    localUserDescription:
      "选择本地任务模型，查看网页搜索和公开分享权限及处理记录。",
    local_search_allowed: "内置网页搜索",
    local_share_allowed: "新建公开分享",
    localSearchHelp:
      "开启后，搜索词将原样发送给搜索服务。系统设置中也需启用网页搜索。",
    localShareHelp:
      "开启后，任何获得链接的人都能看到分享内容的原文。关闭后，已有链接仍然有效。",
    allowed: "允许",
    denied: "禁止",
    rulesOnlyHelp: "尚未配置本地模型。需要本地处理时，任务将暂停发送。",
    terms: "组织敏感词",
    termsHelp: "每行一个，至少两个字符。匹配文本中的片段，不区分大小写。",
    termAction: "命中敏感词时",
    outbound: "网页搜索与新建公开分享",
    inspect: "检查后放行",
    deny: "一律禁止",
    outboundHelp:
      "敏感内容、仅限本地处理的任务和无法完成检测的内容均禁止外发。此设置不控制其他工具的网络访问。",
    ruleCount: "敏感词 {{terms}} 个，自定义规则 {{rules}} 条",
    remaining: "还剩 {{seconds}} 秒",
    search: "网页搜索",
    share: "公开分享",
    version: "策略版本 {{revision}}",
    action_forward: "允许",
    action_mask: "脱敏",
    action_local: "本地处理",
    action_blocked: "已拦截",
    action_warn: "警告",
    outcome_not_sent: "未发送",
    outcome_unknown: "发送结果未知",
    outcome_accepted: "服务已接收",
    outcome_rejected: "服务已拒绝",
    reviewModel: "服务地址已更改，核对地址后重新勾选才能使用。",
    manageLinks: "管理链接",
    lifetime: "链接有效期",
    noExpiry: "长期有效",
    oneDay: "1 天",
    sevenDays: "7 天",
    thirtyDays: "30 天",
    endsAt: "{{time}} 到期",
    revokeLink: "撤回链接",
    revokeConfirm: "确认撤回",
    revokeHelp: "撤回后无法再通过此链接访问。已保存的副本不会被删除。",
    noLinks: "此任务没有有效的分享链接。",
    expired: "选择本地模型已超时。请重新提交任务并及时选择。",
    unavailable: "所需的本地模型不可用。请联系管理员核对模型和服务地址。",
    policy_changed: "保护规则已更新。请重新提交任务以应用新规则。",
    personalVersion: "个人规则版本 {{revision}}",
    model: "任务模型",
    source: "使用场景",
    outcome: "发送结果",
    action: "处理方式",
    personal_revision: "个人规则版本",
    revision: "组织策略版本",
    masked_count: "脱敏数量",
    request_id: "请求编号",
    turn_id: "任务轮次编号",
    title: "数据安全",
    keywords: "隐私保护、脱敏、敏感数据、本地模型",
    adminDescription:
      "为所有成员设置数据安全规则，决定哪些内容可以发送给外部模型、用于网页搜索或公开分享。",
    userDescription:
      "了解组织规则，设置个人规则和本地模型偏好，查看数据处理记录。",
    enabled: "启用数据安全规则",
    saved: "数据安全设置已保存。",
    enabledHelp:
      "关闭后，普通任务从下一轮起跳过敏感数据检测和脱敏。网页搜索和新建公开分享也会跳过检测。已限定本地处理的任务仍使用本地模型。",
    localModels: "本地任务模型",
    localModelsHelp: "请选择部署在可信网络内、可用于执行任务的模型。",
    noModels: "请先在模型设置中添加对话模型。",
    defaultModel: "默认本地任务模型",
    systemDefault: "使用管理员设置的默认模型",
    chooseDefault: "请选择默认本地任务模型",
    timing: "检测时机",
    atTurnStart: "每轮开始前",
    atTurnStartHelp:
      "检查本轮开始时的内容。工具返回结果时会再次判定，其他后续请求可能沿用本轮结论。",
    everyRequest: "每次发送给外部模型前",
    everyRequestHelp:
      "每次发送前都检查内容，包括任务运行中读取的新资料。任务可能需要更长时间。",
    decisionModel: "本地检测模型",
    detectionPrompt: "自定义检测提示词",
    organizationPromptHelp: "补充组织内所有用户都需要保护的数据。此项可留空。",
    personalPromptHelp:
      "补充你希望在自己的任务中保护的数据，例如项目内部代号。留空时沿用全站规则。",
    endpoint: "本地检测模型服务地址",
    endpointHelp:
      "请使用组织内可信的本地检测服务。仅支持 System One 兼容接口。",
    modelId: "本地检测模型 ID",
    key: "API_KEY",
    keySaved: "已保存 API_KEY。服务和模型相同时，留空即可保留原密钥。",
    keyOptional: "如果本地检测服务要求提供 API_KEY，请填写。",
    invalidSettings: "请核对规则和所选模式需要的本地模型及判定服务。",
    disabled:
      "管理员已关闭数据安全规则。你的个人设置已保留，暂不生效。已限定本地处理的任务仍使用本地模型。",
    selection: "任务需要使用本地模型时",
    ask: "每次询问",
    askHelp: "每个任务首次需要本地处理时，由你选择模型。",
    useDefault: "使用默认模型",
    useDefaultHelp:
      "优先使用你的默认模型。该模型不可用时，使用管理员设置的默认模型。",
    dialogTitle: "选择本地模型",
    dialogDescription: "请选择获准的本地模型继续执行任务。",
    remember: "以后记住这个选择",
    choose: "使用此模型继续",
    later: "稍后选择",
    processingLocally: "本地 · {{model}}",
    switchLocalModel: "切换本地模型，当前使用 {{model}}",
    nextTurnLocalModel: "下一轮使用 {{model}}",
    localModelNoticeTitle: "此任务需由本地模型执行",
    switchedToLocalModel: "已切换到本地模型 {{model}}",
    hideLocalModelNotice: "以后不再提示",
  },
  "es-ES": {
    preferences: "Procesamiento local",
    organization: "Reglas de seguridad de datos de la organización",
    mandatory:
      "Estas reglas se aplican a todos. Las reglas personales pueden reforzarlas sin anularlas.",
    mode: "Modo de procesamiento",
    rules: "Solo motor de reglas",
    classifier: "Solo modelo de detección local",
    hybrid: "Motor de reglas y modelo de detección local",
    local: "Ejecutar tareas solo con modelos locales",
    localAction: "Solo local",
    classifierHelp:
      "El modelo de detección local lee el texto original sin aplicar reglas ni enmascararlo. El contenido aprobado puede enviarse sin cambios. Las tareas sensibles o dudosas se procesan en local.",
    classifierUserDescription:
      "Añade criterios de detección, elige un modelo local para las tareas y revisa cómo se trataron tus datos.",
    rulesHelp:
      "El motor de reglas comprueba el texto. Las imágenes y otros contenidos que no puede comprobar requieren un modelo local autorizado.",
    hybridHelp:
      "El motor de reglas enmascara, bloquea o deriva el contenido al procesamiento local. El modelo de detección local decide qué se puede enviar al exterior.",
    localHelp:
      "Solo los modelos locales autorizados ejecutan las tareas. Reciben el contenido original sin aplicar reglas, enmascararlo ni consultar el modelo de detección.",
    localUserDescription:
      "Elige el modelo local para las tareas, consulta los permisos de búsqueda web y de uso compartido público y revisa la actividad.",
    local_search_allowed: "Búsqueda web integrada",
    local_share_allowed: "Nuevos enlaces públicos",
    localSearchHelp:
      "Los términos de búsqueda se envían al servicio sin enmascarar. También debes activar la búsqueda web en los ajustes del sistema.",
    localShareHelp:
      "Cualquiera que tenga el enlace podrá ver el contenido original compartido. Desactivar esta opción no revoca los enlaces existentes.",
    allowed: "Permitido",
    denied: "Prohibido",
    rulesOnlyHelp:
      "No hay modelo local. Las solicitudes que necesiten procesamiento local se bloquearán.",
    terms: "Términos protegidos",
    termsHelp:
      "Uno por línea, mínimo dos caracteres. Coincide con fragmentos sin distinguir mayúsculas y minúsculas.",
    termAction: "Al detectar un término",
    outbound: "Búsquedas web y nuevos enlaces públicos",
    inspect: "Comprobar antes de permitir",
    deny: "Denegar siempre",
    outboundHelp:
      "Se bloquean los datos sensibles, las tareas restringidas al ámbito local y el contenido que no se puede verificar. Este ajuste no controla el acceso a la red de otras herramientas.",
    ruleCount: "Términos protegidos {{terms}} · Reglas propias {{rules}}",
    remaining: "Quedan {{seconds}} s",
    search: "Búsqueda web",
    share: "Enlace público",
    version: "Versión de política {{revision}}",
    action_forward: "Permitido",
    action_mask: "Enmascarado",
    action_local: "Procesamiento local",
    action_blocked: "Bloqueado",
    action_warn: "Aviso",
    outcome_not_sent: "Sin enviar",
    outcome_unknown: "Entrega desconocida",
    outcome_accepted: "Aceptado por el servicio",
    outcome_rejected: "Rechazado por el servicio",
    reviewModel:
      "El servicio cambió. Verifica la dirección y vuelve a seleccionarlo para autorizarlo.",
    manageLinks: "Gestionar enlaces",
    lifetime: "Duración del enlace",
    noExpiry: "Sin caducidad",
    oneDay: "1 día",
    sevenDays: "7 días",
    thirtyDays: "30 días",
    endsAt: "Caduca el {{time}}",
    revokeLink: "Revocar enlace",
    revokeConfirm: "Confirmar revocación",
    revokeHelp:
      "La revocación impide el acceso futuro. Las copias guardadas se conservan.",
    noLinks: "No hay enlaces activos para esta tarea.",
    expired:
      "Se agotó el plazo. Vuelve a enviar la tarea y elige un modelo local.",
    unavailable:
      "El modelo local necesario no está disponible. Pide al administrador que revise el modelo y la dirección del servicio.",
    policy_changed:
      "La política cambió. Vuelve a enviar la tarea para aplicar las nuevas reglas.",
    personalVersion: "Versión de reglas personales {{revision}}",
    model: "Modelo de la tarea",
    source: "Destino",
    outcome: "Estado del envío",
    action: "Acción",
    personal_revision: "Versión de reglas personales",
    revision: "Versión de política",
    masked_count: "Valores enmascarados",
    request_id: "ID de solicitud",
    turn_id: "ID del turno",
    title: "Seguridad de los datos",
    keywords: "Privacidad, enmascaramiento, datos sensibles, modelos locales",
    adminDescription:
      "Define reglas para toda la organización. Elige qué contenido se puede enviar a modelos externos, usar en búsquedas web o compartir públicamente.",
    userDescription:
      "Consulta las reglas de la organización, añade las tuyas, elige un modelo local y revisa cómo se trataron tus datos.",
    enabled: "Activar las reglas de seguridad de los datos",
    saved: "Se han guardado los ajustes de seguridad de los datos.",
    enabledHelp:
      "Al desactivarlas, las tareas normales omiten la detección y el enmascaramiento a partir del siguiente turno. Las búsquedas web y los nuevos enlaces públicos también omiten estos controles. Las tareas restringidas a modelos locales siguen en local.",
    localModels: "Modelos locales para tareas",
    localModelsHelp:
      "Selecciona los modelos de tu red de confianza que podrán ejecutar tareas en local.",
    noModels:
      "Añade primero un modelo de conversación en la configuración de modelos.",
    defaultModel: "Modelo local predeterminado para tareas",
    systemDefault: "Usar el modelo predeterminado del administrador",
    chooseDefault: "Elige un modelo local predeterminado para tareas",
    timing: "Cuándo comprobar",
    atTurnStart: "Al inicio de cada turno",
    atTurnStartHelp:
      "Comprueba el inicio del turno y los resultados de herramientas. Otras solicitudes pueden reutilizar la decisión del turno.",
    everyRequest: "Antes de cada solicitud a un modelo externo",
    everyRequestHelp:
      "Comprueba el contenido antes de cada solicitud externa, incluida la información obtenida durante la tarea. La tarea puede tardar más.",
    decisionModel: "Modelo de detección local",
    detectionPrompt: "Instrucciones de detección personalizadas",
    organizationPromptHelp:
      "Indica qué otros datos deben protegerse en toda la organización. Puedes dejar este campo vacío.",
    personalPromptHelp:
      "Indica qué otros datos quieres proteger en tus tareas, como los nombres en clave de proyectos. Si dejas el campo vacío, se aplicarán las reglas de la organización.",
    endpoint: "URL del servicio de detección local",
    endpointHelp:
      "Usa un servicio de detección local de confianza de tu organización. Solo se admiten interfaces compatibles con System One.",
    modelId: "ID del modelo de detección local",
    key: "API_KEY",
    keySaved:
      "Hay una clave de API guardada. Deja el campo vacío para conservarla con el mismo servicio y modelo.",
    keyOptional:
      "Introduce la clave de API si el servicio de detección local la requiere.",
    invalidSettings:
      "Comprueba las reglas, los modelos y los servicios necesarios para este modo.",
    disabled:
      "El administrador ha desactivado las reglas de seguridad de los datos. Tus ajustes personales se conservan, pero no se aplican. Las tareas restringidas a modelos locales siguen usando esos modelos.",
    selection: "Cuando una tarea necesite un modelo local",
    ask: "Preguntar siempre",
    askHelp:
      "Elige un modelo la primera vez que cada tarea se deba procesar localmente.",
    useDefault: "Usar el modelo predeterminado",
    useDefaultHelp:
      "Usa tu modelo preferido. Si no está disponible, se usa el predeterminado del administrador.",
    dialogTitle: "Elige un modelo local",
    dialogDescription:
      "Elige un modelo local autorizado para continuar la tarea.",
    remember: "Recordar mi elección en futuras tareas",
    choose: "Continuar con este modelo",
    later: "Elegir más tarde",
    processingLocally: "Local · {{model}}",
    switchLocalModel: "Cambiar el modelo local. Actualmente se usa {{model}}",
    nextTurnLocalModel: "El próximo turno usará {{model}}",
    localModelNoticeTitle: "Esta tarea requiere un modelo local",
    switchedToLocalModel: "Se cambió al modelo local {{model}}",
    hideLocalModelNotice: "No volver a mostrar",
  },
  "pt-BR": {
    preferences: "Processamento local",
    organization: "Regras de segurança de dados da organização",
    mandatory:
      "As regras valem para todos. Regras pessoais podem reforçá-las, sem anulá-las.",
    mode: "Modo de processamento",
    rules: "Apenas o mecanismo de regras",
    classifier: "Apenas o modelo local de detecção",
    hybrid: "Mecanismo de regras e modelo local de detecção",
    local: "Executar tarefas apenas com modelos locais",
    localAction: "Somente local",
    classifierHelp:
      "O modelo local de detecção lê o texto original sem aplicar regras nem mascarar dados. O conteúdo aprovado pode ser enviado sem alterações. Tarefas sensíveis ou com resultado incerto ficam no ambiente local.",
    classifierUserDescription:
      "Adicione critérios de detecção, escolha um modelo local para as tarefas e veja como seus dados foram tratados.",
    rulesHelp:
      "O mecanismo de regras verifica o texto. Imagens e outros conteúdos que ele não consegue verificar exigem um modelo local aprovado.",
    hybridHelp:
      "O mecanismo de regras mascara, bloqueia ou encaminha o conteúdo para processamento local. O modelo local de detecção decide o que pode ser enviado para fora da organização.",
    localHelp:
      "Somente modelos locais aprovados executam as tarefas. Eles recebem o conteúdo original sem verificação por regras, mascaramento ou análise pelo modelo de detecção.",
    localUserDescription:
      "Escolha um modelo local para as tarefas, confira as permissões de pesquisa na web e compartilhamento público e consulte o histórico.",
    local_search_allowed: "Pesquisa integrada na web",
    local_share_allowed: "Novos links públicos",
    localSearchHelp:
      "Os termos de pesquisa são enviados ao serviço sem mascaramento. A pesquisa na web também precisa estar ativa nas configurações do sistema.",
    localShareHelp:
      "Qualquer pessoa com o link poderá ver o conteúdo original compartilhado. Desativar esta opção não revoga os links existentes.",
    allowed: "Permitido",
    denied: "Proibido",
    rulesOnlyHelp:
      "Nenhum modelo local configurado. Solicitações que exigem processamento local serão bloqueadas.",
    terms: "Termos protegidos",
    termsHelp:
      "Um por linha, no mínimo dois caracteres. Busca trechos sem diferenciar maiúsculas de minúsculas.",
    termAction: "Ao detectar um termo",
    outbound: "Pesquisas na web e novos compartilhamentos públicos",
    inspect: "Verificar antes de permitir",
    deny: "Sempre bloquear",
    outboundHelp:
      "Conteúdos sensíveis ou que não podem ser verificados e tarefas restritas ao ambiente local são bloqueados. Esta configuração não controla o acesso à rede de outras ferramentas.",
    ruleCount: "Termos protegidos {{terms}} · Regras próprias {{rules}}",
    remaining: "Restam {{seconds}} s",
    search: "Pesquisa na web",
    share: "Compartilhamento público",
    version: "Versão da política {{revision}}",
    action_forward: "Permitido",
    action_mask: "Mascarado",
    action_local: "Processamento local",
    action_blocked: "Bloqueado",
    action_warn: "Aviso",
    outcome_not_sent: "Não enviado",
    outcome_unknown: "Entrega desconhecida",
    outcome_accepted: "Aceito pelo serviço",
    outcome_rejected: "Recusado pelo serviço",
    reviewModel:
      "O serviço mudou. Confira o endereço e marque novamente para aprovar.",
    manageLinks: "Gerenciar links",
    lifetime: "Validade do link",
    noExpiry: "Sem prazo",
    oneDay: "1 dia",
    sevenDays: "7 dias",
    thirtyDays: "30 dias",
    endsAt: "Expira em {{time}}",
    revokeLink: "Revogar link",
    revokeConfirm: "Confirmar revogação",
    revokeHelp: "A revogação impede novos acessos. Cópias salvas permanecem.",
    noLinks: "Não há links ativos para esta tarefa.",
    expired:
      "A escolha do modelo expirou. Reenvie a tarefa e escolha um modelo local.",
    unavailable:
      "O modelo local necessário está indisponível. Peça ao administrador para conferir o modelo e o endereço.",
    policy_changed:
      "As regras mudaram. Reenvie a tarefa para aplicar as novas regras.",
    personalVersion: "Versão das regras pessoais {{revision}}",
    model: "Modelo da tarefa",
    source: "Destino",
    outcome: "Estado do envio",
    action: "Ação",
    personal_revision: "Versão das regras pessoais",
    revision: "Versão da política",
    masked_count: "Valores mascarados",
    request_id: "ID da solicitação",
    turn_id: "ID do turno",
    title: "Segurança dos dados",
    keywords: "Privacidade, mascaramento, dados sensíveis, modelos locais",
    adminDescription:
      "Defina regras para toda a organização. Escolha o que pode ser enviado a modelos externos, usado em pesquisas na web ou compartilhado publicamente.",
    userDescription:
      "Consulte as regras da organização, adicione as suas, escolha um modelo local e veja como seus dados foram tratados.",
    enabled: "Ativar regras de segurança dos dados",
    saved: "Configurações de segurança dos dados salvas.",
    enabledHelp:
      "Ao desativar as regras, as tarefas comuns deixam de detectar e mascarar dados a partir da próxima rodada. Pesquisas na web e novos compartilhamentos públicos também deixam de passar por essas verificações. Tarefas restritas a modelos locais continuam locais.",
    localModels: "Modelos locais para tarefas",
    localModelsHelp:
      "Selecione os modelos da sua rede confiável que podem executar tarefas localmente.",
    noModels:
      "Primeiro, adicione um modelo de conversa nas configurações de modelos.",
    defaultModel: "Modelo local padrão para tarefas",
    systemDefault: "Usar o modelo padrão do administrador",
    chooseDefault: "Escolha um modelo local padrão para tarefas",
    timing: "Quando verificar",
    atTurnStart: "No início de cada rodada",
    atTurnStartHelp:
      "Verifique no início do turno e ao receber resultados de ferramentas. Outras solicitações podem reutilizar a decisão do turno.",
    everyRequest: "Antes de cada solicitação a um modelo externo",
    everyRequestHelp:
      "Verifica o conteúdo antes de cada solicitação externa, incluindo informações lidas durante a tarefa. A execução pode demorar mais.",
    decisionModel: "Modelo local de detecção",
    detectionPrompt: "Instruções de detecção personalizadas",
    organizationPromptHelp:
      "Acrescente dados que devem ser protegidos em toda a organização. Este campo é opcional.",
    personalPromptHelp:
      "Acrescente dados que deseja proteger nas suas tarefas, como codinomes de projetos. Se deixar em branco, serão aplicadas as regras da organização.",
    endpoint: "URL do serviço local de detecção",
    endpointHelp:
      "Use um serviço local de detecção confiável da sua organização. Apenas interfaces compatíveis com System One são aceitas.",
    modelId: "ID do modelo local de detecção",
    key: "API_KEY",
    keySaved:
      "Uma chave de API está salva. Deixe o campo em branco para mantê-la no mesmo serviço e modelo.",
    keyOptional:
      "Informe a chave de API se o serviço local de detecção exigir.",
    invalidSettings:
      "Confira as regras, os modelos e os serviços exigidos pelo modo selecionado.",
    disabled:
      "O administrador desativou as regras de segurança dos dados. Suas configurações pessoais ficam salvas, mas não se aplicam. Tarefas restritas a modelos locais continuam usando esses modelos.",
    selection: "Quando uma tarefa precisar de um modelo local",
    ask: "Perguntar sempre",
    askHelp:
      "Escolha um modelo na primeira vez que cada tarefa precisar ser processada localmente.",
    useDefault: "Usar o modelo padrão",
    useDefaultHelp:
      "Usa o modelo que você preferir. Se ele estiver indisponível, usa o padrão do administrador.",
    dialogTitle: "Escolha um modelo local",
    dialogDescription:
      "Escolha um modelo local aprovado para continuar a tarefa.",
    remember: "Lembrar minha escolha para tarefas futuras",
    choose: "Continuar com este modelo",
    later: "Escolher mais tarde",
    processingLocally: "Local · {{model}}",
    switchLocalModel: "Trocar o modelo local. O modelo atual é {{model}}",
    nextTurnLocalModel: "A próxima rodada usará {{model}}",
    localModelNoticeTitle: "Esta tarefa requer um modelo local",
    switchedToLocalModel: "O modelo local {{model}} está em uso",
    hideLocalModelNotice: "Não mostrar novamente",
  },
  "fr-FR": {
    preferences: "Traitement local",
    organization: "Règles de sécurité des données de l’organisation",
    mandatory:
      "Ces règles s’appliquent à tous. Les règles personnelles peuvent les renforcer sans les annuler.",
    mode: "Mode de traitement",
    rules: "Moteur de règles uniquement",
    classifier: "Modèle de détection local uniquement",
    hybrid: "Moteur de règles et modèle de détection local",
    local: "Exécuter les tâches uniquement avec des modèles locaux",
    localAction: "Local uniquement",
    classifierHelp:
      "Le modèle de détection local lit le texte original sans masquage ni application des règles. Le contenu autorisé peut être envoyé tel quel. En cas de données sensibles ou de doute, la tâche reste locale.",
    classifierUserDescription:
      "Ajoutez des critères de détection, choisissez un modèle local pour vos tâches et consultez l’historique du traitement de vos données.",
    rulesHelp:
      "Le moteur de règles vérifie le texte. Les images et les autres contenus qu’il ne peut pas vérifier nécessitent un modèle local autorisé.",
    hybridHelp:
      "Le moteur de règles masque, bloque ou réserve le contenu au traitement local. Le modèle de détection local détermine ensuite ce qui peut être envoyé à l’extérieur.",
    localHelp:
      "Seuls les modèles locaux approuvés exécutent les tâches. Ils reçoivent le contenu d’origine sans vérification par les règles, masquage ni analyse par le modèle de détection.",
    localUserDescription:
      "Choisissez un modèle local pour vos tâches, consultez les autorisations de recherche web et de partage public, puis vérifiez l’historique.",
    local_search_allowed: "Recherche web intégrée",
    local_share_allowed: "Nouveaux liens publics",
    localSearchHelp:
      "Les termes de recherche sont transmis au service sans masquage. La recherche web doit aussi être activée dans les paramètres système.",
    localShareHelp:
      "Toute personne disposant du lien peut voir le contenu partagé sans masquage. Désactiver cette option ne révoque pas les liens existants.",
    allowed: "Autorisé",
    denied: "Interdit",
    rulesOnlyHelp:
      "Aucun modèle local configuré. Les demandes nécessitant un traitement local seront bloquées.",
    terms: "Termes protégés",
    termsHelp:
      "Un par ligne, deux caractères minimum. Recherche par fragment sans distinction de casse.",
    termAction: "En cas de correspondance",
    outbound: "Recherches web et nouveaux partages publics",
    inspect: "Vérifier avant d’autoriser",
    deny: "Toujours refuser",
    outboundHelp:
      "Les contenus sensibles ou impossibles à vérifier et les tâches réservées au traitement local sont bloqués. Ce réglage ne contrôle pas l’accès au réseau des autres outils.",
    ruleCount: "Termes protégés {{terms}} · Règles personnalisées {{rules}}",
    remaining: "Encore {{seconds}} s",
    search: "Recherche web",
    share: "Partage public",
    version: "Version de la politique {{revision}}",
    action_forward: "Autorisé",
    action_mask: "Masqué",
    action_local: "Traitement local",
    action_blocked: "Bloqué",
    action_warn: "Avertissement",
    outcome_not_sent: "Non envoyé",
    outcome_unknown: "Envoi incertain",
    outcome_accepted: "Accepté par le service",
    outcome_rejected: "Refusé par le service",
    reviewModel:
      "Le service a changé. Vérifiez son adresse et sélectionnez-le à nouveau pour l’autoriser.",
    manageLinks: "Gérer les liens",
    lifetime: "Durée du lien",
    noExpiry: "Sans expiration",
    oneDay: "1 jour",
    sevenDays: "7 jours",
    thirtyDays: "30 jours",
    endsAt: "Expire le {{time}}",
    revokeLink: "Révoquer le lien",
    revokeConfirm: "Confirmer la révocation",
    revokeHelp:
      "La révocation bloque les accès futurs. Les copies enregistrées restent disponibles.",
    noLinks: "Aucun lien actif pour cette tâche.",
    expired:
      "Le délai de sélection a expiré. Relancez la tâche et choisissez un modèle local.",
    unavailable:
      "Le modèle local requis est indisponible. Demandez à un administrateur de vérifier le modèle et son adresse.",
    policy_changed:
      "Les règles ont changé. Relancez la tâche pour appliquer les nouvelles règles.",
    personalVersion: "Version des règles personnelles {{revision}}",
    model: "Modèle de la tâche",
    source: "Destination",
    outcome: "État de l’envoi",
    action: "Décision",
    personal_revision: "Version des règles personnelles",
    revision: "Version de la politique",
    masked_count: "Valeurs masquées",
    request_id: "Identifiant de la demande",
    turn_id: "Identifiant du tour",
    title: "Sécurité des données",
    keywords: "Confidentialité, masquage, données sensibles, modèles locaux",
    adminDescription:
      "Définissez des règles pour toute l’organisation. Choisissez quels contenus peuvent être envoyés à des modèles externes, utilisés dans des recherches web ou partagés publiquement.",
    userDescription:
      "Consultez les règles de votre organisation, ajoutez les vôtres, choisissez un modèle local et vérifiez comment vos données ont été traitées.",
    enabled: "Activer les règles de sécurité des données",
    saved: "Paramètres de sécurité des données enregistrés.",
    enabledHelp:
      "Si vous désactivez ces règles, la détection et le masquage cessent dès le prochain tour des tâches ordinaires. Les recherches web et les nouveaux partages publics échappent aussi à ces contrôles. Les tâches limitées au traitement local le restent.",
    localModels: "Modèles locaux pour les tâches",
    localModelsHelp:
      "Choisissez les modèles de votre réseau de confiance autorisés à exécuter les tâches en local.",
    noModels:
      "Ajoutez d’abord un modèle de conversation dans les paramètres des modèles.",
    defaultModel: "Modèle local par défaut pour les tâches",
    systemDefault: "Utiliser le modèle par défaut de l’administrateur",
    chooseDefault: "Choisissez un modèle local par défaut pour les tâches",
    timing: "Quand vérifier",
    atTurnStart: "Au début de chaque tour",
    atTurnStartHelp:
      "Contrôlez le début du tour et les résultats des outils. Les autres demandes peuvent réutiliser la décision du tour.",
    everyRequest: "Avant chaque requête à un modèle externe",
    everyRequestHelp:
      "Vérifie le contenu avant chaque requête externe, y compris les informations lues pendant la tâche. L’exécution peut prendre plus de temps.",
    decisionModel: "Modèle de détection local",
    detectionPrompt: "Instructions de détection personnalisées",
    organizationPromptHelp:
      "Indiquez les autres données à protéger dans toute l’organisation. Ce champ est facultatif.",
    personalPromptHelp:
      "Indiquez les autres données à protéger dans vos tâches, par exemple les noms de code des projets. Si ce champ est vide, les règles de l’organisation s’appliquent.",
    endpoint: "URL du service de détection local",
    endpointHelp:
      "Utilisez un service de détection local de confiance au sein de votre organisation. Seules les interfaces compatibles avec System One sont prises en charge.",
    modelId: "Identifiant du modèle de détection local",
    key: "API_KEY",
    keySaved:
      "Une clé d’API est enregistrée. Laissez ce champ vide pour la conserver avec le même service et le même modèle.",
    keyOptional:
      "Saisissez la clé d’API si le service de détection local l’exige.",
    invalidSettings:
      "Vérifiez les règles, les modèles et les services requis pour ce mode.",
    disabled:
      "Votre administrateur a désactivé les règles de sécurité des données. Vos paramètres personnels sont conservés sans être appliqués. Les tâches limitées aux modèles locaux continuent de les utiliser.",
    selection: "Lorsqu’une tâche nécessite un modèle local",
    ask: "Toujours demander",
    askHelp:
      "Choisissez un modèle la première fois que chaque tâche doit être traitée localement.",
    useDefault: "Utiliser le modèle par défaut",
    useDefaultHelp:
      "Utilise votre modèle préféré, ou le modèle par défaut de l’administrateur si le vôtre est indisponible.",
    dialogTitle: "Choisir un modèle local",
    dialogDescription:
      "Choisissez un modèle local approuvé pour poursuivre la tâche.",
    remember: "Mémoriser mon choix pour les prochaines tâches",
    choose: "Continuer avec ce modèle",
    later: "Choisir plus tard",
    processingLocally: "Local · {{model}}",
    switchLocalModel: "Changer de modèle local. Le modèle actuel est {{model}}",
    nextTurnLocalModel: "Le prochain tour utilisera {{model}}",
    localModelNoticeTitle: "Cette tâche nécessite un modèle local",
    switchedToLocalModel: "Modèle local {{model}} activé",
    hideLocalModelNotice: "Ne plus afficher",
  },
  "ja-JP": {
    preferences: "ローカル処理",
    organization: "組織のデータセキュリティルール",
    mandatory:
      "全員に適用されます。個人ルールで保護を強化できますが、組織のルールは解除できません。",
    mode: "処理方法",
    rules: "ルールエンジンのみで検出",
    classifier: "ローカル検出モデルのみで判定",
    hybrid: "ルールエンジンとローカル検出モデルで判定",
    local: "ローカルモデルのみでタスクを実行",
    localAction: "ローカル限定",
    classifierHelp:
      "ローカル検出モデルは、ルールの適用やマスキングを行わずに原文を読み取ります。許可された内容はそのまま外部に送信できます。機密情報を含む場合や判定できない場合は、タスクをローカルで処理します。",
    classifierUserDescription:
      "検出条件の追加、タスク用のローカルモデルの選択、データ処理履歴の確認ができます。",
    rulesHelp:
      "ルールエンジンでテキストを確認します。画像など確認できない内容は、承認済みのローカルモデルで処理します。",
    hybridHelp:
      "ルールエンジンがマスキング、送信のブロック、ローカル処理への切り替えを行った後、ローカル検出モデルが外部送信の可否を判定します。",
    localHelp:
      "承認済みのローカルモデルだけが原文のままタスクを実行します。ルールによるチェックやマスキングは行わず、検出モデルも使用しません。",
    localUserDescription:
      "タスク用のローカルモデルを選択し、ウェブ検索と公開共有の権限や処理履歴を確認できます。",
    local_search_allowed: "組み込みウェブ検索",
    local_share_allowed: "公開リンクの新規作成",
    localSearchHelp:
      "検索語はマスキングせずに検索サービスに送信されます。システム設定でもウェブ検索を有効にする必要があります。",
    localShareHelp:
      "リンクを知っている人は誰でも共有内容を原文のまま閲覧できます。オフにしても既存のリンクは無効になりません。",
    allowed: "許可",
    denied: "禁止",
    rulesOnlyHelp:
      "ローカルモデルが未設定のため、ローカル処理が必要なリクエストはブロックされます。",
    terms: "組織の保護対象語句",
    termsHelp:
      "1 行に 1 件、2 文字以上で入力します。大文字と小文字を区別せず部分一致で検索します。",
    termAction: "語句が一致した場合",
    outbound: "ウェブ検索と新規の公開共有",
    inspect: "確認してから許可",
    deny: "常に禁止",
    outboundHelp:
      "機密情報や確認できない内容、ローカル限定のタスクは外部に送信できません。この設定は他のツールの通信には適用されません。",
    ruleCount: "保護語句 {{terms}} 件、カスタムルール {{rules}} 件",
    remaining: "残り {{seconds}} 秒",
    search: "ウェブ検索",
    share: "公開共有",
    version: "ポリシーのバージョン {{revision}}",
    action_forward: "許可",
    action_mask: "マスキング",
    action_local: "ローカル処理",
    action_blocked: "ブロック",
    action_warn: "警告",
    outcome_not_sent: "未送信",
    outcome_unknown: "送信結果不明",
    outcome_accepted: "サービスが受理",
    outcome_rejected: "サービスが拒否",
    reviewModel:
      "サービスが変更されました。アドレスを確認して再度選択してください。",
    manageLinks: "リンク管理",
    lifetime: "リンクの有効期間",
    noExpiry: "無期限",
    oneDay: "1 日間",
    sevenDays: "7 日間",
    thirtyDays: "30 日間",
    endsAt: "{{time}} に期限切れ",
    revokeLink: "リンクを無効化",
    revokeConfirm: "無効化を確定",
    revokeHelp:
      "無効化後はリンクからアクセスできなくなります。保存済みのコピーは残ります。",
    noLinks: "このタスクに有効なリンクはありません。",
    expired:
      "選択時間が過ぎました。もう一度送信してローカルモデルを選択してください。",
    unavailable:
      "必要なローカルモデルを利用できません。管理者にモデルとサービスのアドレスの確認を依頼してください。",
    policy_changed:
      "保護ルールが更新されました。もう一度タスクを送信して新しいルールを適用してください。",
    personalVersion: "個人ルールのバージョン {{revision}}",
    model: "タスクモデル",
    source: "利用先",
    outcome: "送信結果",
    action: "処理方法",
    personal_revision: "個人ルールのバージョン",
    revision: "組織のポリシーバージョン",
    masked_count: "マスキング件数",
    request_id: "リクエスト ID",
    turn_id: "ターン ID",
    title: "データセキュリティ",
    keywords: "プライバシー、マスキング、機密データ、ローカルモデル",
    adminDescription:
      "組織全体に適用するルールを設定し、外部モデルへの送信、ウェブ検索での利用、一般公開を許可する内容を指定します。",
    userDescription:
      "組織のルールを確認し、個人ルールの追加、ローカルモデルの選択、データ処理履歴の確認ができます。",
    enabled: "データセキュリティルールを有効にする",
    saved: "データセキュリティ設定を保存しました。",
    enabledHelp:
      "無効にすると、通常のタスクでは次のターンから機密データの検出とマスキングを行いません。ウェブ検索や新たな一般公開の際もチェックを省略します。ローカル限定のタスクは引き続きローカルで処理します。",
    localModels: "タスク用のローカルモデル",
    localModelsHelp:
      "信頼できるネットワーク内でタスクを実行するモデルを選択してください。",
    noModels: "先にモデル設定で対話モデルを追加してください。",
    defaultModel: "タスク用の既定のローカルモデル",
    systemDefault: "管理者が設定した既定のモデルを使う",
    chooseDefault: "タスク用の既定のローカルモデルを選択してください",
    timing: "確認のタイミング",
    atTurnStart: "各ターンの開始前",
    atTurnStartHelp:
      "ターン開始時とツールの結果を受け取ったときに判定します。それ以外のリクエストには同じ判定を使うことがあります。",
    everyRequest: "外部モデルへの送信前に毎回",
    everyRequestHelp:
      "タスク中に読み取った情報も含め、外部モデルへ送信するたびに内容を確認します。処理に時間がかかる場合があります。",
    decisionModel: "ローカル検出モデル",
    detectionPrompt: "カスタム検出プロンプト",
    organizationPromptHelp:
      "組織全体で保護するデータを追加できます。入力は任意です。",
    personalPromptHelp:
      "プロジェクトの内部コード名など、自分のタスクで保護したいデータを追加できます。空欄の場合は組織のルールが適用されます。",
    endpoint: "ローカル検出サービスの URL",
    endpointHelp:
      "組織内の信頼できるローカル検出サービスを指定してください。System One 互換のインターフェースのみ利用できます。",
    modelId: "ローカル検出モデルの ID",
    key: "API_KEY",
    keySaved:
      "API キーは保存済みです。同じサービスとモデルで引き続き使う場合は空欄にしてください。",
    keyOptional:
      "ローカル検出サービスで必要な場合は API キーを入力してください。",
    invalidSettings:
      "ルールと、このモードに必要なモデルおよび判定サービスを確認してください。",
    disabled:
      "管理者がデータセキュリティルールを無効にしています。個人設定は保存されていますが、現在は適用されません。ローカル限定のタスクでは引き続きローカルモデルを使用します。",
    selection: "タスクでローカルモデルが必要なとき",
    ask: "毎回確認する",
    askHelp:
      "各タスクで初めてローカル処理が必要になったときに、モデルを選びます。",
    useDefault: "既定のモデルを使う",
    useDefaultHelp:
      "自分の既定のモデルを使います。使えない場合は、管理者が設定した既定のモデルを使います。",
    dialogTitle: "ローカルモデルを選択",
    dialogDescription:
      "タスクを続けるには、承認済みのローカルモデルを選択してください。",
    remember: "今後のタスクにこの選択を保存する",
    choose: "このモデルで続行",
    later: "後で選ぶ",
    processingLocally: "ローカル · {{model}}",
    switchLocalModel: "ローカルモデルを切り替える。現在は {{model}} を使用中",
    nextTurnLocalModel: "次のターンでは {{model}} を使用します",
    localModelNoticeTitle: "このタスクにはローカルモデルが必要です",
    switchedToLocalModel: "ローカルモデル {{model}} に切り替えました",
    hideLocalModelNotice: "今後表示しない",
  },
} satisfies Record<Locale, Record<keyof typeof en, string>>
