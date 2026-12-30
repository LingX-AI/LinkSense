import { createHmac } from "node:crypto";

import {
  MAX_ADVANCED_PRIVACY_MASKING_HITS,
  MAX_ADVANCED_PRIVACY_MASKING_TEXT_LENGTH,
  privacyMaskingKindValues,
  privacyMaskingPersonalKindValues,
  type PrivacyMaskingAction,
  type PrivacyMaskingKind,
  type PrivacyMaskingRuntime,
} from "../privacy-masking.js";

import { InvalidPrivacyMaskingRegex, compilePrivacyMaskingRegex } from "./custom-pattern.js";
import { personalDetectors } from "./personal-rules.js";
import { looksLikeSecretFieldValue, privacyRules, type PrivacyRule } from "./rules.js";

export type MaskContext = "plain" | "embedded-json";

export type PrivacyMaskHit = {
  kind: PrivacyMaskingKind;
  placeholder: string;
  action: PrivacyMaskingAction | "local";
  length: number;
  rule_ids?: string[];
  related_kinds?: PrivacyMaskingKind[];
};

type Span = {
  start: number;
  end: number;
  kind: PrivacyMaskingKind;
  value: string;
  action?: PrivacyMaskingAction | "local";
  ruleId?: string;
};

type MaskSpan = Span & {
  ruleIds?: Set<string>;
  relatedKinds?: Set<PrivacyMaskingKind>;
  constituents?: RegisteredValue[];
};

type CacheEntry = {
  text: string;
  hits: PrivacyMaskHit[];
};

type RegisteredValue = {
  kind: PrivacyMaskingKind;
  value: string;
};

type AdvancedDetector = (
  text: string,
  add: (span: Span) => void,
  deadline: number,
  field?: string,
) => void;

const HASH_LENGTH = 16;
const MAX_HASH_LENGTH = 32;
const MAX_PARTIAL_PLACEHOLDER_CHARACTERS = 256;
const MAX_VALUES = 200_000;
const MAX_ADVANCED_VALUE_CHARS = 8_000_000;
const MAX_SCAN_MS = 250;
const CACHE_MAX_ENTRIES = 512;
const CACHE_MAX_CHARS = 8_000_000;

// These detectors can depend on a label that is absent from a later echo.
const contextualKinds = new Set<PrivacyMaskingKind>(["PASSWORD", "SECRET", "BANK_CARD"]);
const canonicalPlaceholderPattern = /\{\{([A-Z][A-Z0-9_]*)_([0-9a-f]{16,32})\}\}/gu;
const placeholderPadding = " *";
const placeholderHex = "[0-9a-fA-F]";
const completePlaceholderHash = `${placeholderHex}{${HASH_LENGTH},${MAX_HASH_LENGTH}}`;
const restorablePlaceholderPattern = new RegExp(
  String.raw`\{\{${placeholderPadding}([A-Za-z][A-Za-z0-9_]*)_(${completePlaceholderHash})${placeholderPadding}\}\}`,
  "gu",
);
const leadingPlaceholderPadding = new RegExp(`^${placeholderPadding}`, "u");
const partialPlaceholderHashPattern = new RegExp(
  String.raw`^(?:${placeholderHex}{0,${MAX_HASH_LENGTH}}|${completePlaceholderHash}${placeholderPadding}\}?)$`,
  "u",
);
const jsonWhitespace = /[ \t\r\n]/u;
const jsonDelimiter = /[ \t\r\n,:{}\[\]]/u;
const wordRunePattern = /(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{N}_])/u;
const digitRunePattern = /\p{Nd}/u;

/** Hold a trailing prefix that could become a restorable placeholder in the next delta. */
export function partialPlaceholderTail(text: string): number {
  const braceTail = text.endsWith("{") ? 1 : 0;
  const start = text.lastIndexOf("{{");
  const tailLength = text.length - start;
  if (
    start < 0 ||
    tailLength > MAX_PARTIAL_PLACEHOLDER_CHARACTERS ||
    text.includes("}}", start + 2)
  ) {
    return braceTail;
  }

  const body = text.slice(start + 2).replace(leadingPlaceholderPadding, "");
  if (/[^A-Za-z0-9_ }]/u.test(body)) return braceTail;
  const upperBody = body.toUpperCase();
  for (const kind of privacyMaskingKindValues) {
    if (kind.startsWith(upperBody)) return tailLength;
    if (
      upperBody.startsWith(`${kind}_`) &&
      partialPlaceholderHashPattern.test(body.slice(kind.length + 1))
    ) {
      return tailLength;
    }
  }
  return braceTail;
}

function escapeJsonString(value: string): string {
  return JSON.stringify(value).slice(1, -1);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function wordPatternSource(word: string, whole: boolean): string {
  const literal = escapeRegExp(word);
  if (!whole) return literal;
  const runes = [...word];
  const first = runes[0] ?? "";
  const last = runes.at(-1) ?? "";
  const left = wordRunePattern.test(first) ? `(?<!${wordRunePattern.source})` : "";
  const right = wordRunePattern.test(last) ? `(?!${wordRunePattern.source})` : "";
  const decimalLeft = digitRunePattern.test(first) ? String.raw`(?<!\p{Nd}\.)` : "";
  const decimalRight = digitRunePattern.test(last) ? String.raw`(?!\.\p{Nd})` : "";
  return `${left}${decimalLeft}${literal}${right}${decimalRight}`;
}

function hasMarker(text: string, markers: readonly string[]): boolean {
  return markers.some((marker) => text.includes(marker));
}

function assertWithinScanBudget(deadline: number): void {
  if (deadline !== Infinity && performance.now() > deadline) {
    throw new Error("Privacy masking scan budget exceeded");
  }
}

function byStartAndLength(left: Span, right: Span): number {
  return left.start - right.start || right.end - left.end;
}

function mergeMaskSpans(spans: Span[], text: string): MaskSpan[] {
  const merged: MaskSpan[] = [];
  for (const span of spans.sort(byStartAndLength)) {
    const last = merged.at(-1);
    if (last && span.start < last.end) {
      last.end = Math.max(last.end, span.end);
      if (span.ruleId) (last.ruleIds ??= new Set()).add(span.ruleId);
      if (span.kind !== last.kind) (last.relatedKinds ??= new Set()).add(span.kind);
      (last.constituents ??= [{ kind: last.kind, value: last.value }]).push(span);
    } else {
      merged.push({
        ...span,
        ...(span.ruleId ? { ruleIds: new Set([span.ruleId]) } : {}),
      });
    }
  }
  for (const span of merged) span.value = text.slice(span.start, span.end);
  return merged;
}

function collectRuleSpans(
  text: string,
  lower: string,
  rule: PrivacyRule,
  spans: Span[],
): void {
  if (!hasMarker(lower, rule.markers)) return;
  const group = rule.group ?? 0;
  for (const match of text.matchAll(rule.pattern)) {
    const indices = match.indices?.[group];
    if (!indices) continue;
    const [start, end] = indices;
    const value = text.slice(start, end);
    if (rule.validate && !rule.validate(value, match)) continue;
    spans.push({ start, end, kind: rule.kind, value });
  }
}

export class PrivacyMasker {
  private readonly values = new Map<string, RegisteredValue>();
  private valueChars = 0;
  private readonly cache = new Map<string, CacheEntry>();
  private cacheChars = 0;
  private readonly organization?: PrivacyMasker;
  private readonly wordPattern: RegExp | null;
  private readonly wordAlternatives: RegExp[];
  private readonly allow: ReadonlySet<string>;
  private readonly actions: Readonly<Record<string, PrivacyMaskingAction>>;
  private readonly advancedRules: AdvancedDetector[] = [];

  constructor(private readonly config: PrivacyMaskingRuntime) {
    const policy = config.organization;
    if (policy) {
      // Collect spans independently on the original text. The personal allowlist
      // must never remove a mandatory match, including a partially overlapping one.
      this.organization = new PrivacyMasker({
        revision: config.revision, placeholder_key: config.placeholder_key,
        secrets: false, personal: false, kinds: {}, allow: [], actions: {},
        words: policy.words, words_any_case: true, words_whole: false,
        personal_rules: policy.personal_rules, phone_region: policy.phone_region,
        custom_rules: policy.custom_rules,
      });
    }
    const words = [...new Set(config.words.map((word) => word.trim()))].filter(
      (word) => word.length > 0,
    );
    this.allow = new Set(config.allow.map((value) => value.trim()));
    const wordPatterns = words
      .sort((left, right) => right.length - left.length)
      .map((word) => wordPatternSource(word, config.words_whole));
    const caseFlag = config.words_any_case ? "i" : "";
    this.wordPattern = wordPatterns.length > 0
      ? new RegExp(wordPatterns.join("|"), caseFlag + "gu")
      : null;
    this.wordAlternatives = this.allow.size > 0
      ? wordPatterns.map((pattern) => new RegExp(pattern, caseFlag + "uy"))
      : [];
    this.actions = config.actions;
    const detectors = personalDetectors(config.phone_region);
    for (const kind of privacyMaskingPersonalKindValues) {
      const action = config.personal_rules?.[kind];
      if (!action) continue;
      this.advancedRules.push((text, add, _deadline, field) => {
        for (const { start, end } of detectors[kind](text, field)) {
          add({ start, end, kind, value: text.slice(start, end), action });
        }
      });
    }
    for (const rule of config.custom_rules ?? []) {
      const collect = (text: string, add: (span: Span) => void, start: number, end: number) => {
        if (start === end) return;
        add({
          start, end, kind: "TERM", value: text.slice(start, end),
          action: rule.action, ruleId: rule.id,
        });
      };
      if (rule.type === "prefix_digits") {
        const template = new RegExp(
          `(?<!${wordRunePattern.source})${escapeRegExp(rule.prefix)}[0-9]{${rule.digits}}(?!${wordRunePattern.source})`,
          "gu",
        );
        this.advancedRules.push((text, add) => {
          if (!text.includes(rule.prefix)) return;
          for (const match of text.matchAll(template)) {
            collect(text, add, match.index, match.index + match[0].length);
          }
        });
      } else {
        const regex = compilePrivacyMaskingRegex(rule);
        this.advancedRules.push((text, add, deadline) => {
          const matcher = regex.matcher(text);
          while (matcher.find()) {
            assertWithinScanBudget(deadline);
            const start = matcher.start();
            const end = matcher.end();
            if (start === end) throw new InvalidPrivacyMaskingRegex(rule.id);
            collect(text, add, start, end);
          }
        });
      }
    }
  }

  get hasAdvancedRules(): boolean {
    return this.advancedRules.length > 0 || !!this.organization?.hasAdvancedRules;
  }

  get hasRegisteredValues(): boolean {
    return this.values.size > 0;
  }

  maskText(
    text: string,
    context: MaskContext = "plain",
  ): { text: string; hits: PrivacyMaskHit[] } {
    if (text.length === 0) return { text, hits: [] };
    this.assertTextBudget(text);
    const cacheKey = `${context}\u0000${text}`;
    const cached = this.cache.get(cacheKey);
    if (cached) return cached;

    const deadline = this.hasAdvancedRules ? performance.now() + MAX_SCAN_MS : Infinity;
    const result = context === "embedded-json"
      ? this.maskJson(text, deadline)
      : this.maskPlainText(text, deadline);
    assertWithinScanBudget(deadline);
    this.remember(cacheKey, result);
    return result;
  }

  /** Assistant replies can echo a restored value without its original label. */
  maskHistoryText(text: string, requestDeadline: number): CacheEntry {
    if (text.length === 0 || this.values.size === 0) return this.maskText(text);
    this.assertTextBudget(text);
    const deadline = Math.min(requestDeadline, performance.now() + MAX_SCAN_MS);
    const known = this.findKnownSpans(text, deadline);
    if (known.length === 0) return this.maskText(text);
    const result = this.maskPlainText(text, deadline, undefined, known);
    assertWithinScanBudget(deadline);
    return result;
  }

  private assertTextBudget(text: string): void {
    if (this.hasAdvancedRules && text.length > MAX_ADVANCED_PRIVACY_MASKING_TEXT_LENGTH) {
      throw new Error("Advanced privacy masking text budget exceeded");
    }
  }

  private findKnownSpans(text: string, deadline: number): Span[] {
    const spans: Span[] = [];
    let offset = 0;
    const collect = (end: number) => {
      if (end <= offset) return;
      const segment = text.slice(offset, end);
      for (const { kind, value } of this.values.values()) {
        assertWithinScanBudget(deadline);
        if (!contextualKinds.has(kind)) continue;
        for (
          let index = segment.indexOf(value);
          index !== -1;
          index = segment.indexOf(value, index + 1)
        ) {
          if (spans.length >= MAX_ADVANCED_PRIVACY_MASKING_HITS) {
            throw new Error("Privacy masking history match budget exceeded");
          }
          const start = offset + index;
          spans.push({ start, end: start + value.length, kind, value, action: "mask" });
        }
      }
    };
    for (const match of text.matchAll(canonicalPlaceholderPattern)) {
      assertWithinScanBudget(deadline);
      collect(match.index);
      offset = match.index + match[0].length;
    }
    collect(text.length);
    return spans;
  }

  private maskJson(text: string, deadline: number): CacheEntry {
    if (!text.trim()) return { text, hits: [] };
    // Validate once, then scan tokens without changing whitespace or scalar spelling.
    JSON.parse(text);

    const hits: PrivacyMaskHit[] = [];
    const chunks: string[] = [];
    let lastEnd = 0;
    let property: { valueOffset: number; name: string } | undefined;
    for (let offset = 0; offset < text.length;) {
      if (jsonDelimiter.test(text.charAt(offset))) {
        offset += 1;
        continue;
      }
      assertWithinScanBudget(deadline);
      const start = offset;
      const quoted = text[offset] === '"';
      if (quoted) {
        offset += 1;
        while (offset < text.length && text[offset] !== '"') {
          offset += text[offset] === "\\" ? 2 : 1;
        }
        offset += 1;
      } else {
        while (offset < text.length && !jsonDelimiter.test(text.charAt(offset))) {
          offset += 1;
        }
      }
      const token = text.slice(start, offset);
      const decoded: unknown = quoted ? JSON.parse(token) : token;
      if (typeof decoded !== "string") throw new Error("Invalid JSON string");

      const field = property?.valueOffset === start ? property.name : undefined;
      property = undefined;
      if (quoted) {
        let next = offset;
        while (jsonWhitespace.test(text.charAt(next))) next += 1;
        if (text[next] === ":") {
          next += 1;
          while (jsonWhitespace.test(text.charAt(next))) next += 1;
          property = { name: decoded, valueOffset: next };
          offset = next;
        }
      }
      const replaceable = quoted && property === undefined;
      const result = this.maskPlainText(decoded, deadline, field);
      for (const hit of result.hits) {
        hits.push(!replaceable && hit.action === "mask" ? { ...hit, action: "block" } : hit);
      }
      if (this.hasAdvancedRules && hits.length > MAX_ADVANCED_PRIVACY_MASKING_HITS) {
        throw new Error("Advanced privacy masking match budget exceeded");
      }
      if (replaceable && result.text !== decoded) {
        chunks.push(text.slice(lastEnd, start), JSON.stringify(result.text));
        lastEnd = offset;
      }
    }
    chunks.push(text.slice(lastEnd));
    return { text: chunks.join(""), hits };
  }

  private maskPlainText(
    text: string,
    deadline: number,
    field?: string,
    known: Span[] = [],
  ): CacheEntry {
    const spans = this.collectSpans(text, deadline, field);
    if (this.organization && this.config.organization) {
      for (const span of this.organization.collectSpans(text, deadline, field)) {
        span.action ??= this.config.organization.word_action;
        spans.push(span);
      }
    }
    return this.maskSpans(text, [...spans, ...known]);
  }

  private collectSpans(text: string, deadline: number, field?: string): Span[] {
    const spans: Span[] = [];
    if (this.config.secrets || this.config.organization) {
      const lower = text.toLowerCase();
      for (const rule of privacyRules) {
        collectRuleSpans(text, lower, rule, spans);
      }
      if (field !== undefined && looksLikeSecretFieldValue(field, text)) {
        spans.push({ start: 0, end: text.length, kind: "SECRET", value: text });
      }
    }
    const wordPattern = this.wordPattern;
    if (wordPattern) {
      wordPattern.lastIndex = 0;
      for (let match = wordPattern.exec(text); match !== null; match = wordPattern.exec(text)) {
        const start = match.index;
        // Advance from the start by one code point so intersecting words can match.
        wordPattern.lastIndex = start + ((text.codePointAt(start) ?? 0) > 0xffff ? 2 : 1);
        const value = this.allow.has(match[0])
          ? this.findNonExemptWordAt(text, start)
          : match[0];
        if (value !== undefined) {
          spans.push({ start, end: start + value.length, kind: "TERM", value });
        }
      }
    }

    if (this.hasAdvancedRules) {
      const add = (span: Span) => {
        if (spans.length >= MAX_ADVANCED_PRIVACY_MASKING_HITS) {
          throw new Error("Advanced privacy masking match budget exceeded");
        }
        spans.push(span);
      };
      for (const detect of this.advancedRules) {
        assertWithinScanBudget(deadline);
        detect(text, add, deadline, field);
      }
    }

    return spans.filter((span) => {
      if (this.config.organization && !span.action && span.kind !== "TERM") {
        const personalBlock = this.config.secrets && this.actions[span.kind] === "block" &&
          !this.allow.has(span.value);
        span.action = personalBlock ? "block" : this.config.organization.credentials;
        return true;
      }
      return !this.allow.has(span.value);
    });
  }

  private findNonExemptWordAt(text: string, start: number): string | undefined {
    // All words use the same action. The longest non-exempt word at this
    // offset covers any shorter matches starting at the same character.
    for (const pattern of this.wordAlternatives) {
      pattern.lastIndex = start;
      const value = pattern.exec(text)?.[0];
      if (value !== undefined && !this.allow.has(value)) return value;
    }
    return undefined;
  }

  private maskSpans(text: string, spans: Span[]): CacheEntry {
    const masks: Span[] = [];
    const hits: PrivacyMaskHit[] = [];
    for (const span of spans) {
      const action = span.action ?? this.actions[span.kind] ?? "mask";
      if (action === "mask") {
        masks.push(span);
      } else {
        hits.push({
          kind: span.kind,
          placeholder: this.tag(span.kind, span.value, HASH_LENGTH),
          action,
          length: span.end - span.start,
          ...(span.ruleId ? { rule_ids: [span.ruleId] } : {}),
        });
      }
    }
    const chunks: string[] = [];
    let lastEnd = 0;
    for (const span of mergeMaskSpans(masks, text)) {
      // A provider can still echo a constituent's tag from an earlier response.
      for (const { kind, value } of span.constituents ?? []) {
        if (kind !== span.kind || value !== span.value) {
          this.placeholder(kind, value);
        }
      }
      const placeholder = this.placeholder(span.kind, span.value);
      chunks.push(text.slice(lastEnd, span.start), placeholder);
      lastEnd = span.end;
      hits.push({
        kind: span.kind,
        placeholder,
        action: "mask",
        length: span.end - span.start,
        ...(span.ruleIds ? { rule_ids: [...span.ruleIds] } : {}),
        ...(span.relatedKinds ? { related_kinds: [...span.relatedKinds] } : {}),
      });
    }
    return {
      text: lastEnd === 0 ? text : chunks.concat(text.slice(lastEnd)).join(""),
      hits,
    };
  }

  restoreText(
    text: string,
    context: MaskContext = "plain",
  ): string {
    if (!text.includes("{{") || this.values.size === 0) return text;
    return text.replace(
      restorablePlaceholderPattern,
      (placeholder, kind: string, hash: string) => {
        const registered =
          this.values.get(placeholder) ??
          this.values.get(`{{${kind.toUpperCase()}_${hash.toLowerCase()}}}`);
        const value = registered?.value;
        if (value === undefined) return placeholder;
        return context === "embedded-json" ? escapeJsonString(value) : value;
      },
    );
  }

  /** The placeholders this run knows; restore leaves anything else alone. */
  knows(placeholder: string): boolean {
    return this.values.has(placeholder);
  }

  private tag(
    kind: PrivacyMaskingKind,
    value: string,
    length: number,
  ): string {
    const hash = createHmac("sha256", this.config.placeholder_key)
      .update(`${kind}\u0000${value}`)
      .digest("hex")
      .slice(0, length);
    return `{{${kind}_${hash}}}`;
  }

  private placeholder(kind: PrivacyMaskingKind, value: string): string {
    let length = HASH_LENGTH;
    let placeholder = this.tag(kind, value, length);
    while (
      length < MAX_HASH_LENGTH &&
      this.values.get(placeholder) !== undefined &&
      this.values.get(placeholder)?.value !== value
    ) {
      length += 8;
      placeholder = this.tag(kind, value, length);
    }
    const existing = this.values.get(placeholder);
    if (existing?.value === value) {
      // Keep recently used values away from eviction.
      this.values.delete(placeholder);
      this.values.set(placeholder, existing);
      return placeholder;
    }
    let remove = this.values.size >= MAX_VALUES ? Math.floor(this.values.size / 10) : 0;
    for (const [key, cachedValue] of this.values) {
      const exceedsChars = this.hasAdvancedRules && this.valueChars + value.length > MAX_ADVANCED_VALUE_CHARS;
      if (remove <= 0 && !exceedsChars) break;
      this.values.delete(key);
      this.valueChars -= cachedValue.value.length;
      remove--;
    }
    this.valueChars += value.length - (this.values.get(placeholder)?.value.length ?? 0);
    this.values.set(placeholder, { kind, value });
    return placeholder;
  }

  private remember(key: string, entry: CacheEntry): void {
    const charCount = key.length + entry.text.length;
    if (charCount > CACHE_MAX_CHARS) return;
    const previous = this.cache.get(key);
    if (previous) {
      this.cacheChars -= key.length + previous.text.length;
      this.cache.delete(key);
    }
    while (
      this.cache.size >= CACHE_MAX_ENTRIES ||
      this.cacheChars + charCount > CACHE_MAX_CHARS
    ) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      const removed = this.cache.get(oldest);
      if (removed) this.cacheChars -= oldest.length + removed.text.length;
      this.cache.delete(oldest);
    }
    this.cache.set(key, entry);
    this.cacheChars += charCount;
  }
}
