import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { adminNames, languagesContainerfile, PINS } from "../server/box-languages";
import { BOX_LANGUAGES, inOrder, KIT_HOST, LANGUAGES, type BoxLanguage } from "../shared/box-languages";
import { boxSettingsSchema, DEFAULT_BOX_SETTINGS } from "../shared/box-settings";
import { propertyOptions } from "./property";
import { ROOT } from "./sources";

/*
 * The languages in the boxes (B53): the Containerfile of the image's layer with them, read as text. That it
 * builds and that each language server answers takes a network and Podman: by hand on a host, before a release.
 */

const OPTIONS = propertyOptions({ seed: 313, numRuns: 200 });
/** The plugin of each language, by the name of Claude Code's official one. */
const NAMES: Record<BoxLanguage, string> = {
  typescript: "typescript-lsp",
  python: "pyright-lsp",
  go: "gopls-lsp",
  rust: "rust-analyzer-lsp",
  csharp: "csharp-lsp",
};
const ours = (language: BoxLanguage) => `${NAMES[language]}@paseo-agentbox`;
const official = (language: BoxLanguage) => `${NAMES[language]}@claude-plugins-official`;
const KIT = "lsp-enforcement-kit@paseo-agentbox";
const KIT_NAME = "lsp-enforcement-kit";
const KIT_VARIABLE = "LSP_KIT_MANAGED_DIR";
const SETTINGS = "/etc/claude-code/managed-settings.d/10-agentbox-languages.json";
/** Root's folder in the image with the marketplace and what the kit reads. */
const FOLDER = "/usr/local/share/paseo-agentbox";
const MARKETPLACE = `${FOLDER}/marketplace`;
const KIT_READS = `${FOLDER}/kit-view`;

const ALL = languagesContainerfile(BOX_LANGUAGES);
/** The Containerfile beside an admin's Claude settings with this content. */
const beside = (admin: unknown, languages: readonly BoxLanguage[] = BOX_LANGUAGES) =>
  languagesContainerfile(languages, adminNames(JSON.stringify(admin)));

interface Settings {
  extraKnownMarketplaces?: Record<string, { source: unknown; autoUpdate?: boolean }>;
  enabledPlugins: Record<string, boolean>;
  env?: Record<string, string>;
}

/** The JSON files the Containerfile writes, by path; a file is written once. */
function filesOf(text: string): Map<string, unknown> {
  const files = new Map<string, unknown>();
  for (const line of text.split("\n").filter((one) => /\bprintf\b/.test(one))) {
    const [, json, path] = /^ printf '%s\\n' '([^']*)' > ([\w./-]+)(?:; \\)?$/.exec(line) ?? [];
    assert.ok(json !== undefined && path !== undefined && !files.has(path), line);
    files.set(path, JSON.parse(json));
  }
  return files;
}

const settingsOf = (text: string) => filesOf(text).get(SETTINGS) as Settings;

/** The plugins of the marketplace in the image, by name; undefined without one. */
function marketplaceOf(text: string): string[] | undefined {
  const market = filesOf(text).get(`${MARKETPLACE}/.claude-plugin/marketplace.json`) as
    { name: string; plugins: Array<{ name: string; source: string }> } | undefined;
  if (market === undefined) return undefined;
  assert.equal(market.name, "paseo-agentbox");
  for (const { name, source } of market.plugins) assert.equal(source, `./${name}`);
  return market.plugins.map(({ name }) => name);
}

/** The plugins the kit is told are on; undefined where the image tells it nothing. */
const toldToKit = (text: string) =>
  (filesOf(text).get(`${KIT_READS}/managed-settings.json`) as Settings | undefined)?.enabledPlugins;

const on = (names: readonly string[]) => Object.fromEntries(names.map((name) => [name, true]));

/** Each instruction with its continued lines. */
const instructionsOf = (text: string) => text.trimEnd().split(/(?<!\\)\n/);

test("B53: every file a build of the languages downloads comes over https from an address with its pinned version, and the next line checks its checksum, for each processor", () => {
  const lines = ALL.split("\n");
  const downloads = lines.flatMap((line, at) => (/\bcurl\b/.test(line) ? [at] : []));
  assert.equal(downloads.length, 13);
  for (const at of downloads) {
    const [, file, url] = /^ curl -fsSL --retry 3 -o (\/tmp\/lang\/\S+) "(https:\/\/\S+)"; \\$/.exec(lines[at]!) ?? [];
    assert.ok(file !== undefined && url !== undefined, lines[at]);
    assert.ok(
      Object.values(PINS).some((version) => url.includes(version)),
      `${url} names its version`,
    );
    const check = /^ echo "(\S+) {2}(\S+)" \| sha(256|512)sum -c -; \\$/.exec(lines[at + 1]!);
    assert.ok(check !== null, `the line after ${url} checks it`);
    const [, sum, checked, bits] = check;
    assert.equal(checked, file);
    const variable = /^\$(sum_\w+)$/.exec(sum!)?.[1];
    // For each processor, set in the lines of the same step before it.
    const sums = variable === undefined ? [sum] : ["amd64", "arm64"].map((arch) => sumFor(lines, at, arch, variable));
    for (const one of sums) assert.match(one ?? "", new RegExp(`^[0-9a-f]{${Number(bits) / 4}}$`), `${file}: ${one}`);
    assert.equal(new Set(sums).size, sums.length, `${file}: a checksum of its own for each processor`);
    // An address for one processor alone would break the other.
    assert.equal(/\$/.test(url), variable !== undefined, url);
  }
});

/** The checksum `variable` has on the processor `arch` in the step of the line `at`. */
function sumFor(lines: readonly string[], at: number, arch: string, variable: string): string | undefined {
  const start = lines.slice(0, at).findLastIndex((line) => line.startsWith("RUN "));
  const line = lines.slice(start, at).find((l) => l.startsWith(`  ${arch}) `));
  return new RegExp(` ${variable}=(\\S+)`).exec(line ?? "")?.[1];
}

test("B53: what comes without a download line is pinned too: gopls by the checksum of its module, Go's modules from its proxy alone, the kit by its commit", () => {
  assert.ok(ALL.includes(`golang.org/x/tools/gopls@v${PINS.gopls} | grep -F '"Sum": "h1:`));
  assert.deepEqual(
    [...ALL.matchAll(/GOPROXY=(\S+)/g)].map(([, proxy]) => proxy),
    ["https://proxy.golang.org"],
  );
  const commit = /git fetch -q --depth 1 https:\/\/github\.com\/\S+ (\S+);/.exec(ALL)?.[1];
  assert.match(commit ?? "", /^[0-9a-f]{40}$/);
  assert.ok(ALL.includes(`test "$(git rev-parse HEAD)" = ${commit};`));
});

test("B53: the hosts the app names for each language are those its build downloads from", () => {
  // What no address in the text shows: where go.dev sends the download on to, and Go's checksum database.
  const further: Partial<Record<BoxLanguage, string[]>> = { go: ["dl.google.com", "sum.golang.org"] };
  for (const language of BOX_LANGUAGES) {
    const text = languagesContainerfile([language]);
    const hosts = [...text.matchAll(/https?:\/\/([^/\s"]+)/g)].map(([, host]) => host!);
    if (/^RUN apt-get /m.test(text)) hosts.push("deb.debian.org");
    const told = [...LANGUAGES[language].hosts, KIT_HOST];
    assert.deepEqual([...new Set([...hosts, ...(further[language] ?? [])])].sort(), told.sort(), language);
  }
});

test("B53: docs/security.md names the hosts each language's build downloads from, and no other", () => {
  const page = readFileSync(join(ROOT, "docs/security.md"), "utf8");
  const section = page.split('<a id="box-languages"></a>')[1]?.split("<a id=")[0] ?? "";
  const told = section
    .split("\n")
    .map((line) => line.split("|").map((cell) => cell.trim()))
    .filter(([, , hosts = ""]) => hosts.startsWith("`"))
    .map(([, what, hosts = ""]) => [what, [...hosts.matchAll(/`([^`]+)`/g)].map(([, host]) => host!).sort()]);
  assert.deepEqual(told, [
    ...BOX_LANGUAGES.map((language) => [LANGUAGES[language].label, [...LANGUAGES[language].hosts].sort()]),
    ["Any of them", [KIT_HOST]],
  ]);
});

test("B53: the languages' Containerfile has only ARG, FROM, USER, ENV, RUN and LABEL and no heredoc, which Podman 4.2 does not know, and ends as the box user", () => {
  for (const language of [...BOX_LANGUAGES, null]) {
    const text = language === null ? ALL : languagesContainerfile([language]);
    const all = instructionsOf(text);
    assert.deepEqual(all.slice(0, 3), ["ARG BOX_IMAGE", "FROM ${BOX_IMAGE}", "USER root"]);
    assert.equal(all.at(-1), "USER 1000:1000");
    for (const one of all) assert.match(one, /^(ARG|FROM|USER|ENV|RUN|LABEL) /);
    assert.ok(!text.includes("<<"), "no heredoc");
  }
});

test("B53: Debian's packages are installed without a version, libicu by a pattern, and only those of the chosen languages", () => {
  const packages = (...languages: BoxLanguage[]) =>
    /apt-get install -y --no-install-recommends (.*) \\\n/.exec(languagesContainerfile(languages))?.[1]?.split(" ");
  assert.equal(packages("typescript", "go"), undefined);
  assert.deepEqual(packages("python"), ["python3", "python3-venv"]);
  assert.deepEqual(packages("rust"), ["gcc", "libc6-dev", "xz-utils"]);
  assert.deepEqual(packages("csharp"), ["'^libicu[0-9]+$'"]);
  assert.equal(packages(...BOX_LANGUAGES)?.length, 6);
  assert.doesNotMatch(ALL, /apt-get install.*(=|libicu\d)/);
});

test("B53: the order and doubles of the choice change nothing; the label names the languages in the fixed order", () => {
  assert.deepEqual(inOrder(["rust", "python", "rust"]), ["python", "rust"]);
  assert.equal(languagesContainerfile(["rust", "python", "rust"]), languagesContainerfile(["python", "rust"]));
  assert.ok(ALL.includes("\nLABEL paseo-agentbox.languages=typescript,python,go,rust,csharp\n"));
  assert.ok(languagesContainerfile(["go"]).includes("\nLABEL paseo-agentbox.languages=go\n"));
  assert.throws(() => languagesContainerfile([]), /no language/);
});

test("B53: Claude's settings in the image switch on our own plugin of each chosen language and the kit, from root's folder in the image, which never updates itself: no official plugin and nothing from the network", () => {
  const text = languagesContainerfile(["go", "python"]);
  assert.deepEqual(settingsOf(text), {
    extraKnownMarketplaces: {
      "paseo-agentbox": { source: { source: "directory", path: MARKETPLACE }, autoUpdate: false },
    },
    enabledPlugins: on([ours("python"), ours("go"), KIT]),
    env: { [KIT_VARIABLE]: KIT_READS },
  });
  assert.deepEqual(marketplaceOf(text), ["pyright-lsp", "gopls-lsp", "lsp-enforcement-kit"]);
  // The official names stand in the file only the kit reads.
  const named = ALL.split("\n").filter((line) => line.includes("claude-plugins-official"));
  assert.equal(named.length, 1);
  assert.ok(named[0]!.endsWith(` > ${KIT_READS}/managed-settings.json; \\`));
});

test("B53: the image has a plugin of our own for each chosen language alone, a folder with its plugin.json, which starts the language server the build installs", () => {
  const servers: Record<BoxLanguage, [command: string, args: string[] | undefined, ending: string, id: string]> = {
    typescript: ["typescript-language-server", ["--stdio"], ".tsx", "typescriptreact"],
    python: ["pyright-langserver", ["--stdio"], ".py", "python"],
    go: ["gopls", undefined, ".go", "go"],
    rust: ["rust-analyzer", undefined, ".rs", "rust"],
    csharp: ["csharp-ls", undefined, ".cs", "csharp"],
  };
  for (const chosen of [...BOX_LANGUAGES.map((one) => [one]), [...BOX_LANGUAGES]]) {
    const files = filesOf(languagesContainerfile(chosen));
    const plugins = [...files].filter(([path]) => path.endsWith("/plugin.json"));
    assert.deepEqual(
      plugins.map(([path]) => path),
      chosen.map((language) => `${MARKETPLACE}/${NAMES[language]}/.claude-plugin/plugin.json`),
    );
    for (const [at, [, plugin]] of plugins.entries()) {
      const { name, lspServers, ...rest } = plugin as {
        name: string;
        lspServers: Record<string, { command: string; args?: string[]; extensionToLanguage: Record<string, string> }>;
      };
      const [command, args, ending, id] = servers[chosen[at]!];
      assert.equal(name, NAMES[chosen[at]!]);
      // Nothing that runs but the server: no hook, command or agent.
      assert.deepEqual(Object.keys(rest), ["version", "description"]);
      const [server, ...more] = Object.values(lspServers);
      assert.deepEqual([server?.command, server?.args, more], [command, args, []]);
      assert.equal(server?.extensionToLanguage[ending], id);
    }
  }
});

test("B53: the kit is told the official names of exactly the languages whose plugin the image switches on, in a file only it reads", () => {
  const list = (...languages: BoxLanguage[]) => on(languages.map(official));
  assert.deepEqual(toldToKit(ALL), list(...BOX_LANGUAGES));
  assert.deepEqual(toldToKit(languagesContainerfile(["rust", "go"])), list("go", "rust"));
  // An own kit of the admin's needs it as ours does.
  for (const kit of [{}, { "lsp-enforcement-kit@mine": true }]) {
    const text = beside({ enabledPlugins: { [ours("go")]: false, ...kit } }, ["go", "rust"]);
    assert.deepEqual(toldToKit(text), list("rust"));
    assert.deepEqual(settingsOf(text).env, { [KIT_VARIABLE]: KIT_READS });
  }
  // None on: the kit reads the host's own settings, as it does by itself.
  const none = beside({ enabledPlugins: { [ours("go")]: false } }, ["go"]);
  assert.deepEqual([toldToKit(none), settingsOf(none).env, marketplaceOf(none)], [undefined, undefined, [KIT_NAME]]);
});

test("B53: the admin's plugins win: ours is left out when their settings name it, whatever the value, or say false of the official one", () => {
  const leftOut = (enabledPlugins: Record<string, unknown>) => {
    const text = beside({ enabledPlugins }, ["go", "rust"]);
    assert.deepEqual(settingsOf(text).enabledPlugins, on([ours("rust"), KIT]));
    assert.deepEqual(marketplaceOf(text), ["rust-analyzer-lsp", KIT_NAME]);
    // The language itself stays: its tools are there, as chosen.
    assert.ok(text.includes("\nLABEL paseo-agentbox.languages=go,rust\n"));
  };
  for (const value of [false, true, null, ["x"]]) leftOut({ [ours("go")]: value });
  leftOut({ [official("go")]: false });
  leftOut({ [ours("go")]: true, [official("go")]: true });
});

test("B53: the admin's kit wins: with a key of the kit from any marketplace the image has no kit and no download of it; the languages' plugins stay", () => {
  for (const key of [KIT, "lsp-enforcement-kit@lsp-enforcement-kit", "lsp-enforcement-kit@anything"]) {
    const text = beside({ enabledPlugins: { [key]: false } }, ["go"]);
    const settings = settingsOf(text);
    assert.deepEqual(settings.enabledPlugins, on([ours("go")]), key);
    assert.deepEqual(marketplaceOf(text), ["gopls-lsp"], key);
    assert.deepEqual(Object.keys(settings.extraKnownMarketplaces ?? {}), ["paseo-agentbox"], key);
    assert.doesNotMatch(text, /git |github\.com/, key);
  }
  // Nothing left of ours: no marketplace either, and the folder of the settings is made all the same.
  const none = beside({ enabledPlugins: { [KIT]: false, [ours("go")]: false } }, ["go"]);
  assert.deepEqual([settingsOf(none), marketplaceOf(none)], [{ enabledPlugins: {} }, undefined]);
  assert.ok(!none.includes(FOLDER) && none.includes("mkdir -p /etc/claude-code/managed-settings.d;"));
});

test("B53: the admin's variable wins: who names the kit's folder keeps theirs, and the image has none", () => {
  for (const value of ["/etc/claude-code", "", null]) {
    const text = beside({ env: { [KIT_VARIABLE]: value } }, ["go"]);
    assert.equal("env" in settingsOf(text), false);
    assert.equal(toldToKit(text), undefined);
    assert.deepEqual(settingsOf(text).enabledPlugins, on([ours("go"), KIT]));
  }
});

test("B53: nothing else in the admin's settings changes the image", () => {
  const { enabledPlugins, env } = { enabledPlugins: { [ours("go")]: false }, env: { [KIT_VARIABLE]: "/x" } };
  for (const admin of [
    {},
    { enabledPlugins: {}, env: {} },
    // They want the official one, and get it beside ours.
    { enabledPlugins: { [official("go")]: true } },
    { enabledPlugins: { [official("go")]: null } },
    {
      enabledPlugins: {
        "frontend-design@claude-plugins-official": false,
        "gopls-lsp@other": false,
        "gopls-lsp": false,
      },
    },
    { enabledPlugins: { "my-lsp-enforcement-kit@x": true, "lsp-enforcement-kit": true } },
    { env: { ANTHROPIC_BASE_URL: "https://example.com", [`${KIT_VARIABLE}_X`]: "1" } },
    { enabledPlugins: null, env: null },
    { enabledPlugins: [ours("go")], env: [KIT_VARIABLE] },
    { enabledPlugins: ours("go"), env: KIT_VARIABLE },
    { permissions: { enabledPlugins, env }, strictKnownMarketplaces: [] },
  ])
    assert.equal(beside(admin), ALL, JSON.stringify(admin));
});

test("B53: whatever the admin's settings say, the Containerfile has only the plugin's own lines, its settings only the three keys, never strictKnownMarketplaces, and every plugin switched on is in the marketplace", () => {
  const mark = "ADMIN-TEXT-MARKER";
  const key = fc.oneof(
    fc.constantFrom(...BOX_LANGUAGES.flatMap((one) => [ours(one), official(one)]), KIT, KIT_VARIABLE),
    fc.string().map((s) => `lsp-enforcement-kit@${mark}${s}`),
    fc.string().map((s) => `${mark}'"; ${s}`),
  );
  const value = fc.oneof(fc.boolean(), fc.constant(mark), fc.constant(null));
  const names = fc.oneof(fc.dictionary(key, value), value, fc.array(key));
  const admin = fc.record(
    { enabledPlugins: names, env: names, strictKnownMarketplaces: fc.array(value), [mark]: value },
    { requiredKeys: [] },
  );
  const wrote = (line: string) => / > \S+\.json(?:; \\)?$/.test(line);
  fc.assert(
    fc.property(fc.subarray([...BOX_LANGUAGES], { minLength: 1 }), admin, (languages, settings) => {
      const text = beside(settings, languages);
      assert.ok(!text.includes(mark));
      const plain = new Set(languagesContainerfile(languages).split("\n"));
      for (const line of text.split("\n")) assert.ok(plain.has(line) || wrote(line), line);
      const written = settingsOf(text);
      for (const name of Object.keys(written))
        assert.ok(["extraKnownMarketplaces", "enabledPlugins", "env"].includes(name), name);
      const market = (marketplaceOf(text) ?? []).map((name) => `${name}@paseo-agentbox`);
      assert.deepEqual(written.enabledPlugins, on(market));
      const possible = [...languages.map(ours), KIT];
      for (const name of market) assert.ok(possible.includes(name), name);
      assert.equal(written.extraKnownMarketplaces === undefined, market.length === 0);
      assert.deepEqual(written.env, toldToKit(text) === undefined ? undefined : { [KIT_VARIABLE]: KIT_READS });
    }),
    OPTIONS,
  );
});

test("B53: the setting takes the five names, each once, and nothing else: no version, path or address; a document from before it has no language", () => {
  const taken = (languages: unknown) => boxSettingsSchema.safeParse({ languages }).success;
  assert.deepEqual(boxSettingsSchema.parse({ languages: ["go"] }).languages, ["go"]);
  assert.ok(taken([]) && taken([...BOX_LANGUAGES].reverse()));
  for (const bad of [
    ["go@1.2"],
    ["../x"],
    ["GO"],
    ["https://example.com/go"],
    ["go", "go"],
    [""],
    [null],
    "go",
    null,
    { go: true },
  ])
    assert.equal(taken(bad), false, JSON.stringify(bad));
  assert.equal(taken([...BOX_LANGUAGES, "java"]), false);
  assert.equal(taken([...BOX_LANGUAGES, "go"]), false);
  assert.deepEqual(boxSettingsSchema.parse({ previews: 2 }).languages, []);
  assert.deepEqual(DEFAULT_BOX_SETTINGS.languages, []);
});
