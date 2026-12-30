import type { Locale, ModelGatewayFailureCode } from "@linksense/shared"

export const modelGatewayMessages = {
  "zh-CN": {
    model_request_context_exceeded:
      "当前会话内容超出可用上下文，本次请求未发送给模型。请缩短输入或新建任务。",
    context_length_exceeded:
      "模型返回了上下文超限错误。请缩短输入、新建任务或选择上下文更长的模型。",
    sensitive_data_protection_blocked:
      "当前无法按隐私保护规则处理此请求。请检查本地模型是否可用，或联系管理员。",
    model_provider_error:
      "模型渠道请求失败。请联系管理员检查模型渠道和执行服务日志，确认原因后再继续任务。",
    model_provider_authentication_failed:
      "模型渠道拒绝访问。请联系管理员检查渠道凭据和模型访问权限。",
    model_provider_rate_limited:
      "模型渠道触发限流或用量限制。请稍后重试，或联系管理员检查渠道额度。",
    model_provider_invalid_request:
      "模型渠道拒绝了请求。请联系管理员检查协议模式、模型能力和请求兼容性。",
    model_provider_unavailable:
      "模型渠道暂时不可用。请稍后重试，或选择其他可用模型。",
    model_provider_timeout:
      "模型渠道请求超时。请检查渠道网络，确认任务状态后再继续。",
    model_gateway_error:
      "模型连接失败。请联系管理员检查执行服务和模型渠道网络。",
    model_request_image_invalid:
      "会话中有图片无法读取，本次请求未发送给模型。请检查图片是否完整、格式是否受支持。",
    model_request_image_timeout:
      "处理会话中的图片超时，本次请求未发送给模型。请稍后在当前会话中继续任务。",
    request_body_too_large:
      "本次请求的内容过大，未发送给模型。请减少文字或图片后再试。",
    privacy_masking_unavailable:
      "隐私保护检查暂时无法完成，请求未发送。请稍后重试或联系管理员。",
    privacy_masking_blocked:
      "隐私保护规则已拦截此请求。请移除受保护的内容，或联系管理员。",
  },
  "en-US": {
    model_request_context_exceeded:
      "This conversation exceeds the available context. The request was not sent to the model. Shorten your input or start a new task.",
    context_length_exceeded:
      "The model reported that its context limit was exceeded. Shorten your input, start a new task, or choose a model with a larger context window.",
    sensitive_data_protection_blocked:
      "This request could not be processed under the privacy rules. Check local model availability or contact an administrator.",
    model_provider_error:
      "The model provider request failed. Ask an administrator to check the provider and execution logs before continuing the task.",
    model_provider_authentication_failed:
      "The model provider denied access. Ask an administrator to check the provider credentials and model permissions.",
    model_provider_rate_limited:
      "The model provider reached a rate or usage limit. Try later or ask an administrator to check the provider quota.",
    model_provider_invalid_request:
      "The model provider rejected the request. Ask an administrator to check the protocol mode, model capabilities and request compatibility.",
    model_provider_unavailable:
      "The model provider is temporarily unavailable. Try later or select another available model.",
    model_provider_timeout:
      "The model provider request timed out. Check provider connectivity and the task status before continuing.",
    model_gateway_error:
      "The model connection failed. Ask an administrator to check the execution service and provider connectivity.",
    model_request_image_invalid:
      "An image in this conversation could not be read. The request was not sent to the model. Check that the image is intact and in a supported format.",
    model_request_image_timeout:
      "Processing images in this conversation took too long. The request was not sent to the model. Continue the task in this conversation later.",
    request_body_too_large:
      "The request was too large to send to the model. Try again with less text or fewer images.",
    privacy_masking_unavailable:
      "The privacy check could not finish. Your request was held back. Try again later or contact an administrator.",
    privacy_masking_blocked:
      "Privacy rules blocked this request. Remove the protected content or contact an administrator.",
  },
  "es-ES": {
    model_request_context_exceeded:
      "Esta conversación supera el contexto disponible. La solicitud no se envió al modelo. Acorta el mensaje o inicia una tarea nueva.",
    context_length_exceeded:
      "El modelo indicó que se superó su límite de contexto. Acorta el mensaje, inicia una tarea nueva o elige un modelo con más contexto.",
    sensitive_data_protection_blocked:
      "No se pudo procesar la solicitud con las reglas de privacidad. Comprueba el modelo local o contacta con el administrador.",
    model_provider_error:
      "Falló la solicitud al proveedor del modelo. Pide a un administrador que revise el proveedor y los registros de ejecución antes de continuar la tarea.",
    model_provider_authentication_failed:
      "El proveedor del modelo denegó el acceso. Pide a un administrador que revise las credenciales y los permisos del modelo.",
    model_provider_rate_limited:
      "El proveedor del modelo alcanzó un límite de solicitudes o de uso. Inténtalo más tarde o pide a un administrador que revise la cuota.",
    model_provider_invalid_request:
      "El proveedor del modelo rechazó la solicitud. Pide a un administrador que revise el modo de protocolo, las capacidades del modelo y la compatibilidad de la solicitud.",
    model_provider_unavailable:
      "El proveedor del modelo no está disponible temporalmente. Inténtalo más tarde o selecciona otro modelo disponible.",
    model_provider_timeout:
      "La solicitud al proveedor del modelo agotó el tiempo de espera. Comprueba la conectividad y el estado de la tarea antes de continuar.",
    model_gateway_error:
      "Falló la conexión con el modelo. Pide a un administrador que revise el servicio de ejecución y la conectividad del proveedor.",
    model_request_image_invalid:
      "No se pudo leer una imagen de esta conversación. La solicitud no se envió al modelo. Comprueba que la imagen esté intacta y tenga un formato compatible.",
    model_request_image_timeout:
      "Se agotó el tiempo para procesar las imágenes de esta conversación. La solicitud no se envió al modelo. Retoma la tarea aquí más tarde.",
    request_body_too_large:
      "La solicitud era demasiado grande para enviarla al modelo. Inténtalo de nuevo con menos texto o imágenes.",
    privacy_masking_unavailable:
      "No se pudo completar la comprobación de privacidad. No se envió la solicitud. Inténtalo más tarde o contacta con el administrador.",
    privacy_masking_blocked:
      "Las reglas de privacidad bloquearon la solicitud. Retira el contenido protegido o contacta con el administrador.",
  },
  "pt-BR": {
    model_request_context_exceeded:
      "A conversa excede o contexto disponível. A solicitação não foi enviada ao modelo. Encurte a mensagem ou inicie uma nova tarefa.",
    context_length_exceeded:
      "O modelo informou que o limite de contexto foi excedido. Encurte a mensagem, inicie uma nova tarefa ou escolha um modelo com mais contexto.",
    sensitive_data_protection_blocked:
      "Não foi possível processar a solicitação com as regras de privacidade. Verifique o modelo local ou fale com o administrador.",
    model_provider_error:
      "A solicitação ao provedor do modelo falhou. Peça a um administrador para verificar o provedor e os logs de execução antes de continuar a tarefa.",
    model_provider_authentication_failed:
      "O provedor do modelo negou o acesso. Peça a um administrador para verificar as credenciais e as permissões do modelo.",
    model_provider_rate_limited:
      "O provedor do modelo atingiu um limite de requisições ou de uso. Tente mais tarde ou peça a um administrador para verificar a cota.",
    model_provider_invalid_request:
      "O provedor do modelo rejeitou a solicitação. Peça a um administrador para verificar o modo de protocolo, os recursos do modelo e a compatibilidade da solicitação.",
    model_provider_unavailable:
      "O provedor do modelo está temporariamente indisponível. Tente mais tarde ou selecione outro modelo disponível.",
    model_provider_timeout:
      "A solicitação ao provedor do modelo excedeu o tempo limite. Verifique a conectividade e o estado da tarefa antes de continuar.",
    model_gateway_error:
      "A conexão com o modelo falhou. Peça a um administrador para verificar o serviço de execução e a conectividade do provedor.",
    model_request_image_invalid:
      "Não foi possível ler uma imagem desta conversa. A solicitação não foi enviada ao modelo. Verifique se a imagem está íntegra e em um formato compatível.",
    model_request_image_timeout:
      "O tempo para processar as imagens desta conversa se esgotou. A solicitação não foi enviada ao modelo. Retome a tarefa aqui mais tarde.",
    request_body_too_large:
      "A solicitação era grande demais para ser enviada ao modelo. Tente novamente com menos texto ou imagens.",
    privacy_masking_unavailable:
      "Não foi possível concluir a verificação de privacidade. A solicitação não foi enviada. Tente mais tarde ou fale com o administrador.",
    privacy_masking_blocked:
      "As regras de privacidade bloquearam a solicitação. Remova o conteúdo protegido ou fale com o administrador.",
  },
  "fr-FR": {
    model_request_context_exceeded:
      "Cette conversation dépasse le contexte disponible. La demande n’a pas été envoyée au modèle. Raccourcissez votre message ou démarrez une nouvelle tâche.",
    context_length_exceeded:
      "Le modèle signale un dépassement de sa limite de contexte. Raccourcissez votre message, démarrez une nouvelle tâche ou choisissez un modèle offrant plus de contexte.",
    sensitive_data_protection_blocked:
      "Les règles de confidentialité empêchent le traitement de cette demande. Vérifiez le modèle local ou contactez un administrateur.",
    model_provider_error:
      "La requête au fournisseur du modèle a échoué. Demandez à un administrateur de vérifier le fournisseur et les journaux d’exécution avant de poursuivre la tâche.",
    model_provider_authentication_failed:
      "Le fournisseur du modèle a refusé l’accès. Demandez à un administrateur de vérifier les identifiants et les permissions du modèle.",
    model_provider_rate_limited:
      "Le fournisseur du modèle a atteint une limite de requêtes ou d’utilisation. Réessayez plus tard ou demandez à un administrateur de vérifier le quota.",
    model_provider_invalid_request:
      "Le fournisseur du modèle a rejeté la requête. Demandez à un administrateur de vérifier le mode de protocole, les capacités du modèle et la compatibilité de la requête.",
    model_provider_unavailable:
      "Le fournisseur du modèle est temporairement indisponible. Réessayez plus tard ou choisissez un autre modèle disponible.",
    model_provider_timeout:
      "La requête au fournisseur du modèle a expiré. Vérifiez la connectivité et l’état de la tâche avant de poursuivre.",
    model_gateway_error:
      "La connexion au modèle a échoué. Demandez à un administrateur de vérifier le service d’exécution et la connectivité du fournisseur.",
    model_request_image_invalid:
      "Une image de cette conversation est illisible. La demande n’a pas été envoyée au modèle. Vérifiez que l’image est intacte et que son format est pris en charge.",
    model_request_image_timeout:
      "Le traitement des images de cette conversation a pris trop de temps. La demande n’a pas été envoyée au modèle. Reprenez la tâche ici plus tard.",
    request_body_too_large:
      "La demande était trop volumineuse pour être envoyée au modèle. Réessayez avec moins de texte ou d’images.",
    privacy_masking_unavailable:
      "Le contrôle de confidentialité a échoué. La demande n’a pas été envoyée. Réessayez plus tard ou contactez un administrateur.",
    privacy_masking_blocked:
      "Les règles de confidentialité ont bloqué cette demande. Retirez le contenu protégé ou contactez un administrateur.",
  },
  "ja-JP": {
    model_request_context_exceeded:
      "会話が利用可能なコンテキストの上限を超えたため、リクエストはモデルに送信されませんでした。入力を短くするか、新しいタスクを開始してください。",
    context_length_exceeded:
      "モデルからコンテキストの上限を超えたとの応答がありました。入力を短くするか、新しいタスクを開始するか、上限の大きいモデルを選択してください。",
    sensitive_data_protection_blocked:
      "保護ルールに従って処理できませんでした。ローカルモデルの状態を確認するか、管理者に連絡してください。",
    model_provider_error:
      "モデルプロバイダーへのリクエストに失敗しました。タスクを続ける前に、管理者にプロバイダーと実行ログの確認を依頼してください。",
    model_provider_authentication_failed:
      "モデルプロバイダーがアクセスを拒否しました。管理者に認証情報とモデルのアクセス権限の確認を依頼してください。",
    model_provider_rate_limited:
      "モデルプロバイダーのリクエスト数または使用量の制限に達しました。しばらくしてから再試行するか、管理者に利用枠の確認を依頼してください。",
    model_provider_invalid_request:
      "モデルプロバイダーがリクエストを拒否しました。管理者にプロトコルモード、モデルの機能、リクエストの互換性の確認を依頼してください。",
    model_provider_unavailable:
      "モデルプロバイダーを一時的に利用できません。しばらくしてから再試行するか、別の利用可能なモデルを選択してください。",
    model_provider_timeout:
      "モデルプロバイダーへのリクエストがタイムアウトしました。接続とタスクの状態を確認してから続行してください。",
    model_gateway_error:
      "モデルへの接続に失敗しました。管理者に実行サービスとプロバイダーの接続状況の確認を依頼してください。",
    model_request_image_invalid:
      "この会話に読み込めない画像があるため、モデルにリクエストを送信できませんでした。画像が破損していないか、対応形式かどうかをご確認ください。",
    model_request_image_timeout:
      "この会話の画像処理がタイムアウトしたため、モデルにリクエストを送信できませんでした。しばらくしてから、この会話でタスクを再開してください。",
    request_body_too_large:
      "リクエストのサイズが大きすぎるため、モデルに送信できませんでした。文章を短くするか画像を減らしてから、もう一度お試しください。",
    privacy_masking_unavailable:
      "保護の確認が完了せず、リクエストは送信されませんでした。後でもう一度試すか管理者に連絡してください。",
    privacy_masking_blocked:
      "保護ルールにより送信をブロックしました。保護対象の内容を削除するか、管理者に連絡してください。",
  },
} satisfies Record<Locale, Record<ModelGatewayFailureCode, string>>
