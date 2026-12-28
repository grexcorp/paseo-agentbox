// shared/paseo-config.mjs, the one reader of Paseo's config.json for the plugin and box mode's scripts, against Paseo's
// own reading of the pinned @getpaseo/server: its config schema (`PersistedConfigSchema`, which turns the old provider
// form into the new one) and its provider entry schema (`ProviderOverrideSchema`). Paseo keeps how a provider that
// extends another gets its command inside its provider registry (`mergeRuntimeSettings`, not reachable from outside), so
// that rule is a table here, written from its code. The worktrees folder against Paseo's: test/paseo-worktrees.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  agentToolsConfig,
  fitsOverride,
  guardedEntry,
  hasGuard,
  isOldForm,
  offEntry,
  parseConfig,
  builtInProviderOf,
  providerCommand,
  providerEntries,
  providerOff,
  providerToolsOff,
  withGuard,
  worktreesRoot,
} from "../shared/paseo-config.mjs";

const SERVER = join(import.meta.dirname, "..", "node_modules", "@getpaseo", "server");
const GUARD = "/home/<user>/.local/lib/paseo-box/box-mode/no-host-start";

interface Entry {
  command?: unknown;
  extends?: unknown;
  paseoTools?: { enabled?: unknown };
}
type Entries = Record<string, Entry>;

/** config.json's providers as Paseo reads them: through its config schema, old entries turned into new ones. */
async function paseoProviders(providers: Record<string, unknown>): Promise<Entries> {
  const { PersistedConfigSchema } = (await import(
    pathToFileURL(join(SERVER, "dist", "server", "server", "persisted-config.js")).href
  )) as { PersistedConfigSchema: { parse: (v: unknown) => { agents?: { providers?: Entries } } } };
  return PersistedConfigSchema.parse({ version: 1, agents: { providers } }).agents?.providers ?? {};
}

test("B108: Paseo's config from its text or an object: a byte order mark dropped, only a JSON object", () => {
  assert.deepEqual(parseConfig('\uFEFF{"version":1}'), { version: 1 });
  assert.deepEqual(parseConfig({ a: 1 }), { a: 1 });
  for (const source of ["{", "[1]", "null", '"x"', "7", [], null, 7, undefined])
    assert.equal(parseConfig(source), null);
  assert.deepEqual(providerEntries({ agents: { providers: { claude: {} } } }), { claude: {} });
  for (const config of [{}, { agents: [] }, { agents: { providers: [] } }, null])
    assert.deepEqual(providerEntries(config), {});
});

test("B108: a built-in provider's own command and its old form as Paseo reads them, and whether its agent tools stay off", async () => {
  const old = (command: unknown) => ({ command, paseoTools: { enabled: false } });
  const table: Array<[string, Record<string, unknown>]> = [
    ["array", { command: [GUARD, "claude"], paseoTools: { enabled: false } }],
    ["replace", old({ mode: "replace", argv: ["/opt/claude", "-x"] })],
    ["default", old({ mode: "default" })],
    ["append", old({ mode: "append", args: ["-x"] })],
    ["none", { paseoTools: { enabled: false } }],
    ["extends ignored", { extends: "codex", paseoTools: { enabled: false } }],
    ["tools on", { command: ["claude"], paseoTools: { enabled: true } }],
  ];
  for (const [name, entry] of table) {
    const paseo = (await paseoProviders({ claude: entry })).claude;
    const ours = providerCommand({ claude: entry }, "claude");
    assert.ok(ours, name);
    // Paseo's own command of the entry, else its default.
    assert.deepEqual(ours.argv, paseo?.command ?? ["claude"], name);
    assert.equal(isOldForm(entry), ["replace", "default", "append"].includes(name), name);
    assert.equal(providerToolsOff(entry), paseo?.paseoTools?.enabled === false, name);
  }
  assert.deepEqual(providerCommand({}, "codex"), { argv: ["codex"] });
  assert.equal(providerCommand({}, "opencode"), undefined, "a default box mode does not run is not known");
  for (const command of ["claude", { mode: "other" }, { mode: "replace" }, 7])
    assert.equal(providerCommand({ claude: { command } }, "claude"), null, JSON.stringify(command));
});

test("B108: a provider that extends another runs its own command, else the command of the one it extends, configured or built in (Paseo's mergeRuntimeSettings)", async () => {
  const providers = {
    claude: { command: [GUARD, "claude"] },
    fast: { extends: "claude", label: "Fast" },
    faster: { extends: "fast", label: "Faster" },
    mine: { extends: "claude", label: "Mine", command: ["/opt/x"] },
    plain: { extends: "codex", label: "Plain" },
    a: { extends: "b", label: "A" },
    b: { extends: "a", label: "B" },
    lost: { extends: "nowhere", label: "Lost" },
    old: { command: { mode: "replace", argv: [GUARD, "x"] }, extends: "claude" },
  };
  const expected: Record<string, unknown> = {
    fast: { argv: [GUARD, "claude"] },
    faster: { argv: [GUARD, "claude"] },
    mine: { argv: ["/opt/x"] },
    plain: { argv: ["codex"] },
    a: undefined,
    b: undefined,
    lost: undefined,
    // Paseo keeps only command and env of an old entry: without `extends`, one not built in never runs.
    old: undefined,
  };
  for (const [id, want] of Object.entries(expected)) assert.deepEqual(providerCommand(providers, id), want, id);
  assert.equal(builtInProviderOf(providers, "plain"), "codex");
  for (const id of ["a", "b", "lost", "old", "missing"]) assert.equal(builtInProviderOf(providers, id), null, id);
  assert.equal((await paseoProviders({ old: providers.old })).old?.extends, undefined);
});

test("B108: box mode's guard is put before a command once, and only a command starting with it has it", () => {
  assert.deepEqual(withGuard(["claude"], GUARD), [GUARD, "claude"]);
  assert.deepEqual(withGuard([GUARD, "claude"], GUARD), [GUARD, "claude"]);
  assert.equal(hasGuard([GUARD, "claude"], GUARD), true);
  for (const argv of [["claude", GUARD], [], undefined, "x", ["/usr/local/bin/box-enter", "--wrap", "--", "claude"]])
    assert.equal(hasGuard(argv, GUARD), false, JSON.stringify(argv));
});

test("B108: a provider's entry as box mode's setup writes it: the guard, the tools off, the rest kept; and turned off", async () => {
  const entry = { label: "C", command: ["/opt/claude"], paseoTools: { enabled: true, disabledTools: ["a"] } };
  const written = guardedEntry(entry, ["/opt/claude"], GUARD, ["a", "b"]);
  assert.deepEqual(written, {
    label: "C",
    command: [GUARD, "/opt/claude"],
    paseoTools: { enabled: false, disabledTools: ["a", "b"] },
  });
  assert.equal(providerToolsOff((await paseoProviders({ claude: written })).claude), true);
  assert.deepEqual(offEntry({ label: "X" }), { label: "X", enabled: false });
  assert.deepEqual(offEntry({ command: { mode: "replace", argv: ["x"] } }), { enabled: false });
  assert.deepEqual(offEntry(undefined), { enabled: false });
  assert.equal(providerOff(offEntry({ label: 5 })), true);
  assert.equal(providerOff({ enabled: false, label: 5 }), false, "Paseo drops the switch of an entry it does not take");
});

test("B108: Paseo's agent tools from its daemon config: the global switch, the older MCP switches without it, and each provider's", () => {
  assert.deepEqual(agentToolsConfig({ tools: { enabled: false } }), { globalOff: true, providersOff: [] });
  assert.deepEqual(agentToolsConfig({ tools: { enabled: true }, mcp: { injectIntoAgents: false } }), {
    globalOff: false,
    providersOff: [],
  });
  assert.deepEqual(agentToolsConfig({ mcp: { injectIntoAgents: false } }), { globalOff: true, providersOff: [] });
  assert.deepEqual(agentToolsConfig({ mcp: { enabled: false, injectIntoAgents: true } }), {
    globalOff: true,
    providersOff: [],
  });
  assert.deepEqual(
    agentToolsConfig({
      mcp: { injectIntoAgents: true },
      providers: {
        claude: { paseoTools: { enabled: false } },
        codex: { paseoTools: {} },
        pi: {},
        old: { command: { mode: "replace", argv: ["x"] }, paseoTools: { enabled: false } },
      },
    }),
    { globalOff: false, providersOff: ["claude"] },
  );
  assert.equal(agentToolsConfig(null), null);
  assert.equal(agentToolsConfig("config"), null);
});

test("B108: worktrees.root trimmed, with ~ as the daemon's HOME, a relative one below Paseo's home, none when unset", () => {
  const paths = { paseoHome: "/p", home: "/h", resolve };
  const root = (value: unknown) => worktreesRoot({ worktrees: { root: value } }, paths);
  assert.equal(root("  ~/wt "), "/h/wt");
  assert.equal(root("~"), "/h");
  assert.equal(root("~//wt"), "/h/wt", "a second slash keeps the home, as Paseo replaces the ~ alone");
  assert.equal(root("rel/../wt"), "/p/wt");
  assert.equal(root("/abs//wt/"), "/abs/wt");
  for (const value of ["", "  ", 7, undefined]) assert.equal(root(value), undefined, String(value));
  assert.equal(worktreesRoot({}, paths), undefined);
});

test("BM33: an entry turned off counts only when Paseo takes it as it stands, so keeps its enabled: never looser than Paseo's schema", async () => {
  const { ProviderOverrideSchema } = (await import(
    pathToFileURL(join(SERVER, "..", "protocol", "dist", "provider-config.js")).href
  )) as { ProviderOverrideSchema: { safeParse: (v: unknown) => { success: boolean } } };
  const model = { id: "m", label: "M" };
  const samples: unknown[] = [
    { enabled: false },
    { enabled: false, command: ["/opt/x", "--acp"], env: { A: "1" }, label: "x", extends: "acp", order: 2 },
    { enabled: false, models: [{ ...model, thinkingOptions: [{ id: "", label: "" }] }], additionalModels: [model] },
    { enabled: false, paseoTools: { enabled: false, disabledTools: ["a"] }, shownModels: ["m"], disallowedTools: [] },
    { enabled: false, options: { a: 1 }, params: {}, description: "d", unknownKey: [1] },
    { enabled: false, command: { mode: "replace", argv: ["/opt/x"] } },
    { enabled: false, command: [] },
    { enabled: false, command: [""] },
    { enabled: false, label: 5 },
    { enabled: false, env: { A: 1 } },
    { enabled: false, models: [{ id: "", label: "M" }] },
    { enabled: false, models: [{ ...model, isDefault: "yes" }] },
    { enabled: false, paseoTools: { enabled: "false" } },
    { enabled: false, options: [] },
    { enabled: false, instanceSettings: { configDir: "/opt/x" } },
    { enabled: false, instanceSettings: [] },
    { enabled: false, order: "1" },
    { enabled: "false" },
    null,
    [],
    "off",
  ];
  for (const sample of samples) {
    const paseo = ProviderOverrideSchema.safeParse(sample).success;
    if (fitsOverride(sample)) assert.ok(paseo, `looser than Paseo: ${JSON.stringify(sample)}`);
    else assert.ok(!paseo, `stricter than Paseo, refused though Paseo takes it: ${JSON.stringify(sample)}`);
  }
});
