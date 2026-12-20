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
  setupCloses,
  setupLines,
  versionAtLeast,
  LEAST_PODMAN,
  type HostMode,
  type SetupFacts,
} from "../server/setup-checklist";
import { SETUP_ANCHORS, SETUP_CHECKS, SETUP_SENTENCES, setupReport, type SetupLine } from "../shared/setup-checklist";
import { propertyOptions } from "./property";
import { ROOT } from "./sources";

/** A host where every check is green, in `mode`. */
function readyHost(mode: HostMode): SetupFacts {
  return {
    mode,
    providers: [
      { id: "claude", enabled: true, launchWrap: true },
      { id: "codex", enabled: true, launchWrap: true },
    ],
    podman: { onPath: true, info: { rootless: true, version: "4.9.3" } },
    image: { present: true, building: false, buildable: true },
    infisical: { configured: true, failed: false, answered: true },
    proxy: { configured: true, failed: false, caReady: true },
    agentTools: { globalOff: true, providersOff: [] },
    groups: ["agent"],
    git: { name: true, email: true },
    blockOnFailure: false,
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
  assert.equal(judgeWrap([{ id: "a", enabled: true, launchWrap: true }]).light, "green");
  assert.equal(judgeWrap([{ id: "a", enabled: false, launchWrap: false }]).light, "green");
  assert.deepEqual(judgeWrap([{ id: "a", enabled: true, launchWrap: false }]), { light: "red", reason: "wrapMissing" });
  assert.deepEqual(judgeWrap(null), { light: "red", reason: "wrapUnknown" });
});

test("Podman: missing, unreadable, not rootless and older than 4.2.0 in built-in mode are red", () => {
  const info = { rootless: true, version: "4.2.0" };
  assert.equal(judgePodman({ onPath: true, info }, true).light, "green");
  assert.equal(judgePodman({ onPath: false, info }, true).reason, "podmanMissing");
  assert.equal(judgePodman({ onPath: true, info: null }, true).reason, "podmanUnreadable");
  assert.equal(judgePodman({ onPath: true, info: { ...info, rootless: false } }, true).reason, "podmanNotRootless");
  assert.equal(judgePodman({ onPath: true, info: { ...info, version: "4.1.1" } }, true).reason, "podmanOld");
  assert.equal(judgePodman({ onPath: true, info: { ...info, version: "4.1.1" } }, false).light, "green");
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
    { id: "claude", enabled: true, launchWrap: true },
    { id: "pi", enabled: false, launchWrap: true },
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

test("the lines per mode: image and Git identity only built-in, agent tools only behind a wrap", () => {
  const checks = (mode: HostMode) => setupLines(readyHost(mode)).map((l) => l.check);
  assert.deepEqual(checks("builtIn"), [...SETUP_CHECKS]);
  assert.deepEqual(checks("starter"), ["wrap", "podman", "infisical", "proxy", "agentTools", "adminGroup"]);
  assert.deepEqual(checks("boxCommand"), ["wrap", "podman", "infisical", "proxy", "adminGroup"]);
  for (const mode of ["builtIn", "starter", "boxCommand"] as const)
    assert.ok(
      setupLines(readyHost(mode)).every((l) => l.light === "green" && !l.closes),
      mode,
    );
});

test("a host without Podman closes starts in built-in mode, and only there", () => {
  const noPodman = (mode: HostMode) => ({ ...readyHost(mode), podman: { onPath: false, info: null } });
  const builtIn = setupLines(noPodman("builtIn"));
  assert.deepEqual(light(builtIn, "podman"), { check: "podman", light: "red", reason: "podmanMissing", closes: true });
  const noImage = setupLines({ ...noPodman("builtIn"), image: { present: false, building: false, buildable: true } });
  assert.equal(light(noImage, "image")?.reason, "imageNotBuildable", "a missing image with no Podman cannot be built");
  assert.ok(setupCloses(builtIn));
  for (const mode of ["starter", "boxCommand"] as const) {
    const lines = setupLines(noPodman(mode));
    assert.equal(light(lines, "podman")?.light, "yellow", mode);
    assert.ok(!setupCloses(lines), mode);
  }
});

test("a missing image is not buildable while Podman is not green", () => {
  const facts = { ...readyHost("builtIn"), image: { present: false, building: false, buildable: true } };
  assert.equal(light(setupLines(facts), "image")?.light, "yellow");
  const old = { ...facts, podman: { onPath: true, info: { rootless: true, version: "4.0.0" } } };
  assert.deepEqual(light(setupLines(old), "image"), {
    check: "image",
    light: "red",
    reason: "imageNotBuildable",
    closes: true,
  });
});

test("on a host with starter and box command nothing closes when Podman is absent for the daemon", () => {
  const facts = { ...readyHost("starter"), podman: { onPath: false, info: null }, groups: ["sudo"] };
  assert.ok(!setupCloses(setupLines(facts)));
});

const factsArb = fc.record<SetupFacts>({
  mode: fc.constantFrom<HostMode>("builtIn", "starter", "boxCommand"),
  providers: fc.option(
    fc.array(
      fc.record({ id: fc.constantFrom("claude", "codex", "pi"), enabled: fc.boolean(), launchWrap: fc.boolean() }),
    ),
    { nil: null },
  ),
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
});

test("only a red line closes; admin group and Git identity never; Podman and image only built-in; Infisical and proxy only with block on failure", () => {
  fc.assert(
    fc.property(factsArb, (facts) => {
      for (const l of setupLines(facts)) {
        if (l.closes) assert.equal(l.light, "red");
        if (l.check === "adminGroup" || l.check === "gitIdentity") assert.ok(l.light !== "red" && !l.closes);
        if (l.check === "podman" || l.check === "image") assert.ok(!l.closes || facts.mode === "builtIn");
        if (l.check === "infisical" || l.check === "proxy")
          assert.equal(l.closes, l.light === "red" && facts.blockOnFailure);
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
