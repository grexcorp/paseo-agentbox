// The setup checklist's judge (server/setup-checklist.ts): each check from facts to a light, which red closes starts,
// and the report; plus the test that each check names an anchor the page "Recommended hardening" has.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import {
  judgeAdminGroup,
  judgeAgentTools,
  judgeGitIdentity,
  judgeImage,
  judgeInfisical,
  judgePodman,
  judgeProxy,
  judgeWrap,
  setupLines,
  startLines,
  versionAtLeast,
  judgeBoxMode,
  boxModeOffered,
  type BoxModeFacts,
  type BoxModeMissing,
  type KernelFacts,
  type SetupFacts,
  type StartFacts,
  type SetupUnitState,
} from "../server/setup-checklist";
import {
  ADMIN_GROUPS,
  BOX_MODE_BOX_HOMES_VAR,
  BOX_MODE_ROOTS_VAR,
  LEAST_PODMAN,
  SETUP_ANCHORS,
  SETUP_CHECKS,
  SETUP_SENTENCES,
  setupCloses,
  setupLineSchema,
  setupReport,
  type SetupLine,
} from "../shared/setup-checklist";
import { agentToolsConfig, groupNames, providerFacts } from "../server/setup-facts";
import { podmanInfo } from "../server/podman-boxes";
import { propertyOptions } from "./property";
import { ROOT } from "./sources";

/** A host where every check is green. */
function readyHost(): SetupFacts {
  return {
    providers: [
      { id: "claude", enabled: true, launchWrap: true, loading: false },
      { id: "codex", enabled: true, launchWrap: true, loading: false },
    ],
    podman: { onPath: true, info: { rootless: true, version: "4.9.3" } },
    image: { present: true, building: false, buildable: true },
    infisical: { configured: true, failed: false, answered: true },
    proxy: { configured: true, failed: false, caReady: true },
    agentTools: { globalOff: true, providersOff: [] },
    groups: ["agent"],
    git: { name: true, email: true },
    blockOnFailure: false,
    boxMode: { on: true, refused: false, netGuard: true },
    inBoxMode: true,
  };
}

const light = (lines: SetupLine[], check: SetupLine["check"]) => lines.find((l) => l.check === check);

test("every check names an anchor that the page Recommended hardening has, each its own", () => {
  const page = readFileSync(join(ROOT, "docs/hardening.md"), "utf8");
  const anchors = new Set([...page.matchAll(/<a id="([^"]+)"><\/a>/g)].map((m) => m[1]));
  for (const check of SETUP_CHECKS) assert.ok(anchors.has(SETUP_ANCHORS[check]), `${check}: #${SETUP_ANCHORS[check]}`);
  assert.equal(new Set(Object.values(SETUP_ANCHORS)).size, SETUP_CHECKS.length);
});

test("Paseo can wrap when every enabled provider applies a launch wrap; one that is off is not asked", () => {
  assert.equal(judgeWrap([{ id: "a", enabled: true, launchWrap: true, loading: false }], false).light, "green");
  assert.equal(judgeWrap([{ id: "a", enabled: false, launchWrap: false, loading: false }], false).light, "green");
  assert.deepEqual(judgeWrap([{ id: "a", enabled: true, launchWrap: false, loading: false }], false), {
    light: "red",
    reason: "wrapMissing",
  });
  assert.deepEqual(judgeWrap(null, false), { light: "red", reason: "wrapUnknown" });
});

test("BM33: in box mode Paseo can wrap only while no provider but claude and codex is on, as the starter says", () => {
  const p = (id: string, enabled = true) => ({ id, enabled, launchWrap: true, loading: false });
  assert.deepEqual(judgeWrap([p("claude"), p("codex"), p("opencode", false)], true), {
    light: "green",
    reason: "wrapReady",
  });
  for (const other of ["opencode", "copilot", "acp:my agent"]) {
    assert.deepEqual(judgeWrap([p("claude"), p(other)], true), { light: "red", reason: "wrapOtherProvider" }, other);
    // Outside box mode a provider that wraps is fine.
    assert.equal(judgeWrap([p("claude"), p(other)], false).light, "green", other);
  }
  // One still loading counts as on: Paseo may yet find its program.
  assert.equal(judgeWrap([{ ...p("pi"), loading: true }], true).reason, "wrapOtherProvider");
  assert.match(SETUP_SENTENCES.wrapOtherProvider, /only Claude and Codex/);
  // The line closes every start, as the starter refuses one.
  const facts = { ...readyHost(), inBoxMode: true, providers: [p("claude"), p("goose")] };
  assert.deepEqual(light(setupLines(facts), "wrap"), {
    check: "wrap",
    light: "red",
    reason: "wrapOtherProvider",
    closes: true,
  });
  assert.equal(light(startLines(facts), "wrap")?.closes, true);
});

test("Podman: missing, unreadable, not rootless and older than 4.2.0 in built-in mode are red", () => {
  const info = { rootless: true, version: "4.2.0" };
  assert.equal(judgePodman({ onPath: true, info }).light, "green");
  assert.equal(judgePodman({ onPath: false, info }).reason, "podmanMissing");
  assert.equal(judgePodman({ onPath: true, info: null }).reason, "podmanUnreadable");
  assert.equal(judgePodman({ onPath: true, info: { ...info, rootless: false } }).reason, "podmanNotRootless");
  assert.equal(judgePodman({ onPath: true, info: { ...info, version: "4.1.1" } }).reason, "podmanOld");
});

test("a Podman version is compared by its numbers; a text without them is too old", () => {
  for (const v of ["4.2.0", "4.2.1", "4.10.0", "5.0.0-dev", "v4.3"]) assert.ok(versionAtLeast(v, LEAST_PODMAN), v);
  for (const v of ["4.1.9", "3.9.9", "", "dev", "4"]) assert.ok(!versionAtLeast(v, LEAST_PODMAN), v);
});

test("the image: there green; building or missing but buildable yellow; missing and not buildable red", () => {
  assert.equal(judgeImage({ present: true, building: false, buildable: false }).light, "green");
  assert.equal(judgeImage({ present: false, building: true, buildable: true }).reason, "imageBuilding");
  assert.equal(judgeImage({ present: false, building: false, buildable: true }).reason, "imageMissing");
  assert.equal(judgeImage({ present: null, building: false, buildable: false }).light, "red");
});

test("Infisical and the proxy: not set up or failed red, not yet answered yellow", () => {
  assert.equal(judgeInfisical({ configured: false, failed: false, answered: false }).reason, "infisicalNotSetUp");
  assert.equal(judgeInfisical({ configured: true, failed: true, answered: true }).light, "red");
  assert.equal(judgeInfisical({ configured: true, failed: false, answered: false }).light, "yellow");
  assert.equal(judgeProxy({ configured: false, failed: false, caReady: false }).reason, "proxyNotSetUp");
  assert.equal(judgeProxy({ configured: true, failed: true, caReady: false }).light, "red");
  assert.equal(judgeProxy({ configured: true, failed: false, caReady: false }).light, "yellow");
});

test("Paseo's agent tools: off globally or for each enabled provider is green; one left on or unread is red", () => {
  const providers = [
    { id: "claude", enabled: true, launchWrap: true, loading: false },
    { id: "pi", enabled: false, launchWrap: true, loading: false },
  ];
  assert.equal(judgeAgentTools({ globalOff: true, providersOff: [] }, providers).light, "green");
  assert.equal(judgeAgentTools({ globalOff: false, providersOff: ["claude"] }, providers).light, "green");
  assert.equal(judgeAgentTools({ globalOff: false, providersOff: ["pi"] }, providers).reason, "agentToolsOn");
  assert.equal(judgeAgentTools(null, providers).reason, "agentToolsUnknown");
});

test("admin group and Git identity are yellow at most", () => {
  assert.equal(judgeAdminGroup(["users"]).light, "green");
  for (const g of ["sudo", "wheel", "admin"]) assert.equal(judgeAdminGroup(["users", g]).light, "yellow", g);
  assert.equal(judgeAdminGroup(null).light, "yellow");
  assert.equal(judgeGitIdentity({ name: true, email: true }).light, "green");
  assert.equal(judgeGitIdentity({ name: true, email: false }).light, "yellow");
  assert.equal(judgeGitIdentity({ name: null, email: null }).light, "yellow");
});

test("every check has its line, all green on a ready host", () => {
  const lines = setupLines(readyHost());
  assert.deepEqual(
    lines.map((l) => l.check),
    [...SETUP_CHECKS],
  );
  assert.ok(lines.every((l) => l.light === "green" && !l.closes));
});

test("a host without Podman closes starts", () => {
  const noPodman = { ...readyHost(), podman: { onPath: false, info: null } };
  const lines = setupLines(noPodman);
  assert.deepEqual(light(lines, "podman"), { check: "podman", light: "red", reason: "podmanMissing", closes: true });
  const noImage = setupLines({ ...noPodman, image: { present: false, building: false, buildable: true } });
  assert.equal(light(noImage, "image")?.reason, "imageNotBuildable", "a missing image with no Podman cannot be built");
  assert.ok(setupCloses(lines));
});

test("a missing image is not buildable while Podman is not green", () => {
  const facts = { ...readyHost(), image: { present: false, building: false, buildable: true } };
  assert.equal(light(setupLines(facts), "image")?.light, "yellow");
  const old = { ...facts, podman: { onPath: true, info: { rootless: true, version: "4.0.0" } } };
  assert.deepEqual(light(setupLines(old), "image"), {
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
  image: fc.record({
    present: fc.option(fc.boolean(), { nil: null }),
    building: fc.boolean(),
    buildable: fc.boolean(),
  }),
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
      refused: fc.boolean(),
      netGuard: fc.constantFrom(true, false, null),
    }),
    fc.record({
      on: fc.constant(false as const),
      kernel: fc.record({
        setpriv: fc.option(fc.constantFrom("2.39.3", "2.40", "2.41.1"), { nil: null }),
        landlock: fc.boolean(),
        landlockRefer: fc.boolean(),
        userNamespaces: fc.boolean(),
        release: fc.constantFrom("5.4.0", "5.10.0", "6.12.22-amd64", ""),
      }),
      missing: fc.constantFrom<BoxModeMissing | null>(
        null,
        "plugin",
        "unit",
        "runtimeDir",
        "systemdRun",
        "paseo",
        "roots",
        "boxHomes",
        "ownFile",
        "previewBase",
      ),
      variable: fc.option(fc.constantFrom("AGENTBOX_BOX_CONTAINERFILE", "AGENTBOX_PREVIEW_BASE"), { nil: null }),
      unit: fc.constantFrom<SetupUnitState>(null, "running", "failed"),
      daemonUnit: fc.option(fc.constantFrom("paseo.service", "pm2-u.service"), { nil: null }),
    }),
  ),
});

test("only a red line closes; admin group and Git identity never, box mode only while on without its network guard (B105); Infisical and proxy only with block on failure, where it refuses a start", () => {
  fc.assert(
    fc.property(factsArb, (facts) => {
      for (const l of setupLines(facts)) {
        if (l.closes) assert.equal(l.light, "red");
        if (l.check === "adminGroup" || l.check === "gitIdentity") assert.ok(l.light !== "red" && !l.closes);
        if (l.check === "boxMode")
          assert.equal(
            l.closes,
            facts.boxMode.on && !facts.boxMode.refused && facts.boxMode.netGuard !== true,
            JSON.stringify(facts.boxMode),
          );
        if (l.check === "infisical")
          assert.equal(l.closes, facts.blockOnFailure && facts.infisical.configured && facts.infisical.failed);
        if (l.check === "proxy")
          assert.equal(l.closes, facts.blockOnFailure && facts.infisical.configured && !facts.proxy.configured);
        if (l.check === "wrap" || l.check === "agentTools") assert.equal(l.closes, l.light === "red");
      }
    }),
    propertyOptions({ seed: 20261221, numRuns: 400 }),
  );
});

test("the report has the fixed words only, one line per check, and says whether starts are closed", () => {
  fc.assert(
    fc.property(factsArb, (facts) => {
      const lines = setupLines(facts);
      const report = setupReport(lines, "2.0.0").split("\n");
      assert.equal(report.length, lines.length + 2);
      assert.equal(report[1], `Starts: ${setupCloses(lines) ? "closed" : "open"}`);
      for (const [i, l] of lines.entries()) assert.ok(report[i + 2]!.endsWith(SETUP_SENTENCES[l.reason]));
      assert.doesNotMatch(report.join("\n"), /\/|@|https?:/);
    }),
    propertyOptions({ seed: 20261222, numRuns: 200 }),
  );
});

test("the lines a start asks are the checklist's lines that close, apart from Infisical and the proxy", () => {
  fc.assert(
    fc.property(factsArb, (facts) => {
      const all = setupLines(facts).filter((l) => l.check !== "infisical" && l.check !== "proxy");
      const start = startLines(facts);
      assert.deepEqual(
        start,
        all.filter((l) => start.some((s) => s.check === l.check)),
      );
      assert.equal(setupCloses(start), setupCloses(all));
    }),
    propertyOptions({ seed: 20261223, numRuns: 300 }),
  );
});

test("Paseo's provider snapshot: off only when it says so, a wrap only when it says so", () => {
  assert.deepEqual(providerFacts([{ provider: "claude", enabled: true, launchWrap: true }, { provider: "pi" }]), [
    { id: "claude", enabled: true, launchWrap: true, loading: false },
    { id: "pi", enabled: true, launchWrap: false, loading: false },
  ]);
  assert.deepEqual(providerFacts([{ provider: "codex", enabled: false }]), [
    { id: "codex", enabled: false, launchWrap: false, loading: false },
  ]);
});

test("a provider Paseo cannot start (status unavailable: its program is not installed) counts as off, so its agent tools close nothing; one loading or in error counts", () => {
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
  assert.equal(judgeAgentTools(config, facts).light, "green");
});

test("Paseo's agent tools from its daemon config: the global switch, the older MCP switches without it, and each provider's", () => {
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
      providers: { claude: { paseoTools: { enabled: false } }, codex: { paseoTools: {} }, pi: {} },
    }),
    { globalOff: false, providersOff: ["claude"] },
  );
  assert.equal(agentToolsConfig(null), null);
  assert.equal(agentToolsConfig("config"), null);
});

test("podman info: rootless and the version, null for any other output", () => {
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

test("the daemon user's group names from /etc/group, a group the file does not name left out", () => {
  const etc = "root:x:0:\nsudo:x:27:agent\nusers:x:100:\n# comment\nbroken\nagent:x:1000:\n";
  assert.deepEqual(groupNames(etc, [1000, 27, 4242]), ["sudo", "agent"]);
  assert.deepEqual(groupNames(etc, []), []);
});

test("the Podman and admin group sentences name the least Podman and the admin groups as their constants have them", () => {
  assert.ok(SETUP_SENTENCES.podmanOld.includes(` ${LEAST_PODMAN.join(".")},`), SETUP_SENTENCES.podmanOld);
  for (const group of ADMIN_GROUPS) assert.match(SETUP_SENTENCES.adminGroupMember, new RegExp(`\\b${group}\\b`));
});

test("Paseo's agent tools: a provider still loading that would have them on is red for loading, unless one ready has them on", () => {
  const tools = { globalOff: false, providersOff: ["claude"] };
  const claude = { id: "claude", enabled: true, launchWrap: true, loading: false };
  const copilot = { id: "copilot", enabled: true, launchWrap: true, loading: true };
  assert.deepEqual(judgeAgentTools(tools, [claude, copilot]), { light: "red", reason: "agentToolsLoading" });
  assert.deepEqual(
    judgeAgentTools({ ...tools, providersOff: ["claude", "copilot"] }, [claude, copilot]).light,
    "green",
  );
  assert.deepEqual(judgeAgentTools({ globalOff: true, providersOff: [] }, [claude, copilot]).light, "green");
  const pi = { id: "pi", enabled: true, launchWrap: true, loading: false };
  assert.deepEqual(judgeAgentTools(tools, [claude, copilot, pi]).reason, "agentToolsOn");
  assert.deepEqual(
    providerFacts([{ provider: "copilot", status: "loading" }]).map((p) => p.loading),
    [true],
  );
});

/** A kernel with everything box mode needs. */
const KERNEL_READY: KernelFacts = {
  setpriv: "2.40.2",
  landlock: true,
  landlockRefer: true,
  userNamespaces: true,
  release: "6.12.22-amd64",
};
const off = (over: Partial<Extract<BoxModeFacts, { on: false }>> = {}): BoxModeFacts => ({
  on: false,
  kernel: KERNEL_READY,
  missing: null,
  variable: null,
  unit: null,
  daemonUnit: "paseo.service",
  ...over,
});

test("box mode: on is green; off with all there yellow with the button; a failed setup yellow with the button again", () => {
  assert.deepEqual(judgeBoxMode({ on: true, refused: false, netGuard: true }), { light: "green", reason: "boxModeOn" });
  // Box mode the plugin refuses for its box homes' folder (BM34): red, and the line still offers no setup.
  assert.deepEqual(judgeBoxMode({ on: true, refused: true, netGuard: true }), {
    light: "red",
    reason: "boxModeRefused",
  });
  assert.ok(!boxModeOffered({ on: true, refused: true, netGuard: true }));
  assert.deepEqual(judgeBoxMode(off()), { light: "yellow", reason: "boxModeOff" });
  assert.deepEqual(judgeBoxMode(off({ unit: "failed" })), { light: "yellow", reason: "boxModeFailed" });
  assert.deepEqual(judgeBoxMode(off({ unit: "running" })), { light: "yellow", reason: "boxModeSettingUp" });
  assert.ok(boxModeOffered(off()));
  assert.ok(boxModeOffered(off({ unit: "failed" })));
  assert.ok(!boxModeOffered({ on: true, refused: false, netGuard: true }));
  assert.ok(!boxModeOffered(off({ unit: "running" })));
});

test("B105: in box mode the box mode line is among the start's lines and closes starts without the guard or when its state is unknown, never otherwise", () => {
  const line = (boxMode: StartFacts["boxMode"]) =>
    startLines({ ...readyHost(), boxMode }).find((l) => l.check === "boxMode");
  assert.equal(line({ on: true, refused: false, netGuard: false })?.closes, true);
  assert.equal(line({ on: true, refused: false, netGuard: null })?.closes, true);
  assert.equal(line({ on: true, refused: false, netGuard: true })?.closes, false);
  // Box mode the plugin refuses already refuses every start in a box by itself (BM34): its line does not close.
  assert.equal(line({ on: true, refused: true, netGuard: false })?.closes, false);
  // Off, the start does not read box mode, and the line never closes.
  assert.equal(line(null), undefined);
  assert.ok(!setupLines({ ...readyHost(), boxMode: off() }).find((l) => l.check === "boxMode")?.closes);
  const all = setupLines({ ...readyHost(), boxMode: { on: true, refused: false, netGuard: false } });
  assert.equal(all.find((l) => l.check === "boxMode")?.closes, true);
  assert.equal(all.filter((l) => l.check === "boxMode").length, 1);
  assert.ok(setupCloses(all));
});

test("B105: box mode without its network guard is red, unknown is red too, and neither offers the button", () => {
  assert.deepEqual(judgeBoxMode({ on: true, refused: false, netGuard: false }), {
    light: "red",
    reason: "boxModeNoNetGuard",
  });
  assert.deepEqual(judgeBoxMode({ on: true, refused: false, netGuard: null }), {
    light: "red",
    reason: "boxModeNetGuardUnknown",
  });
  assert.ok(!boxModeOffered({ on: true, refused: false, netGuard: false }));
  assert.ok(!boxModeOffered({ on: true, refused: false, netGuard: null }));
});

test("box mode: a kernel feature missing is red, names it, and offers no button", () => {
  const cases: [Partial<KernelFacts>, string][] = [
    [{ setpriv: null }, "boxModeSetpriv"],
    [{ setpriv: "2.39.3" }, "boxModeSetpriv"],
    [{ landlock: false }, "boxModeLandlock"],
    [{ landlockRefer: false }, "boxModeLandlockAbi"],
    [{ userNamespaces: false }, "boxModeUserNamespaces"],
    [{ release: "5.4.0-150-generic" }, "boxModeNosymfollow"],
    [{ release: "" }, "boxModeNosymfollow"],
  ];
  for (const [kernel, reason] of cases) {
    const facts = off({ kernel: { ...KERNEL_READY, ...kernel } });
    assert.deepEqual(judgeBoxMode(facts), { light: "red", reason }, JSON.stringify(kernel));
    assert.ok(!boxModeOffered(facts));
    assert.ok(!boxModeOffered(off({ kernel: { ...KERNEL_READY, ...kernel }, unit: "failed" })));
  }
  assert.equal(judgeBoxMode(off({ kernel: { ...KERNEL_READY, setpriv: "2.40" } })).light, "yellow");
  assert.equal(judgeBoxMode(off({ kernel: { ...KERNEL_READY, release: "5.10.0" } })).light, "yellow");
});

test("box mode: a value the setup lacks is yellow, names its variable, and offers no button", () => {
  const vars: Record<BoxModeMissing, RegExp | null> = {
    plugin: null,
    unit: null,
    runtimeDir: /XDG_RUNTIME_DIR/,
    systemdRun: /systemd-run/,
    paseo: /paseo is not on the daemon's PATH/,
    roots: new RegExp(BOX_MODE_ROOTS_VAR),
    boxHomes: new RegExp(BOX_MODE_BOX_HOMES_VAR),
    ownFile: /own file or a rules folder .* not an absolute path a box can mount/,
    previewBase: /preview base box mode does not take/,
  };
  for (const [missing, names] of Object.entries(vars) as [BoxModeMissing, RegExp | null][]) {
    const judged = judgeBoxMode(off({ missing }));
    assert.equal(judged.light, "yellow", missing);
    if (names !== null) assert.match(SETUP_SENTENCES[judged.reason], names, missing);
    assert.ok(!boxModeOffered(off({ missing })), missing);
  }
  assert.equal(
    new Set(Object.keys(vars).map((m) => judgeBoxMode(off({ missing: m as BoxModeMissing })).reason)).size,
    9,
  );
});

test("B106: a variable whose value box mode does not take is yellow, names the variable on the line only, and offers no button", () => {
  const cases: [BoxModeMissing, string, string][] = [
    ["ownFile", "AGENTBOX_BOX_PROJECT_RULES", "boxModeOwnFileRefused"],
    ["previewBase", "AGENTBOX_PREVIEW_BASE", "boxModePreviewBaseRefused"],
  ];
  for (const [missing, variable, reason] of cases) {
    const facts = off({ missing, variable });
    assert.deepEqual(judgeBoxMode(facts), { light: "yellow", reason });
    assert.ok(!boxModeOffered(facts));
    assert.ok(!boxModeOffered(off({ missing, variable, unit: "failed" })));
    const lines = setupLines({ ...readyHost(), boxMode: facts });
    const line = lines.find((l) => l.check === "boxMode");
    assert.deepEqual(line, { check: "boxMode", light: "yellow", reason, closes: false, variable });
    assert.doesNotThrow(() => setupLineSchema.parse(line));
    // The report keeps to the fixed words: the variable's name is not in it.
    assert.doesNotMatch(setupReport(lines, "2.0.0"), new RegExp(variable));
  }
  // Another line's reason never carries a variable.
  const other = setupLines({
    ...readyHost(),
    boxMode: off({ missing: "roots", variable: "AGENTBOX_BOX_CONTAINERFILE" }),
  });
  assert.equal(other.find((l) => l.check === "boxMode")?.variable, undefined);
});

test("box mode: a line that offers the setup names the unit it stops; no other line does, nor the report", () => {
  const lineFor = (facts: BoxModeFacts) =>
    setupLines({ ...readyHost(), boxMode: facts }).find((l) => l.check === "boxMode");
  assert.equal(lineFor(off({ daemonUnit: "pm2-u.service" }))?.daemonUnit, "pm2-u.service");
  assert.equal(lineFor(off({ daemonUnit: "pm2-u.service", unit: "failed" }))?.daemonUnit, "pm2-u.service");
  for (const facts of [
    off({ daemonUnit: "pm2-u.service", unit: "running" }),
    off({ daemonUnit: "pm2-u.service", kernel: { ...KERNEL_READY, landlock: false } }),
    off({ missing: "unit" }),
    { on: true as const, refused: false, netGuard: true },
    { on: true as const, refused: true, netGuard: true },
  ]) {
    assert.equal(lineFor(facts)?.daemonUnit, undefined, JSON.stringify(facts));
  }
  const report = setupReport(setupLines({ ...readyHost(), boxMode: off({ daemonUnit: "pm2-u.service" }) }), "2.0.0");
  assert.doesNotMatch(report, /pm2-u/);
});
