import type { Locale } from "@linksense/shared"

type DesktopLoginMessages = {
  title: string
  description: string
  invalid: string
  account: string
  server: string
  confirm: string
  failed: string
  confirmed: string
  cancelled: string
  returnToApp: string
}

export const desktopLoginMessages: Record<Locale, DesktopLoginMessages> = {
  "zh-CN": {
    title: "登录 LinkSense 桌面应用",
    description:
      "请核对账号和服务器。仅在你刚从这台电脑的桌面应用发起登录时允许。",
    invalid: "登录请求无效，请回到桌面应用重新发起登录。",
    account: "账号",
    server: "服务器",
    confirm: "允许登录",
    failed: "授权失败，请重试。",
    confirmed: "已授权。请返回桌面应用完成登录。",
    cancelled: "已取消桌面登录。",
    returnToApp: "返回桌面应用",
  },
  "en-US": {
    title: "Sign in to LinkSense Desktop",
    description:
      "Check the account and server. Approve only if you just started signing in from the desktop app on this computer.",
    invalid:
      "This sign-in request is invalid. Start again from the desktop app.",
    account: "Account",
    server: "Server",
    confirm: "Allow sign-in",
    failed: "Authorization failed. Please try again.",
    confirmed:
      "Access granted. Return to the desktop app to finish signing in.",
    cancelled: "Desktop sign-in cancelled.",
    returnToApp: "Return to the desktop app",
  },
  "es-ES": {
    title: "Inicia sesión en LinkSense Desktop",
    description:
      "Comprueba la cuenta y el servidor. Autoriza el acceso solo si acabas de iniciar sesión desde la aplicación de escritorio en este equipo.",
    invalid:
      "La solicitud de inicio de sesión no es válida. Vuelve a empezar desde la aplicación de escritorio.",
    account: "Cuenta",
    server: "Servidor",
    confirm: "Permitir el acceso",
    failed: "No se ha podido autorizar el acceso. Inténtalo de nuevo.",
    confirmed:
      "Acceso autorizado. Vuelve a la aplicación de escritorio para completar el inicio de sesión.",
    cancelled:
      "Se ha cancelado el inicio de sesión en la aplicación de escritorio.",
    returnToApp: "Volver a la aplicación de escritorio",
  },
  "pt-BR": {
    title: "Entrar no LinkSense Desktop",
    description:
      "Confira a conta e o servidor. Autorize o acesso apenas se você acabou de solicitar o login pelo aplicativo deste computador.",
    invalid:
      "Solicitação de login inválida. Comece novamente pelo aplicativo para computador.",
    account: "Conta",
    server: "Servidor",
    confirm: "Permitir login",
    failed: "Falha na autorização. Tente novamente.",
    confirmed:
      "Acesso autorizado. Volte ao aplicativo para computador para concluir o login.",
    cancelled: "Login no aplicativo para computador cancelado.",
    returnToApp: "Voltar ao aplicativo para computador",
  },
  "fr-FR": {
    title: "Connexion à LinkSense Desktop",
    description:
      "Vérifiez le compte et le serveur. Autorisez la connexion uniquement si vous venez de la demander depuis l’application de bureau sur cet ordinateur.",
    invalid:
      "Demande de connexion invalide. Recommencez depuis l’application de bureau.",
    account: "Compte",
    server: "Serveur",
    confirm: "Autoriser la connexion",
    failed: "Échec de l’autorisation. Réessayez.",
    confirmed:
      "Accès autorisé. Revenez dans l’application de bureau pour terminer la connexion.",
    cancelled: "Connexion à l’application de bureau annulée.",
    returnToApp: "Revenir à l’application de bureau",
  },
  "ja-JP": {
    title: "LinkSense デスクトップアプリにログイン",
    description:
      "アカウントとサーバーを確認してください。このパソコンのデスクトップアプリからご自身でログインを開始した場合のみ許可してください。",
    invalid:
      "ログイン要求が無効です。デスクトップアプリからもう一度ログインしてください。",
    account: "アカウント",
    server: "サーバー",
    confirm: "ログインを許可",
    failed: "認証に失敗しました。もう一度お試しください。",
    confirmed:
      "認証が完了しました。デスクトップアプリに戻ってログインを完了してください。",
    cancelled: "デスクトップアプリへのログインをキャンセルしました。",
    returnToApp: "デスクトップアプリに戻る",
  },
}
