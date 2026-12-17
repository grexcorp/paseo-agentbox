// Task 10: taking over from Switchboard, switching and switching back. The import reads Switchboard's settings file
// and keys read-only (fixtures in `test/fixtures/switchboard/`, copied into the fake host's Paseo home) and refuses
// anything it cannot read safely, writing nothing; the port is the lock between the two plugins; the client's writes
// (`applyImport`, `switchTo`, `switchBack`) are safe on any document.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo, type Server } from "node:net";
import { join, relative } from "node:path";
import fc from "fast-check";
import { DataFolder } from "../server/data-dir";
import { PluginStop } from "../server/stop";
import { SwitchboardKeys, agentScheduleOf, badgeFor, newMark, sealThread, verifyThread } from "../server/switchboard/keys";
import { KeyFolder } from "../server/switchboard/key-folder";
import { rpcError } from "../server/switchboard/texts";
import { MAX_SETTINGS_BYTES } from "../server/switchboard/takeover";
import {
  agentSchedulesRpc,
  deleteAgentScheduleRpc,
  listenerStatusRpc,
  setTokenRpc,
  takeoverImportRpc,
  takeoverStatusRpc,
  tokenStatusRpc,
} from "../shared/switchboard/rpc";
import { importedInto } from "../client/sb-messages-edits";
import { takeoverView } from "../client/sb-messages-view";
import { phaseView } from "../client/sb-phase";
import { applyImport, importedSchema, settingsSchema, switchBack, switchTo, type Imported, type Settings } from "../shared/switchboard/settings";
import { until } from "./harness";
import { inProcessPaseo } from "./switchboard/fake-paseo";
import { createHost, openPart, spyKeys, startPart, SWITCHBOARD_DIRS, SWITCHBOARD_FIXTURES as FIXTURES, withSwitchboard, type Host, type PartOptions, type StartedPart } from "./switchboard/harness";
import { propertyOptions } from "./property";
import { addRun, turnAfter } from "./switchboard/runs";
import { freePort, openRequest, sha256 } from "./switchboard/stage2";

const NOW = "2026-12-05T10:00:00.000Z";
const SOURCE_SECRET = readFileSync(join(FIXTURES, "valid", "plugin-data", "switchboard", "secret"), "utf8");
const SOURCE_TOKEN_HASH = readFileSync(join(FIXTURES, "valid", "plugin-data", "switchboard", "token-sha256"), "utf8");
const SOURCE_VALUES = (JSON.parse(readFileSync(join(FIXTURES, "valid", "plugin-settings", "switchboard", "switchboard.json"), "utf8")) as { values: unknown }).values;

type Entry = { kind: string; ino: number; mtimeMs: number; mode: number; content: string };

/** Everything under `dir` (nothing when it does not exist), symlinks not followed, by relative path. */
function tree(dir: string): Record<string, Entry> {
  const found: Record<string, Entry> = {};
  if (!existsSync(dir)) return found;
  const entry = (path: string): Entry => {
    const st = lstatSync(path);
    const kind = st.isSymbolicLink() ? "symlink" : st.isDirectory() ? "folder" : "file";
    return { kind, ino: st.ino, mtimeMs: st.mtimeMs, mode: st.mode & 0o7777, content: kind === "file" ? readFileSync(path).toString("base64") : "" };
  };
  found["."] = entry(dir);
  for (const item of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const path = join(item.parentPath, item.name);
    found[relative(dir, path)] = entry(path);
  }
  return found;
}

/** Switchboard's files under the host's Paseo home, byte for byte, with modes and times. */
const switchboardTree = (host: Host) => ({ settings: tree(join(host.dir, SWITCHBOARD_DIRS[0])), data: tree(join(host.dir, SWITCHBOARD_DIRS[1])) });

/** The part's data folder. */
const partTree = (host: Host) => tree(join(host.dir, "data"));

const TAKEOVER_RECORD = (host: Host) => join(host.dir, "data", "switchboard", "takeover.json");

/** A retry timer the test runs by hand: `later` as the part gets it, and the runs due. */
function manualLater() {
  const due: Array<{ run: () => void }> = [];
  return {
    later(_ms: number, run: () => void): () => void {
      const entry = { run };
      due.push(entry);
      return () => {
        const i = due.indexOf(entry);
        if (i >= 0) due.splice(i, 1);
      };
    },
    get due(): number {
      return due.length;
    },
    /** Runs every retry due now. */
    runDue(): number {
      const now = due.splice(0);
      for (const entry of now) entry.run();
      return now.length;
    },
  };
}

async function started(t: TestContext, host: Host, settings: unknown = {}, deps: PartOptions["deps"] = {}, options: Partial<PartOptions> = {}) {
  const part = await startPart(t, { host, settings, deps: { now: () => new Date(NOW), ...deps }, ...options });
  // The keys are open (or refused) once the token status answers.
  await host.rpc(tokenStatusRpc.name, {});
  return part;
}

const status = (host: Host) => host.rpc(takeoverStatusRpc.name, {});

/** The messages document as the host holds it now, parsed. */
const savedDocument = (host: Host, raw: unknown): Settings => settingsSchema.parse(raw);

/** A port another server holds, as Switchboard's listener does. */
async function holdPort(): Promise<{ port: number; server: Server; close(): Promise<void> }> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { port, server, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

/** Whether a new server can bind 127.0.0.1:port now. */
async function bindable(port: number): Promise<boolean> {
  const probe = createServer();
  return new Promise((resolve) => {
    probe.once("error", () => resolve(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });
}

/** One sentence for the screen: starts with a capital letter and holds no full stop or line break. */
const ONE_SENTENCE = /^[A-Z][^.\n]*$/;

test("TK1: a valid import answers Switchboard's values and counts, takes its keys over, records when, and changes nothing of Switchboard's", async (t) => {
  const host = createHost();
  withSwitchboard(host);
  const before = switchboardTree(host);
  await started(t, host);
  assert.equal((await status(host)).switchboardFound, "yes");
  assert.deepEqual((await status(host)).imported, { state: "never" });

  const answer = await host.rpc(takeoverImportRpc.name, {});
  const expected = importedSchema.parse(SOURCE_VALUES);
  assert.deepEqual(answer.values, expected, "the values as the moved schema reads Switchboard's document");
  assert.deepEqual(answer.counts, { schedules: 2, pairs: 1, agentScheduleProjects: 1, listenAddressSet: true });
  assert.equal(readFileSync(join(host.dir, "data", "switchboard", "secret"), "utf8"), SOURCE_SECRET, "Switchboard's secret");
  assert.equal(readFileSync(join(host.dir, "data", "switchboard", "token-sha256"), "utf8"), SOURCE_TOKEN_HASH, "Switchboard's token hash");
  assert.deepEqual(await host.rpc(tokenStatusRpc.name, {}), { set: true, usable: true });
  assert.equal(statSync(TAKEOVER_RECORD(host)).mode & 0o777, 0o600, "the takeover record is private");
  const record = readFileSync(TAKEOVER_RECORD(host), "utf8");
  assert.ok(!record.includes(SOURCE_SECRET) && !record.includes(SOURCE_TOKEN_HASH), "the record holds neither key");

  const after = await status(host);
  assert.deepEqual(after.imported, { state: "at", at: NOW });
  assert.equal(after.state, "inactive", "the import leaves the job with Switchboard");
  // The client writes the values on the document saved by then; then nothing differs from the import.
  await host.setSettings(applyImport(savedDocument(host, {}), answer.values));
  assert.equal((await status(host)).changedSinceImport.changed, false);

  // Repeatable.
  await host.rpc(takeoverImportRpc.name, {});
  assert.deepEqual(switchboardTree(host), before, "Switchboard's files are as they were, byte for byte");
  assert.ok(host.logs.some((line) => line.includes("took over Switchboard's settings and keys")), host.logs.join("\n"));
  for (const line of host.logs) assert.ok(!line.includes(SOURCE_SECRET) && !line.includes(SOURCE_TOKEN_HASH), "no key in the log");
});

/** A case the import refuses, with what it does to the copied fixture first, and the sentence the screen gets. */
const REFUSALS: Array<[string, "valid" | "invalid-document" | null, (host: Host) => void, () => Error]> = [
  ["an invalid document", "invalid-document", () => undefined, rpcError.switchboardInvalid],
  ["a settings file that is no JSON", "valid", (host) => writeFileSync(join(host.dir, SWITCHBOARD_DIRS[0], "switchboard.json"), "{", { mode: 0o600 }), rpcError.switchboardInvalid],
  ["a settings file of another version", "valid", (host) => writeFileSync(join(host.dir, SWITCHBOARD_DIRS[0], "switchboard.json"), JSON.stringify({ version: 2, values: {} }), { mode: 0o600 }), rpcError.switchboardInvalid],
  [
    "a symlinked settings file",
    "valid",
    (host) => {
      const file = join(host.dir, SWITCHBOARD_DIRS[0], "switchboard.json");
      renameSync(file, join(host.dir, "elsewhere.json"));
      symlinkSync(join(host.dir, "elsewhere.json"), file);
    },
    rpcError.switchboardUnsafe,
  ],
  [
    "a symlinked secret",
    "valid",
    (host) => {
      const file = join(host.dir, SWITCHBOARD_DIRS[1], "secret");
      renameSync(file, join(host.dir, "elsewhere-secret"));
      symlinkSync(join(host.dir, "elsewhere-secret"), file);
    },
    rpcError.switchboardUnsafe,
  ],
  [
    "a symlinked folder",
    "valid",
    (host) => {
      const dir = join(host.dir, SWITCHBOARD_DIRS[1]);
      renameSync(dir, join(host.dir, "elsewhere-data"));
      symlinkSync(join(host.dir, "elsewhere-data"), dir);
    },
    rpcError.switchboardUnsafe,
  ],
  ["a settings file others can read", "valid", (host) => chmodSync(join(host.dir, SWITCHBOARD_DIRS[0], "switchboard.json"), 0o644), rpcError.switchboardUnsafe],
  [
    "a settings file too large",
    "valid",
    (host) => {
      const file = join(host.dir, SWITCHBOARD_DIRS[0], "switchboard.json");
      writeFileSync(file, readFileSync(file, "utf8") + " ".repeat(MAX_SETTINGS_BYTES), { mode: 0o600 });
    },
    rpcError.switchboardTooLarge,
  ],
  ["a malformed secret", "valid", (host) => writeFileSync(join(host.dir, SWITCHBOARD_DIRS[1], "secret"), "not a secret", { mode: 0o600 }), rpcError.switchboardKeysMalformed],
  ["a malformed token hash", "valid", (host) => writeFileSync(join(host.dir, SWITCHBOARD_DIRS[1], "token-sha256"), "AB".repeat(32), { mode: 0o600 }), rpcError.switchboardKeysMalformed],
  ["a missing data folder", "valid", (host) => rmSync(join(host.dir, SWITCHBOARD_DIRS[1]), { recursive: true }), rpcError.switchboardNotFound],
  ["a missing settings folder", "valid", (host) => rmSync(join(host.dir, SWITCHBOARD_DIRS[0]), { recursive: true }), rpcError.switchboardNotFound],
  ["a missing secret", "valid", (host) => rmSync(join(host.dir, SWITCHBOARD_DIRS[1], "secret")), rpcError.switchboardNotFound],
  ["no Switchboard at all", null, () => undefined, rpcError.switchboardNotFound],
];

for (const [name, fixture, change, sentence] of REFUSALS) {
  test(`TK2: ${name} is refused with one sentence, and nothing is written or changed`, async (t) => {
    const host = createHost();
    if (fixture !== null) withSwitchboard(host, fixture);
    change(host);
    // Without Switchboard the document as Paseo creates it gives the job to the part, which refuses any import (MT6);
    // turned off (the job set to Switchboard's), the import reads the host and finds nothing.
    await started(t, host, fixture === null ? { activeIn: "not-here" } : {});
    const before = { part: partTree(host), switchboard: switchboardTree(host) };
    const expected = sentence().message;
    assert.match(expected, ONE_SENTENCE);
    await assert.rejects(host.rpc(takeoverImportRpc.name, {}), { message: expected });
    assert.deepEqual(partTree(host), before.part, "nothing in the part's data folder changed");
    assert.deepEqual(switchboardTree(host), before.switchboard, "Switchboard's files are as they were");
    assert.equal(existsSync(TAKEOVER_RECORD(host)), false);
    assert.deepEqual((await status(host)).imported, { state: "never" });
    assert.equal((await status(host)).switchboardFound, fixture !== null ? "yes" : "no");
  });
}

test("TK3: a badge, a thread record and a schedule mark made with Switchboard's secret verify after the import", async (t) => {
  const host = createHost();
  withSwitchboard(host);
  const source: { secret: Buffer } = { secret: Buffer.from(SOURCE_SECRET, "hex") };
  const fake = inProcessPaseo({ now: () => NOW, begin: async () => undefined });
  const { mark } = newMark(source.secret, "prj_aaaaaaaaaaaaaaaa", new Date("2026-12-20T00:00:00.000Z"));
  fake.schedules.push({
    id: "a0000009", name: `Switchboard: Build check #${mark}`, cadence: "cron:0 9 * * *", target: "new-agent:claude", status: "active",
    nextRunAt: "2026-12-06T09:00:00.000Z", lastRunAt: null, prompt: "Check the build.", cwd: "/projects/alpha", expiresAt: null,
  });
  await started(t, host, {}, {}, { exec: fake.exec });
  assert.equal((await host.rpc(agentSchedulesRpc.name, {})).schedules.length, 0, "before: the mark is not this part's");

  const { values } = await host.rpc(takeoverImportRpc.name, {});
  const listed = await host.rpc(agentSchedulesRpc.name, {});
  assert.deepEqual(listed.schedules.map((s: { id: string }) => s.id), ["a0000009"], "the mark verifies with the part's secret now");

  const keys = await SwitchboardKeys.open(KeyFolder.in(new DataFolder(join(host.dir, "data"), new PluginStop())));
  const record = sealThread(source.secret, "agent-7", {
    v: 1, fromAgent: "agent-1", fromProject: "prj_aaaaaaaaaaaaaaaa", toProject: "prj_bbbbbbbbbbbbbbbb", created: NOW, replies: 2,
  });
  assert.deepEqual(verifyThread(keys.secret, "agent-7", record), record);
  assert.ok(agentScheduleOf(keys.secret, { name: `Switchboard: Build check #${mark}` }));

  // Switched over (on a free port), the part hands out the badge Switchboard would.
  const port = await freePort();
  await host.setSettings(switchTo({ ...applyImport(savedDocument(host, {}), values), listenPort: port }));
  await until(async () => (await status(host)).state === "active", "the part does the job");
  const opened = await host.open(openRequest("agent-5"));
  assert.equal(opened.env.SWITCHBOARD_BADGE, badgeFor(source, "agent-5"));
});

test("TK3: keys this start refused (they did not belong together) are taken over from Switchboard again, and work at once", async (t) => {
  const host = createHost();
  withSwitchboard(host);
  await started(t, host, {}, {}, {
    seed: (data) => {
      mkdirSync(join(data, "switchboard"), { recursive: true, mode: 0o700 });
      writeFileSync(join(data, "switchboard", "secret"), "ab".repeat(32), { mode: 0o600 });
      writeFileSync(join(data, "switchboard", "fingerprint"), "cd".repeat(32), { mode: 0o600 });
    },
  });
  assert.deepEqual(await host.rpc(tokenStatusRpc.name, {}), { set: false, usable: false }, "the keys are refused");
  await host.rpc(takeoverImportRpc.name, {});
  assert.deepEqual(await host.rpc(tokenStatusRpc.name, {}), { set: true, usable: true });
  const keys = await SwitchboardKeys.open(KeyFolder.in(new DataFolder(join(host.dir, "data"), new PluginStop())));
  assert.equal(keys.secret.toString("hex"), SOURCE_SECRET, "a next start opens them");
});

test("TK4: while another server holds the port, nothing of the part acts, whatever happens; it does the job within one retry after that server closes", async () => {
  const EVENTS = ["silent-run", "report-run", "open", "token", "delete", "import", "resave", "retry"] as const;
  await fc.assert(
    fc.asyncProperty(fc.array(fc.constantFrom(...EVENTS), { maxLength: 8 }), async (events) => {
      const switchboard = await holdPort();
      const timer = manualLater();
      const fake = inProcessPaseo({ now: () => NOW, begin: async () => undefined });
      const settings = {
        activeIn: "agent-vault",
        stage2Enabled: true,
        listenAddress: "127.0.0.1",
        listenPort: switchboard.port,
        schedules: [{ scheduleId: "sched-1", push: true }],
        pairs: [{ fromProject: "prj-a", toProject: "prj-b", provider: "claude", model: "sonnet", mode: "plan" }],
        agentSchedules: { "prj-a": { enabled: true, allowed: [{ provider: "claude/sonnet", mode: "plan" }] } },
      };
      const { host, close } = await openPart({ settings, exec: fake.exec, deps: { now: () => new Date(NOW), later: timer.later } });
      try {
        await until(() => timer.due > 0, "the first bind found the port taken and a retry is due");
        let runs = 0;
        for (const event of events) {
          switch (event) {
            case "silent-run":
            case "report-run": {
              const run = addRun(host, { id: `run-${++runs}`, says: event === "silent-run" ? "silent" : "The build failed on main." });
              await host.fire("agent.turn.after", turnAfter(run));
              break;
            }
            case "open": {
              const opened = await host.open(openRequest("agent-1"));
              assert.equal(opened.env.SWITCHBOARD_BADGE, undefined, "no badge while waiting");
              assert.equal(opened.appendSystemPrompt, undefined, "no instructions while waiting");
              break;
            }
            case "token":
              await assert.rejects(host.rpc(setTokenRpc.name, { token: "service-token-0123456789" }), { message: rpcError.tokenWithoutJob().message });
              break;
            case "delete":
              await assert.rejects(host.rpc(deleteAgentScheduleRpc.name, { id: "a0000001" }));
              break;
            case "import":
              await assert.rejects(host.rpc(takeoverImportRpc.name, {}), { message: rpcError.takeoverWhileActive().message });
              break;
            case "resave":
              await host.setSettings(settings);
              break;
            case "retry":
              assert.equal(timer.runDue(), 1, "one retry was due");
              await until(() => timer.due > 0, "the retry found the port taken again and the next is due");
              break;
          }
        }
        const changes = host.calls.filter((call) => !["agents.list", "projects.list", "providers.snapshot", "agent.refresh", "agent.timeline"].includes(call.op));
        assert.deepEqual(changes, [], "no Paseo call but reads");
        assert.deepEqual(host.notifications, [], "no notification");
        assert.ok(fake.calls.every((call) => call.argv[1] === "ls"), "the CLI ran only the schedule list");
        assert.equal((await status(host)).state, "waiting-for-switchboard");
        const listener = await host.rpc(listenerStatusRpc.name, {});
        assert.equal(listener.code, "EADDRINUSE");

        // Switchboard stops: one retry later the part does the job.
        await switchboard.close();
        assert.equal(timer.runDue(), 1, "one retry was due");
        await until(async () => (await status(host)).state === "active", "the part does the job after one retry");
        assert.ok((await host.open(openRequest("agent-2"))).env.SWITCHBOARD_BADGE, "a badge once it does the job");
        assert.equal(timer.due, 0, "no further retry once the port is the part's");
      } finally {
        await close();
        await switchboard.close().catch(() => undefined);
      }
    }),
    propertyOptions({ seed: 45, numRuns: 100 }),
  );
});

test("TK4: the waiting part logs the taken port once, not at every retry", async (t) => {
  const switchboard = await holdPort();
  t.after(() => switchboard.close().catch(() => undefined));
  const timer = manualLater();
  const host = createHost();
  await started(t, host, { activeIn: "agent-vault", stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: switchboard.port }, { later: timer.later });
  await until(() => timer.due > 0, "a retry is due");
  for (let i = 0; i < 3; i++) {
    timer.runDue();
    await until(() => timer.due > 0, "the next retry is due");
  }
  assert.equal(host.logs.filter((line) => line.includes("EADDRINUSE")).length, 1, host.logs.join("\n"));
});

// Keys this start refused leave the port no lock: the part never binds it, so it cannot learn whether Switchboard
// holds it. With a listen target set it does no job at all (fail closed) and opens no port, whoever holds it, and
// the Messages tab's phase names the way back (MT1).
for (const held of [true, false]) {
  test(`TK4: with keys this start refused and a listen target set, the part does no job and opens no port (port ${held ? "held by Switchboard" : "free"}); the way back works`, async (t) => {
    const switchboard = held ? await holdPort() : null;
    t.after(() => switchboard?.close().catch(() => undefined));
    const port = switchboard?.port ?? (await freePort());
    const timer = manualLater();
    const host = createHost();
    withSwitchboard(host);
    const settings = {
      activeIn: "agent-vault",
      stage2Enabled: true,
      listenAddress: "127.0.0.1",
      listenPort: port,
      schedules: [{ scheduleId: "sched-1", push: true }],
      pairs: [{ fromProject: "prj-a", toProject: "prj-b", provider: "claude", model: "sonnet", mode: "plan" }],
    };
    await started(t, host, settings, { later: timer.later }, {
      seed: (data) => {
        mkdirSync(join(data, "switchboard"), { recursive: true, mode: 0o700 });
        writeFileSync(join(data, "switchboard", "secret"), "ab".repeat(32), { mode: 0o600 });
        writeFileSync(join(data, "switchboard", "fingerprint"), "cd".repeat(32), { mode: 0o600 });
      },
    });
    assert.deepEqual(await host.rpc(tokenStatusRpc.name, {}), { set: false, usable: false }, "the keys are refused");
    await until(async () => (await host.rpc(listenerStatusRpc.name, {})).state === "not-listening", "the settings applied");

    const taken = await status(host);
    assert.equal(taken.state, "keys-refused");
    const listener = await host.rpc(listenerStatusRpc.name, {});
    assert.equal(listener.reason, "keys-refused");
    // The way back is the Messages tab's phase, which knows whether Switchboard is on the host (MT1); the line guesses none.
    assert.equal(listener.text, "Not listening: the plugin's private folder cannot be used, so this plugin does none of the job while a listen address and port are set");
    assert.doesNotMatch(listener.text, /Switchboard/);
    const silent = addRun(host, { id: "run-1", says: "silent" });
    await host.fire("agent.turn.after", turnAfter(silent));
    const opened = await host.open(openRequest("agent-1"));
    assert.equal(opened.env.SWITCHBOARD_BADGE, undefined, "no badge");
    await assert.rejects(host.rpc(setTokenRpc.name, { token: "service-token-0123456789" }), { message: rpcError.tokenWithoutJob().message });
    const changes = host.calls.filter((call) => !["agents.list", "projects.list", "providers.snapshot", "agent.refresh", "agent.timeline"].includes(call.op));
    assert.deepEqual(changes, [], "no Paseo change: stage 1 does nothing either");
    assert.deepEqual(host.notifications, [], "no notification");
    assert.equal(timer.due, 0, "no retry: the part never binds the port");
    if (!held) assert.equal(await bindable(port), true, "the part opened no port");

    // The way back: switch back to Switchboard, take its keys over again, then switch here once Switchboard is gone.
    await host.setSettings(switchBack(savedDocument(host, settings)));
    await host.rpc(takeoverImportRpc.name, {});
    assert.deepEqual(await host.rpc(tokenStatusRpc.name, {}), { set: true, usable: true });
    await switchboard?.close();
    await host.setSettings(settings);
    await until(async () => (await status(host)).state === "active", "the part does the job with the keys taken over");
    assert.equal(await bindable(port), false, "the part holds the port");
  });
}

test("MT1, A-N4: with keys this start refused on a host without Switchboard, neither the listener's line nor the token's refusal names Switchboard", async (t) => {
  const port = await freePort();
  const host = createHost();
  await started(t, host, { activeIn: "agent-vault", stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: port }, {}, {
    seed: (data) => {
      mkdirSync(join(data, "switchboard"), { recursive: true, mode: 0o700 });
      writeFileSync(join(data, "switchboard", "secret"), "ab".repeat(32), { mode: 0o600 });
      writeFileSync(join(data, "switchboard", "fingerprint"), "cd".repeat(32), { mode: 0o600 });
    },
  });
  await until(async () => (await host.rpc(listenerStatusRpc.name, {})).state === "not-listening", "the settings applied");
  assert.deepEqual([(await status(host)).state, (await status(host)).switchboardFound], ["keys-refused", "no"]);
  const listener = await host.rpc(listenerStatusRpc.name, {});
  assert.equal(listener.reason, "keys-refused");
  assert.doesNotMatch(listener.text, /Switchboard/);
  await assert.rejects(host.rpc(setTokenRpc.name, { token: "service-token-0123456789" }), (error: Error) => {
    assert.doesNotMatch(error.message, /Switchboard/);
    return true;
  });
});

test("TK4: with the count of thread replies refused and a listen target set, the part does no job and opens no port; without one stage 1 runs", async (t) => {
  const port = await freePort();
  const timer = manualLater();
  const host = createHost();
  const settings = { activeIn: "agent-vault", stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: port, schedules: [{ scheduleId: "sched-1", push: true }] };
  await started(t, host, settings, { later: timer.later }, {
    seed: (data) => {
      mkdirSync(join(data, "switchboard"), { recursive: true, mode: 0o700 });
      writeFileSync(join(data, "switchboard", "threads.json"), "not json", { mode: 0o600 });
    },
  });
  await until(async () => (await host.rpc(listenerStatusRpc.name, {})).state === "not-listening", "the settings applied");
  assert.equal((await status(host)).state, "keys-refused");
  assert.equal((await host.rpc(listenerStatusRpc.name, {})).reason, "store-refused");
  await host.fire("agent.turn.after", turnAfter(addRun(host, { id: "run-1", says: "silent" })));
  const changes = () => host.calls.filter((call) => !["agents.list", "projects.list", "providers.snapshot", "agent.refresh", "agent.timeline"].includes(call.op));
  assert.deepEqual(changes(), [], "no Paseo change: stage 1 does nothing either");
  assert.equal(timer.due, 0, "no retry: the part never binds the port");
  assert.equal(await bindable(port), true, "the part opened no port");
  // Without a listen target nothing changes: stage 1 tidies the silent run.
  await host.setSettings({ ...settings, listenPort: 0 });
  await until(async () => (await status(host)).state === "active", "the part does the job");
  await host.fire("agent.turn.after", turnAfter(addRun(host, { id: "run-2", says: "silent" })));
  assert.ok(changes().length > 0, "stage 1 acted");
});

test("TK5: without a listen target the part does the job at once after the switch", async (t) => {
  const host = createHost();
  // Turned off on this host (`activeIn` set to not here), so the switch is what moves the job here.
  await started(t, host, { activeIn: "not-here" });
  const before = await status(host);
  assert.deepEqual(before, { switchboardFound: "no", imported: { state: "never" }, state: "inactive", changedSinceImport: null });
  await host.setSettings(switchTo(savedDocument(host, { activeIn: "not-here" })));
  assert.equal((await status(host)).state, "active");
});

// MT6: a new host never had Switchboard, so the document as Paseo creates it (where the job is, not set) gives the job
// to this plugin; with Switchboard on the host it stays Switchboard's until the owner takes over.
test("MT6: on a host without Switchboard the document as Paseo creates it gives the job to this plugin: it does the job and binds the listen target", async (t) => {
  const host = createHost();
  await started(t, host);
  assert.deepEqual(await status(host), { switchboardFound: "no", imported: { state: "never" }, state: "active", changedSinceImport: null });
  await assert.rejects(host.rpc(takeoverImportRpc.name, {}), { message: rpcError.takeoverWhileActive().message });
  const port = await freePort();
  await host.setSettings({ stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: port });
  await until(async () => !(await bindable(port)), "the part holds the port");
  assert.equal((await status(host)).state, "active");
});

test("MT6: on a host with Switchboard the document as Paseo creates it leaves the job with Switchboard: nothing is bound and the copy is offered", async (t) => {
  const host = createHost();
  withSwitchboard(host);
  const port = await freePort();
  await started(t, host, { stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: port });
  assert.deepEqual(await status(host), { switchboardFound: "yes", imported: { state: "never" }, state: "inactive", changedSinceImport: null });
  assert.equal(await bindable(port), true, "the part leaves the port alone");
  const opened = await host.open(openRequest("agent-1"));
  assert.equal(opened.env.SWITCHBOARD_BADGE, undefined);
  await host.rpc(takeoverImportRpc.name, {});
  assert.equal((await status(host)).state, "inactive");
});

test("MT6: where the host can't be looked at (Paseo's plugin-data folder not readable), the job counts as Switchboard's for the start, and the log says why", async (t) => {
  const host = createHost();
  const folder = join(host.dir, "plugin-data");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  chmodSync(folder, 0o000);
  t.after(() => chmodSync(folder, 0o700));
  await started(t, host);
  assert.equal((await status(host)).state, "inactive");
  // The start's line once; the status RPC's own line (L2) is another.
  assert.equal(host.logs.filter((line) => line.includes("the job stays Switchboard's until the next start")).length, 1, host.logs.join("\n"));
});

test("MT6: turned off on a host without Switchboard (where the job is set to Switchboard's), the part stays off", async (t) => {
  const host = createHost();
  const port = await freePort();
  await started(t, host, { activeIn: "not-here", stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: port });
  assert.equal((await status(host)).state, "inactive");
  assert.equal(await bindable(port), true);
});

test("TK5, C-4: a document the part cannot read is answered unread, not inactive, while the part goes on doing the job", async (t) => {
  const host = createHost();
  const port = await freePort();
  // A new host without Switchboard: the document as Paseo creates it gives the job here (MT6).
  await started(t, host, { stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: port });
  await until(async () => (await status(host)).state === "active", "the part does the job");
  host.fail.settingsRead = true;
  const unread = await status(host);
  assert.equal(unread.state, "unread");
  assert.equal(unread.changedSinceImport, null);
  await status(host);
  assert.equal(host.logs.filter((line) => line.includes(`${takeoverStatusRpc.name} failed`)).length, 1, host.logs.join("\n"));
  assert.equal(await bindable(port), false, "the part still holds the port");
  host.fail.settingsRead = false;
  assert.equal((await status(host)).state, "active");
});

test("L1: a takeover record that can't be read is answered unread, not as never taken over, with a log line", async (t) => {
  const host = createHost();
  await started(t, host);
  writeFileSync(TAKEOVER_RECORD(host), "{", { mode: 0o600 });
  assert.deepEqual((await status(host)).imported, { state: "unread" });
  // The client reads the status again every 2 s then: one line while the failure lasts, not one per read.
  assert.deepEqual((await status(host)).imported, { state: "unread" });
  assert.equal(host.logs.filter((line) => line.includes("takeover record cannot be read")).length, 1, host.logs.join("\n"));
  // Read again, then failing again: a new line.
  rmSync(TAKEOVER_RECORD(host));
  assert.deepEqual((await status(host)).imported, { state: "never" });
  writeFileSync(TAKEOVER_RECORD(host), "{", { mode: 0o600 });
  await status(host);
  assert.equal(host.logs.filter((line) => line.includes("takeover record cannot be read")).length, 2, host.logs.join("\n"));
});

test("L2: whether Switchboard is on the host, where a path can't be looked at, is answered unread, not found, with a log line", async (t) => {
  const host = createHost();
  const settingsDir = join(host.dir, "plugin-settings");
  mkdirSync(settingsDir, { mode: 0o700 });
  // A folder no one may look into: its entries can't be looked at (EACCES).
  chmodSync(settingsDir, 0o000);
  t.after(() => chmodSync(settingsDir, 0o700));
  await started(t, host);
  assert.equal((await status(host)).switchboardFound, "unread");
  assert.equal((await status(host)).switchboardFound, "unread");
  assert.equal(host.logs.filter((line) => line.includes("takeover's status") && line.includes("EACCES")).length, 1, host.logs.join("\n"));
});

test("TK5: switching back closes the listener and frees the port; the part does nothing then", async (t) => {
  const host = createHost();
  const port = await freePort();
  const on = { activeIn: "agent-vault", stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: port };
  await started(t, host, on);
  await until(async () => (await status(host)).state === "active", "the part does the job");
  assert.equal(await bindable(port), false, "the part holds the port");
  await host.setSettings(switchBack(savedDocument(host, on)));
  await until(() => bindable(port), "the port is free");
  assert.equal((await status(host)).state, "inactive");
  const opened = await host.open(openRequest("agent-1"));
  assert.equal(opened.env.SWITCHBOARD_BADGE, undefined);
});

test("TK6: the import is refused while the part does the job, and writes nothing", async (t) => {
  const host = createHost();
  withSwitchboard(host);
  await started(t, host, { activeIn: "agent-vault" });
  const before = { part: partTree(host), switchboard: switchboardTree(host) };
  await assert.rejects(host.rpc(takeoverImportRpc.name, {}), { message: rpcError.takeoverWhileActive().message });
  assert.deepEqual(partTree(host), before.part);
  assert.deepEqual(switchboardTree(host), before.switchboard);
});

// The import decides on the last settings read before it writes (TK6): a switch saved while it reads Switchboard's
// files refuses it, so it never replaces the keys of a part that does the job by then.
test("TK6: a switch saved while the import reads Switchboard's files refuses the import, and it writes nothing", async (t) => {
  const host = createHost();
  withSwitchboard(host);
  // The first settings read after `armed` answers the document as it was, and the switch (no listen target, so the
  // part does the job at once) is saved before that answer reaches the import.
  let armed = false;
  const server = host.server as unknown as { registerSettings(definition: unknown): { read(): Promise<unknown> } };
  const register = server.registerSettings.bind(server);
  server.registerSettings = (definition) => {
    const settings = register(definition);
    return {
      ...settings,
      read: async () => {
        const state = await settings.read();
        if (armed) {
          armed = false;
          await host.setSettings(switchTo(savedDocument(host, {})));
        }
        return state;
      },
    };
  };
  await started(t, host);
  const before = partTree(host);
  armed = true;
  await assert.rejects(host.rpc(takeoverImportRpc.name, {}), { message: rpcError.takeoverWhileActive().message });
  assert.equal(armed, false, "the switch was saved during the import");
  assert.equal((await status(host)).state, "active");
  assert.deepEqual(partTree(host), before);
});

/**
 * The part's writes of its data folder, by file names, with where the job was as each began; the next write `hold`
 * matches waits until `release`. And how many of the keys' changes were queued so far (`queued`).
 */
function keyWrites(t: TestContext, part: StartedPart, activeIn: () => string | null | undefined) {
  const writes: Array<{ names: string[]; activeIn: string | null | undefined }> = [];
  let holding: ((names: string[]) => boolean) | null = null;
  let release: (() => void) | null = null;
  const queued = { importFrom: 0, setTokenHash: 0 };
  spyKeys(t, part, {
    async onWrite(names) {
      if (holding?.(names)) {
        holding = null;
        await new Promise<void>((resolve) => (release = resolve));
      }
      writes.push({ names, activeIn: activeIn() });
    },
    onQueued: (change) => void queued[change]++,
  });
  return {
    writes,
    queued,
    hold(match: (names: string[]) => boolean) {
      holding = match;
    },
    get held() {
      return release !== null;
    },
    release() {
      const go = release;
      release = null;
      go?.();
    },
  };
}

const keyFile = (host: Host, name: string) => readFileSync(join(host.dir, "data", "switchboard", name), "utf8");
const isTokenWrite = (names: string[]) => names.includes("token-sha256") && !names.includes("secret");
const isImportWrite = (names: string[]) => names.includes("secret");

// The wait in the keys' queue is a wait like any other: the change's decision is the settings read when its turn
// comes, right before its files (TK6, SL5). Each needs a change already in the queue to wait behind.
test("TK6: a switch saved while the import waits in the keys' queue behind a token write refuses the import, and it writes no keys", async (t) => {
  const host = createHost();
  withSwitchboard(host);
  let doc: Settings = savedDocument(host, { activeIn: "agent-vault" });
  const part = await started(t, host, doc);
  await until(async () => (await status(host)).state === "active", "the part does the job");
  const ownSecret = keyFile(host, "secret");
  const keys = keyWrites(t, part, () => doc.activeIn);
  keys.hold(isTokenWrite);
  const token = host.rpc(setTokenRpc.name, { token: "the-owner-token" });
  await until(() => keys.held, "the token's write is held");
  doc = switchBack(doc);
  await host.setSettings(doc);
  const imported = host.rpc(takeoverImportRpc.name, {}).then(
    () => null,
    (error: Error) => error.message,
  );
  await until(() => keys.queued.importFrom === 1, "the import's keys wait in the queue");
  doc = switchTo(doc);
  await host.setSettings(doc);
  await until(async () => (await status(host)).state === "active", "the part does the job again");
  keys.release();
  assert.deepEqual(await token, { set: true });
  assert.equal(await imported, rpcError.takeoverWhileActive().message);
  assert.deepEqual(keys.writes, [{ names: ["fingerprint", "token-sha256"], activeIn: "agent-vault" }]);
  assert.equal(keyFile(host, "secret"), ownSecret);
  assert.equal(keyFile(host, "token-sha256"), sha256("the-owner-token"));
  assert.equal(existsSync(TAKEOVER_RECORD(host)), false);
  assert.deepEqual((await status(host)).imported, { state: "never" });
});

test("SL5: a switch back saved while token.set waits in the keys' queue behind the import refuses the token, and it stores nothing", async (t) => {
  const host = createHost();
  withSwitchboard(host);
  let doc: Settings = savedDocument(host, { activeIn: "not-here" });
  const part = await started(t, host, doc);
  const keys = keyWrites(t, part, () => doc.activeIn);
  keys.hold(isImportWrite);
  const imported = host.rpc(takeoverImportRpc.name, {});
  await until(() => keys.held, "the import's keys write is held");
  // A switch saved while the import's keys are written is its rest window (TK6): the import still lands.
  doc = switchTo(doc);
  await host.setSettings(doc);
  await until(async () => (await status(host)).state === "active", "the part does the job");
  const token = host.rpc(setTokenRpc.name, { token: "the-owner-token" }).then(
    () => null,
    (error: Error) => error.message,
  );
  await until(() => keys.queued.setTokenHash === 1, "the token's write waits in the queue");
  doc = switchBack(doc);
  await host.setSettings(doc);
  await until(async () => (await status(host)).state === "inactive", "the job is Switchboard's again");
  keys.release();
  await imported;
  assert.equal(await token, rpcError.tokenWithoutJob().message);
  assert.deepEqual(
    keys.writes.map((w) => w.names),
    [["fingerprint", "secret", "token-sha256"], ["takeover.json"]],
  );
  assert.equal(keyFile(host, "token-sha256"), SOURCE_TOKEN_HASH, "Switchboard's token hash, as the import wrote it");
});

test("TK7: what changed since the import: a pair added is counted, the parts left alone are not", async (t) => {
  const host = createHost();
  withSwitchboard(host);
  await started(t, host);
  const { values } = (await host.rpc(takeoverImportRpc.name, {})) as { values: Imported };
  const imported = applyImport(savedDocument(host, {}), values);
  await host.setSettings(imported);
  const pair = { fromProject: "prj_bbbbbbbbbbbbbbbb", toProject: "prj_aaaaaaaaaaaaaaaa", provider: "claude", model: "sonnet", mode: "plan", archiveWhenDone: false };
  await host.setSettings({ ...imported, pairs: [...imported.pairs, pair] });
  assert.deepEqual((await status(host)).changedSinceImport, {
    changed: true,
    schedules: { changed: false, atImport: 2, now: 2 },
    pairs: { changed: true, atImport: 1, now: 2 },
    projectRules: { changed: false, atImport: 2, now: 2 },
  });
  // A project rule changed counts there.
  await host.setSettings({ ...imported, allowSameProject: {} });
  const projectRules = (await status(host)).changedSinceImport.projectRules;
  assert.deepEqual(projectRules, { changed: true, atImport: 2, now: 2 }, "prj_aaaaaaaaaaaaaaaa still has agent schedule rules");
});

/** The Messages tab's takeover card under `doc` as saved and the status the part answers now. */
async function cardOf(host: Host, doc: Settings) {
  const view = takeoverView(doc, { state: "read", value: await status(host) }, Date.parse(NOW));
  return { phase: view.phase, actions: view.actions, note: view.note, hint: view.hint };
}

// The copy is one step in two halves, the keys and the record written by the part, the document by the app. The
// copy is cut off between them when the app's save fails or the app is gone.
test("a copy whose document was never saved (the save failed or the app is gone) stays to be copied again in the tab, and the second copy lands", async (t) => {
  const host = createHost();
  withSwitchboard(host);
  await started(t, host);
  const doc = savedDocument(host, {});
  assert.deepEqual((await cardOf(host, doc)).actions, ["take-over"]);
  await host.rpc(takeoverImportRpc.name, {});
  // The app's write of the copy (importedInto) never happens: the document stays as Paseo created it.
  const cut = await cardOf(host, doc);
  assert.deepEqual([cut.phase, cut.actions, cut.note], ["unsaved", ["copy-again"], null], "Copy Again, no switch to an empty document");
  const said = [cut.hint, phaseView(doc, { state: "read", value: await status(host) }).note?.text].join(" ");
  assert.doesNotMatch(said, /again\. Turn it on|changes there again/, "nothing advises to change Switchboard's settings");
  // Copy Again: the part takes the import again and the app's write lands.
  const { values } = (await host.rpc(takeoverImportRpc.name, {})) as { values: Imported };
  const copied = importedInto(doc, values);
  assert.equal(copied.problem, null);
  await host.setSettings(copied.values);
  assert.deepEqual((await cardOf(host, copied.values)).actions, ["copy-again", "switch"]);
  assert.equal((await cardOf(host, copied.values)).phase, "copied");
  assert.equal(copied.values.pairs.length, 1, "Switchboard's route is in the document");
});

test("switched back after changes made here, the tab offers Copy Again, which takes Switchboard's keys over again (the way back from refused keys) and says it replaces every setting here", async (t) => {
  const host = createHost();
  withSwitchboard(host);
  await started(t, host);
  const { values } = (await host.rpc(takeoverImportRpc.name, {})) as { values: Imported };
  const imported = applyImport(savedDocument(host, {}), values);
  await host.setSettings(imported);
  const here = switchTo(imported);
  await host.setSettings(here);
  await until(async () => (await status(host)).state === "active", "the part does the job");
  const changed = { ...here, pairs: [] };
  await host.setSettings(changed);
  const back = switchBack(changed);
  await host.setSettings(back);
  const card = await cardOf(host, back);
  assert.equal(card.phase, "back");
  assert.deepEqual(card.actions, ["copy-again", "switch"]);
  assert.match(card.note ?? "", /^Changed here since the copy/, "the changes Copy Again replaces are named");
  assert.match(card.hint, /Copy Again takes its keys over anew and replaces every setting here with Switchboard's/, "not only the changes the note names");
  // Copy Again: the part takes the import in this phase too.
  const again = (await host.rpc(takeoverImportRpc.name, {})) as { values: Imported };
  const written = importedInto(back, again.values);
  await host.setSettings(written.values);
  assert.equal((await cardOf(host, written.values)).phase, "copied");
});

/** A project ID as the settings hold one. */
const projectId = fc.constantFrom("prj_aaaaaaaaaaaaaaaa", "prj_bbbbbbbbbbbbbbbb", "prj-c");
const text = fc.string({ maxLength: 12 });

/** Any messages document Paseo can hold, as raw values the schema reads (defaults and leniency included). */
const rawDocument = fc.record(
  {
    schedules: fc.array(fc.record({ scheduleId: text, push: fc.boolean(), since: fc.oneof(text, fc.integer()) }, { requiredKeys: ["scheduleId"] }), { maxLength: 3 }),
    pushLanguage: fc.constantFrom("en", "de"),
    stage2Enabled: fc.boolean(),
    listenAddress: fc.option(fc.constantFrom("127.0.0.1", "192.0.2.10", "", "::1")),
    listenPort: fc.option(fc.integer({ min: -5, max: 70000 })),
    agentAddress: fc.option(fc.constantFrom("http://192.0.2.10:17400", "not an address")),
    allowSameProject: fc.dictionary(projectId, fc.oneof(fc.boolean(), text)),
    pairs: fc.array(
      fc.record({ fromProject: projectId, toProject: projectId, provider: text, model: text, mode: text, archiveWhenDone: fc.oneof(fc.boolean(), text) }, { requiredKeys: ["fromProject", "toProject", "provider", "model"] }),
      { maxLength: 3 },
    ),
    rateLimitPerHour: fc.integer({ min: 1, max: 1000 }),
    agentSchedules: fc.dictionary(projectId, fc.oneof(fc.record({ enabled: fc.boolean(), cap: fc.integer({ min: 0, max: 30 }) }, { requiredKeys: [] }), text)),
    silentConfirmed: fc.dictionary(text, text, { maxKeys: 3 }),
    activeIn: fc.constantFrom("not-here", "agent-vault", null),
    messagesService: fc.option(fc.constantFrom("web-shop", "research-notes")),
  },
  { requiredKeys: [] },
);
const anyDocument = rawDocument.map((raw) => settingsSchema.parse(raw));
const anyImport = rawDocument.map((raw) => importedSchema.parse(raw));

/** Everything but the two settings of the move. */
const withoutMove = ({ activeIn: _a, messagesService: _m, ...rest }: Settings) => rest;

test("TK8: applyImport, switchTo and switchBack are safe on any document: valid, idempotent, and they change only what they name", () => {
  fc.assert(
    fc.property(anyDocument, anyImport, (doc, imported) => {
      const to = switchTo(doc);
      assert.equal(settingsSchema.safeParse(to).success, true);
      assert.equal(to.activeIn, "agent-vault");
      assert.deepEqual({ ...to, activeIn: doc.activeIn }, doc, "switchTo changes only activeIn");
      assert.equal(switchTo(to), to, "switching to again writes nothing");

      const back = switchBack(doc);
      assert.equal(settingsSchema.safeParse(back).success, true);
      assert.equal(back.activeIn, "not-here");
      assert.deepEqual({ ...back, activeIn: doc.activeIn }, doc, "switchBack changes only activeIn");
      assert.equal(switchBack(back), back, "switching back again writes nothing");

      const applied = applyImport(doc, imported);
      assert.deepEqual(settingsSchema.parse(applied), applied, "the result is a valid document as it is");
      // The copy is a step on a host with Switchboard: it leaves where the job is as it is, and one not set yet becomes
      // Switchboard's, so it stays there until the switch, whatever the host is like at the next start (MT6).
      assert.equal(applied.activeIn, doc.activeIn ?? "not-here", "the import leaves activeIn as it is, an unset one not here");
      assert.equal(applied.messagesService, doc.messagesService, "and the messages service");
      assert.deepEqual(withoutMove(applied), imported, "everything else is Switchboard's");
      assert.deepEqual(applyImport(applied, imported), applied, "repeatable");
    }),
    propertyOptions({ seed: 45, numRuns: 100 }),
  );
});
