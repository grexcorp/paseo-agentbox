// The packages collect.sh installs into its throwaway copy, one name@version per line: the newest
// @getpaseo/plugin, and each peer the SDK pins to one exact version that the plugin names too (zod), at the
// SDK's version. Without the peer, npm refuses the install (ERESOLVE) as soon as the SDK pins another version
// than the plugin. A peer with a range is left to the plugin's own version; when that is outside the range,
// the install fails and the watch reports `RED install`.
//
// Usage: node install-specs.mjs <newest version> <the copy's package.json> <peers.json>
// peers.json holds `npm view @getpaseo/plugin@<newest> peerDependencies --json` (empty when it has none).
// npm data is data: only plain versions are passed on, and only for names the plugin's package.json holds.
import { readFileSync } from "node:fs";

const [latest, packageFile, peersFile] = process.argv.slice(2);
if (!latest || !packageFile || !peersFile) {
  console.error("usage: install-specs.mjs <newest version> <package.json> <peers.json>");
  process.exit(2);
}

const PLAIN_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/;
if (!PLAIN_VERSION.test(latest)) {
  console.error(`not a plain version: ${JSON.stringify(latest.slice(0, 40))}`);
  process.exit(1);
}

const pkg = JSON.parse(readFileSync(packageFile, "utf8"));
const own = new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})]);
const text = readFileSync(peersFile, "utf8").trim();
const peers = text ? JSON.parse(text) : {};

const specs = [`@getpaseo/plugin@${latest}`];
for (const [name, version] of Object.entries(peers)) {
  if (name !== "@getpaseo/plugin" && own.has(name) && typeof version === "string" && PLAIN_VERSION.test(version)) {
    specs.push(`${name}@${version}`);
  }
}
console.log(specs.join("\n"));
