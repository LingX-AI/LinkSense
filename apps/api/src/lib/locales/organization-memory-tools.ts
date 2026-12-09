import type { Locale } from "@linksense/shared";

type OrganizationMemoryToolMessages = Record<
  `organizationMemoryTool.${"confirm" | "decision" | "submit" | "cancel" | "appliesTo"}`,
  string
>;

export const organizationMemoryToolMessages = {
  "zh-CN": {
    "organizationMemoryTool.confirm": "要将以下内容提交给管理员，申请更新全组织的组织记忆吗？",
    "organizationMemoryTool.decision": "是否提交申请",
    "organizationMemoryTool.submit": "提交审批",
    "organizationMemoryTool.cancel": "取消",
    "organizationMemoryTool.appliesTo": "适用场景",
  },
  "en-US": {
    "organizationMemoryTool.confirm": "Submit this change to administrators for review as an organization memory?",
    "organizationMemoryTool.decision": "Submit the proposal?",
    "organizationMemoryTool.submit": "Submit for review",
    "organizationMemoryTool.cancel": "Cancel",
    "organizationMemoryTool.appliesTo": "When it applies",
  },
  "es-ES": {
    "organizationMemoryTool.confirm": "¿Quieres enviar este cambio de la memoria de la organización para que lo revise un administrador?",
    "organizationMemoryTool.decision": "¿Enviar la propuesta?",
    "organizationMemoryTool.submit": "Enviar a revisión",
    "organizationMemoryTool.cancel": "Cancelar",
    "organizationMemoryTool.appliesTo": "Cuándo se aplica",
  },
  "pt-BR": {
    "organizationMemoryTool.confirm": "Enviar esta alteração da memória da organização para revisão dos administradores?",
    "organizationMemoryTool.decision": "Enviar a proposta?",
    "organizationMemoryTool.submit": "Enviar para revisão",
    "organizationMemoryTool.cancel": "Cancelar",
    "organizationMemoryTool.appliesTo": "Quando se aplica",
  },
  "fr-FR": {
    "organizationMemoryTool.confirm": "Soumettre cette modification de la mémoire de l’organisation à l’examen des administrateurs ?",
    "organizationMemoryTool.decision": "Soumettre la proposition ?",
    "organizationMemoryTool.submit": "Soumettre pour examen",
    "organizationMemoryTool.cancel": "Annuler",
    "organizationMemoryTool.appliesTo": "Quand l’utiliser",
  },
  "ja-JP": {
    "organizationMemoryTool.confirm": "以下の内容を組織メモリの変更案として、管理者に確認を依頼しますか？",
    "organizationMemoryTool.decision": "変更案を提出しますか？",
    "organizationMemoryTool.submit": "確認を依頼",
    "organizationMemoryTool.cancel": "キャンセル",
    "organizationMemoryTool.appliesTo": "適用場面",
  },
} satisfies Record<Locale, OrganizationMemoryToolMessages>;
