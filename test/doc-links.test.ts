// A link or picture address that leads into this repository on GitHub names the branch `main` and no other: a page that
// was looked at on its topic branch would else lose its pictures and links once that branch is deleted. README.md and
// OVERVIEW.md need whole addresses, as npm and Paseo's plugin store show them too.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, shippedSources } from "./sources";

const REPOSITORY = "grexcorp/paseo-agentbox";
const ADDRESS = new RegExp(
  `(?:github\\.com/${REPOSITORY}/(?:blob|tree|raw|edit|blame|commits)|raw\\.githubusercontent\\.com/${REPOSITORY})/[^\\s"'\`<>()\\[\\]]*`,
  "gi",
);
const ON_MAIN = /\/paseo-agentbox\/(?:(?:blob|tree|raw|edit|blame|commits)\/)?main(?![\w-]|\.\w)/i;

/** The addresses in `text` that lead into this repository at another branch, tag or commit than `main`. */
const offMain = (text: string) =>
  [...text.matchAll(ADDRESS)].map(([address]) => address).filter((a) => !ON_MAIN.test(a));

test("a link into this repository on another branch than main is found, one on main is not", () => {
  const page = `https://github.com/${REPOSITORY}`;
  const raw = `https://raw.githubusercontent.com/${REPOSITORY}`;
  const good = [
    `${page}/blob/main/docs/setup.md#boxes`,
    `${page}/tree/main`,
    `${page}/tree/main.`,
    `${raw}/main/assets/icon.png`,
  ];
  const bad = [`${page}/blob/some-topic/docs/setup.md`, `${page}/tree/main-2`, `${raw}/some-topic/assets/icon.png`];
  assert.deepEqual(offMain(good.map((a) => `[a](${a}) <img src="${a}">`).join("\n")), []);
  assert.deepEqual(
    offMain(bad.map((a) => `[a](${a})`).join("\n")),
    bad.map((a) => a.slice("https://".length)),
  );
});

test("every link of the docs, the manifests and the plugin's scripts into this repository on GitHub names main", () => {
  const pages = readdirSync(ROOT).filter((name) => /\.(?:md|json)$/.test(name));
  const docs = readdirSync(join(ROOT, "docs"), { recursive: true, encoding: "utf8" })
    .filter((name) => /\.(?:md|svg)$/.test(name))
    .map((name) => join("docs", name));
  const texts = [...pages, ...docs].map((file): [string, string] => [file, readFileSync(join(ROOT, file), "utf8")]);
  assert.ok(
    texts.some(([file, text]) => file === "README.md" && text.match(ADDRESS)),
    "README.md has no such link",
  );
  const found = [...texts, ...shippedSources()].flatMap(([file, text]) => offMain(text).map((a) => `${file}: ${a}`));
  assert.deepEqual(found, []);
});
