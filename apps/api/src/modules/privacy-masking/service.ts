import {
  defaultPrivacyMaskingSettings,
  defaultProtectionPolicy,
  privacyMaskingPreviewResponseSchema,
  privacyMaskingRuntimeSchema,
  privacyMaskingSettingsSchema,
  updatePrivacyMaskingSettingsSchema,
  usesRuleEngine,
  type ProtectionPolicy,
  type PrivacyMaskingPreviewRequest,
  type PrivacyMaskingPreviewResponse,
  type PrivacyMaskingRuntime,
  type PrivacyMaskingSettings,
  type PrivacyMaskingSettingsResponse,
  type UpdatePrivacyMaskingSettings,
} from "@linksense/shared";
import {
  InvalidPrivacyMaskingRegex,
  PrivacyMasker,
  validatePrivacyMaskingRegexRules,
} from "@linksense/shared/privacy-masking-engine";

import type { AppConfig } from "../../config.js";
import type { PrismaClient } from "../../generated/prisma/client.js";
import { decryptJson, encryptJson, hmacSha256 } from "../../lib/crypto.js";
import { AppError } from "../../lib/errors.js";
import type { SensitiveDataSettingsService } from "../sensitive-data/settings.js";
import type { AuditContext } from "../audit/service.js";

const SETTINGS_CONTEXT = "linksense:user-privacy-masking:v1";
const PLACEHOLDER_KEY_NAMESPACE = "linksense:privacy-masking:v1:";

function cloneSettings(
  settings: PrivacyMaskingSettings,
): PrivacyMaskingSettings {
  return {
    ...settings,
    kinds: { ...settings.kinds },
    words: [...settings.words],
    actions: { ...settings.actions },
    allow: [...settings.allow],
  };
}

export function throwPrivacyMaskingRuleError(error: unknown): never {
  if (error instanceof InvalidPrivacyMaskingRegex) {
    throw new AppError("VALIDATION_ERROR", { privacy_masking_rule_id: error.ruleId });
  }
  throw error;
}

function uniqueValues(
  values: readonly string[],
  anyCase: boolean,
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (trimmed === "") continue;
    const key = anyCase ? trimmed.toLowerCase() : trimmed;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

function normalize(
  settings: PrivacyMaskingSettings,
): PrivacyMaskingSettings {
  return {
    ...settings,
    words: uniqueValues(settings.words, settings.words_any_case),
    allow: uniqueValues(settings.allow, false),
  };
}

/**
 * A user's privacy masking preferences. The row is absent until the user
 * changes a setting; absence means the defaults, so an upgrade needs no
 * backfill. Settings are encrypted because custom words and allowlisted
 * values may name internal projects or real credentials.
 */
export class PrivacyMaskingSettingsService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly config: Pick<
      AppConfig,
      "credentialMasterKey" | "credentialKeyId"
    >,
    private readonly organizationSettings?: Pick<SensitiveDataSettingsService, "read">,
  ) {}

  async getForUser(userId: string): Promise<PrivacyMaskingSettingsResponse> {
    return this.readForUser(userId);
  }

  async updateForUser(
    userId: string,
    raw: UpdatePrivacyMaskingSettings,
    audit: AuditContext,
  ): Promise<PrivacyMaskingSettingsResponse> {
    const input = updatePrivacyMaskingSettingsSchema.parse(raw);
    try {
      validatePrivacyMaskingRegexRules(input.settings.custom_rules ?? []);
    } catch (error) {
      throwPrivacyMaskingRuleError(error);
    }
    return this.prisma.$transaction(async (transaction) => {
      await transaction.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`linksense-user-privacy-masking:${userId}`}, 0))`;
      const row = await transaction.userPrivacyMaskingSetting.findUnique({
        where: { userId },
        select: {
          encryptedSettings: true,
          encryptionKeyId: true,
          revision: true,
        },
      });
      if ((row?.revision ?? 0) !== input.expected_revision) {
        throw new AppError("CONFLICT");
      }
      const previous = row
        ? this.decrypt(row.encryptedSettings, row.encryptionKeyId)
        : undefined;
      const settings = normalize(privacyMaskingSettingsSchema.parse({
        ...previous,
        ...input.settings,
      }));
      const revision = (row?.revision ?? 0) + 1;
      const encryptedSettings = encryptJson(
        settings,
        this.config.credentialMasterKey,
        this.config.credentialKeyId,
        SETTINGS_CONTEXT,
      );
      await transaction.userPrivacyMaskingSetting.upsert({
        where: { userId },
        create: {
          userId,
          encryptedSettings,
          encryptionKeyId: this.config.credentialKeyId,
          revision,
        },
        update: {
          encryptedSettings,
          encryptionKeyId: this.config.credentialKeyId,
          revision,
        },
      });
      await transaction.auditLog.create({
        data: {
          actorId: userId,
          action: "privacy_masking_settings_updated",
          targetType: "user_privacy_masking",
          targetId: userId,
          result: "success",
          metadataJson: {
            revision,
            enabled: settings.enabled,
            secrets: settings.secrets,
            personal: settings.personal,
            word_count: settings.words.length,
            allow_count: settings.allow.length,
            action_count: Object.keys(settings.actions).length,
            custom_rule_count: settings.custom_rules?.length ?? 0,
          },
          ipAddress: audit.ipAddress ?? null,
          userAgent: audit.userAgent ?? null,
        },
      });
      return { revision, settings };
    });
  }

  /**
   * The runner configuration, or undefined while masking is off. The
   * placeholder key is per user so the same secret never gets the same
   * placeholder in two users' traffic to a shared provider account.
   */
  async runtimeForUser(
    userId: string,
    organization?: ProtectionPolicy,
    policyRevision?: number,
  ): Promise<PrivacyMaskingRuntime | undefined> {
    if (organization && !usesRuleEngine(organization.mode)) return undefined;
    const stored = await this.readForUser(userId);
    if (!stored.settings.enabled && !organization) return undefined;
    const personal = stored.settings.enabled
      ? stored.settings
      : { ...defaultPrivacyMaskingSettings, secrets: false };
    return {
      ...this.toRuntime(userId, stored.revision, personal),
      ...(organization && { organization, policy_revision: policyRevision }),
    };
  }

  /**
   * The settings page's try-it: the text masked with the saved settings or
   * the unsaved draft. With organization protection on, a user can
   * check the rules before enabling them, and it uses the user's own
   * placeholder key so the placeholders match what a turn would send.
   * Nothing here is stored.
   */
  async previewForUser(
    userId: string,
    input: PrivacyMaskingPreviewRequest,
  ): Promise<PrivacyMaskingPreviewResponse> {
    const policy = await this.organizationSettings?.read();
    if (policy && (!policy.enabled || !usesRuleEngine(policy.policy?.mode ?? defaultProtectionPolicy.mode))) {
      throw new AppError("CONFLICT");
    }
    const organization = policy ? policy.policy ?? defaultProtectionPolicy : undefined;
    const settings =
      input.settings ?? (await this.readForUser(userId)).settings;
    try {
      const masker = new PrivacyMasker({ ...this.toRuntime(userId, 0, settings), organization });
      const masked = masker.maskText(input.text);
      const blocked = masked.hits.some((hit) => hit.action === "block");
      const hits = new Map<string, PrivacyMaskingPreviewResponse["hits"][number]>();
      for (const { placeholder, kind, action, rule_ids, related_kinds } of masked.hits) {
        const personalRules = rule_ids?.filter(id => settings.custom_rules?.some(rule => rule.id === id));
        const hit = {
          placeholder,
          kind,
          action,
          ...(personalRules?.length ? { rule_ids: personalRules } : {}),
          ...(related_kinds ? { related_kinds } : {}),
        };
        hits.set(JSON.stringify(hit), hit);
      }
      return privacyMaskingPreviewResponseSchema.parse({
        text: blocked ? "" : masked.text,
        hits: [...hits.values()],
        ...(blocked ? { blocked: true } : {}),
      });
    } catch (error) {
      throwPrivacyMaskingRuleError(error);
    }
  }

  private toRuntime(
    userId: string,
    revision: number,
    settings: PrivacyMaskingSettings,
  ): PrivacyMaskingRuntime {
    const policy: Partial<PrivacyMaskingSettings> = { ...settings };
    delete policy.enabled;
    return privacyMaskingRuntimeSchema.parse({
      ...policy,
      revision,
      placeholder_key: this.placeholderKeyFor(userId),
    });
  }

  private placeholderKeyFor(userId: string): string {
    return hmacSha256(
      this.config.credentialMasterKey,
      PLACEHOLDER_KEY_NAMESPACE,
      userId,
    );
  }

  private async readForUser(
    userId: string,
  ): Promise<PrivacyMaskingSettingsResponse> {
    const row = await this.prisma.userPrivacyMaskingSetting.findUnique({
      where: { userId },
      select: {
        encryptedSettings: true,
        encryptionKeyId: true,
        revision: true,
      },
    });
    if (!row) {
      return {
        revision: 0,
        settings: cloneSettings(defaultPrivacyMaskingSettings),
      };
    }
    return {
      revision: row.revision,
      settings: this.decrypt(row.encryptedSettings, row.encryptionKeyId),
    };
  }

  private decrypt(
    encryptedSettings: string,
    encryptionKeyId: string,
  ): PrivacyMaskingSettings {
    try {
      const parsed = privacyMaskingSettingsSchema.parse(
        decryptJson<unknown>(
          encryptedSettings,
          this.config.credentialMasterKey,
          encryptionKeyId,
          SETTINGS_CONTEXT,
        ),
      );
      return cloneSettings(parsed);
    } catch {
      // Fail closed: the caller must not treat an unreadable setting as off.
      throw new AppError("PRIVACY_MASKING_SETTINGS_UNAVAILABLE");
    }
  }
}
