import { describe, expect, it } from "vitest";

import {
  defaultPrivacyMaskingSettings,
  defaultProtectionPolicy,
  privacyMaskingRuntimeSchema,
  protectionPolicySchema,
  protectionSummarySchema,
  taskProtectionRuntimeSchema,
} from "../src/privacy-masking.js";
import { updateSensitiveDataSettingsSchema } from "../src/sensitive-data.js";
import {
  InvalidPrivacyMaskingRegex,
  PrivacyMasker,
} from "../src/privacy-masking-engine/index.js";

const templateId = "10000000-0000-4000-8000-000000000001";
const regexId = "10000000-0000-4000-8000-000000000002";

function masker(overrides: Record<string, unknown> = {}): PrivacyMasker {
  const { enabled: _enabled, ...settings } = defaultPrivacyMaskingSettings;
  return new PrivacyMasker(
    privacyMaskingRuntimeSchema.parse({
      ...settings,
      revision: 1,
      placeholder_key: "a".repeat(64),
      ...overrides,
    }),
  );
}

describe("detection and execution modes", () => {
  it.each([
    ["rules", false, false],
    ["classifier", true, true],
    ["hybrid", true, true],
    ["local", true, false],
  ] as const)("checks the required models for %s independently", (mode, taskRequired, detectorRequired) => {
    const valid = {
      enabled: true, expected_revision: 1, policy: { ...defaultProtectionPolicy, mode },
      inspection: "every_request", default_model_id: "local", local_model_ids: ["local"],
      decision_endpoint: "https://detector.example.test/v1", decision_model_id: "detector",
    };
    expect(updateSensitiveDataSettingsSchema.safeParse(valid).success).toBe(true);
    for (const field of ["decision_endpoint", "decision_model_id"]) {
      expect(updateSensitiveDataSettingsSchema.safeParse({ ...valid, [field]: null }).success).toBe(!detectorRequired);
    }
    expect(updateSensitiveDataSettingsSchema.safeParse({
      ...valid, default_model_id: null, local_model_ids: [],
    }).success).toBe(!taskRequired);
  });

  it.each(["classifier", "local"] as const)("accepts only a minimal %s lease without personal rules", mode => {
    const lease = { organization: { mode }, revision: 0, policy_revision: 3 };
    expect(taskProtectionRuntimeSchema.parse(lease)).toEqual(lease);
    expect(taskProtectionRuntimeSchema.safeParse({ ...lease, organization: { mode: "hybrid" } }).success).toBe(false);
    expect(taskProtectionRuntimeSchema.safeParse({ ...lease, policy_revision: undefined }).success).toBe(false);
    const { enabled: _enabled, ...settings } = defaultPrivacyMaskingSettings;
    expect(taskProtectionRuntimeSchema.safeParse({
      ...lease, ...settings, placeholder_key: "a".repeat(64),
      organization: { ...defaultProtectionPolicy, mode },
    }).success).toBe(false);
  });

  it("accepts existing policies and requires explicit booleans for both local disclosure options", () => {
    const existing = { ...defaultProtectionPolicy, mode: "local" };
    expect(protectionPolicySchema.parse(existing)).toEqual(existing);
    const local_disclosure = { search: true, share: false };
    expect(protectionPolicySchema.parse({ ...existing, local_disclosure }).local_disclosure).toEqual(local_disclosure);
    expect(protectionSummarySchema.parse({ mode: "local", local_disclosure })).toEqual({ mode: "local", local_disclosure });
    for (const value of [{ search: true }, { ...local_disclosure, share: "false" }, { ...local_disclosure, extra: true }]) {
      expect(protectionPolicySchema.safeParse({ ...existing, local_disclosure: value }).success).toBe(false);
    }
  });
});

describe("organization and personal privacy rules", () => {
  const organization = {
    mode: "rules", credentials: "mask", words: ["Protected Project"],
    word_action: "block", outbound: "inspect",
  };

  it("matches both layers against the original even when the personal rule masks part of a blocked word", () => {
    const mask = masker({ organization, words: ["Protected"], allow: ["Protected Project"] });
    const { hits } = mask.maskText("Protected Project");
    expect(hits).toContainEqual(expect.objectContaining({ action: "block", kind: "TERM" }));
    expect(hits).toContainEqual(expect.objectContaining({ action: "mask" }));
  });

  it("cannot exempt an organization credential or turn a local-only hit into a model preview", () => {
    const secret = "sk-proj-" + "x".repeat(32);
    const mask = masker({
      organization: { ...organization, word_action: "local" },
      secrets: false, allow: [secret, "Protected Project"],
    });
    const result = mask.maskText(JSON.stringify({ note: "protected project", token: secret }), "embedded-json");
    expect(result.text).not.toContain(secret);
    expect(result.hits).toContainEqual(expect.objectContaining({ action: "local" }));
    expect(mask.restoreText(result.text, "embedded-json")).toBe(JSON.stringify({ note: "protected project", token: secret }));
  });

  it("merges overlapping mandatory and personal replacements once and restores the whole span", () => {
    const mask = masker({ organization: { ...organization, word_action: "mask" }, words: ["Project File"] });
    const result = mask.maskText("Protected Project File");
    expect(result.hits).toHaveLength(1);
    expect(result.text).not.toContain("Protected");
    expect(mask.restoreText(result.text)).toBe("Protected Project File");
  });
});

describe("Cloudflare API credentials", () => {
  const payload = "aB0cD1eF2g".repeat(4);
  const suffix = "0a1B2c3D";
  const credential = `cfut_${payload}${suffix}`;

  it.each(["cfut_", "cfat_", "cfk_"])(
    "masks and restores a standalone credential with prefix %s",
    (prefix) => {
      const mask = masker();
      const text = `Use "${prefix}${payload}${suffix}", please.`;
      const result = mask.maskText(text);

      expect(result.text).toMatch(/^Use "\{\{API_KEY_[a-f0-9]{16}\}\}", please\.$/u);
      expect(result.hits).toEqual([
        expect.objectContaining({ kind: "API_KEY", action: "mask" }),
      ]);
      expect(mask.restoreText(result.text)).toBe(text);
    },
  );

  it.each([
    ["a short credential", credential.slice(0, -1)],
    ["an overlong credential", `${credential}A`],
    ["a non-hex suffix", `cfat_${payload}0123456G`],
    ["a non-alphanumeric payload", `cfk_${payload.slice(0, -1)}-${suffix}`],
    ["a credential embedded after an identifier prefix", `example_${credential}`],
    ["a credential embedded before an identifier suffix", `${credential}-example`],
    ["an uppercase prefix", `CFUT_${payload}${suffix}`],
    ["a different Cloudflare prefix", `cfoat_${payload}${suffix}`],
    ["an unprefixed legacy lookalike", payload],
    ["an account ID", "d41d8cd98f00b204e9800998ecf8427e"],
  ])("preserves %s", (_description, text) => {
    expect(masker().maskText(text)).toEqual({ text, hits: [] });
  });

  it("honors the secrets switch and exact allowlist when API keys are blocked", () => {
    const settings = { actions: { API_KEY: "block" } };
    const unmasked = { text: credential, hits: [] };

    expect(masker(settings).maskText(credential).hits).toEqual([
      expect.objectContaining({ kind: "API_KEY", action: "block" }),
    ]);
    expect(masker({ ...settings, secrets: false }).maskText(credential)).toEqual(unmasked);
    expect(masker({ ...settings, allow: [credential] }).maskText(credential)).toEqual(unmasked);
  });
});

describe("overlapping custom words", () => {
  it.each([
    { word: "Nightjar", prefix: "Project ", suffix: "" },
    { word: "Project", prefix: "", suffix: " Nightjar" },
  ])("masks $word independently inside an allowlisted phrase", ({ word, prefix, suffix }) => {
    const text = "Project Nightjar";
    const mask = masker({ words: [text, word], allow: [text] });
    const result = mask.maskText(text);

    expect(result.hits).toHaveLength(1);
    expect(result.hits[0]).toMatchObject({ kind: "TERM", action: "mask" });
    expect(result.text).toBe(prefix + result.hits[0]?.placeholder + suffix);
    expect(mask.restoreText(result.text)).toBe(text);
  });

  it.each([
    { text: "alpha beta gamma", words: ["alpha beta", "beta gamma"], words_whole: true },
    { text: "🦉🦉🦉", words: ["🦉🦉"], words_whole: false },
  ])("masks the full overlapping range in $text", ({ text, ...settings }) => {
    const mask = masker(settings);
    const result = mask.maskText(text);

    expect(result.text).toMatch(/^\{\{TERM_[a-f0-9]{16}\}\}$/u);
    expect(mask.restoreText(result.text)).toBe(text);
  });

  it("keeps a blocking word inside an allowlisted phrase", () => {
    const text = "Project Nightjar";
    const mask = masker({
      words: [text, "Nightjar"],
      allow: [text],
      actions: { TERM: "block" },
    });

    expect(mask.maskText(text).hits).toEqual([
      expect.objectContaining({ kind: "TERM", action: "block", length: "Nightjar".length }),
    ]);
  });
});

describe("advanced privacy masking", () => {
  it("leaves new detectors off for an existing policy even if legacy reserved settings are populated", () => {
    const mask = masker({ personal: true, kinds: { EMAIL: true }, words: ["Nightjar"] });
    const result = mask.maskText("Nightjar reaches demo@example.test");
    expect(result.text).toMatch(/^\{\{TERM_[a-f0-9]+\}\} reaches demo@example\.test$/u);
  });

  it("recognizes opted-in email addresses without enabling the other personal-data categories", () => {
    const mask = masker({ personal_rules: { EMAIL: "mask" } });
    const text = "联系demo+team@example.test，电话 +1 202-555-0143";
    const result = mask.maskText(text);
    expect(result.text).toMatch(/^联系\{\{EMAIL_[a-f0-9]+\}\}，电话 \+1 202-555-0143$/u);
    expect(mask.restoreText(result.text)).toBe(text);
  });

  it("keeps assignment syntax and surrounding quotes while masking an email address", () => {
    const mask = masker({ personal_rules: { EMAIL: "mask" } });
    const text = "email='demo+team@example.test'; backup=demo2@example.test";
    const result = mask.maskText(text);
    expect(result.text).toMatch(
      /^email='\{\{EMAIL_[a-f0-9]+\}\}'; backup=\{\{EMAIL_[a-f0-9]+\}\}$/u,
    );
    expect(mask.restoreText(result.text)).toBe(text);
  });

  it("matches international phones but only matches national formats for the selected region", () => {
    const options = { personal_rules: { PHONE: "mask" } };
    const text = "call +1 202-555-0143; local (202) 555-0144; order 734892";
    expect(masker(options).maskText(text).text).toMatch(
      /^call \{\{PHONE_[a-f0-9]+\}\}; local \(202\) 555-0144; order 734892$/u,
    );
    const mask = masker({ ...options, phone_region: "US" });
    const result = mask.maskText(text);
    expect(result.text).toMatch(
      /^call \{\{PHONE_[a-f0-9]+\}\}; local \{\{PHONE_[a-f0-9]+\}\}; order 734892$/u,
    );
    expect(mask.restoreText(result.text)).toBe(text);
  });

  it("requires a valid date and checksum for an 18-character mainland China ID", () => {
    const mask = masker({ personal_rules: { ID_CARD: "mask" } });
    const text = "身份证99000020000229001x，错码990000200002290010，错误日期990000190002290013";
    const result = mask.maskText(text);
    expect(result.text).toMatch(
      /^身份证\{\{ID_CARD_[a-f0-9]+\}\}，错码990000200002290010，错误日期990000190002290013$/u,
    );
    expect(mask.restoreText(result.text)).toBe(text);
  });

  it("checks the card label and checksum without masking a same-length order number", () => {
    const mask = masker({ personal_rules: { BANK_CARD: "mask" } });
    const text = "银行卡号码：4111 1111 1111 1111；order 4111111111111111；card number: 4111111111111112";
    const result = mask.maskText(text);
    expect(result.text).toMatch(
      /^银行卡号码：\{\{BANK_CARD_[a-f0-9]+\}\}；order 4111111111111111；card number: 4111111111111112$/u,
    );
    expect(mask.restoreText(result.text)).toBe(text);
    const argumentsJson = '{"card_number":"4111-1111-1111-1111"}';
    const maskedArguments = mask.maskText(argumentsJson, "embedded-json");
    expect(maskedArguments.text).toMatch(/^\{"card_number":"\{\{BANK_CARD_[a-f0-9]+\}\}"\}$/u);
    expect(mask.restoreText(maskedArguments.text, "embedded-json")).toBe(argumentsJson);
  });

  it("preserves JSON formatting and scalar spelling while masking quoted values", () => {
    const mask = masker({ words: ["Nightjar", "12345"] });
    const text = '{ "label" \t:\n ["say \\"hi\\"", "Nightjar"], "number": 12345, "n": -1.2e+03, "flag": true }';
    const result = mask.maskText(text, "embedded-json");

    expect(result.hits).toEqual([
      expect.objectContaining({ kind: "TERM", action: "mask" }),
      expect.objectContaining({ kind: "TERM", action: "block" }),
    ]);
    expect(result.text.replace(/\{\{TERM_[a-f0-9]+\}\}/u, "Nightjar")).toBe(text);
    expect(mask.restoreText(result.text, "embedded-json")).toBe(text);
  });

  it("masks business IDs by template or regex and attributes each hit to its rule", () => {
    const mask = masker({
      words: ["Nightjar"],
      custom_rules: [
        { id: templateId, name: "Customer number", type: "prefix_digits", prefix: "CUS+", digits: 6, action: "mask" },
        { id: regexId, name: "Warehouse ID", type: "regex", pattern: "WH-[A-Z]{2}[0-9]{3}", action: "mask" },
      ],
    });
    const text = "Nightjar 📦 CUS+000042 / WH-AB123 / CUS+1234567 / XCUS+000042";
    const result = mask.maskText(text);
    expect(result.text).not.toContain("WH-AB123");
    expect(result.text).toMatch(/\/ CUS\+1234567 \/ XCUS\+000042$/u);
    expect(result.hits.map(({ rule_ids }) => rule_ids)).toEqual([undefined, [templateId], [regexId]]);
    expect(mask.restoreText(result.text)).toBe(text);
  });

  it("masks the entire union of overlapping values and does not let a mask rule hide a block", () => {
    const mask = masker({
      personal_rules: { EMAIL: "mask" },
      custom_rules: [
        { id: templateId, name: "Customer number", type: "prefix_digits", prefix: "CUS-", digits: 6, action: "mask" },
        { id: regexId, name: "Confidential suffix", type: "regex", pattern: "example\\.test", action: "block" },
      ],
    });
    const result = mask.maskText("ref CUS-123456@example.test");
    expect(result.text).toMatch(/^ref \{\{EMAIL_[a-f0-9]+\}\}$/u);
    expect(result.hits).toEqual([
      expect.objectContaining({ kind: "TERM", action: "block", rule_ids: [regexId] }),
      expect.objectContaining({ kind: "EMAIL", action: "mask", rule_ids: [templateId] }),
    ]);
    expect(mask.restoreText(result.text)).toBe("ref CUS-123456@example.test");
  });

  it("keeps a blocking secret hit when it overlaps a masked API key", () => {
    const mask = masker({ actions: { SECRET: "block" } });
    const value = `password=sk-proj-${"z".repeat(32)}`;

    const result = mask.maskText(value);

    expect(result.text).not.toContain("sk-proj-");
    expect(result.hits).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "SECRET", action: "block" }),
      expect.objectContaining({ kind: "API_KEY", action: "mask" }),
    ]));
  });

  it.each(["(", "(?=CUS-)", "(CUS-)\\1", "a*", "[a-z]{300}"])(
    "rejects the unsupported regex %s instead of silently ignoring the rule",
    (pattern) => {
      expect(() => masker({
        custom_rules: [{ id: regexId, name: "Customer ID", type: "regex", pattern, action: "mask" }],
      })).toThrow(InvalidPrivacyMaskingRegex);
    },
  );

  it("fails closed if a contextual assertion yields a zero-length match", () => {
    const mask = masker({
      custom_rules: [{
        id: regexId, name: "Customer ID", type: "regex",
        pattern: "\\b|CUS-[0-9]{6}", action: "mask",
      }],
    });
    expect(() => mask.maskText("CUS-123456")).toThrow(InvalidPrivacyMaskingRegex);
  });

  it.each(["mask", "block"] as const)(
    "exempts an email from %s only when its allowlisted spelling matches exactly",
    (action) => {
      const mask = masker({
        allow: ["demo@example.test"],
        personal_rules: { EMAIL: action },
      });
      expect(mask.maskText("demo@example.test")).toEqual({
        text: "demo@example.test",
        hits: [],
      });
      expect(mask.maskText("Demo@example.test").hits).toEqual([
        expect.objectContaining({ kind: "EMAIL", action }),
      ]);
    },
  );
});
