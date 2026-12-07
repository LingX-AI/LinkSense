import { lstatSync, readdirSync, readFileSync, symlinkSync, unlinkSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const root = resolve(process.argv[2]);
const assetDirectory = join(root, "assets");
const builtAssets = readdirSync(assetDirectory, { withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => entry.name);

// Keep both URLs for artifacts emitted by Vite and also copied by its plugins.
for (const [alias, filenamePattern] of [
  ["assets/embed-app.css", /^app-[\w-]+\.css$/u],
  ["vendor/ppt/ppt-font-cjk.otf", /^ppt-font-cjk-[\w-]+\.otf$/u],
  ["vendor/ppt/ppt-native.wasm", /^ppt-native-[\w-]+\.wasm$/u],
]) {
  const aliasPath = join(root, alias);
  const original = builtAssets.find((filename) => filenamePattern.test(filename));
  if (!original || !lstatSync(aliasPath, { throwIfNoEntry: false })?.isFile()) continue;
  const originalPath = join(assetDirectory, original);
  if (!readFileSync(aliasPath).equals(readFileSync(originalPath))) continue;
  unlinkSync(aliasPath);
  symlinkSync(relative(dirname(aliasPath), originalPath), aliasPath);
}
