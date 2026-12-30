import { useId, useState } from "react"
import { useTranslation } from "react-i18next"
import {
  defaultLocalDisclosure,
  protectionPolicySchema,
  usesRuleEngine,
  type ProtectionPolicy,
  type SensitiveDataUserSettings,
} from "@linksense/shared"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import {
  ModeSelect,
  PrivacyMaskingRules,
} from "@/features/privacy-masking/privacy-masking-rules"
import { privacyMaskingKindLabelKeys } from "@/features/privacy-masking/kinds"

const localPermissions = [
  { source: "search", label: "local_search_allowed", help: "localSearchHelp" },
  { source: "share", label: "local_share_allowed", help: "localShareHelp" },
] as const

export function OrganizationRules({
  value,
  onChange,
  disabled,
}: {
  value: ProtectionPolicy
  onChange: (next: ProtectionPolicy) => void
  disabled: boolean
}) {
  const { t } = useTranslation()
  const id = useId()
  const [terms, setTerms] = useState(value.words.join("\n"))
  const showRules = usesRuleEngine(value.mode)
  const permissions = value.local_disclosure ?? defaultLocalDisclosure
  const update = (patch: Partial<ProtectionPolicy>) =>
    onChange({ ...value, ...patch })
  return (
    <FieldSet disabled={disabled}>
      <FieldLegend>{t("sensitiveData.organization")}</FieldLegend>
      {showRules && (
        <FieldDescription>{t("sensitiveData.mandatory")}</FieldDescription>
      )}
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor={id}>{t("sensitiveData.mode")}</FieldLabel>
          <ModeSelect
            id={id}
            value={value.mode}
            disabled={disabled}
            items={protectionPolicySchema.shape.mode.options.map((mode) => ({
              value: mode,
              label: t(`sensitiveData.${mode}`),
            }))}
            onChange={(mode) => update({ mode })}
          />
          <FieldDescription>
            {t(`sensitiveData.${value.mode}Help`)}
          </FieldDescription>
        </Field>
        {showRules && (
          <>
            <Field>
              <FieldLabel htmlFor={`${id}-secrets`}>
                {t("settings.privacyMaskingSecrets")}
              </FieldLabel>
              <ModeSelect
                id={`${id}-secrets`}
                value={value.credentials}
                disabled={disabled}
                items={protectionPolicySchema.shape.credentials.options.map(
                  (action) => ({
                    value: action,
                    label: t(`privacyMaskingRules.${action}`),
                  })
                )}
                onChange={(credentials) => update({ credentials })}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-terms`}>
                {t("sensitiveData.terms")}
              </FieldLabel>
              <Textarea
                id={`${id}-terms`}
                value={terms}
                disabled={disabled}
                className="min-h-24 resize-y"
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => {
                  const text = event.target.value
                  setTerms(text)
                  update({
                    words: [
                      ...new Set(
                        text
                          .split("\n")
                          .map((word) => word.trim())
                          .filter(Boolean)
                      ),
                    ],
                  })
                }}
              />
              <FieldDescription>
                {t("sensitiveData.termsHelp")}
              </FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-action`}>
                {t("sensitiveData.termAction")}
              </FieldLabel>
              <ModeSelect
                id={`${id}-action`}
                value={value.word_action}
                disabled={disabled}
                items={protectionPolicySchema.shape.word_action.options.map(
                  (action) => ({
                    value: action,
                    label:
                      action === "local"
                        ? t("sensitiveData.localAction")
                        : t(`privacyMaskingRules.${action}`),
                  })
                )}
                onChange={(word_action) => update({ word_action })}
              />
            </Field>
          </>
        )}
        {value.mode === "local" ? (
          localPermissions.map(({ source, label, help }) => (
            <Field
              key={source}
              orientation="horizontal"
              data-disabled={disabled || undefined}
            >
              <Switch
                id={`${id}-${source}`}
                checked={permissions[source]}
                disabled={disabled}
                onCheckedChange={(checked) =>
                  update({
                    local_disclosure: { ...permissions, [source]: checked },
                  })
                }
                aria-describedby={`${id}-${source}-help`}
              />
              <div className="min-w-0">
                <FieldLabel htmlFor={`${id}-${source}`}>
                  {t(`sensitiveData.${label}`)}
                </FieldLabel>
                <FieldDescription id={`${id}-${source}-help`}>
                  {t(`sensitiveData.${help}`)}
                </FieldDescription>
              </div>
            </Field>
          ))
        ) : (
          <Field>
            <FieldLabel htmlFor={`${id}-outbound`}>
              {t("sensitiveData.outbound")}
            </FieldLabel>
            <ModeSelect
              id={`${id}-outbound`}
              value={value.outbound}
              disabled={disabled}
              items={protectionPolicySchema.shape.outbound.options.map(
                (option) => ({
                  value: option,
                  label: t(`sensitiveData.${option}`),
                })
              )}
              onChange={(outbound) => update({ outbound })}
            />
            <FieldDescription>
              {t("sensitiveData.outboundHelp")}
            </FieldDescription>
          </Field>
        )}
        {showRules && (
          <PrivacyMaskingRules
            settings={value}
            disabled={disabled}
            onChange={update}
            fieldError={null}
          />
        )}
      </FieldGroup>
    </FieldSet>
  )
}

export function ProtectionSummary({
  settings,
}: {
  settings: SensitiveDataUserSettings
}) {
  const { t, i18n } = useTranslation()
  const policy = settings.organization
  const format = new Intl.NumberFormat(i18n.language)
  if (!settings.enabled) {
    return (
      <Alert>
        <AlertDescription>{t("sensitiveData.disabled")}</AlertDescription>
      </Alert>
    )
  }
  if (!policy) return null
  return (
    <Alert>
      <AlertTitle>{t("sensitiveData.organization")}</AlertTitle>
      <AlertDescription className="grid min-w-0 gap-2">
        <dl className="grid gap-2 text-sm sm:grid-cols-2">
          <div>
            <dt>{t("sensitiveData.mode")}</dt>
            <dd className="text-foreground">
              {t(`sensitiveData.${policy.mode}`)}
            </dd>
          </div>
          {policy.mode === "local" ? (
            localPermissions.map(({ source, label }) => (
              <div key={source}>
                <dt>{t(`sensitiveData.${label}`)}</dt>
                <dd className="text-foreground">
                  {t(
                    policy.local_disclosure[source]
                      ? "sensitiveData.allowed"
                      : "sensitiveData.denied"
                  )}
                </dd>
              </div>
            ))
          ) : (
            <div>
              <dt>{t("sensitiveData.outbound")}</dt>
              <dd className="text-foreground">
                {t(`sensitiveData.${policy.outbound}`)}
              </dd>
            </div>
          )}
          {"word_count" in policy && (
            <>
              <div>
                <dt>{t("settings.privacyMaskingSecrets")}</dt>
                <dd className="text-foreground">
                  {t(`privacyMaskingRules.${policy.credentials}`)}
                </dd>
              </div>
              <div>
                <dt>{t("sensitiveData.terms")}</dt>
                <dd className="text-foreground">
                  {t("sensitiveData.ruleCount", {
                    terms: format.format(policy.word_count),
                    rules: format.format(policy.custom_rule_count),
                  })}
                </dd>
              </div>
              {policy.word_count > 0 && (
                <div>
                  <dt>{t("sensitiveData.termAction")}</dt>
                  <dd className="text-foreground">
                    {policy.word_action === "local"
                      ? t("sensitiveData.localAction")
                      : t(`privacyMaskingRules.${policy.word_action}`)}
                  </dd>
                </div>
              )}
              {Object.entries(privacyMaskingKindLabelKeys).map(
                ([kind, key]) => {
                  const action = Object.entries(
                    policy.personal_rules ?? {}
                  ).find(([name]) => name === kind)?.[1]
                  return action ? (
                    <div key={kind}>
                      <dt>{t(key)}</dt>
                      <dd className="text-foreground">
                        {t(`privacyMaskingRules.${action}`)}
                      </dd>
                    </div>
                  ) : null
                }
              )}
            </>
          )}
        </dl>
        <p>{t(`sensitiveData.${policy.mode}Help`)}</p>
        {usesRuleEngine(policy.mode) && <p>{t("sensitiveData.mandatory")}</p>}
      </AlertDescription>
    </Alert>
  )
}
