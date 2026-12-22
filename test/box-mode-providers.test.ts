// box-mode/providers.mjs, the one home of the providers box mode knows: those it runs (claude and codex) and every
// provider Paseo brings itself, which setup turns off and the starter refuses while one is on. The list is compared with
// the installed Paseo (the devDependency): its manifest and the providers its built-in plugins register.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { BOX_MODE_PROVIDERS, PASEO_PROVIDERS, fitsOverride, unguardedProvider } from "../box-mode/providers.mjs";
import { BOX_MODE_PROVIDERS as PLUGIN_BOX_MODE_PROVIDERS } from "../shared/setup-checklist";

/** The installed Paseo: the devDependency @getpaseo/cli's server. */
const SERVER = join(import.meta.dirname, "..", "node_modules", "@getpaseo", "server");
const GUARD = "/home/<user>/.local/lib/paseo-box/box-mode/no-host-start";

/** The providers Paseo's built-in plugins register, by running each plugin's entry against a stand-in server. */
async function builtinPluginProviders(): Promise<string[]> {
  const folder = join(SERVER, "dist", "server", "builtin-plugins");
  const ids: string[] = [];
  for (const plugin of readdirSync(folder).sort()) {
    const entry = join(folder, plugin, "index.server.ts");
    if (!existsSync(entry)) continue;
    const contribute = ((await import(pathToFileURL(entry).href)) as { default: (server: unknown) => unknown }).default;
    const server = new Proxy(
      {},
      { get: (_, key) => (key === "registerProvider" ? (p: { id: string }) => ids.push(p.id) : () => undefined) },
    );
    contribute(server);
  }
  return ids;
}

test("BM33: the providers box mode knows are Paseo's: its manifest's and those its built-in plugins register", async () => {
  const manifest = (await import(
    pathToFileURL(join(SERVER, "..", "protocol", "dist", "provider-manifest.js")).href
  )) as { AGENT_PROVIDER_DEFINITIONS: { id: string }[] };
  const paseo = [...manifest.AGENT_PROVIDER_DEFINITIONS.map((d) => d.id), ...(await builtinPluginProviders())];
  assert.deepEqual([...PASEO_PROVIDERS].sort(), [...new Set(paseo)].sort());
  for (const id of BOX_MODE_PROVIDERS) assert.ok(PASEO_PROVIDERS.includes(id), id);
  assert.deepEqual([...BOX_MODE_PROVIDERS], ["claude", "codex"]);
  // The plugin's copy, which Paseo's compiler can build, is the same list.
  assert.deepEqual([...PLUGIN_BOX_MODE_PROVIDERS], [...BOX_MODE_PROVIDERS]);
});

test("BM33: a provider Paseo brings is on without an entry, and refused; one turned off passes", () => {
  const off = Object.fromEntries(PASEO_PROVIDERS.map((id) => [id, { enabled: false }]));
  assert.equal(unguardedProvider(off, GUARD), undefined);
  for (const id of PASEO_PROVIDERS) {
    const rest = { ...off };
    delete rest[id];
    assert.equal(unguardedProvider(rest, GUARD), id, id);
  }
  assert.equal(unguardedProvider({}, GUARD), PASEO_PROVIDERS[0]);
});

test("BM33: claude and codex pass on only with the guard as their command's first word", () => {
  const off = Object.fromEntries(PASEO_PROVIDERS.map((id) => [id, { enabled: false }]));
  const guarded = { ...off, claude: { command: [GUARD, "claude"] }, codex: { command: [GUARD, "codex"] } };
  assert.equal(unguardedProvider(guarded, GUARD), undefined);
  // The older form `{ mode: "replace", argv }` Paseo still reads, but drops the whole entry when another field does not
  // fit it: refused as well.
  for (const command of [
    undefined,
    ["claude"],
    [],
    ["/other/no-host-start", "claude"],
    { mode: "replace", argv: [GUARD, "claude"] },
  ])
    assert.equal(unguardedProvider({ ...guarded, claude: { command } }, GUARD), "claude", JSON.stringify(command));
  assert.equal(unguardedProvider({ ...guarded, codex: { enabled: true } }, GUARD), "codex");
});

test("BM33: any other provider in config.json that is on is refused, its guard or not; one turned off passes", () => {
  const off = Object.fromEntries(PASEO_PROVIDERS.map((id) => [id, { enabled: false }]));
  for (const entry of [
    { extends: "acp", label: "x", command: [GUARD, "x"] },
    { extends: "claude", label: "work" },
    { enabled: true },
    null,
  ])
    assert.equal(unguardedProvider({ ...off, mine: entry }, GUARD), "mine", JSON.stringify(entry));
  assert.equal(
    unguardedProvider({ ...off, mine: { extends: "acp", command: ["x"], enabled: false } }, GUARD),
    undefined,
  );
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
  const off = Object.fromEntries(PASEO_PROVIDERS.map((id) => [id, { enabled: false }]));
  assert.equal(unguardedProvider({ ...off, copilot: { enabled: false, label: 5 } }, GUARD), "copilot");
});
