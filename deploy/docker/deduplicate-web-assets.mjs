import { lstatSync, readdirSync, readFileSync, symlinkSync, unlinkSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const root = resolve(process.argv[2]);
const assetDirectory = join(root, "assets");
const builtAssets = readdirSync(assetDirectory, { withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => entry.name);

function deduplicateAsset(aliasPath, originalPath) {
  if (!lstatSync(aliasPath, { throwIfNoEntry: false })?.isFile()) return;
  if (!lstatSync(originalPath, { throwIfNoEntry: false })?.isFile()) return;
  if (!readFileSync(aliasPath).equals(readFileSync(originalPath))) return;
  unlinkSync(aliasPath);
  symlinkSync(relative(dirname(aliasPath), originalPath), aliasPath);
}

// Keep both URLs for artifacts emitted by Vite and also copied by its plugins.
for (const [alias, filenamePattern] of [
  ["assets/embed-app.css", /^app-[\w-]+\.css$/u],
  ["vendor/ppt/ppt-font-cjk.otf", /^ppt-font-cjk-[\w-]+\.otf$/u],
  ["vendor/ppt/ppt-native.wasm", /^ppt-native-[\w-]+\.wasm$/u],
]) {
  const original = builtAssets.find((filename) => filenamePattern.test(filename));
  if (original) deduplicateAsset(join(root, alias), join(assetDirectory, original));
}

// Docusaurus emits a separate font directory for each locale.
const englishFonts = join(root, "en-US/assets/fonts");
if (lstatSync(englishFonts, { throwIfNoEntry: false })?.isDirectory()) {
  for (const name of readdirSync(englishFonts)) {
    if (name.endsWith(".woff2")) {
      deduplicateAsset(join(englishFonts, name), join(assetDirectory, "fonts", name));
    }
  }
}
