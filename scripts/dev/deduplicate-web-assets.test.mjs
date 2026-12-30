import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const script = fileURLToPath(new URL("../../deploy/docker/deduplicate-web-assets.mjs", import.meta.url));

function buildFixture(t, files) {
  const output = mkdtempSync(join(tmpdir(), "linksense-static-assets-"));
  t.after(() => rmSync(output, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) {
    const path = join(output, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  execFileSync(process.execPath, [script, output]);
  return output;
}

test("the Web image stores identical release assets once and keeps their stable URLs", (t) => {
  const output = buildFixture(t, {
    "assets/app-test.css": "same stylesheet",
    "assets/embed-app.css": "same stylesheet",
    "assets/ppt-font-cjk-ABc123.otf": "same font",
    "vendor/ppt/ppt-font-cjk.otf": "same font",
    "assets/ppt-native-Xy_567.wasm": "same WASM",
    "vendor/ppt/ppt-native.wasm": "same WASM",
  });

  for (const [alias, target, content] of [
    ["assets/embed-app.css", "app-test.css", "same stylesheet"],
    ["vendor/ppt/ppt-font-cjk.otf", "../../assets/ppt-font-cjk-ABc123.otf", "same font"],
    ["vendor/ppt/ppt-native.wasm", "../../assets/ppt-native-Xy_567.wasm", "same WASM"],
  ]) {
    const path = join(output, alias);
    assert.equal(readlinkSync(path), target);
    assert.equal(readFileSync(path, "utf8"), content);
  }
});

test("the Web image leaves differing or unmatched assets in place without adding new URLs", (t) => {
  const output = buildFixture(t, {
    "assets/app-test.css": ".link { color: blue }",
    "assets/embed-app.css": ".link { color: cyan }",
    "assets/ppt-native-future.wasm": "new WASM",
    "vendor/ppt/ppt-font-cjk.otf": "font only copied at vendor path",
  });

  for (const [name, content] of [
    ["assets/embed-app.css", ".link { color: cyan }"],
    ["vendor/ppt/ppt-font-cjk.otf", "font only copied at vendor path"],
  ]) {
    const path = join(output, name);
    assert.ok(lstatSync(path).isFile());
    assert.equal(readFileSync(path, "utf8"), content);
  }
  assert.equal(existsSync(join(output, "vendor/ppt/ppt-native.wasm")), false);
});

test("the Help Center image shares only byte-identical WOFF2 fonts between locales", (t) => {
  const output = buildFixture(t, {
    "assets/fonts/shared.woff2": "shared font",
    "en-US/assets/fonts/shared.woff2": "shared font",
    "assets/fonts/different.woff2": "Chinese font",
    "en-US/assets/fonts/different.woff2": "English font",
    "assets/fonts/chinese-only.woff2": "Chinese only",
    "en-US/assets/fonts/english-only.woff2": "English only",
    "assets/fonts/NOTICE.txt": "font notice",
    "en-US/assets/fonts/NOTICE.txt": "font notice",
  });

  const sharedFont = join(output, "en-US/assets/fonts/shared.woff2");
  assert.equal(readlinkSync(sharedFont), "../../../assets/fonts/shared.woff2");
  assert.equal(readFileSync(sharedFont, "utf8"), "shared font");
  for (const [name, content] of [
    ["assets/fonts/shared.woff2", "shared font"],
    ["en-US/assets/fonts/different.woff2", "English font"],
    ["assets/fonts/chinese-only.woff2", "Chinese only"],
    ["en-US/assets/fonts/english-only.woff2", "English only"],
    ["en-US/assets/fonts/NOTICE.txt", "font notice"],
  ]) {
    const path = join(output, name);
    assert.ok(lstatSync(path).isFile());
    assert.equal(readFileSync(path, "utf8"), content);
  }
});
