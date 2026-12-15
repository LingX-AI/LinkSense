import { describe, expect, it } from "vitest";

import type { PrivacyMaskingRuntime } from "@linksense/shared";

import { PrivacyMasker } from "@linksense/shared/privacy-masking-engine";
import {
  placeholderNote,
  withChatPlaceholderNote,
  withPlaceholderNote,
} from "../src/privacy-masking/note.js";
import { maskResponsesRequest } from "../src/privacy-masking/request.js";
import {
  PrivacyRestorer,
  restoreJsonValue,
} from "../src/privacy-masking/restore.js";

const placeholderKey = "b".repeat(64);

function runtime(
  overrides: Partial<PrivacyMaskingRuntime> = {},
): PrivacyMaskingRuntime {
  return {
    revision: 1,
    secrets: true,
    personal: false,
    kinds: {},
    words: [],
    words_any_case: true,
    words_whole: true,
    actions: {},
    allow: [],
    placeholder_key: placeholderKey,
    ...overrides,
  };
}

function masker(
  overrides: Partial<PrivacyMaskingRuntime> = {},
): PrivacyMasker {
  return new PrivacyMasker(runtime(overrides));
}

describe("PrivacyMasker", () => {
  it("masks common secrets and restores them exactly", () => {
    const secrets = [
      `sk-proj-${"a".repeat(32)}`,
      `ghp_${"b".repeat(36)}`,
      `eyJ${"c".repeat(12)}.eyJ${"d".repeat(12)}.${"e".repeat(12)}`,
      `-----BEGIN PRIVATE KEY-----\n${"f".repeat(32)}\n-----END PRIVATE KEY-----`,
      `password = "correct horse battery staple"`,
      `Authorization: Bearer ${"g".repeat(24)}`,
      `postgres://user:${"h".repeat(12)}@db.example.test/app`,
    ];
    const text = secrets.join("\n");
    const mask = masker();
    const result = mask.maskText(text);
    expect(result.hits.length).toBeGreaterThanOrEqual(secrets.length);
    for (const secret of secrets) {
      expect(result.text).not.toContain(secret);
    }
    expect(result.text).toContain("{{API_KEY_");
    expect(mask.restoreText(result.text)).toBe(text);
  });

  it("keeps one placeholder per value and separates users' keys", () => {
    const first = masker();
    const second = masker({ placeholder_key: "c".repeat(64) });
    const text = "token=abcdefgh12345678";
    const one = first.maskText(text).text;
    const two = first.maskText(`again ${text}`).text;
    const other = second.maskText(text).text;
    const placeholder = one.match(/\{\{[A-Z_]+_[0-9a-f]+\}\}/u)?.[0];
    expect(placeholder).toBeTruthy();
    expect(two).toContain(placeholder);
    expect(other).not.toBe(one);
    expect(other.match(/\{\{[A-Z_]+_[0-9a-f]+\}\}/u)?.[0]).not.toBe(
      placeholder,
    );
  });

  it("lets allowlisted values and configured kinds through", () => {
    const mask = masker({
      allow: [`sk-proj-${"a".repeat(32)}`],
      secrets: false,
      words: ["Project Nightjar"],
    });
    const text = `sk-proj-${"a".repeat(32)} and Project Nightjar`;
    const result = mask.maskText(text);
    expect(result.text).toContain(`sk-proj-${"a".repeat(32)}`);
    expect(result.text).not.toContain("Project Nightjar");
    expect(result.text).toContain("{{TERM_");
  });

  it("masks a credential nested inside a separately allowlisted literal", () => {
    const credential = `sk-proj-${"a".repeat(32)}`;
    const text = `Check ${credential} today`;
    const mask = masker({ words: [text], allow: [text] });

    const result = mask.maskText(text);

    expect(result.text).toMatch(/^Check \{\{API_KEY_[a-f0-9]{16}\}\} today$/u);
    expect(mask.restoreText(result.text)).toBe(text);
  });

  it("masks the complete overlap when a literal covers only the start of a credential", () => {
    const credentialStart = `sk-proj-${"a".repeat(12)}`;
    const credential = credentialStart + "b".repeat(20);
    const text = `Check ${credential} today`;
    const mask = masker({ words: [`Check ${credentialStart}`], words_whole: false });

    const result = mask.maskText(text);

    expect(result.text).toMatch(/^\{\{TERM_[a-f0-9]{16}\}\} today$/u);
    expect(mask.restoreText(result.text)).toBe(text);
  });

  it("masks Authorization and Cookie values in JSON text", () => {
    const mask = masker();
    const text =
      '{"authorization":"Bearer abcdefghijklmnop","cookie":"session=abcdefghijklmnop; theme=dark"}';
    const result = mask.maskText(text, "embedded-json");
    expect(result.hits.length).toBeGreaterThanOrEqual(2);
    expect(result.text).not.toContain("abcdefghijklmnop");
    expect(mask.restoreText(result.text, "embedded-json")).toBe(text);
  });

  it("keeps the shell quoting around a masked Authorization header", () => {
    const mask = masker();
    const text = [
      "curl --url 'https://example.test/api' \\",
      "  -H 'authorization: Bearer abcdefghijklmnopqrstuvwxyz' \\",
      "  --insecure",
    ].join("\n");
    const result = mask.maskText(text);
    expect(result.text).toContain("authorization: {{SECRET_");
    expect(result.text).toContain("}}' \\");
    expect(result.text).toContain("--insecure");
    expect(mask.restoreText(result.text)).toBe(text);
  });

  it.each([
    'Cookie: session="fixture-value-123"; theme=light',
    `curl -H 'Cookie: session="fixture-value-123"; theme=light' https://example.test`,
    String.raw`curl -H "Cookie: session=\"fixture-value-123\"; theme=light" https://example.test`,
  ])("masks a quoted Cookie value without changing shell delimiters: %s", (text) => {
    const mask = masker();
    const result = mask.maskText(text);
    expect(result.text).not.toContain("fixture-value-123");
    expect(result.text).not.toContain("theme=light");
    expect(result.text).toBe(
      text.replace(/session=.*?theme=light/u, result.hits[0]?.placeholder ?? ""),
    );
    expect(mask.restoreText(result.text)).toBe(text);
  });

  it("does not mask variables, counts, or public-key names", () => {
    const mask = masker();
    const text = [
      "token = requestToken",
      "const apiKey = process.env.API_KEY",
      "token_count = 12345678",
      "sort_key = created_at",
      "public_key = abcdefghijklmnop",
    ].join("\n");
    expect(mask.maskText(text).text).toBe(text);
  });

  it("matches custom words by case and whole word", () => {
    const sensitive = masker({
      secrets: false,
      words: ["nightjar"],
      words_any_case: true,
      words_whole: true,
    });
    expect(sensitive.maskText("NIGHTJAR and xnightjarx").text).not.toContain(
      "NIGHTJAR",
    );
    expect(sensitive.maskText("NIGHTJAR and xnightjarx").text).toContain(
      "xnightjarx",
    );
    const exact = masker({
      secrets: false,
      words: ["Nightjar"],
      words_any_case: false,
      words_whole: true,
    });
    expect(exact.maskText("nightjar Nightjar").text).toContain("nightjar");
    expect(exact.maskText("nightjar Nightjar").text).not.toContain("Nightjar");
  });

  it("keeps whole-word and case restrictions for custom words in assistant history", () => {
    const mask = masker({ words: ["TestTerm"], words_any_case: false });
    const body = {
      input: [
        { role: "user", content: "TestTerm" },
        { role: "assistant", content: "PrefixTestTerm testterm TestTerm" },
      ],
    };

    maskResponsesRequest(body, mask);

    expect(body.input[1]?.content).toMatch(/^PrefixTestTerm testterm \{\{TERM_[0-9a-f]{16}\}\}$/u);
  });

  it("tries the shorter whole word if a longer candidate ends inside a word", () => {
    const mask = masker({ secrets: false, words: ["Nightjar", "Nightjar deployment"] });
    const text = "Nightjar deployments; Nightjar deployment";
    const result = mask.maskText(text);
    expect(result.hits.map((hit) => hit.length)).toEqual([8, 19]);
    expect(mask.restoreText(result.text)).toBe(text);
  });

  it("counts Chinese text as wordless like magpie's wordRune", () => {
    const mask = masker({
      secrets: false,
      words: ["Nightjar", "哈哈哈"],
      words_any_case: true,
      words_whole: true,
    });
    // Chinese puts no spaces between words, so its words match inside text.
    const chinese = mask.maskText("Nightjar 与哈哈哈今天上线。").text;
    expect(chinese).not.toContain("哈哈哈");
    expect(chinese.match(/\{\{TERM_/g)).toHaveLength(2);
    // A Latin word right beside a Chinese letter is still whole.
    expect(mask.maskText("用Nightjar做演示。").text).not.toContain("Nightjar");
    // A longer Latin token beside Chinese still keeps the word inside it.
    expect(mask.maskText("用XNightjar做演示。").text).toContain("XNightjar");
  });

  it("treats a number with its decimals as one whole word", () => {
    const mask = masker({
      secrets: false,
      words: ["123456"],
      words_whole: true,
    });
    expect(mask.maskText("code 123456.").text).not.toContain("123456");
    expect(mask.maskText("0.123456").text).toBe("0.123456");
    expect(mask.maskText("123456.78").text).toBe("123456.78");
  });

  it("leaves ids, schemas and sealed values alone while masking text", () => {
    const mask = masker({ words: ["Acme"] });
    const body = {
      model: "gpt-5.5",
      instructions: "You work for Acme.",
      input: [
        { type: "message", role: "user", content: [{ type: "input_text", text: "Acme secret" }] },
        {
          type: "function_call",
          name: "lookup",
          call_id: "call_123",
          arguments: '{"query":"Acme"}',
        },
        {
          type: "reasoning",
          encrypted_content: "Acme sealed",
          summary: [{ type: "summary_text", text: "Acme summary" }],
        },
      ],
      tools: [
        {
          type: "function",
          name: "lookup",
          description: "Find Acme records",
          parameters: {
            type: "object",
            properties: { q: { type: "string", description: "Acme query" } },
          },
          strict: true,
        },
      ],
      prompt_cache_key: "Acme-cache",
      previous_response_id: "Acme-response",
    };
    const hits = maskResponsesRequest(body, mask);
    const serialized = JSON.stringify(body);
    expect(hits.length).toBeGreaterThan(0);
    expect(serialized).not.toContain("You work for Acme");
    expect(serialized).not.toContain("Acme secret");
    expect(serialized).not.toContain('"Acme"');
    expect(serialized).not.toContain("Acme summary");
    expect(serialized).not.toContain("Find Acme records");
    expect(serialized).toContain('"model":"gpt-5.5"');
    expect(serialized).toContain('"call_id":"call_123"');
    expect(serialized).toContain('"name":"lookup"');
    expect(serialized).toContain('"parameters"');
    expect(serialized).toContain('"prompt_cache_key":"Acme-cache"');
    expect(serialized).toContain('"previous_response_id":"Acme-response"');
    expect(serialized).toContain("Acme sealed");
    expect(serialized).toContain("Acme query");
  });

  it("masks secrets in long compact JSON tool output", () => {
    const secret = `sk-proj-${"k".repeat(32)}`;
    const output = JSON.stringify({
      padding: "x".repeat(9_000),
      api_key: secret,
    });
    const body = {
      input: [
        { type: "function_call_output", call_id: "call_1", output },
      ],
    };
    const mask = masker();

    const hits = maskResponsesRequest(body, mask);

    expect(hits).not.toHaveLength(0);
    expect(body.input[0]?.output).not.toContain(secret);
    expect(mask.restoreText(body.input[0]?.output ?? "")).toBe(output);
  });

  it("masks and restores data-prefixed text while keeping binary data URLs", () => {
    const secret = `sk-proj-${"m".repeat(32)}`;
    const mask = masker({ words: ["AAAA"], words_whole: false });
    const body = {
      input: `data: my key is ${secret}`,
      file_data: "data:application/pdf;base64,AAAA",
      image_url: "data:image/png;base64,AAAA",
    };

    maskResponsesRequest(body, mask);

    expect(body.input).not.toContain(secret);
    expect(body.file_data).toBe("data:application/pdf;base64,AAAA");
    expect(body.image_url).toBe("data:image/png;base64,AAAA");
    expect(restoreJsonValue({ text: body.input }, mask)).toEqual({
      text: `data: my key is ${secret}`,
    });
  });

  it("masks protocol-like field names in tool data without changing actual protocol fields", () => {
    const privateValue = `sk-proj-${"u".repeat(32)}`;
    const protocolImageUrl = `https://images.example.test/${privateValue}.png`;
    const responseText = {
      format: {
        type: "json_schema",
        name: privateValue,
        schema: { type: "object", properties: {} },
      },
    };
    const output = {
      id: privateValue,
      url: `https://user:${privateValue}@example.test`,
      image_url: `https://example.test/image.png?token=${privateValue}`,
      text: { value: privateValue },
      format: { value: privateValue },
    };
    const originalOutput = structuredClone(output);
    const body = {
      text: responseText,
      metadata: {
        id: privateValue,
        text: { value: privateValue },
        format: { value: privateValue },
      },
      input: [
        { type: "input_image", image_url: protocolImageUrl },
        { type: "computer_screenshot", image_url: protocolImageUrl },
        { type: "function_call_output", call_id: "call_1", output },
      ],
    };
    const mask = masker();

    const hits = maskResponsesRequest(body, mask);

    expect(body.text).toEqual(responseText);
    expect(body.input[0]).toEqual({
      type: "input_image",
      image_url: protocolImageUrl,
    });
    expect(body.input[1]).toEqual({
      type: "computer_screenshot",
      image_url: protocolImageUrl,
    });
    expect(JSON.stringify(body.metadata)).not.toContain(privateValue);
    expect(JSON.stringify(body.input[2]?.output)).not.toContain(privateValue);
    expect(hits.filter((hit) => hit.location === "tool_output").length)
      .toBeGreaterThanOrEqual(5);
    expect(restoreJsonValue(body.input[2]?.output, mask)).toEqual(originalOutput);
  });

  it("restores a value with quotes and newlines inside tool arguments", () => {
    const value = 'p"w\\ord\nline';
    const mask = masker();
    const body = {
      input: [
        {
          type: "function_call",
          name: "run",
          call_id: "call_1",
          arguments: JSON.stringify({ password: value }),
        },
      ],
    };
    maskResponsesRequest(body, mask);
    const maskedArguments = (body.input[0] as { arguments: string }).arguments;
    expect(maskedArguments).not.toContain("p\\\"w");
    const placeholder = maskedArguments.match(
      /\{\{[A-Z_]+_[0-9a-f]+\}\}/u,
    )?.[0];
    expect(placeholder).toBeTruthy();
    const restorer = new PrivacyRestorer(mask);
    const [event] = restorer.restoreEvent("response.output_item.done", {
      type: "response.output_item.done",
      output_index: 0,
      item: {
        type: "function_call",
        name: "run",
        call_id: "call_1",
        arguments: maskedArguments,
      },
    });
    expect(event).toBeTruthy();
    const restored = event?.payload.item as { arguments: string };
    expect(JSON.parse(restored.arguments)).toEqual({ password: value });
  });

  it("keeps tool arguments valid when a value contains a secret header", () => {
    const value = `Bearer ${"r".repeat(24)}`;
    const args = {
      headers: `Authorization: ${value}`,
      other: "retained",
    };
    const body = {
      input: [
        {
          type: "function_call",
          name: "run",
          call_id: "call_1",
          arguments: JSON.stringify(args),
        },
      ],
    };
    const mask = masker();

    maskResponsesRequest(body, mask);

    const masked = body.input[0]?.arguments ?? "";
    expect(masked).not.toContain(value);
    expect(JSON.parse(masked)).toEqual({
      headers: expect.stringMatching(/^Authorization: \{\{SECRET_/u),
      other: "retained",
    });
    expect(JSON.parse(mask.restoreText(masked, "embedded-json"))).toEqual(
      args,
    );
  });

  it("masks decoded strings in tool arguments as in a plain-text preview", () => {
    const mask = masker({ words: ["Nightjar", 'internal"project'] });
    const args = { task: 'notes:\nNightjar uses internal"project' };
    const preview = mask.maskText(args.task);
    const body = {
      input: [{ type: "function_call", arguments: JSON.stringify(args) }],
    };

    const hits = maskResponsesRequest(body, mask);
    const masked = body.input[0]?.arguments ?? "";
    expect(hits.map((hit) => hit.placeholder)).toEqual(
      preview.hits.map((hit) => hit.placeholder),
    );
    expect(JSON.parse(masked)).toEqual({ task: preview.text });
    expect(JSON.parse(mask.restoreText(masked, "embedded-json"))).toEqual(args);
  });

  it("preserves untouched argument syntax and large numeric literals", () => {
    const mask = masker({ words: ["Nightjar"] });
    const args = '{ "account": 9007199254740993, "task": "\\u004eightjar" }';
    const body = { input: [{ type: "function_call", arguments: args }] };
    const [hit] = maskResponsesRequest(body, mask);

    expect(hit?.action).toBe("mask");
    expect(body.input[0]?.arguments).toBe(
      `{ "account": 9007199254740993, "task": "${hit?.placeholder}" }`,
    );
  });

  it("treats a metadata field named arguments as text, not a tool payload", () => {
    const mask = masker({ words: ["Nightjar"] });
    const body = { metadata: { arguments: "Nightjar rollout notes" } };
    const [hit] = maskResponsesRequest(body, mask);
    expect(hit).toMatchObject({ kind: "TERM", location: "other" });
    expect(body.metadata.arguments).toBe(`${hit?.placeholder} rollout notes`);
  });

  it.each([
    { scenario: "without registered values", spaces: 1, register: false },
    { scenario: "with extended template spacing", spaces: 300, register: true },
  ])("forwards an ordinary tool template immediately $scenario", ({ spaces, register }) => {
    const mask = masker({ words: ["Nightjar"] });
    if (register) mask.maskText("Nightjar");
    const restorer = new PrivacyRestorer(mask);
    const event = "response.function_call_arguments.delta";
    const templateStart = {
      item_id: "call_template",
      delta: '{"template":"{{' + " ".repeat(spaces),
    };
    const otherTool = { item_id: "call_other", delta: '{"value":"ordinary text"}' };
    const templateEnd = { item_id: "call_template", delta: 'name }}"}' };

    for (const payload of [templateStart, otherTool, templateEnd]) {
      expect(restorer.restoreEvent(event, payload)).toEqual([{ event, payload }]);
    }
    expect(restorer.flush()).toEqual([]);
  });

  it("restores a placeholder split between two deltas", () => {
    const mask = masker();
    const original = "my key is sk-proj-" + "z".repeat(32);
    const masked = mask.maskText(original).text;
    const placeholder = masked.match(
      /\{\{[A-Z_]+_[0-9a-f]+\}\}/u,
    )?.[0];
    expect(placeholder).toBeTruthy();
    const split = masked.indexOf(placeholder as string) + 6;
    const before = masked.slice(0, split);
    const after = masked.slice(split);
    const restorer = new PrivacyRestorer(mask);
    const first = restorer.restoreEvent("response.output_text.delta", {
      type: "response.output_text.delta",
      output_index: 0,
      content_index: 0,
      item_id: "item_1",
      delta: before,
    });
    const second = restorer.restoreEvent("response.output_text.delta", {
      type: "response.output_text.delta",
      output_index: 0,
      content_index: 0,
      item_id: "item_1",
      delta: after,
    });
    const text = [...first, ...second]
      .map((event) => event.payload.delta)
      .join("");
    expect(text).toBe(original);
  });

  it("restores placeholders split at every character boundary", () => {
    const mask = masker();
    const original = `sk-proj-${"v".repeat(32)}`;
    const masked = mask.maskText(original).text;

    for (let split = 1; split < masked.length; split += 1) {
      const restorer = new PrivacyRestorer(mask);
      const events = [
        ...restorer.restoreEvent("response.output_text.delta", {
          item_id: "item_1",
          delta: masked.slice(0, split),
        }),
        ...restorer.restoreEvent("response.output_text.delta", {
          item_id: "item_1",
          delta: masked.slice(split),
        }),
        ...restorer.flush(),
      ];
      expect(events.map((event) => event.payload.delta).join("")).toBe(
        original,
      );
    }
  });

  it("keeps a split placeholder across a keepalive event", () => {
    const mask = masker();
    const original = "my key is sk-proj-" + "y".repeat(32);
    const masked = mask.maskText(original).text;
    const placeholder = masked.match(
      /\{\{[A-Z_]+_[0-9a-f]+\}\}/u,
    )?.[0];
    const split = masked.indexOf(placeholder as string) + 6;
    const restorer = new PrivacyRestorer(mask);
    const first = restorer.restoreEvent("response.output_text.delta", {
      type: "response.output_text.delta",
      output_index: 0,
      item_id: "item_1",
      delta: masked.slice(0, split),
    });
    const keepalive = restorer.restoreEvent("response.in_progress", {
      type: "response.in_progress",
      response: { id: "resp_1", status: "in_progress" },
    });
    const second = restorer.restoreEvent("response.output_text.delta", {
      type: "response.output_text.delta",
      output_index: 0,
      item_id: "item_1",
      delta: masked.slice(split),
    });
    const deltas = [...first, ...keepalive, ...second]
      .filter((event) => event.event === "response.output_text.delta")
      .map((event) => event.payload.delta)
      .join("");
    expect(deltas).toBe(original);
    expect([...first, ...keepalive, ...second].map((event) => event.event)).toEqual([
      "response.output_text.delta",
      "response.in_progress",
      "response.output_text.delta",
    ]);
  });

  it("restores split placeholders across interleaved tool calls", () => {
    const mask = masker();
    const values = [
      `sk-proj-${"n".repeat(32)}`,
      `sk-proj-${"o".repeat(32)}`,
    ];
    const arguments_ = values.map((value) =>
      JSON.stringify({ key: mask.maskText(value).text }),
    );
    const restorer = new PrivacyRestorer(mask);
    const events = [
      ...restorer.restoreEvent("response.function_call_arguments.delta", {
        sequence_number: 1,
        item_id: "call_1",
        delta: arguments_[0]?.slice(0, 15),
      }),
      ...restorer.restoreEvent("response.output_item.added", {
        sequence_number: 2,
        output_index: 1,
        item: { id: "call_2", type: "function_call" },
      }),
      ...restorer.restoreEvent("response.function_call_arguments.delta", {
        sequence_number: 3,
        item_id: "call_2",
        delta: arguments_[1]?.slice(0, 15),
      }),
      ...restorer.restoreEvent("response.function_call_arguments.delta", {
        sequence_number: 4,
        item_id: "call_2",
        delta: arguments_[1]?.slice(15),
      }),
      ...restorer.restoreEvent("response.output_item.done", {
        sequence_number: 5,
        output_index: 1,
        item: { id: "call_2", type: "function_call" },
      }),
      ...restorer.restoreEvent("response.function_call_arguments.delta", {
        sequence_number: 6,
        item_id: "call_1",
        delta: arguments_[0]?.slice(15),
      }),
      ...restorer.flush(),
    ];

    expect(events.map((event) => event.payload.sequence_number)).toEqual([1, 2, 3, 4, 5, 6]);
    for (const [index, value] of values.entries()) {
      const text = events
        .filter(
          (event) =>
            event.event === "response.function_call_arguments.delta" &&
            event.payload.item_id === `call_${index + 1}`,
        )
        .map((event) => event.payload.delta)
        .join("");
      expect(JSON.parse(text)).toEqual({ key: value });
    }
  });

  it("uses JSON escaping when a split MCP argument is restored", () => {
    const value = 'fixture"with\\slashes\nand a newline';
    const mask = masker({ words: [value] });
    const placeholder = mask.maskText(value).text;
    const arguments_ = JSON.stringify({ value: placeholder });
    const restorer = new PrivacyRestorer(mask);
    const event = "response.mcp_call_arguments.delta";
    const fields = { type: event, item_id: "mcp_1", output_index: 0 };
    const split = arguments_.indexOf(placeholder) + 7;

    const events = [
      ...restorer.restoreEvent(event, { ...fields, delta: arguments_.slice(0, split) }),
      ...restorer.restoreEvent(event, { ...fields, delta: arguments_.slice(split) }),
    ];
    expect(JSON.parse(events.map(({ payload }) => payload.delta).join(""))).toEqual({ value });
  });

  it.each([
    "response.output_item.done",
    "response.completed",
    "response.failed",
    "response.incomplete",
  ])("flushes an unfinished placeholder before %s", (eventName) => {
    const mask = masker();
    mask.maskText("sk-proj-" + "a".repeat(32));
    const restorer = new PrivacyRestorer(mask);
    const delta = "unfinished {{API_KEY_";
    expect(
      restorer.restoreEvent("response.output_text.delta", {
        item_id: "item_1",
        delta,
      }),
    ).toEqual([]);

    expect(
      restorer.restoreEvent(eventName, { item: { id: "item_1" } }),
    ).toMatchObject([
      { event: "response.output_text.delta", payload: { delta } },
      { event: eventName },
    ]);
    expect(restorer.flush()).toEqual([]);
  });

  it("keeps an own JSON key and the input object intact when restoring its value", () => {
    const value = "Private project label";
    const mask = masker({ words: [value] });
    const placeholder = mask.maskText(value).text;
    const input = { ["__proto__"]: { value: placeholder }, signature: placeholder };

    const restored = restoreJsonValue(input, mask);

    expect(Object.getPrototypeOf(restored)).toBe(Object.prototype);
    expect(Object.getOwnPropertyDescriptor(restored, "__proto__")?.value).toEqual({ value });
    expect(restored).toHaveProperty("signature", placeholder);
    expect(input["__proto__"].value).toBe(placeholder);
  });

  it("keeps an unfinished tool argument suffix after restoring a complete placeholder", () => {
    const value = 'fixture"with\\slashes\nand a newline';
    const mask = masker({ words: [value] });
    const tag = mask.maskText(value).text;
    const rewritten = `{{ ${tag.slice(2, -2).toLowerCase()} }}`;
    const suffix = "{{ api_key_0123";
    const delta = JSON.stringify({ known: rewritten, pending: suffix }).slice(0, -2);
    const expected = JSON.stringify({ known: value, pending: suffix }).slice(0, -2);
    const event = "response.function_call_arguments.delta";
    const restorer = new PrivacyRestorer(mask);
    const payload = { item_id: "call_1", delta, metadata: { value: rewritten } };

    expect(restorer.restoreEvent(event, payload)).toEqual([]);
    expect(restorer.flush()).toEqual([
      { event, payload: { ...payload, delta: expected, metadata: { value } } },
    ]);
  });

  it("leaves an unknown placeholder as it came", () => {
    const mask = masker();
    const unknown = "{{API_KEY_0123456789abcdef}}";
    expect(mask.restoreText(`before ${unknown} after`)).toBe(
      `before ${unknown} after`,
    );
  });
});

describe("placeholder note", () => {
  function maskedBody(text: string): Record<string, unknown> {
    const mask = masker();
    const body = {
      instructions: "You write files.",
      input: [
        { type: "message", role: "user", content: [{ type: "input_text", text }] },
      ],
    };
    maskResponsesRequest(body, mask);
    return body;
  }

  it("says placeholders are put back, after the item they first appear in", () => {
    const body = maskedBody(`write ${`sk-proj-${"p".repeat(32)}`} to the file`);
    const noted = withPlaceholderNote(body) as {
      input: Array<Record<string, unknown>>;
    };
    expect(noted.input).toHaveLength(2);
    expect(noted.input[0]?.role).toBe("user");
    expect(noted.input[1]?.role).toBe("developer");
    expect(JSON.stringify(noted.input[1])).toContain(placeholderNote);
    expect(JSON.stringify(noted.input[1])).not.toContain("sk-proj-");
  });

  it("is not added when nothing was masked, and stays the same on later turns", () => {
    const clean = {
      input: [
        { type: "message", role: "user", content: [{ type: "input_text", text: "hello" }] },
      ],
    };
    expect(withPlaceholderNote(clean)).toBe(clean);

    const body = maskedBody(`write ${`sk-proj-${"q".repeat(32)}`} to the file`);
    const first = withPlaceholderNote(body);
    const second = withPlaceholderNote(structuredClone(body));
    expect(second).toEqual(first);
  });

  it("skips a request that continues a stored response", () => {
    const body = maskedBody(`write ${`sk-proj-${"r".repeat(32)}`} to the file`);
    const stored = { ...body, previous_response_id: "resp_1" };
    expect(withPlaceholderNote(stored)).toBe(stored);
  });

  it("is never masked or restored as a placeholder itself", () => {
    const mask = masker();
    expect(mask.maskText(placeholderNote).text).toBe(placeholderNote);
    expect(mask.restoreText(placeholderNote)).toBe(placeholderNote);
    expect(placeholderNote).not.toMatch(/\{\{[A-Z_]+_[0-9a-f]{16,32}\}\}/u);
  });
});

describe("chat placeholder note", () => {
  it("joins the earliest message that holds a placeholder", () => {
    const chat = {
      messages: [
        { role: "system", content: "You write files." },
        { role: "user", content: "please write the file" },
        { role: "assistant", content: "ok", tool_calls: [] },
        { role: "user", content: "password={{SECRET_0123456789abcdef}}" },
      ],
    };
    const noted = withChatPlaceholderNote(chat) as {
      messages: Array<Record<string, unknown>>;
    };
    expect(noted.messages[0]?.content).toBe("You write files.");
    expect(noted.messages[3]?.content).toBe(
      `password={{SECRET_0123456789abcdef}}\n\n${placeholderNote}`,
    );
  });

  it("appends to the system message when a tool holds the placeholder", () => {
    const chat = {
      messages: [{ role: "system", content: "You write files." }],
      tools: [{ type: "function", function: { name: "f", description: "{{TERM_0123456789abcdef}}" } }],
    };
    const noted = withChatPlaceholderNote(chat) as {
      messages: Array<Record<string, unknown>>;
    };
    expect(noted.messages[0]?.content).toBe(
      `You write files.\n\n${placeholderNote}`,
    );
  });

  it("is left out when the conversation has no placeholder", () => {
    const chat = { messages: [{ role: "user", content: "hello" }] };
    expect(withChatPlaceholderNote(chat)).toBe(chat);
  });
});

describe("mask request hit locations", () => {
  it("says where in the request each value appeared", () => {
    const mask = masker({ words: ["Acme"] });
    const body = {
      instructions: "You work for Acme.",
      input: [
        {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "Acme secret" }],
        },
        {
          type: "function_call",
          name: "lookup",
          call_id: "call_1",
          arguments: '{"query":"Acme"}',
        },
        {
          type: "function_call_output",
          call_id: "call_1",
          output: "Acme output",
        },
      ],
      tools: [
        {
          type: "function",
          name: "lookup",
          description: "Find Acme records",
          parameters: { type: "object", properties: {} },
        },
      ],
    };
    const hits = maskResponsesRequest(body, mask);
    expect(new Set(hits.map((hit) => hit.location))).toEqual(
      new Set(["instructions", "prompt", "tool_arguments", "tool_output", "tools"]),
    );
  });

  it("distinguishes deferred tool definitions, tool calls, results, and developer instructions", () => {
    const mask = masker({ words: ["Nightjar"] });
    const body = {
      input: [
        { role: "developer", content: "Nightjar instructions" },
        { type: "custom_tool_call", name: "apply_patch", input: "Nightjar content" },
        { type: "tool_search_call", arguments: { query: "Nightjar" } },
        {
          type: "tool_search_output",
          tools: [{ type: "function", name: "lookup", description: "Find Nightjar" }],
        },
        {
          type: "additional_tools",
          tools: [{ type: "function", name: "lookup", description: "List Nightjar" }],
        },
      ],
    };

    expect(maskResponsesRequest(body, mask).map((hit) => hit.location)).toEqual([
      "instructions",
      "tool_arguments",
      "tool_arguments",
      "tool_output",
      "tools",
    ]);
    expect(JSON.stringify(body)).not.toContain("Nightjar");
  });
});
