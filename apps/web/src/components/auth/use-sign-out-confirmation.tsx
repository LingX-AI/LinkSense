import { useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { useNavigate } from "react-router-dom"

import { useAuth } from "@/app/auth-state"
import { useProductName } from "@/app/product-branding"
import { ConfirmDialog } from "@/components/feedback/confirm-dialog"

export function useSignOutConfirmation({
  blocked = false,
  destructiveNotice,
}: {
  blocked?: boolean
  destructiveNotice?: string
} = {}) {
  const { t } = useTranslation()
  const productName = useProductName()
  const navigate = useNavigate()
  const { signOut } = useAuth()
  const [signOutConfirmationOpen, setSignOutConfirmationOpen] = useState(false)
  const afterSignOutRef = useRef<(() => Promise<void>) | undefined>(undefined)
  const [signOutPending, setSignOutPending] = useState(false)
  const signOutPendingRef = useRef(false)

  const openSignOutConfirmation = (afterSignOut?: () => Promise<void>) => {
    if (signOutPendingRef.current) return
    afterSignOutRef.current = afterSignOut
    setSignOutConfirmationOpen(true)
  }

  const handleSignOut = async () => {
    if (blocked || signOutPendingRef.current) return
    signOutPendingRef.current = true
    setSignOutPending(true)
    try {
      await signOut()
      const afterSignOut = afterSignOutRef.current
      afterSignOutRef.current = undefined
      if (afterSignOut) {
        await afterSignOut()
        return
      }
      navigate("/login", { replace: true })
    } finally {
      signOutPendingRef.current = false
      setSignOutPending(false)
    }
  }

  const signOutDialog = (
    <ConfirmDialog
      open={signOutConfirmationOpen}
      onOpenChange={(open) => {
        if (!open && !signOutPendingRef.current)
          setSignOutConfirmationOpen(false)
      }}
      title={t("auth.signOutTitle")}
      description={t("auth.signOutDescription", { productName })}
      confirmLabel={t("common.signOut")}
      destructive
      destructiveNotice={destructiveNotice}
      confirmDisabled={blocked}
      pending={signOutPending}
      onConfirm={() => void handleSignOut()}
    />
  )

  return { openSignOutConfirmation, signOutDialog }
}
