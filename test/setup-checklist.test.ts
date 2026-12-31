// The setup checklist's judge (server/setup-checklist.ts): each check from facts to a light, which red closes starts,
// and the report; plus the test that each check names an anchor the page "Recommended hardening" has.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import {
  AGENT_TOOLS_OFF_MS,
  PROVIDERS_LOADING_MS,
  PROVIDERS_POLL_MS,
  SetupChecklist,
  type BoxModeFacts,
  type BoxModeMissing,
  type KernelFacts,
  type SetupFacts,
  type StartFacts,
  type SetupUnitState,
  type SetupEnd,
  type CliPathFact,
} from "../server/setup-checklist";
import {
  ADMIN_GROUPS,
  BOX_MODE_BOX_HOMES_VAR,
  BOX_MODE_OFFERED,
  BOX_MODE_ROOTS_VAR,
  HARDENING_NEXT_URL,
  LEAST_PODMAN,
  PODMAN_SOURCES,
  PODMAN_LATE,
  SETUP_ANCHORS,
  SETUP_CHECKS,
  BUILD_IMAGE_FIRST,
  SETUP_NOT_COMPLETE,
  closedStart,
  closedStartBy,
  SETUP_SENTENCES,
  setupCloses,
  setupLineSchema,
  setupLink,
  setupReport,
  setupStep,
  type SetupLine,
  type SetupReason,
} from "../shared/setup-checklist";
import { groupNames, HOST_FACTS_MS, podmanSource, providerFacts } from "../server/setup-facts";
import { podmanInfo } from "../server/podman-boxes";
import { propertyOptions } from "./property";
import { ROOT } from "./sources";
import { Lifetime } from "../server/lifetime";
import type { Deadline } from "../server/deadline";
import type { PaseoCalls } from "../server/stop";
import { manualClock } from "./manual-clock";
import { until } from "./harness";
import { agreeToBuilds } from "./box-fixtures";
import { tempDir } from "./temp-dir";
import { BoxCommand, ProgramAnswer, type ProgramExit, type RunResult } from "../server/box-command";
import { BoxImage } from "../server/box-image";
import { DataFolder } from "../server/data-dir";
import { BoxModeSetup } from "../server/box-mode-setup";
import { logLine, outside } from "../server/log-text";
import { hostProfile } from "../server/host-profile";

/** A host where every check is green. */
function readyHost(): SetupFacts {
  return {
    providers: [
      { id: "claude", enabled: true, launchWrap: true, loading: false },
      { id: "codex", enabled: true, launchWrap: true, loading: false },
    ],
    podman: { onPath: true, info: { rootless: true, version: "4.9.3" } },
    podmanFrom: null,
    image: { present: true, askFirst: false, building: false, buildable: true },
    vault: "begun",
    infisical: { configured: true, failed: false, answered: true },
    proxy: { configured: true, failed: false, caReady: true },
    agentTools: { globalOff: true, providersOff: [] },
    groups: ["agent"],
    git: { name: true, email: true },
    blockOnFailure: false,
    boxMode: { on: true, refused: null, netGuard: true, hostFilesOld: false },
    inBoxMode: true,
  };
}

const light = (lines: SetupLine[], check: SetupLine["check"]) => lines.find((l) => l.check === check);

/*
 * The checklist is tested through its interface (`SetupChecklist`) with a stand-in for its readers: each table below
 * gives facts and reads the lines the tab gets (`lines`), what a start's gate refuses (`gate`), or whether the box mode
 * button may start the setup (`setUpBoxMode`).
 */
const PASEO = {} as PaseoCalls;

/** The facts a start reads, of `facts`. */
const startOf = ({ providers, inBoxMode, podman, image, agentTools, boxMode }: SetupFacts): StartFacts => ({
  providers,
  inBoxMode,
  podman,
  image,
  agentTools,
  boxMode: boxMode.on ? boxMode : null,
});

/** Box mode on with its network guard, refused for nothing. */
const ON = Object.freeze({ on: true as const, refused: null, netGuard: true, hostFilesOld: false });

/** The checklist over readers that answer `facts` (a function: read anew at each read), logging into `logs`. */
function checklistOf(
  facts: SetupFacts | (() => SetupFacts),
  options: { logs?: string[]; lifetime?: Lifetime; offered?: (offered: boolean) => void } = {},
) {
  const read = typeof facts === "function" ? facts : () => facts;
  return new SetupChecklist({
    reader: {
      facts: async () => read(),
      startRead: () => ({ facts: Promise.resolve(startOf(read())), soFar: () => null }),
    },
    boxMode: {
      get on() {
        return read().boxMode.on;
      },
      place: async () => null,
      start: async (_paseo, offered) => {
        options.offered?.(offered(read().boxMode));
        return null;
      },
    },
    lifetime: options.lifetime ?? new Lifetime(),
    log: (line) => options.logs?.push(line),
  });
}

/** The tab's lines for `facts`. */
const setupLines = (facts: SetupFacts) => checklistOf(facts).lines(PASEO);

/** The tab's line of `check` on a ready host with `over`, as its light and reason. */
async function judged(check: SetupLine["check"], over: Partial<SetupFacts>) {
  const line = light(await setupLines({ ...readyHost(), ...over }), check)!;
  return { light: line.light, reason: line.reason };
}
const wrapLine = (providers: SetupFacts["providers"], inBoxMode: boolean) => judged("wrap", { providers, inBoxMode });
const podmanLine = (podman: SetupFacts["podman"]) => judged("podman", { podman });
const imageLine = (image: SetupFacts["image"]) => judged("image", { image });
const infisicalLine = (infisical: SetupFacts["infisical"]) => judged("infisical", { infisical });
const proxyLine = (proxy: SetupFacts["proxy"]) => judged("proxy", { proxy });
const agentToolsLine = (agentTools: SetupFacts["agentTools"], providers: SetupFacts["providers"]) =>
  judged("agentTools", { agentTools, providers });
const adminGroupLine = (groups: SetupFacts["groups"]) => judged("adminGroup", { groups });
const gitIdentityLine = (git: SetupFacts["git"]) => judged("gitIdentity", { git });
const boxModeLine = (boxMode: BoxModeFacts) => judged("boxMode", { boxMode });
/** Whether Podman's line takes `version` as new enough. */
const podmanAtLeast = async (version: string, _least: typeof LEAST_PODMAN) =>
  (await podmanLine({ onPath: true, info: { rootless: true, version } })).reason !== "podmanOld";

/** Whether the box mode button starts the setup for `boxMode`: the rule `setUpBoxMode` hands box mode's setup. */
async function boxModeOffered(boxMode: BoxModeFacts): Promise<boolean> {
  let got: boolean | null = null;
  await checklistOf({ ...readyHost(), boxMode }, { offered: (offered) => (got = offered) }).setUpBoxMode(PASEO);
  assert.notEqual(got, null, "the checklist asked box mode's setup");
  return got!;
}

/** A deadline that never passes, for a gate that does not wait. */
const NO_DEADLINE: Deadline = new Lifetime().deadline(Infinity);

/** What the gate of a start does with `facts`: open, or refused with the lines it logs as closing. */
async function gateOf(facts: SetupFacts): Promise<{ open: true } | { open: false; closing: string }> {
  const logs: string[] = [];
  try {
    await checklistOf(facts, { logs }).gate("terminal.create.before", NO_DEADLINE, PASEO);
    return { open: true };
  } catch (error) {
    const prefix = "terminal.create.before: setup is not complete, nothing starts: ";
    const line = logs.find((l) => l.startsWith(prefix));
    assert.ok(line, logs.join(" | "));
    const closing = line.slice(prefix.length);
    // B191: the image's first build alone sends the user to its button.
    const only = closing === "image (imageNotAllowed)";
    const lines = (await setupLines(facts)).filter((l) => l.closes && l.check !== "infisical" && l.check !== "proxy");
    assert.equal((error as Error).message, only ? BUILD_IMAGE_FIRST : closedStartBy(lines), closing);
    return { open: false, closing };
  }
}

/** The topics of the page "Recommended hardening", each by its anchor, with its text up to the next one. */
function hardeningTopics(): Map<string, string> {
  const page = readFileSync(join(ROOT, "docs/hardening.md"), "utf8");
  return new Map(page.split(/^<a id="/m).flatMap((part, i) => (i === 0 ? [] : [[part.split('"')[0]!, part]])));
}

test("every check names an anchor that the page Recommended hardening has, each its own", async () => {
  const topics = hardeningTopics();
  for (const check of SETUP_CHECKS) assert.ok(topics.has(SETUP_ANCHORS[check]), `${check}: #${SETUP_ANCHORS[check]}`);
  assert.equal(new Set(Object.values(SETUP_ANCHORS)).size, SETUP_CHECKS.length);
});

test("a step of the setup is told in parts without a full stop, as the tab puts them together, and never for a line that is fine", () => {
  for (const check of SETUP_CHECKS)
    for (const reason of Object.keys(SETUP_SENTENCES) as SetupReason[]) {
      const step = setupStep({ check, reason });
      if (step === null) continue;
      for (const part of [step.title, step.why, step.means, step.busy])
        assert.ok(part === undefined || /[^.!?\s]$/.test(part), `${reason}: ${part}`);
    }
});

test("every line that closes starts asks for a step, and so does every other that is not fine, but for what only makes this computer harder to break into: the admin group, and box mode while it is off; Show How leads to a topic of Recommended hardening that says how to put it right", async () => {
  const topics = hardeningTopics();
  assert.ok(topics.has(HARDENING_NEXT_URL.split("#")[1]!), HARDENING_NEXT_URL);
  await fc.assert(
    fc.asyncProperty(factsArb, async (facts) => {
      for (const line of await setupLines(facts)) {
        const step = setupStep(line);
        const said = `${line.check}, ${line.reason}`;
        const further =
          line.check === "adminGroup" ||
          (line.check === "boxMode" &&
            !facts.boxMode.on &&
            !/SettingUp|Failed|Setup(Refused|PutBack|Stuck)|SetUpAlready|CliPath/.test(line.reason));
        assert.equal(step === null, line.light === "green" || further, said);
        assert.ok(step !== null || !line.closes, said);
        if (step?.act !== "docs") continue;
        const topic = setupLink(line).split("#")[1]!;
        assert.match(topics.get(topic) ?? "", /\*\*To put it right\.?\*\*/, `${said}: #${topic}`);
      }
    }),
    propertyOptions({ seed: 20261223, numRuns: 400 }),
  );
});

test("Paseo can wrap when every enabled provider applies a launch wrap; one that is off is not asked", async () => {
  assert.equal((await wrapLine([{ id: "a", enabled: true, launchWrap: true, loading: false }], false)).light, "green");
  const off = { id: "b", enabled: false, launchWrap: false, loading: false };
  assert.equal(
    (await wrapLine([{ id: "a", enabled: true, launchWrap: true, loading: false }, off], false)).light,
    "green",
  );
  assert.deepEqual(await wrapLine([{ id: "a", enabled: true, launchWrap: false, loading: false }], false), {
    light: "red",
    reason: "wrapMissing",
  });
  assert.deepEqual(await wrapLine(null, false), { light: "red", reason: "wrapUnknown" });
});

test("BM33: in box mode Paseo can wrap only while no provider but claude and codex is on, as the starter says", async () => {
  const p = (id: string, enabled = true) => ({ id, enabled, launchWrap: true, loading: false });
  assert.deepEqual(await wrapLine([p("claude"), p("codex"), p("opencode", false)], true), {
    light: "green",
    reason: "wrapReady",
  });
  for (const other of ["opencode", "copilot", "acp:my agent"]) {
    assert.deepEqual(
      await wrapLine([p("claude"), p(other)], true),
      { light: "red", reason: "wrapOtherProvider" },
      other,
    );
    // Outside box mode a provider that wraps is fine.
    assert.equal((await wrapLine([p("claude"), p(other)], false)).light, "green", other);
  }
  // One still loading counts as on: Paseo may yet find its program.
  assert.equal((await wrapLine([{ ...p("pi"), loading: true }], true)).reason, "wrapOtherProvider");
  assert.match(SETUP_SENTENCES.wrapOtherProvider, /only Claude and Codex/);
  // The line closes every start, as the starter refuses one.
  const facts = { ...readyHost(), inBoxMode: true, providers: [p("claude"), p("goose")] };
  assert.deepEqual(light(await setupLines(facts), "wrap"), {
    check: "wrap",
    light: "red",
    reason: "wrapOtherProvider",
    closes: true,
  });
  assert.deepEqual(await gateOf(facts), { open: false, closing: "wrap (wrapOtherProvider)" });
});

test("B151: with every provider off or its program not found, Paseo can wrap is red and says what to install, but closes no start", async () => {
  const p = (provider: string, status: string, enabled = true) => ({ provider, enabled, launchWrap: true, status });
  const none = [
    [],
    [p("claude", "unavailable"), p("codex", "unavailable"), p("pi", "unavailable")],
    [p("claude", "ready", false), p("codex", "unavailable")],
  ];
  for (const inBoxMode of [true, false]) {
    for (const entries of none) {
      const facts = { ...readyHost(), inBoxMode, providers: providerFacts(entries) };
      const about = JSON.stringify({ inBoxMode, entries });
      assert.deepEqual(
        light(await setupLines(facts), "wrap"),
        { check: "wrap", light: "red", reason: "wrapNoProvider", closes: false },
        about,
      );
      assert.deepEqual(await gateOf(facts), { open: true }, about);
    }
    // Claude or Codex found, or Paseo still looking for it, counts as on.
    for (const status of ["ready", "loading"]) {
      for (const [on, off] of [
        ["claude", "codex"],
        ["codex", "claude"],
      ] as const) {
        assert.deepEqual(
          await wrapLine(providerFacts([p(on, status), p(off, "unavailable")]), inBoxMode),
          { light: "green", reason: "wrapReady" },
          `${on} ${status}, box mode ${inBoxMode}`,
        );
      }
    }
  }
  // In box mode another provider on, without Claude and Codex, stays its own reason.
  const other = providerFacts([p("claude", "unavailable"), p("codex", "unavailable"), p("pi", "ready")]);
  assert.deepEqual(await wrapLine(other, true), { light: "red", reason: "wrapOtherProvider" });
  // Both causes have their fix, and the step after it: Paseo keeps its list until it is refreshed.
  assert.match(SETUP_SENTENCES.wrapNoProvider, /install Claude Code or Codex on the host.* or turn it on .* refresh/);
});

test("B151: a wrap missing, a provider list unread and another provider in box mode still close every start", async () => {
  const p = (id: string, launchWrap = true) => ({ id, enabled: true, launchWrap, loading: false });
  const cases: Array<[reason: string, over: Partial<SetupFacts>]> = [
    ["wrapMissing", { providers: [p("claude", false)] }],
    ["wrapMissing", { providers: [p("claude"), p("codex", false)], inBoxMode: false }],
    ["wrapUnknown", { providers: null }],
    ["wrapOtherProvider", { providers: [p("pi")] }],
  ];
  for (const [reason, over] of cases) {
    const facts = { ...readyHost(), ...over };
    assert.deepEqual(light(await setupLines(facts), "wrap"), { check: "wrap", light: "red", reason, closes: true });
    const gate = await gateOf(facts);
    assert.ok(!gate.open && gate.closing.startsWith(`wrap (${reason})`), JSON.stringify(gate));
  }
});

test("Podman: missing, unreadable, not rootless and older than 4.2.0 in built-in mode are red", async () => {
  const info = { rootless: true, version: "4.2.0" };
  assert.equal((await podmanLine({ onPath: true, info })).light, "green");
  assert.equal((await podmanLine({ onPath: false, info })).reason, "podmanMissing");
  assert.equal((await podmanLine({ onPath: true, info: null })).reason, "podmanUnreadable");
  assert.equal((await podmanLine({ onPath: true, info: { ...info, rootless: false } })).reason, "podmanNotRootless");
  assert.equal((await podmanLine({ onPath: true, info: { ...info, version: "4.1.1" } })).reason, "podmanOld");
});

test("a Podman version is compared by its numbers; a text without them is too old", async () => {
  for (const v of ["4.2.0", "4.2.1", "4.10.0", "5.0.0-dev", "v4.3"]) assert.ok(await podmanAtLeast(v, LEAST_PODMAN), v);
  for (const v of ["4.1.9", "3.9.9", "", "dev", "4"]) assert.ok(!(await podmanAtLeast(v, LEAST_PODMAN)), v);
});

test("the image: there green; building or missing but buildable yellow; missing and not buildable red", async () => {
  assert.equal((await imageLine({ present: true, askFirst: false, building: false, buildable: false })).light, "green");
  assert.equal(
    (await imageLine({ present: false, askFirst: false, building: true, buildable: true })).reason,
    "imageBuilding",
  );
  assert.equal(
    (await imageLine({ present: false, askFirst: false, building: false, buildable: true })).reason,
    "imageMissing",
  );
  // B191: the user has to be asked first, so nothing starts; a build under way, or none that could run, stands above it.
  const asks = { present: false, askFirst: true, building: false, buildable: true };
  assert.deepEqual(await imageLine(asks), { light: "red", reason: "imageNotAllowed" });
  assert.equal((await imageLine({ ...asks, building: true })).reason, "imageBuilding");
  assert.equal((await imageLine({ ...asks, buildable: false })).reason, "imageNotBuildable");
  assert.equal((await imageLine({ present: null, askFirst: false, building: false, buildable: false })).light, "red");
});

test("B191: the image's first build closes starts and sends the user to Build Image; with Podman to be put right first, to Setup", async () => {
  const facts = { ...readyHost(), image: { present: false, askFirst: true, building: false, buildable: true } };
  assert.deepEqual(await gateOf(facts), { open: false, closing: "image (imageNotAllowed)" });
  const more = await gateOf({ ...facts, podman: { onPath: true, info: { rootless: false, version: "4.9.3" } } });
  assert.ok(
    !more.open && more.closing === "podman (podmanNotRootless), image (imageNotBuildable)",
    JSON.stringify(more),
  );
});

test("B293: Agent Vault is optional: never touched it is yellow and closes nothing, put away it is fine; begun but not set up, or failing, stays red", async () => {
  const off = {
    infisical: { configured: false, failed: false, answered: false },
    proxy: { configured: false, failed: false, caReady: false },
    blockOnFailure: true,
  };
  const said = async (facts: Partial<SetupFacts>) => {
    const lines = await setupLines({ ...readyHost(), ...off, ...facts });
    return (["infisical", "proxy"] as const).map((check) => {
      const { light: is, reason, closes } = light(lines, check)!;
      return [is, reason, closes];
    });
  };
  const both = (...line: unknown[]) => [line, line];
  assert.deepEqual(await said({ vault: "unset" }), both("yellow", "vaultUnset", false));
  assert.deepEqual(await said({ vault: "notNeeded" }), both("green", "vaultNotNeeded", false));
  assert.deepEqual(await said({ vault: "begun" }), [
    ["red", "infisicalNotSetUp", false],
    ["red", "proxyNotSetUp", false],
  ]);
  // Connected but for the proxy, with starts refused without a session: it still closes them.
  assert.deepEqual((await said({ vault: "begun", infisical: readyHost().infisical }))[1], [
    "red",
    "proxyNotSetUp",
    true,
  ]);
});

test("Infisical and the proxy: begun but not set up or failed red, not yet answered yellow", async () => {
  assert.equal(
    (await infisicalLine({ configured: false, failed: false, answered: false })).reason,
    "infisicalNotSetUp",
  );
  assert.equal((await infisicalLine({ configured: true, failed: true, answered: true })).light, "red");
  assert.equal((await infisicalLine({ configured: true, failed: false, answered: false })).light, "yellow");
  assert.equal((await proxyLine({ configured: false, failed: false, caReady: false })).reason, "proxyNotSetUp");
  assert.equal((await proxyLine({ configured: true, failed: true, caReady: false })).light, "red");
  assert.equal((await proxyLine({ configured: true, failed: false, caReady: false })).light, "yellow");
});

test("Paseo's agent tools: off globally or for each enabled provider is green; one left on or unread is red", async () => {
  const providers = [
    { id: "claude", enabled: true, launchWrap: true, loading: false },
    { id: "pi", enabled: false, launchWrap: true, loading: false },
  ];
  assert.equal((await agentToolsLine({ globalOff: true, providersOff: [] }, providers)).light, "green");
  assert.equal((await agentToolsLine({ globalOff: false, providersOff: ["claude"] }, providers)).light, "green");
  assert.equal(
    (await agentToolsLine({ globalOff: false, providersOff: ["pi"] }, providers)).reason,
    "agentToolsOnInBoxMode",
  );
  assert.equal((await agentToolsLine(null, providers)).reason, "agentToolsUnknown");
});

test("admin group and Git identity are yellow at most", async () => {
  assert.equal((await adminGroupLine(["users"])).light, "green");
  for (const g of ["sudo", "wheel", "admin"]) assert.equal((await adminGroupLine(["users", g])).light, "yellow", g);
  assert.equal((await adminGroupLine(null)).light, "yellow");
  assert.equal((await gitIdentityLine({ name: true, email: true })).light, "green");
  assert.equal((await gitIdentityLine({ name: true, email: false })).light, "yellow");
  assert.equal((await gitIdentityLine({ name: null, email: null })).light, "yellow");
});

test("every check has its line, all green on a ready host", async () => {
  const lines = await setupLines(readyHost());
  assert.deepEqual(
    lines.map((l) => l.check),
    [...SETUP_CHECKS],
  );
  assert.ok(lines.every((l) => l.light === "green" && !l.closes));
});

test("a host without Podman closes starts", async () => {
  const noPodman = { ...readyHost(), podman: { onPath: false, info: null } };
  const lines = await setupLines(noPodman);
  assert.deepEqual(light(lines, "podman"), { check: "podman", light: "red", reason: "podmanMissing", closes: true });
  const noImage = await setupLines({
    ...noPodman,
    image: { present: false, askFirst: false, building: false, buildable: true },
  });
  assert.equal(light(noImage, "image")?.reason, "imageNotBuildable", "a missing image with no Podman cannot be built");
  assert.ok(setupCloses(lines));
});

test("a missing image is not buildable while Podman is not green", async () => {
  const facts = { ...readyHost(), image: { present: false, askFirst: false, building: false, buildable: true } };
  assert.equal(light(await setupLines(facts), "image")?.light, "yellow");
  const old = { ...facts, podman: { onPath: true, info: { rootless: true, version: "4.0.0" } } };
  assert.deepEqual(light(await setupLines(old), "image"), {
    check: "image",
    light: "red",
    reason: "imageNotBuildable",
    closes: true,
  });
});

const factsArb = fc.record<SetupFacts>({
  providers: fc.option(
    fc.array(
      fc.record({
        id: fc.constantFrom("claude", "codex", "pi"),
        enabled: fc.boolean(),
        launchWrap: fc.boolean(),
        loading: fc.boolean(),
      }),
    ),
    { nil: null },
  ),
  inBoxMode: fc.boolean(),
  podman: fc.record({
    onPath: fc.boolean(),
    info: fc.option(fc.record({ rootless: fc.boolean(), version: fc.constantFrom("4.1.0", "4.2.0", "5.3.1", "x") }), {
      nil: null,
    }),
  }),
  podmanFrom: fc.option(fc.constantFrom(...PODMAN_SOURCES), { nil: null }),
  image: fc.record({
    present: fc.option(fc.boolean(), { nil: null }),
    askFirst: fc.boolean(),
    building: fc.boolean(),
    buildable: fc.boolean(),
  }),
  vault: fc.constantFrom("begun" as const, "unset" as const, "notNeeded" as const),
  infisical: fc.record({ configured: fc.boolean(), failed: fc.boolean(), answered: fc.boolean() }),
  proxy: fc.record({ configured: fc.boolean(), failed: fc.boolean(), caReady: fc.boolean() }),
  agentTools: fc.option(fc.record({ globalOff: fc.boolean(), providersOff: fc.subarray(["claude", "codex", "pi"]) }), {
    nil: null,
  }),
  groups: fc.option(fc.subarray(["users", "sudo", "wheel", "admin", "docker"]), { nil: null }),
  git: fc.record({ name: fc.option(fc.boolean(), { nil: null }), email: fc.option(fc.boolean(), { nil: null }) }),
  blockOnFailure: fc.boolean(),
  boxMode: fc.oneof(
    fc.record({
      on: fc.constant(true as const),
      refused: fc.constantFrom(null, "noBoxHomes" as const, "badBoxHomes" as const),
      netGuard: fc.constantFrom(true, false, null),
      hostFilesOld: fc.boolean(),
    }),
    fc.record({
      on: fc.constant(false as const),
      kernel: fc.record({
        setpriv: fc.option(fc.constantFrom("2.40.4", "2.41", "2.41.1"), { nil: null }),
        landlock: fc.boolean(),
        landlockRefer: fc.boolean(),
        userNamespaces: fc.boolean(),
        release: fc.constantFrom("5.4.0", "5.10.0", "6.12.22-amd64", ""),
        seccomp: fc.option(fc.boolean(), { nil: null }),
      }),
      missing: fc.constantFrom<BoxModeMissing | null>(
        null,
        "plugin",
        "unit",
        "runtimeDir",
        "systemdRun",
        "paseo",
        "home",
        "nft",
        "roots",
        "boxHomes",
        "worktreesRoot",
        "ownFile",
        "previewBase",
      ),
      variable: fc.option(fc.constantFrom("AGENTBOX_BOX_CONTAINERFILE", "AGENTBOX_PREVIEW_BASE"), { nil: null }),
      unit: fc.constantFrom<SetupUnitState>(null, "running", "failed"),
      end: fc.option(
        fc.record({ kind: fc.constantFrom("refused", "back", "left"), said: fc.constantFrom(null, "at /home/u/x") }),
        { nil: null },
      ),
      setUp: fc.constantFrom("done", "halfway", null),
      folders: fc.constantFrom("others", "yours", "unknown", null),
      cliPath: fc.constantFrom<CliPathFact | null>(
        null,
        { ok: true },
        { ok: false, profile: null },
        { ok: false, profile: ".zprofile" },
      ),
      daemonUnit: fc.option(fc.constantFrom("paseo.service", "pm2-u.service"), { nil: null }),
    }),
  ),
});

test("only a red line closes; admin group and Git identity never, box mode only while on without its network guard (B105); no provider on never (B151); Infisical and proxy only with block on failure, where it refuses a start", async () => {
  await fc.assert(
    fc.asyncProperty(factsArb, async (facts) => {
      const blocks = facts.blockOnFailure && facts.vault === "begun" && facts.infisical.configured;
      for (const l of await setupLines(facts)) {
        if (l.closes) assert.equal(l.light, "red");
        if (l.check === "adminGroup" || l.check === "gitIdentity") assert.ok(l.light !== "red" && !l.closes);
        if (l.check === "boxMode")
          assert.equal(
            l.closes,
            facts.boxMode.on && !facts.boxMode.refused && facts.boxMode.netGuard !== true,
            JSON.stringify(facts.boxMode),
          );
        if (l.check === "infisical") assert.equal(l.closes, blocks && facts.infisical.failed);
        if (l.check === "proxy") assert.equal(l.closes, blocks && !facts.proxy.configured);
        if (l.check === "agentTools") assert.equal(l.closes, l.light === "red");
        // No provider on is red as a hint only (B151); every other red of the line closes.
        if (l.check === "wrap") {
          const none = facts.providers !== null && facts.providers.every((p) => !p.enabled);
          assert.equal(l.light === "red" && !l.closes, none, JSON.stringify(facts.providers));
        }
      }
    }),
    propertyOptions({ seed: 20261221, numRuns: 400 }),
  );
});

test("the report has the fixed words only, one line per check, and says whether starts are closed", async () => {
  await fc.assert(
    fc.asyncProperty(factsArb, async (facts) => {
      const lines = await setupLines(facts);
      const report = setupReport(lines, "2.0.0").split("\n");
      assert.equal(report.length, lines.length + 2);
      assert.equal(report[1], `Starts: ${setupCloses(lines) ? "closed" : "open"}`);
      for (const [i, l] of lines.entries()) assert.ok(report[i + 2]!.endsWith(SETUP_SENTENCES[l.reason]));
      assert.doesNotMatch(report.join("\n"), /\/|@|https?:/);
    }),
    propertyOptions({ seed: 20261222, numRuns: 200 }),
  );
});

/**
 * Facts whose start lines are green apart from Paseo's agent tools (every provider behind the wrap, the global switch
 * on, Podman and the image ready, box mode on with its guard), so a provider still loading is often all that closes a
 * start, which `factsArb` alone rarely meets.
 */
const loadingArb = fc
  .record({
    facts: factsArb,
    providers: fc.array(
      fc.record({ id: fc.constantFrom("claude", "codex", "pi"), enabled: fc.boolean(), loading: fc.boolean() }),
      { minLength: 1 },
    ),
    providersOff: fc.subarray(["claude", "codex", "pi"]),
  })
  .map(({ facts, providers, providersOff }): SetupFacts => ({
    ...facts,
    providers: providers.map((p) => ({ ...p, launchWrap: true })),
    agentTools: { globalOff: false, providersOff },
    inBoxMode: false,
    podman: readyHost().podman,
    image: readyHost().image,
    boxMode: readyHost().boxMode,
  }));

test("B305: a closed start names the Boxes tab, and the step where only one closes starts, as the tab does", async () => {
  const heard = async (over: Partial<SetupFacts>) => {
    const refused = checklistOf({ ...readyHost(), ...over }).gate("terminal.create.before", NO_DEADLINE, PASEO);
    return refused.then(
      () => null,
      (error: unknown) => (error as Error).message,
    );
  };
  const tools = { agentTools: { globalOff: false, providersOff: [] } };
  const where = "Open the Boxes tab in Agentbox's settings";
  assert.equal(
    await heard(tools),
    `Agentbox: setup is not complete, so nothing starts. Do this first: Turn off Paseo's agent tools. ${where} to do it.`,
  );
  // Without Podman the image can't be built either: the tab shows one step, and so does the start.
  const none = {
    podman: { onPath: false, info: null },
    image: { present: null, askFirst: false, building: false, buildable: false },
  };
  assert.match((await heard(none))!, /Do this first: Install Podman\./);
  assert.equal(
    await heard({ ...tools, ...none }),
    `Agentbox: setup is not complete, so nothing starts. ${where} to see what is missing.`,
  );
});

test("the lines a start asks are the checklist's lines that close, apart from Infisical and the proxy", async () => {
  // Providers still loading included: the gate then waits on the manual clock, and its outcome is that of the lines.
  await fc.assert(
    fc.asyncProperty(fc.oneof(factsArb, loadingArb), async (facts) => {
      const closing = (await setupLines(facts)).filter(
        (l) => l.closes && l.check !== "infisical" && l.check !== "proxy",
      );
      const { outcome, logs, moved } = await gateWhileLoading(() => facts);
      // A start waits only while a provider still loading is all that closes, and then for the wait's whole bound.
      const waits = closing.length > 0 && closing.every((l) => l.reason === "agentToolsLoading");
      assert.equal(moved, waits ? PROVIDERS_LOADING_MS : 0, "how long the gate waited");
      if (closing.length === 0) {
        assert.ok(outcome.ok, String(!outcome.ok && outcome.error));
        assert.deepEqual(logs, [], "an open gate logs nothing");
        return;
      }
      // B38: a start only the image's first build closes is sent to its button.
      const only = closing.every((l) => l.reason === "imageNotAllowed");
      const sentence = only ? BUILD_IMAGE_FIRST : closedStartBy(closing);
      assert.ok(!outcome.ok && (outcome.error as Error).message === sentence, JSON.stringify(outcome));
      // One log line, naming each closing line with its reason in the tab's order.
      assert.deepEqual(logs, [
        `terminal.create.before: setup is not complete, nothing starts: ${closing.map((l) => `${l.check} (${l.reason})`).join(", ")}`,
      ]);
    }),
    propertyOptions({ seed: 20261223, numRuns: 300 }),
  );
});

test("Paseo's provider snapshot: off only when it says so, a wrap only when it says so", async () => {
  assert.deepEqual(providerFacts([{ provider: "claude", enabled: true, launchWrap: true }, { provider: "pi" }]), [
    { id: "claude", enabled: true, launchWrap: true, loading: false },
    { id: "pi", enabled: true, launchWrap: false, loading: false },
  ]);
  assert.deepEqual(providerFacts([{ provider: "codex", enabled: false }]), [
    { id: "codex", enabled: false, launchWrap: false, loading: false },
  ]);
});

/** Paseo's `config` as `turnOffAgentTools` meets it: `patch` answers it, `asked` holds each change it got. */
function toolsOff(patch: () => Promise<unknown>, inBoxMode = false) {
  const asked: unknown[] = [];
  const logs: string[] = [];
  const manual = manualClock();
  const host: SetupFacts = { ...readyHost(), ...(inBoxMode ? {} : { boxMode: off({}) }), inBoxMode };
  const checklist = checklistOf(host, { logs, lifetime: new Lifetime({ clock: manual.clock }) });
  const config = { patch: (change: unknown) => (asked.push(change), patch()) };
  return { asked, logs, manual, done: checklist.turnOffAgentTools({ config } as unknown as PaseoCalls) };
}

test("B297: turning off Paseo's agent tools sends that one switch once, and counts as done only when Paseo's answer has them off", async () => {
  const done = toolsOff(async () => ({ config: { tools: { enabled: false, groups: { browser: true } } } }));
  assert.equal(await done.done, null);
  assert.deepEqual(done.asked, [{ tools: { enabled: false } }]);
  assert.deepEqual(done.logs, []);
  assert.equal(await toolsOff(async () => ({ config: { tools: { enabled: true } } })).done, "refused");
});

test("B297: only an answer of Paseo's is a refusal; a cut connection and no answer in time leave it open, box mode asks nothing, and no log line has Paseo's words", async () => {
  const failed = (name: string, code?: string) =>
    Object.assign(new Error("cannot write /home/user/.paseo/config.json"), { name, code });
  const refused = toolsOff(() => Promise.reject(failed("DaemonRpcError", "access_denied")));
  assert.equal(await refused.done, "refused");
  assert.deepEqual(refused.logs, ["turning off Paseo's agent tools failed: error (access_denied)"]);
  const cut = toolsOff(() => Promise.reject(failed("DaemonConnectionError")));
  assert.equal(await cut.done, "unanswered");
  assert.ok(!cut.logs.join().includes("config.json"));
  const late = toolsOff(() => new Promise(() => undefined));
  await until(() => late.manual.dueIn().length > 0, "the call waits");
  late.manual.advance(AGENT_TOOLS_OFF_MS);
  assert.equal(await late.done, "unanswered");
  const inBoxMode = toolsOff(async () => ({ config: {} }), true);
  assert.equal(await inBoxMode.done, "unavailable");
  assert.deepEqual(inBoxMode.asked, []);
});

test("B297: in box mode the agent tools' line says config.json, as the button of the setup would not open its starts", async () => {
  const claude = { id: "claude", enabled: true, launchWrap: true, loading: false };
  const on = { agentTools: { globalOff: false, providersOff: [] }, providers: [claude] };
  const reason = async (inBoxMode: boolean) => (await judged("agentTools", { ...on, inBoxMode })).reason;
  assert.deepEqual([await reason(false), await reason(true)], ["agentToolsOn", "agentToolsOnInBoxMode"]);
});

test("B298: a missing Podman names the distribution whose packages have it, as only a fixed word, from the version on with a recent enough passt; any other line and system names none", async () => {
  const release = (id: string, version?: string) =>
    `PRETTY_NAME="Some Linux"\nID=${id}\n${version === undefined ? "" : `VERSION_ID="${version}"\n`}ID_LIKE=debian\n`;
  const found: [string, string | undefined, string | null][] = [
    ["debian", "13", "debian"],
    ["debian", "12", null],
    ["debian", undefined, null],
    ["ubuntu", "26.04", "ubuntu"],
    ["ubuntu", "24.04", null],
    ["fedora", "42", "fedora"],
    ["fedora", "41", null],
    ["arch", undefined, "arch"],
    ['"arch"', undefined, "arch"],
    ["linuxmint", "23", null],
    ["debian; rm -rf ~", "13", null],
  ];
  for (const [id, version, from] of found) assert.equal(podmanSource(release(id, version)), from, `${id} ${version}`);
  assert.equal(podmanSource(""), null);

  const without = { ...readyHost(), podman: { onPath: false, info: null }, podmanFrom: "debian" as const };
  const lines = await setupLines(without);
  assert.equal(light(lines, "podman")?.podmanFrom, "debian");
  assert.doesNotMatch(setupReport(lines, "2.0.0"), /debian/);
  for (const line of lines) if (line.check !== "podman") assert.equal(line.podmanFrom, undefined);
  for (const line of await setupLines({ ...readyHost(), podmanFrom: "debian" }))
    assert.equal(line.podmanFrom, undefined);
});

test("a provider Paseo cannot start (status unavailable: its program is not installed) counts as off, so its agent tools close nothing; one loading or in error counts", async () => {
  const facts = providerFacts([
    { provider: "claude", enabled: true, launchWrap: true, status: "ready" },
    { provider: "copilot", enabled: true, launchWrap: true, status: "unavailable" },
    { provider: "pi", enabled: true, launchWrap: true, status: "loading" },
    { provider: "opencode", enabled: true, launchWrap: true, status: "error" },
  ]);
  assert.deepEqual(
    facts.map((p) => [p.id, p.enabled]),
    [
      ["claude", true],
      ["copilot", false],
      ["pi", true],
      ["opencode", true],
    ],
  );
  const config = { globalOff: false, providersOff: ["claude", "pi", "opencode"] };
  assert.equal((await agentToolsLine(config, facts)).light, "green");
});

test("podman info: rootless and the version, null for any other output", async () => {
  const out = (o: unknown) => JSON.stringify(o);
  assert.deepEqual(podmanInfo(out({ host: { security: { rootless: true } }, version: { Version: "5.4.2" } })), {
    rootless: true,
    version: "5.4.2",
  });
  assert.deepEqual(podmanInfo(out({ host: { security: { rootless: false } }, version: { Version: "4.2.0" } })), {
    rootless: false,
    version: "4.2.0",
  });
  for (const bad of ["", "not json", "null", out({ host: {} }), out({ host: { security: { rootless: "yes" } } })])
    assert.equal(podmanInfo(bad), null, bad);
});

test("the daemon user's group names from /etc/group, a group the file does not name left out", async () => {
  const etc = "root:x:0:\nsudo:x:27:agent\nusers:x:100:\n# comment\nbroken\nagent:x:1000:\n";
  assert.deepEqual(groupNames(etc, [1000, 27, 4242]), ["sudo", "agent"]);
  assert.deepEqual(groupNames(etc, []), []);
});

test("the Podman and admin group sentences name the least Podman and the admin groups as their constants have them", async () => {
  assert.ok(SETUP_SENTENCES.podmanOld.includes(` ${LEAST_PODMAN.join(".")},`), SETUP_SENTENCES.podmanOld);
  for (const group of ADMIN_GROUPS) assert.match(SETUP_SENTENCES.adminGroupMember, new RegExp(`\\b${group}\\b`));
});

test("Paseo's agent tools: a provider still loading that would have them on is red for loading, unless one ready has them on", async () => {
  const tools = { globalOff: false, providersOff: ["claude"] };
  const claude = { id: "claude", enabled: true, launchWrap: true, loading: false };
  const copilot = { id: "copilot", enabled: true, launchWrap: true, loading: true };
  assert.deepEqual(await agentToolsLine(tools, [claude, copilot]), { light: "red", reason: "agentToolsLoading" });
  assert.deepEqual(
    (await agentToolsLine({ ...tools, providersOff: ["claude", "copilot"] }, [claude, copilot])).light,
    "green",
  );
  assert.deepEqual((await agentToolsLine({ globalOff: true, providersOff: [] }, [claude, copilot])).light, "green");
  const pi = { id: "pi", enabled: true, launchWrap: true, loading: false };
  assert.deepEqual((await agentToolsLine(tools, [claude, copilot, pi])).reason, "agentToolsOnInBoxMode");
  assert.deepEqual(
    providerFacts([{ provider: "copilot", status: "loading" }]).map((p) => p.loading),
    [true],
  );
});

/** A kernel with everything box mode needs. */
const KERNEL_READY: KernelFacts = {
  setpriv: "2.41.1",
  landlock: true,
  landlockRefer: true,
  userNamespaces: true,
  release: "6.12.22-amd64",
  seccomp: true,
};
const off = (over: Partial<Extract<BoxModeFacts, { on: false }>> = {}): BoxModeFacts => ({
  on: false,
  kernel: KERNEL_READY,
  missing: null,
  variable: null,
  unit: null,
  end: null,
  setUp: null,
  folders: null,
  cliPath: { ok: true },
  daemonUnit: "paseo.service",
  ...over,
});

/** The box mode line of `lines`. */
const boxModeOf = (lines: SetupLine[]) => light(lines, "boxMode")!;

test("B175: how the last setup ended is its own reason; one that can't be put back or is there already offers no other, and a PATH without the folder comes first", async () => {
  const line = async (over: Parameters<typeof off>[0]) => {
    const { light, reason, said, profile } = boxModeOf(await setupLines({ ...readyHost(), boxMode: off(over) }));
    return [light, reason, said, profile];
  };
  const end = (kind: SetupEnd["kind"]) => ({ unit: "failed", end: { kind, said: "x" } }) as const;
  const noFolder = { ok: false, profile: ".zprofile" } as const;
  assert.deepEqual(await line(end("refused")), ["yellow", "boxModeSetupRefused", "x", undefined]);
  assert.deepEqual(await line(end("back")), ["yellow", "boxModeSetupPutBack", "x", undefined]);
  assert.deepEqual(await line({ ...end("left"), setUp: "halfway" }), ["red", "boxModeSetupStuck", "x", undefined]);
  // `setup.sh off` by hand put it back since.
  assert.deepEqual(await line(end("left")), ["yellow", "boxModeOff", undefined, undefined]);
  // A setup that was killed, also once its unit is gone after a restart: never said to be set up.
  for (const over of [{ unit: "failed" } as const, {}])
    assert.deepEqual(await line({ ...over, setUp: "halfway" }), ["red", "boxModeSetupStuck", undefined, undefined]);
  // One started by hand stopped after the app's was refused: the refusal is not its reason.
  assert.deepEqual(await line({ ...end("refused"), setUp: "halfway" }), [
    "red",
    "boxModeSetupStuck",
    undefined,
    undefined,
  ]);
  assert.deepEqual(await line({ setUp: "done" }), ["yellow", "boxModeSetUpAlready", undefined, undefined]);
  assert.deepEqual(await line({ unit: "failed" }), ["yellow", "boxModeFailed", undefined, undefined]);
  for (const over of [{}, { unit: "failed" } as const, end("refused"), end("back")])
    assert.deepEqual(await line({ ...over, cliPath: noFolder }), [
      "yellow",
      "boxModeNoCliPath",
      undefined,
      ".zprofile",
    ]);
  assert.deepEqual(await line({ cliPath: { ok: false, profile: null } }), [
    "yellow",
    "boxModeNoCliPathUnit",
    undefined,
    undefined,
  ]);
  assert.deepEqual(BOX_MODE_OFFERED, ["boxModeOff", "boxModeFailed", "boxModeSetupRefused", "boxModeSetupPutBack"]);
});

test("box mode: on is green; off with all there yellow with the button; a failed setup yellow with the button again", async () => {
  assert.deepEqual(await boxModeLine(ON), { light: "green", reason: "boxModeOn" });
  // Box mode the plugin refuses for its box homes' folder (BM34): red with the profile's reason, and the line still
  // offers no setup.
  assert.deepEqual(await boxModeLine({ ...ON, refused: "noBoxHomes" }), {
    light: "red",
    reason: "boxModeRefusedNoBoxHomes",
  });
  assert.deepEqual(await boxModeLine({ ...ON, refused: "badBoxHomes" }), {
    light: "red",
    reason: "boxModeRefusedBadBoxHomes",
  });
  assert.ok(!(await boxModeOffered({ ...ON, refused: "noBoxHomes" })));
  assert.ok(!(await boxModeOffered({ ...ON, refused: "badBoxHomes" })));
  assert.deepEqual(await boxModeLine(off()), { light: "yellow", reason: "boxModeOff" });
  assert.deepEqual(await boxModeLine(off({ unit: "failed" })), { light: "yellow", reason: "boxModeFailed" });
  assert.deepEqual(await boxModeLine(off({ unit: "running" })), { light: "yellow", reason: "boxModeSettingUp" });
  assert.ok(await boxModeOffered(off()));
  assert.ok(await boxModeOffered(off({ unit: "failed" })));
  assert.ok(!(await boxModeOffered(ON)));
  assert.ok(!(await boxModeOffered(off({ unit: "running" }))));
});

test("B105: in box mode the box mode line is among the start's lines and closes starts without the guard or when its state is unknown, never otherwise", async () => {
  const gate = async (boxMode: BoxModeFacts) => (await gateOf({ ...readyHost(), boxMode })).open;
  assert.equal(await gate({ ...ON, netGuard: false }), false);
  assert.equal(await gate({ ...ON, netGuard: null }), false);
  assert.equal(await gate(ON), true);
  // Box mode the plugin refuses already refuses every start in a box by itself (BM34): its line does not close.
  assert.equal(await gate({ ...ON, refused: "noBoxHomes", netGuard: false }), true);
  assert.equal(await gate({ ...ON, refused: "badBoxHomes", netGuard: null }), true);
  // Off, the start does not read box mode, and the line never closes.
  assert.equal(await gate(off()), true);
  assert.ok(!light(await setupLines({ ...readyHost(), boxMode: off() }), "boxMode")?.closes);
  const all = await setupLines({ ...readyHost(), boxMode: { ...ON, netGuard: false } });
  assert.equal(light(all, "boxMode")?.closes, true);
  assert.equal(all.filter((l) => l.check === "boxMode").length, 1);
  assert.ok(setupCloses(all));
  // The gate names the line in its log.
  const refused = await gateOf({ ...readyHost(), boxMode: { ...ON, netGuard: false } });
  assert.ok(!refused.open && refused.closing.includes("boxMode (boxModeNoNetGuard)"), JSON.stringify(refused));
});

test("B105: box mode without its network guard is red, unknown is red too, and neither offers the button", async () => {
  assert.deepEqual(await boxModeLine({ ...ON, netGuard: false }), { light: "red", reason: "boxModeNoNetGuard" });
  assert.deepEqual(await boxModeLine({ ...ON, netGuard: null }), { light: "red", reason: "boxModeNetGuardUnknown" });
  assert.ok(!(await boxModeOffered({ ...ON, netGuard: false })));
  assert.ok(!(await boxModeOffered({ ...ON, netGuard: null })));
});

test("B171: host files older than the plugin are yellow, close no start and offer no setup; what keeps starts closed is said first", async () => {
  const old = { ...ON, hostFilesOld: true };
  assert.deepEqual(await boxModeLine(old), { light: "yellow", reason: "boxModeHostFilesOld" });
  assert.equal((await gateOf({ ...readyHost(), boxMode: old })).open, true);
  assert.ok(!(await boxModeOffered(old)));
  assert.equal((await boxModeLine({ ...old, netGuard: false })).reason, "boxModeNoNetGuard");
  assert.equal((await boxModeLine({ ...old, netGuard: null })).reason, "boxModeNetGuardUnknown");
  assert.equal((await boxModeLine({ ...old, refused: "noBoxHomes" })).reason, "boxModeRefusedNoBoxHomes");
});

test("box mode: a kernel feature missing is red, names it, and offers no button", async () => {
  const cases: [Partial<KernelFacts>, string][] = [
    [{ setpriv: null }, "boxModeSetpriv"],
    [{ setpriv: "2.39.3" }, "boxModeSetpriv"],
    [{ landlock: false }, "boxModeLandlock"],
    [{ landlockRefer: false }, "boxModeLandlockAbi"],
    [{ userNamespaces: false }, "boxModeUserNamespaces"],
    [{ release: "5.4.0-150-generic" }, "boxModeNosymfollow"],
    [{ release: "" }, "boxModeNosymfollow"],
    [{ seccomp: false }, "boxModeSeccomp"],
  ];
  for (const [kernel, reason] of cases) {
    const facts = off({ kernel: { ...KERNEL_READY, ...kernel } });
    assert.deepEqual(await boxModeLine(facts), { light: "red", reason }, JSON.stringify(kernel));
    assert.ok(!(await boxModeOffered(facts)));
    assert.ok(!(await boxModeOffered(off({ kernel: { ...KERNEL_READY, ...kernel }, unit: "failed" }))));
  }
  assert.equal((await boxModeLine(off({ kernel: { ...KERNEL_READY, setpriv: "2.41" } }))).light, "yellow");
  assert.equal((await boxModeLine(off({ kernel: { ...KERNEL_READY, release: "5.10.0" } }))).light, "yellow");
  // Not tried, as Paseo's config names no plugin folder: that is what the line says, not a missing feature.
  assert.equal((await boxModeLine(off({ kernel: { ...KERNEL_READY, seccomp: null } }))).reason, "boxModeOff");
});

test("BM44: box mode's folders that are not the boxes' user's yet, or can't be told, are said before the PATH and offer no button", async () => {
  for (const [folders, reason] of [
    ["others", "boxModeFoldersOthers"],
    ["unknown", "boxModeFoldersUnknown"],
  ] as const) {
    assert.deepEqual(await boxModeLine(off({ folders })), { light: "yellow", reason });
    assert.ok(!(await boxModeOffered(off({ folders }))));
  }
  const facts = off({ folders: "yours" });
  assert.deepEqual(await boxModeLine(facts), { light: "yellow", reason: "boxModeFoldersYours" });
  assert.ok(!(await boxModeOffered(facts)));
  assert.ok(!(await boxModeOffered(off({ folders: "yours", unit: "failed" }))));
  const all = off({ folders: "yours", cliPath: { ok: false, profile: ".profile" } });
  assert.equal((await boxModeLine(all)).reason, "boxModeFoldersYours");
  // A setup that runs or is there took the folders: the line says that.
  assert.equal((await boxModeLine(off({ folders: "yours", unit: "running" }))).reason, "boxModeSettingUp");
  assert.equal((await boxModeLine(off({ folders: "yours", setUp: "done" }))).reason, "boxModeSetUpAlready");
});

test("box mode: a value the setup lacks is yellow, names its variable, and offers no button", async () => {
  const vars: Record<BoxModeMissing, RegExp | null> = {
    plugin: null,
    unit: null,
    runtimeDir: /XDG_RUNTIME_DIR/,
    systemdRun: /systemd-run/,
    paseo: /paseo isn't on the daemon's PATH/,
    home: /A link leads to your home folder/,
    nft: /nftables/,
    roots: new RegExp(BOX_MODE_ROOTS_VAR),
    boxHomes: new RegExp(BOX_MODE_BOX_HOMES_VAR),
    worktreesRoot: /names no folder for worktrees/,
    ownFile: /own file or a rules folder .* isn't an absolute path a box can mount/,
    previewBase: /preview base box mode doesn't take/,
  };
  for (const [missing, names] of Object.entries(vars) as [BoxModeMissing, RegExp | null][]) {
    const judged = await boxModeLine(off({ missing }));
    assert.equal(judged.light, "yellow", missing);
    if (names !== null) assert.match(SETUP_SENTENCES[judged.reason], names, missing);
    assert.ok(!(await boxModeOffered(off({ missing }))), missing);
  }
  assert.equal(
    new Set(
      await Promise.all(
        Object.keys(vars).map(async (m) => (await boxModeLine(off({ missing: m as BoxModeMissing }))).reason),
      ),
    ).size,
    12,
  );
});

test("B106: a variable whose value box mode does not take is yellow, names the variable on the line only, and offers no button", async () => {
  const cases: [BoxModeMissing, string, string][] = [
    ["ownFile", "AGENTBOX_BOX_PROJECT_RULES", "boxModeOwnFileRefused"],
    ["previewBase", "AGENTBOX_PREVIEW_BASE", "boxModePreviewBaseRefused"],
  ];
  for (const [missing, variable, reason] of cases) {
    const facts = off({ missing, variable });
    assert.deepEqual(await boxModeLine(facts), { light: "yellow", reason });
    assert.ok(!(await boxModeOffered(facts)));
    assert.ok(!(await boxModeOffered(off({ missing, variable, unit: "failed" }))));
    const lines = await setupLines({ ...readyHost(), boxMode: facts });
    const line = lines.find((l) => l.check === "boxMode");
    assert.deepEqual(line, { check: "boxMode", light: "yellow", reason, closes: false, variable });
    assert.doesNotThrow(() => setupLineSchema.parse(line));
    // The report keeps to the fixed words: the variable's name is not in it.
    assert.doesNotMatch(setupReport(lines, "2.0.0"), new RegExp(variable));
  }
  // Another line's reason never carries a variable.
  const other = await setupLines({
    ...readyHost(),
    boxMode: off({ missing: "roots", variable: "AGENTBOX_BOX_CONTAINERFILE" }),
  });
  assert.equal(other.find((l) => l.check === "boxMode")?.variable, undefined);
});

test("box mode: a line that offers the setup names the unit it stops; no other line does, nor the report", async () => {
  const lineFor = async (facts: BoxModeFacts) =>
    (await setupLines({ ...readyHost(), boxMode: facts })).find((l) => l.check === "boxMode");
  assert.equal((await lineFor(off({ daemonUnit: "pm2-u.service" })))?.daemonUnit, "pm2-u.service");
  assert.equal((await lineFor(off({ daemonUnit: "pm2-u.service", unit: "failed" })))?.daemonUnit, "pm2-u.service");
  for (const facts of [
    off({ daemonUnit: "pm2-u.service", unit: "running" }),
    off({ daemonUnit: "pm2-u.service", kernel: { ...KERNEL_READY, landlock: false } }),
    off({ missing: "unit" }),
    ON,
    { ...ON, refused: "noBoxHomes" as const },
  ]) {
    assert.equal((await lineFor(facts))?.daemonUnit, undefined, JSON.stringify(facts));
  }
  const report = setupReport(
    await setupLines({ ...readyHost(), boxMode: off({ daemonUnit: "pm2-u.service" }) }),
    "2.0.0",
  );
  assert.doesNotMatch(report, /pm2-u/);
});

/**
 * A host where every line that closes a start is green but Paseo's agent tools, on for a provider still loading: the
 * providers as Paseo's snapshot has them, with copilot's status `copilot` ("loading" by default).
 */
function loadingHost(copilot = "loading"): SetupFacts {
  return {
    ...readyHost(),
    providers: providerFacts([
      { provider: "claude", enabled: true, launchWrap: true, status: "ready" },
      { provider: "copilot", enabled: true, launchWrap: true, status: copilot },
    ]),
    agentTools: { globalOff: false, providersOff: ["claude"] },
    inBoxMode: false,
  };
}

/**
 * Runs the gate of one start of `facts` on a manual clock, moving it only past the gate's pauses (at most
 * `PROVIDERS_POLL_MS` at a time), so the test runs at its own pace on any machine. `between` gets how far the clock has
 * moved before each step. Fails with the log and the timers pending when the gate has not settled within `REAL_MS` of
 * real time; also when the clock moved past the wait's bound (`PROVIDERS_LOADING_MS`): a gate that waits never takes
 * longer.
 */
async function gateWhileLoading(
  facts: () => SetupFacts,
  between: (moved: number) => void = () => undefined,
): Promise<{ outcome: { ok: true } | { ok: false; error: unknown }; logs: string[]; moved: number }> {
  const REAL_MS = 20_000;
  const manual = manualClock();
  const lifetime = new Lifetime({ clock: manual.clock });
  const logs: string[] = [];
  const work = checklistOf(facts, { logs, lifetime }).gate(
    "terminal.create.before",
    lifetime.deadline(Infinity),
    PASEO,
  );
  let outcome: { ok: true } | { ok: false; error: unknown } | null = null;
  void work.then(
    () => (outcome = { ok: true }),
    (error: unknown) => (outcome = { ok: false, error }),
  );
  let moved = 0;
  const diagnosis = () =>
    `moved ${moved} ms; timers due in ${JSON.stringify(manual.dueIn())}; the checklist logged: ${logs.join(" | ")}`;
  await until(
    () => {
      if (outcome !== null) return true;
      assert.ok(moved <= PROVIDERS_LOADING_MS + PROVIDERS_POLL_MS, `the gate waited past its bound: ${diagnosis()}`);
      const due = manual.dueIn().filter((ms) => ms >= 0);
      const next = due.length > 0 ? Math.min(...due) : null;
      // Only the gate's pause, or the wait's own end once the pauses have used it up, is moved past.
      if (next !== null && next <= PROVIDERS_POLL_MS) {
        between(moved);
        manual.advance(next);
        moved += next;
      }
      return false;
    },
    "the gate settled",
    { timeoutMs: REAL_MS, everyMs: 5 },
  ).catch((error: unknown) => {
    throw new Error(`${String(error)}: ${diagnosis()}`);
  });
  return { outcome: outcome!, logs, moved };
}

test("LW2: while a provider with Paseo's agent tools on is still loading, a start waits for Paseo to find it; one Paseo then cannot start no longer counts", async () => {
  let status = "loading";
  const { outcome, moved } = await gateWhileLoading(
    () => loadingHost(status),
    (moved) => {
      // Paseo finds copilot not installed: its snapshot says so, and it no longer counts as on (`providerFacts`).
      if (moved >= PROVIDERS_POLL_MS) status = "unavailable";
    },
  );
  assert.ok(outcome.ok, String(!outcome.ok && outcome.error));
  assert.ok(moved >= PROVIDERS_POLL_MS && moved < PROVIDERS_LOADING_MS, `the gate waited ${moved} ms`);
});

test("LW2: a provider with Paseo's agent tools on that is still loading after the wait closes the start, and the log names loading", async () => {
  const { outcome, logs } = await gateWhileLoading(() => loadingHost());
  assert.ok(
    !outcome.ok && (outcome.error as Error).message === closedStart("Wait for Paseo to find its providers"),
    JSON.stringify(outcome),
  );
  assert.ok(
    logs.includes("terminal.create.before: setup is not complete, nothing starts: agentTools (agentToolsLoading)"),
    logs.join(" | "),
  );
});

test("LW2: a start another line closes is refused at once, without waiting for a provider still loading", async () => {
  const facts: SetupFacts = {
    ...loadingHost(),
    providers: [
      { id: "codex", enabled: true, launchWrap: false, loading: false },
      { id: "copilot", enabled: true, launchWrap: true, loading: true },
    ],
    agentTools: { globalOff: false, providersOff: ["codex"] },
  };
  const manual = manualClock();
  const lifetime = new Lifetime({ clock: manual.clock });
  const logs: string[] = [];
  let settled = false;
  const run = checklistOf(facts, { logs, lifetime })
    .gate("terminal.create.before", lifetime.deadline(Infinity), PASEO)
    .finally(() => (settled = true));
  run.catch(() => undefined);
  // The clock never moves: a gate that waited for the provider would not settle; real work gets 20 s.
  await until(() => settled, "the gate settled", { timeoutMs: 20_000, everyMs: 5 }).catch((error: unknown) => {
    throw new Error(`${String(error)}: the gate waited; the checklist logged: ${logs.join(" | ")}`);
  });
  await assert.rejects(run, (error: Error) => error.message === SETUP_NOT_COMPLETE);
  assert.ok(
    logs.some((line) => line.includes("wrap (wrapMissing)")),
    logs.join(" | "),
  );
});

/*
 * B149: the program check (B26) refuses every program while a folder of the PATH can be written by group or others
 * (umask 002). A line whose program it refused says so with the fix, never another reason, and names no path.
 */
test("B149: a refused program gives Podman, the image, the Git identity and setpriv the refusal's sentence, not another reason", async () => {
  assert.deepEqual(await podmanLine({ onPath: true, info: "refused" }), { light: "red", reason: "programRefused" });
  const refusedPodman = { ...readyHost(), podman: { onPath: true, info: "refused" as const } };
  for (const image of [
    { present: null, askFirst: false, building: false, buildable: true },
    { present: false, askFirst: false, building: false, buildable: false },
  ]) {
    assert.deepEqual(light(await setupLines({ ...refusedPodman, image }), "image"), {
      check: "image",
      light: "red",
      reason: "programRefused",
      closes: true,
    });
  }
  for (const git of [
    { name: "refused" as const, email: "refused" as const },
    { name: true, email: "refused" as const },
  ]) {
    assert.deepEqual(light(await setupLines({ ...readyHost(), git }), "gitIdentity"), {
      check: "gitIdentity",
      light: "red",
      reason: "programRefused",
      closes: false,
    });
  }
  const setpriv = off({ kernel: { ...KERNEL_READY, setpriv: "refused" } });
  assert.deepEqual(await boxModeLine(setpriv), { light: "red", reason: "programRefused" });
  assert.ok(!(await boxModeOffered(setpriv)));
  assert.match(SETUP_SENTENCES.programRefused, /chmod go-w/);
  assert.match(SETUP_SENTENCES.programRefused, /daemon log/);
});

test("B149: with a group-writable folder on the daemon's PATH the readers report the refusal, and no line or report names the folder", async () => {
  const bin = tempDir("av-b149-bin-");
  for (const program of ["podman", "git", "setpriv", "systemctl", "systemd-run"]) {
    writeFileSync(join(bin, program), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  }
  chmodSync(bin, 0o775);
  const daemonEnv = { PATH: bin, HOME: bin };
  const lifetime = new Lifetime();
  const logs: string[] = [];
  const command = new BoxCommand({ daemonEnv, profile: hostProfile(daemonEnv), lifetime });
  const checklist = SetupChecklist.onHost({
    daemonEnv,
    profile: hostProfile(daemonEnv),
    command,
    image: { read: async () => null, buildable: async () => true } as never,
    consent: { give: async () => undefined },
    connection: () => ({
      vault: "begun" as const,
      infisical: { configured: true, failed: false, answered: true },
      proxy: { configured: true, failed: false, caReady: true },
      blockOnFailure: false,
    }),
    now: Date.now,
    log: (line) => logs.push(line),
    lifetime,
    git: async () => ({ name: "", email: "" }),
    groups: async () => ["agent"],
  });
  const paseo = { config: { get: async () => ({ config: {} }) } } as unknown as PaseoCalls;
  const lines = await checklist.lines(paseo);
  for (const check of ["podman", "image", "gitIdentity", "boxMode"] as const) {
    assert.equal(light(lines, check)?.reason, "programRefused", check);
  }
  const report = setupReport(lines, "0.0.0");
  assert.ok(!report.includes(bin), report);
  assert.ok(!JSON.stringify(lines).includes(bin));
  // The daemon log names the folder and why, as the sentence says.
  assert.ok(
    logs.some((line) => line.includes(bin) && line.includes("is writable by group or others")),
    logs.join(" | "),
  );
});

/** A run Podman did not answer within its limit. */
const LATE: RunResult = { ok: false, kind: "timeout", reason: logLine`timeout` };
const exit = (code: number, stdout = ""): RunResult => ({ ok: true, code, stdout, stderr: "" });
const infoOf = (rootless: boolean) =>
  exit(0, JSON.stringify({ host: { security: { rootless } }, version: { Version: "5.4.2" } }));

/**
 * The real checklist, its readers and the box image over a Podman whose answers a test sets, on a manual clock, with an
 * own Containerfile that a container of the plugin's image reads, as in box mode. All answers are good at first; the
 * user agreed to the image build with `agreed`. `start` runs the gate of one start of `ms` past the last read's time,
 * moving the clock only while an answer is one still to come (a promise).
 */
function answeringHost({ agreed = false } = {}) {
  const OWN = "ARG BOX_IMAGE\nFROM ${BOX_IMAGE}\n";
  const bin = tempDir("av-late-bin-");
  writeFileSync(join(bin, "podman"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const daemonEnv = { PATH: bin, HOME: bin };
  const manual = manualClock();
  const lifetime = new Lifetime({ clock: manual.clock });
  const logs: string[] = [];
  const log = (line: string) => void logs.push(line);
  type Answer = RunResult | Promise<RunResult>;
  const answers: { info: Answer; exists: Answer; file: string | RunResult; providers: () => string } = {
    info: infoOf(true),
    exists: exit(0),
    file: OWN,
    providers: () => "unavailable",
  };
  const command = new BoxCommand({ daemonEnv, profile: hostProfile(daemonEnv), lifetime });
  command.podman = async (argv) => {
    if (argv[0] === "info") return answers.info;
    if (argv[0] === "image") return answers.exists;
    return exit(0);
  };
  const read = async () => {
    const { file } = answers;
    if (typeof file === "string") return { ok: true as const, path: "/etc/own", text: file };
    return {
      ok: false as const,
      path: "/etc/own",
      detail: outside("no"),
      run: file.ok ? null : file,
      unread: !file.ok,
    };
  };
  const data = new DataFolder(tempDir("av-late-data-"), lifetime);
  if (agreed) agreeToBuilds(data.dir);
  const image = new BoxImage({
    command,
    data,
    own: {
      read,
      listContainerfile: read,
      named: () => true,
      forgetList: () => undefined,
      readInImage: true,
    },
    log,
    now: manual.clock.now,
  });
  const checklist = SetupChecklist.onHost({
    daemonEnv,
    profile: hostProfile(daemonEnv),
    command,
    image,
    consent: image.consent,
    connection: () => ({
      vault: "begun" as const,
      infisical: { configured: true, failed: false, answered: true },
      proxy: { configured: true, failed: false, caReady: true },
      blockOnFailure: false,
    }),
    now: manual.clock.now,
    log,
    lifetime,
    git: async () => ({ name: "", email: "" }),
    groups: async () => ["agent"],
  });
  const paseo = {
    config: { get: async () => ({ config: { providers: { claude: { paseoTools: { enabled: false } } } } }) },
    providers: {
      snapshot: async () => ({
        entries: [
          { provider: "claude", launchWrap: true },
          { provider: "copilot", launchWrap: true, status: answers.providers() },
        ],
      }),
    },
  } as unknown as PaseoCalls;
  /** What a start hears: null when the gate lets it through. */
  const start = async (ms = 10_000): Promise<string | null> => {
    manual.advance(HOST_FACTS_MS);
    let heard: string | null | undefined;
    // A start's own time, as the launch hooks have it (`HOOK_BUDGET_MS` in server/plugin.ts).
    const limit = lifetime.deadline(ms);
    void checklist.gate("agent.open.before", limit, paseo).then(
      () => (heard = null),
      (error: unknown) => (heard = (error as Error).message),
    );
    const waits = answers.info instanceof Promise || answers.exists instanceof Promise;
    await until(
      () => {
        if (heard === undefined && waits && manual.dueIn().length > 0) manual.advance(100);
        return heard !== undefined;
      },
      "the gate settled",
      { timeoutMs: 20_000, everyMs: 1 },
    );
    limit.release();
    return heard!;
  };
  const line = async (check: SetupLine["check"]) => light(await checklist.lines(paseo), check);
  /** An answer that comes `ms` from now on the manual clock. */
  const after = (ms: number, answer: RunResult) =>
    new Promise<RunResult>((resolve) => void manual.clock.timer(ms, () => resolve(answer)));
  return { answers, start, line, after, logs, bin, OWN };
}

/** An answer that never comes. */
const NEVER = new Promise<RunResult>(() => undefined);

test("B238: while Podman does not answer in time every start is refused, also after a good check, and hears that Podman isn't answering, also when the start's own time ends first; the next start asks anew", async () => {
  for (const [name, late] of Object.entries({
    file: { file: LATE },
    info: { info: LATE },
    all: { info: LATE, exists: LATE, file: LATE },
    "info hangs": { info: NEVER },
    "image hangs": { exists: NEVER },
    "both hang": { info: NEVER, exists: NEVER },
  }))
    for (const known of [false, true]) {
      const w = answeringHost();
      const good = { ...w.answers };
      if (known) assert.equal(await w.start(), null, "the first check is good");
      Object.assign(w.answers, late);
      assert.equal(await w.start(), PODMAN_LATE, `${name}: ${w.logs.join(" | ")}`);
      const [line] = w.logs;
      assert.match(line!, /^agent\.open\.before: Podman did not answer in time, nothing starts: .*\(podmanLate\)/);
      assert.equal(w.logs.length, 1);
      if (name.includes("hang")) continue;
      Object.assign(w.answers, good);
      assert.equal(await w.start(), null, `${name}: the next start`);
    }
});

test("B238: a late Podman beside a provider still loading says that Podman isn't answering, not that the setup is open", async () => {
  for (const info of [NEVER, LATE]) {
    // Loading at the first snapshot, not installed at the next; or loading all the time.
    for (const later of ["unavailable", "loading"]) {
      const w = answeringHost();
      let asked = 0;
      Object.assign(w.answers, { info, providers: () => (asked++ === 0 ? "loading" : later) });
      assert.equal(await w.start(), PODMAN_LATE, w.logs.join(" | "));
    }
  }
});

test("B238: what is known to be wrong goes before a late answer, also while Podman still hangs", async () => {
  const refused: RunResult = { ok: false, kind: "refused", reason: logLine`refused` };
  const failed: RunResult = { ok: false, kind: "signal", reason: logLine`signal` };
  for (const wrong of [
    { info: infoOf(false), file: LATE },
    { info: infoOf(false), exists: NEVER },
    { info: refused, file: LATE },
    { info: refused, exists: NEVER },
    { info: failed, file: LATE },
    { info: exit(125), exists: NEVER },
    { info: LATE, file: exit(1) },
    { info: NEVER, file: exit(1) },
    // Not there, and the user never agreed to its build.
    { info: LATE, exists: exit(1) },
    { info: NEVER, exists: exit(1) },
    { info: LATE, providers: () => "ready" },
    { info: NEVER, providers: () => "ready" },
    // A failure of another reason than the time beside a late one.
    { exists: exit(125), file: LATE },
  ]) {
    const w = answeringHost();
    assert.equal(await w.start(), null);
    Object.assign(w.answers, wrong);
    // What is wrong, never that Podman is only late; the step is named where it is the only one.
    const heard = (await w.start()) ?? "";
    assert.ok(
      heard.startsWith(closedStart(null).split(" Open ")[0]!),
      `${JSON.stringify(wrong)}: ${heard} ${w.logs.join(" | ")}`,
    );
  }
});

test("B238: whatever Podman answers, a start goes on only with an answered podman info and an image that is there or can be built", async () => {
  const refused: RunResult = { ok: false, kind: "refused", reason: logLine`refused` };
  const w = answeringHost({ agreed: true });
  const { OWN } = w;
  const infos: RunResult[] = [infoOf(true), infoOf(false), LATE, refused, exit(125)];
  const images: RunResult[] = [exit(0), exit(1), exit(125), LATE, refused];
  const files: (string | RunResult)[] = [OWN, LATE, exit(1), refused];
  for (const info of infos)
    for (const image of images)
      for (const file of files) {
        const good = info === infos[0];
        const missing = image.ok && image.code === 1;
        Object.assign(w.answers, { info, exists: image, file });
        const heard = await w.start();
        const answered = JSON.stringify({ info, exists: image, file });
        assert.equal(heard === null, good && (file === OWN || missing), `${answered}: ${heard}`);
      }
});

test("B238: a Podman that goes from the PATH while it is asked, or comes anew and is late, starts nothing", async () => {
  const w = answeringHost();
  assert.equal(await w.start(), null);
  const info = w.after(HOST_FACTS_MS + 1_000, LATE);
  void info.then(() => rmSync(join(w.bin, "podman")));
  w.answers.info = info;
  assert.equal(await w.start(), PODMAN_LATE);
  assert.equal(await w.start(), closedStart("Install Podman"), "gone");
  writeFileSync(join(w.bin, "podman"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  w.answers.info = LATE;
  assert.equal(await w.start(), PODMAN_LATE, "another Podman, which has not said yet how it runs");
});

test("B238: a caller with more time than a hook waits for a slow Podman and goes on", async () => {
  const w = answeringHost();
  // As a git command of the app, which has 110 s (server/app-git.ts).
  w.answers.info = w.after(HOST_FACTS_MS + 9_000, infoOf(true));
  assert.equal(await w.start(110_000), null, w.logs.join(" | "));
});

test("B238: while podman info is late, an image nothing is known of is late too, never one to build; what is known of it stays", async () => {
  const late = { onPath: true, info: "late" as const };
  const unknown = { present: null, askFirst: false, building: false, buildable: true };
  for (const [image, light, reason] of [
    [unknown, "red", "podmanLate"],
    [{ ...unknown, building: true }, "yellow", "imageBuilding"],
    [{ ...unknown, present: true }, "green", "imageReady"],
    [{ ...unknown, present: false }, "yellow", "imageMissing"],
    [{ ...unknown, buildable: false }, "red", "imageNotBuildable"],
  ] as const)
    assert.deepEqual(await judged("image", { podman: late, image }), { light, reason });
});

test("B238: a late answer is a red line in the tab that closes starts", async () => {
  const w = answeringHost();
  Object.assign(w.answers, { info: LATE, file: LATE });
  for (const check of ["podman", "image"] as const)
    assert.deepEqual(await w.line(check), { check, light: "red", reason: "podmanLate", closes: true });
  w.answers.file = exit(1);
  assert.equal((await w.line("image"))?.reason, "imageNotBuildable");
});

/** Every run box mode's line asks of a host program, each told by one of its arguments. */
const BOX_MODE_RUNS = [
  ["setpriv", "--version"],
  ["setpriv", "--landlock-access"],
  ["systemctl", "--property=MainPID"],
  ["systemctl", "--property=ActiveState"],
] as const;

test("B153: whichever of box mode's runs the program check refuses, the line says the refusal and offers nothing, and the log names the program, the path and why once", async () => {
  const exit = (stdout: string) => new ProgramAnswer<ProgramExit>({ kind: "answer", answer: { code: 0, stdout } });
  for (const [program, told] of BOX_MODE_RUNS) {
    const asked: string[] = [];
    const logs: string[] = [];
    const daemonEnv = {};
    const setup = new BoxModeSetup({
      daemonEnv,
      profile: hostProfile(daemonEnv),
      log: (line) => logs.push(line),
      consent: { give: async () => undefined },
      cgroup: async () => "0::/user.slice/user-1000.slice/user@1000.service/app.slice/paseo.service\n",
      command: {
        folderOwners: async () => assert.fail("no folder is named"),
        runHost: async (name, argv) => {
          const run = BOX_MODE_RUNS.find(([, arg]) => argv.includes(arg));
          assert.ok(run && run[0] === name, `${name} ${argv.join(" ")} is among the runs`);
          asked.push(run[1]);
          if (run[1] === told)
            return new ProgramAnswer<ProgramExit>({
              kind: "refused",
              reason: logLine`${outside("/opt/x")} is writable by group or others`,
            });
          return exit(told === "--version" ? "" : "setpriv from util-linux 2.41.1\n");
        },
      },
    });
    const facts = await setup.facts(PASEO, () => false);
    assert.deepEqual(asked.sort(), BOX_MODE_RUNS.map(([, arg]) => arg).sort());
    assert.deepEqual(await boxModeLine(facts), { light: "red", reason: "programRefused" }, `${program} ${told}`);
    assert.ok(!(await boxModeOffered(facts)));
    assert.deepEqual(logs, [`box mode setup: ${program}: /opt/x is writable by group or others`]);
  }
});

test("B153: a program box mode needs refused beside a kernel feature missing or a failed setup is still said as refused", async () => {
  for (const over of [
    { missing: "refused" as const, kernel: { ...KERNEL_READY, landlock: false } },
    { missing: "refused" as const, unit: "failed" as const },
    { kernel: { ...KERNEL_READY, setpriv: null, landlockRefer: "refused" as const } },
    { missing: "paseo" as const, unit: "refused" as const },
  ]) {
    assert.deepEqual(await boxModeLine(off(over)), { light: "red", reason: "programRefused" }, JSON.stringify(over));
    assert.ok(!(await boxModeOffered(off(over))));
  }
});

test("B153: a program's answer read without the case of a refusal, or beside `read`, does not pass the typecheck", () => {
  const answer = new ProgramAnswer<ProgramExit>({ kind: "answer", answer: { code: 0, stdout: "out" } });
  // What the type checker refuses (`npm run typecheck` reads this file); never run.
  const refusedByTypecheck = () => {
    // @ts-expect-error No case for a refusal.
    answer.read({ failed: () => null, answer: ({ stdout }) => stdout });
    // @ts-expect-error No way to the exit code beside `read`.
    return answer.code === 0;
  };
  assert.equal(typeof refusedByTypecheck, "function");
  const read = (from: ProgramAnswer<ProgramExit>) =>
    from.read({ refused: () => "refused", failed: () => "failed", answer: ({ stdout }) => stdout });
  assert.equal(read(answer), "out");
  const reason = logLine`why`;
  assert.equal(read(ProgramAnswer.ofRun({ ok: false, kind: "refused", reason })), "refused");
  assert.equal(read(ProgramAnswer.ofRun({ ok: false, kind: "timeout", reason })), "failed");
});
