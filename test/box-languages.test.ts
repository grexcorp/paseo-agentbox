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
const PLUGINS: Record<BoxLanguage, string> = {
  typescript: "typescript-lsp@claude-plugins-official",
  python: "pyright-lsp@claude-plugins-official",
  go: "gopls-lsp@claude-plugins-official",
  rust: "rust-analyzer-lsp@claude-plugins-official",
  csharp: "csharp-lsp@claude-plugins-official",
};
const KIT = "lsp-enforcement-kit@paseo-agentbox";
const WAIT = "CLAUDE_CODE_SYNC_PLUGIN_INSTALL";
const LIMIT = "CLAUDE_CODE_SYNC_PLUGIN_INSTALL_TIMEOUT_MS";
const SETTINGS = "/etc/claude-code/managed-settings.d/10-agentbox-languages.json";

const ALL = languagesContainerfile(BOX_LANGUAGES);
/** The Containerfile beside an admin's Claude settings with this content. */
const beside = (admin: unknown, languages: readonly BoxLanguage[] = BOX_LANGUAGES) =>
  languagesContainerfile(languages, adminNames(JSON.stringify(admin)));

interface Settings {
  extraKnownMarketplaces?: Record<string, { source: unknown; autoUpdate?: boolean }>;
  enabledPlugins: Record<string, boolean>;
  env?: Record<string, string>;
}

/** The settings file for Claude Code the Containerfile writes. */
function settingsOf(text: string): Settings {
  const lines = text.split("\n").filter((line) => line.endsWith(` > ${SETTINGS}`));
  assert.equal(lines.length, 1);
  const json = /printf '%s\\n' '([^']*)'/.exec(lines[0]!)?.[1];
  return JSON.parse(json!) as Settings;
}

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

test("B53: Claude's settings in the image switch on the plugin of each chosen language and the kit, never update the kit by themselves, and wait at most 10 s for the plugins at a start", () => {
  assert.deepEqual(settingsOf(languagesContainerfile(["go", "python"])), {
    extraKnownMarketplaces: {
      "paseo-agentbox": {
        source: { source: "directory", path: "/usr/local/share/paseo-agentbox/marketplace" },
        autoUpdate: false,
      },
    },
    enabledPlugins: { [PLUGINS.python]: true, [PLUGINS.go]: true, [KIT]: true },
    env: { [WAIT]: "1", [LIMIT]: "10000" },
  });
});

test("B53: the admin's plugins win: one the admin's settings name is not in the image's, whatever its value", () => {
  for (const value of [false, true, null, ["x"]]) {
    const { enabledPlugins } = settingsOf(beside({ enabledPlugins: { [PLUGINS.go]: value } }, ["go", "rust"]));
    assert.deepEqual(enabledPlugins, { [PLUGINS.rust]: true, [KIT]: true });
  }
  // The language itself stays: its tools are there, as chosen.
  assert.ok(
    beside({ enabledPlugins: { [PLUGINS.go]: false } }).includes(
      "\nLABEL paseo-agentbox.languages=typescript,python,go,",
    ),
  );
});

test("B53: the admin's kit wins: with a key of the kit from any marketplace the image has no kit, no marketplace and no download of it", () => {
  for (const key of [KIT, "lsp-enforcement-kit@lsp-enforcement-kit", "lsp-enforcement-kit@anything"]) {
    const text = beside({ enabledPlugins: { [key]: false } }, ["go"]);
    const settings = settingsOf(text);
    assert.deepEqual(settings.enabledPlugins, { [PLUGINS.go]: true }, key);
    assert.equal("extraKnownMarketplaces" in settings, false, key);
    assert.doesNotMatch(text, /git |github\.com|paseo-agentbox\/marketplace/, key);
    // The folder of the settings is made all the same.
    assert.ok(text.includes("mkdir -p /etc/claude-code/managed-settings.d;"), key);
  }
});

test("B53: the admin's variables win: the wait for the plugins and its limit are left to an admin who names them, and there is never a wait without a limit", () => {
  const env = (admin: Record<string, unknown>) => settingsOf(beside({ env: admin }, ["go"])).env;
  // The admin's limit counts for the image's wait.
  assert.deepEqual(env({ [LIMIT]: "3000" }), { [WAIT]: "1" });
  // The admin's wait has the admin's limit or none, never one of ours.
  for (const value of ["0", "1", 1, null]) assert.equal(env({ [WAIT]: value }), undefined);
  assert.equal(env({ [WAIT]: "1", [LIMIT]: "3000" }), undefined);
});

test("B53: nothing else in the admin's settings changes the image", () => {
  const { enabledPlugins, env } = { enabledPlugins: { [PLUGINS.go]: false }, env: { [WAIT]: "1" } };
  for (const admin of [
    {},
    { enabledPlugins: {}, env: {} },
    {
      enabledPlugins: {
        "frontend-design@claude-plugins-official": false,
        "gopls-lsp@other": false,
        "gopls-lsp": false,
      },
    },
    { enabledPlugins: { "my-lsp-enforcement-kit@x": true, "lsp-enforcement-kit": true } },
    { env: { ANTHROPIC_BASE_URL: "https://example.com", [`${WAIT}_X`]: "1" } },
    { enabledPlugins: null, env: null },
    { enabledPlugins: [PLUGINS.go], env: [WAIT] },
    { enabledPlugins: PLUGINS.go, env: WAIT },
    { permissions: { enabledPlugins, env }, strictKnownMarketplaces: [] },
  ])
    assert.equal(beside(admin), ALL, JSON.stringify(admin));
});

test("B53: whatever the admin's settings say, the Containerfile has only the plugin's own lines, and its settings only the three keys, never strictKnownMarketplaces", () => {
  const mark = "ADMIN-TEXT-MARKER";
  const key = fc.oneof(
    fc.constantFrom(...Object.values(PLUGINS), KIT, WAIT, LIMIT),
    fc.string().map((s) => `lsp-enforcement-kit@${mark}${s}`),
    fc.string().map((s) => `${mark}'"; ${s}`),
  );
  const value = fc.oneof(fc.boolean(), fc.constant(mark), fc.constant(null));
  const names = fc.oneof(fc.dictionary(key, value), value, fc.array(key));
  const admin = fc.record(
    { enabledPlugins: names, env: names, strictKnownMarketplaces: fc.array(value), [mark]: value },
    { requiredKeys: [] },
  );
  const lines = new Set(ALL.split("\n"));
  const ours = new Set([...Object.values(PLUGINS), KIT]);
  fc.assert(
    fc.property(fc.subarray([...BOX_LANGUAGES], { minLength: 1 }), admin, (languages, settings) => {
      const text = beside(settings, languages);
      assert.ok(!text.includes(mark));
      const plain = new Set([...languagesContainerfile(languages).split("\n"), ...lines]);
      const added = text.split("\n").filter((line) => !plain.has(line) && !line.endsWith(` > ${SETTINGS}`));
      // The settings' folder alone, where the kit's step would have made it.
      for (const line of added) assert.equal(line, " mkdir -p /etc/claude-code/managed-settings.d; \\");
      const written = settingsOf(text);
      for (const name of Object.keys(written))
        assert.ok(["extraKnownMarketplaces", "enabledPlugins", "env"].includes(name), name);
      for (const [name, on] of Object.entries(written.enabledPlugins)) assert.ok(ours.has(name) && on === true, name);
      for (const name of Object.keys(written.env ?? {})) assert.ok([WAIT, LIMIT].includes(name), name);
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
