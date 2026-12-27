// Where the job is, turning on and off. The listen port is the lock against any other program; the client's writes
// (`switchTo`, `turnOff`) are safe on any document.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, Server, type AddressInfo, type ListenOptions } from "node:net";
import { join } from "node:path";
import fc from "fast-check";
import { rpcError } from "../server/switchboard/texts";
import {
  deleteAgentScheduleRpc,
  listenerStatusRpc,
  setTokenRpc,
  jobStatusRpc,
  tokenStatusRpc,
} from "../shared/switchboard/rpc";
import { settingsSchema, switchTo, turnOff, type Settings } from "../shared/switchboard/settings";
import { until } from "./harness";
import { manualClock } from "./manual-clock";
import type { Registration } from "../server/lifetime";
import { inProcessPaseo } from "./switchboard/fake-paseo";
import {
  createHost,
  openPart,
  spyKeys,
  startPart,
  type Host,
  type PartOptions,
  type StartedPart,
  wallAt,
} from "./switchboard/harness";
import { propertyOptions } from "./property";
import { addRun, turnAfter } from "./switchboard/runs";
import {
  assertNoBind,
  bindOnFreePort,
  bindable,
  handedOverPort,
  heldPort,
  listenOnFreePort,
  openRequest,
  sha256,
} from "./switchboard/stage2";
import { messageOf } from "../shared/one-line";

const NOW = "2026-12-05T10:00:00.000Z";

/** The port retry's time in these tests. */
const RETRY_MS = 7_777;

/**
 * The part's clock, moved by hand (the manual one), and its retries of a taken port, told apart by the seam that sets
 * them (`SwitchboardDeps.portRetry`), not by their time: those due, and `runDue`, which moves the clock on by the
 * retry time, so each retry due runs, and any other timer due by then too. `deps` hands the part the seam and the
 * retry time.
 */
function retryClock() {
  const manual = manualClock({ wall: Date.parse(NOW) });
  const due = new Set<object>();
  /** The registrations the part handed the seam. */
  const handed: Registration[] = [];
  const portRetry = (registration: Registration): Pick<Registration, "later"> => {
    handed.push(registration);
    return {
      later(ms, fire) {
        const entry = {};
        due.add(entry);
        const cancel = registration.later(ms, () => {
          due.delete(entry);
          fire();
        });
        return () => {
          due.delete(entry);
          cancel();
        };
      },
    };
  };
  return {
    clock: manual.clock,
    deps: { limits: { portRetryMs: RETRY_MS }, portRetry } satisfies PartOptions["deps"],
    handed,
    get due(): number {
      return due.size;
    },
    /** Runs every retry due now; answers how many ran. */
    runDue(): number {
      const ran = due.size;
      manual.advance(RETRY_MS);
      return ran;
    },
  };
}

async function started(
  t: TestContext,
  host: Host,
  settings: unknown = {},
  deps: PartOptions["deps"] = {},
  options: Partial<PartOptions> = {},
) {
  const part = await startPart(t, { host, settings, time: wallAt(() => new Date(NOW)), deps, ...options });
  // The keys are open (or refused) once the token status answers.
  await host.rpc(tokenStatusRpc.name, {});
  return part;
}

const status = (host: Host) => host.rpc(jobStatusRpc.name, {});

/** A port the test held and let go of at once: free a moment ago. */
async function letGo(t: TestContext): Promise<number> {
  const { port, release } = await handedOverPort(t);
  release();
  return port;
}

/**
 * Starts the part as `started` does with `settings` and a free listen port in them, moved while the start's bind fails
 * with EADDRINUSE (`bindOnFreePort`). Returns the settings the part listens with.
 */
const startedOnFreePort = <S extends object>(t: TestContext, host: Host, settings: S & { listenPort?: never }) =>
  bindOnFreePort<S>(settings, {
    begin: async (first) => {
      await started(t, host, first);
    },
    apply: (moved) => host.setSettings(moved),
    status: () => host.rpc(listenerStatusRpc.name, {}),
  });

/** The messages document as the host holds it now, parsed. */
const savedDocument = (host: Host, raw: unknown): Settings => settingsSchema.parse(raw);

/** A port another server holds. */
async function holdPort(): Promise<{ port: number; server: Server; close(): Promise<void> }> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { port, server, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

test("TK4: while another server holds the port, nothing of the part acts, whatever happens; it does the job within one retry after that server closes", async () => {
  const EVENTS = ["silent-run", "report-run", "open", "token", "delete", "resave", "retry"] as const;
  await fc.assert(
    fc.asyncProperty(fc.array(fc.constantFrom(...EVENTS), { maxLength: 8 }), async (events) => {
      const other = await holdPort();
      const timer = retryClock();
      const fake = inProcessPaseo({ now: () => NOW, begin: async () => undefined });
      const settings = {
        activeIn: "agentbox",
        stage2Enabled: true,
        listenAddress: "127.0.0.1",
        listenPort: other.port,
        schedules: [{ scheduleId: "sched-1", push: true }],
        pairs: [{ fromProject: "prj-a", toProject: "prj-b", provider: "claude", model: "sonnet", mode: "plan" }],
        agentSchedules: { "prj-a": { enabled: true, allowed: [{ provider: "claude/sonnet", mode: "plan" }] } },
      };
      const { host, close } = await openPart({
        settings,
        runner: fake.runner,
        time: timer.clock,
        deps: timer.deps,
      });
      try {
        await until(() => timer.due > 0, "the first bind found the port taken and a retry is due");
        let runs = 0;
        for (const event of events) {
          switch (event) {
            case "silent-run":
            case "report-run": {
              const run = addRun(host, {
                id: `run-${++runs}`,
                says: event === "silent-run" ? "silent" : "The build failed on main.",
              });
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
              await assert.rejects(host.rpc(setTokenRpc.name, { token: "service-token-0123456789" }), {
                message: rpcError.tokenWithoutJob().message,
              });
              break;
            case "delete":
              await assert.rejects(host.rpc(deleteAgentScheduleRpc.name, { id: "a0000001" }));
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
        const changes = host.calls.filter(
          (call) =>
            !["agents.list", "projects.list", "providers.snapshot", "agent.refresh", "agentTimeline.refetch"].includes(
              call.op,
            ),
        );
        assert.deepEqual(changes, [], "no Paseo call but reads");
        assert.deepEqual(host.notifications, [], "no notification");
        assert.ok(
          fake.calls.every((call) => call.argv[1] === "ls"),
          "the CLI ran only the schedule list",
        );
        assert.equal((await status(host)).state, "starting");
        const listener = await host.rpc(listenerStatusRpc.name, {});
        assert.equal(listener.code, "EADDRINUSE");

        // The other server stops: one retry later the part does the job.
        await other.close();
        assert.equal(timer.runDue(), 1, "one retry was due");
        await until(async () => (await status(host)).state === "active", "the part does the job after one retry");
        assert.ok((await host.open(openRequest("agent-2"))).env.SWITCHBOARD_BADGE, "a badge once it does the job");
        assert.equal(timer.due, 0, "no further retry once the port is the part's");
      } finally {
        await close();
        await other.close().catch(() => undefined);
      }
    }),
    propertyOptions({ seed: 45, numRuns: 100 }),
  );
});

test("TK4: the part sets its retries of a taken port under the registration `portRetry` is handed; the stop cancels the one due", async (t) => {
  const other = await holdPort();
  t.after(() => other.close().catch(() => undefined));
  const timer = retryClock();
  const host = createHost();
  const part = await started(
    t,
    host,
    { activeIn: "agentbox", stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: other.port },
    timer.deps,
    { time: timer.clock },
  );
  await until(() => timer.due > 0, "a retry is due");
  assert.equal(timer.handed.length, 1, "one registration for the retries");
  assert.equal(timer.handed[0]!.begun, false);
  await part.close();
  assert.equal(timer.handed[0]!.begun, true, "a registration with the plugin's stop");
  assert.equal(timer.due, 0, "the stop cancelled the retry due");
});

test("TK4: the waiting part logs the taken port once, not at every retry", async (t) => {
  const other = await holdPort();
  t.after(() => other.close().catch(() => undefined));
  const timer = retryClock();
  const host = createHost();
  await started(
    t,
    host,
    { activeIn: "agentbox", stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: other.port },
    timer.deps,
    { time: timer.clock },
  );
  await until(() => timer.due > 0, "a retry is due");
  for (let i = 0; i < 3; i++) {
    timer.runDue();
    await until(() => timer.due > 0, "the next retry is due");
  }
  assert.equal(host.logs.filter((line) => line.includes("EADDRINUSE")).length, 1, host.logs.join("\n"));
});

test("TK4: an address the host does not have yet, such as a tunnel's before the tunnel is up, is tried again until it has it; meanwhile the part does its job, and the log says it once", async (t) => {
  const tunnel = "192.0.2.7";
  let up = false;
  const listen = Server.prototype.listen as (this: Server, options: ListenOptions, ...rest: unknown[]) => Server;
  // The kernel itself refuses the address; once it is "there", this machine's own stands for it.
  t.mock.method(Server.prototype, "listen", function (this: Server, options: ListenOptions, ...rest: unknown[]) {
    return listen.call(this, options.host === tunnel && up ? { ...options, host: "127.0.0.1" } : options, ...rest);
  });
  const timer = retryClock();
  const host = createHost();
  // Held until the address is there, so no other test's program takes it from the part.
  const { port, release } = await handedOverPort(t);
  await started(
    t,
    host,
    { activeIn: "agentbox", stage2Enabled: true, listenAddress: tunnel, listenPort: port },
    timer.deps,
    { time: timer.clock },
  );
  const status = async () => listenerStatusRpc.output.parse(await host.rpc(listenerStatusRpc.name, {}));
  for (let i = 0; i < 3; i++) {
    await until(() => timer.due > 0, "the next retry is due");
    const now = await status();
    assert.deepEqual([now.state, "code" in now ? now.code : null], ["not-listening", "EADDRNOTAVAIL"]);
    // The job is done here, and may change by itself once the address is there: so an open screen reads it again.
    assert.deepEqual(jobStatusRpc.output.parse(await host.rpc(jobStatusRpc.name, {})), {
      state: "active",
      retrying: true,
    });
    timer.runDue();
  }
  assert.equal(host.logs.filter((line) => line.includes("EADDRNOTAVAIL")).length, 1, host.logs.join("\n"));
  up = true;
  release();
  await until(async () => {
    timer.runDue();
    return (await status()).state === "listening";
  }, "the part listens once the address is there");
  assert.deepEqual(jobStatusRpc.output.parse(await host.rpc(jobStatusRpc.name, {})), { state: "active" });
});

// Keys this start refused leave the port no lock: the part never binds it, so it cannot learn whether another program
// holds it. With a listen target set it does no job at all (fail closed) and opens no port, whoever holds it, and
// the Messages tab's phase says what to do (MT1).
for (const held of [true, false]) {
  test(`TK4: with keys this start refused and a listen target set, the part does no job and opens no port (port ${held ? "held by another program" : "free"})`, async (t) => {
    // Free: a port the test held a moment ago and let go of. Whatever takes it since, the part never tries it
    // (`assertNoBind` below).
    const port = held ? await heldPort(t) : await letGo(t);
    const timer = retryClock();
    const host = createHost();
    const settings = {
      activeIn: "agentbox",
      stage2Enabled: true,
      listenAddress: "127.0.0.1",
      listenPort: port,
      schedules: [{ scheduleId: "sched-1", push: true }],
      pairs: [{ fromProject: "prj-a", toProject: "prj-b", provider: "claude", model: "sonnet", mode: "plan" }],
    };
    await started(t, host, settings, timer.deps, {
      time: timer.clock,
      seed: (data) => {
        mkdirSync(join(data, "switchboard"), { recursive: true, mode: 0o700 });
        writeFileSync(join(data, "switchboard", "secret"), "ab".repeat(32), { mode: 0o600 });
        writeFileSync(join(data, "switchboard", "fingerprint"), "cd".repeat(32), { mode: 0o600 });
      },
    });
    assert.deepEqual(await host.rpc(tokenStatusRpc.name, {}), { set: false, usable: false }, "the keys are refused");
    await until(
      async () => (await host.rpc(listenerStatusRpc.name, {})).state === "not-listening",
      "the settings applied",
    );

    const taken = await status(host);
    assert.equal(taken.state, "keys-refused");
    const listener = await host.rpc(listenerStatusRpc.name, {});
    assert.equal(listener.reason, "keys-refused");
    // What to do is the Messages tab's phase (MT1); the line names no other plugin.
    assert.equal(
      listener.text,
      "Not listening: the plugin's private folder cannot be used, so this plugin does none of the job while a listen address and port are set",
    );
    assert.doesNotMatch(listener.text, /Switchboard/);
    const silent = addRun(host, { id: "run-1", says: "silent" });
    await host.fire("agent.turn.after", turnAfter(silent));
    const opened = await host.open(openRequest("agent-1"));
    assert.equal(opened.env.SWITCHBOARD_BADGE, undefined, "no badge");
    await assert.rejects(host.rpc(setTokenRpc.name, { token: "service-token-0123456789" }), {
      message: rpcError.tokenWithoutJob().message,
    });
    const changes = host.calls.filter(
      (call) =>
        !["agents.list", "projects.list", "providers.snapshot", "agent.refresh", "agentTimeline.refetch"].includes(
          call.op,
        ),
    );
    assert.deepEqual(changes, [], "no Paseo change: stage 1 does nothing either");
    assert.deepEqual(host.notifications, [], "no notification");
    assert.equal(timer.due, 0, "no retry: the part never binds the port");
    await assertNoBind(host);
  });
}

test("MT1, A-N4: with keys this start refused, neither the listener's line nor the token's refusal names Switchboard", async (t) => {
  // The part never binds with the keys refused; the test holds the port, so no other process takes it either.
  const port = await heldPort(t);
  const host = createHost();
  await started(
    t,
    host,
    { activeIn: "agentbox", stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: port },
    {},
    {
      seed: (data) => {
        mkdirSync(join(data, "switchboard"), { recursive: true, mode: 0o700 });
        writeFileSync(join(data, "switchboard", "secret"), "ab".repeat(32), { mode: 0o600 });
        writeFileSync(join(data, "switchboard", "fingerprint"), "cd".repeat(32), { mode: 0o600 });
      },
    },
  );
  await until(
    async () => (await host.rpc(listenerStatusRpc.name, {})).state === "not-listening",
    "the settings applied",
  );
  assert.equal((await status(host)).state, "keys-refused");
  const listener = await host.rpc(listenerStatusRpc.name, {});
  assert.equal(listener.reason, "keys-refused");
  assert.doesNotMatch(listener.text, /Switchboard/);
  await assert.rejects(host.rpc(setTokenRpc.name, { token: "service-token-0123456789" }), (error: Error) => {
    assert.doesNotMatch(error.message, /Switchboard/);
    return true;
  });
});

test("TK4: with the count of thread replies refused and a listen target set, the part does no job and opens no port; without one stage 1 runs", async (t) => {
  // The part never binds with the count refused; the test holds the port, so no other process takes it either.
  const port = await heldPort(t);
  const timer = retryClock();
  const host = createHost();
  const settings = {
    activeIn: "agentbox",
    stage2Enabled: true,
    listenAddress: "127.0.0.1",
    listenPort: port,
    schedules: [{ scheduleId: "sched-1", push: true }],
  };
  await started(t, host, settings, timer.deps, {
    time: timer.clock,
    seed: (data) => {
      mkdirSync(join(data, "switchboard"), { recursive: true, mode: 0o700 });
      writeFileSync(join(data, "switchboard", "threads.json"), "not json", { mode: 0o600 });
    },
  });
  await until(
    async () => (await host.rpc(listenerStatusRpc.name, {})).state === "not-listening",
    "the settings applied",
  );
  assert.equal((await status(host)).state, "keys-refused");
  assert.equal((await host.rpc(listenerStatusRpc.name, {})).reason, "store-refused");
  await host.fire("agent.turn.after", turnAfter(addRun(host, { id: "run-1", says: "silent" })));
  const changes = () =>
    host.calls.filter(
      (call) =>
        !["agents.list", "projects.list", "providers.snapshot", "agent.refresh", "agentTimeline.refetch"].includes(
          call.op,
        ),
    );
  assert.deepEqual(changes(), [], "no Paseo change: stage 1 does nothing either");
  assert.equal(timer.due, 0, "no retry: the part never binds the port");
  await assertNoBind(host);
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
  assert.deepEqual(before, { state: "inactive" });
  await host.setSettings(switchTo(savedDocument(host, { activeIn: "not-here" })));
  assert.equal((await status(host)).state, "active");
});

// MT6: the document as Paseo creates it (where the job is, not set) gives the job to this plugin, on any host.
test("MT6: the document as Paseo creates it gives the job to this plugin: it does the job and binds the listen target", async (t) => {
  const host = createHost();
  await started(t, host);
  assert.deepEqual(await status(host), { state: "active" });
  const { listenPort: port } = await listenOnFreePort(host, { stage2Enabled: true, listenAddress: "127.0.0.1" });
  await until(async () => !(await bindable(port)), "the part holds the port");
  assert.equal((await status(host)).state, "active");
});

test("MT6: with Switchboard's folders on the host, the document as Paseo creates it gives the job to this plugin: it binds the listen target and the status is active", async (t) => {
  const host = createHost();
  mkdirSync(join(host.dir, "plugin-settings", "switchboard"), { recursive: true, mode: 0o700 });
  mkdirSync(join(host.dir, "plugin-data", "switchboard"), { recursive: true, mode: 0o700 });
  const { listenPort: port } = await startedOnFreePort(t, host, { stage2Enabled: true, listenAddress: "127.0.0.1" });
  await until(async () => !(await bindable(port)), "the part holds the port");
  assert.deepEqual(await status(host), { state: "active" });
  assert.ok((await host.open(openRequest("agent-1"))).env.SWITCHBOARD_BADGE, "a badge: the part does the job");
});

test("MT6: turned off, the part stays off and leaves the listen target alone", async (t) => {
  const host = createHost();
  // The test holds the port, so no other process takes it either; a bind of the part there would fail and show.
  const port = await heldPort(t);
  await started(t, host, { activeIn: "not-here", stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: port });
  assert.equal((await status(host)).state, "inactive");
  await assertNoBind(host);
});

test("TK5, C-4: a document the part cannot read is answered unread, not inactive, while the part goes on doing the job", async (t) => {
  const host = createHost();
  // The document as Paseo creates it gives the job here (MT6).
  const { listenPort: port } = await startedOnFreePort(t, host, { stage2Enabled: true, listenAddress: "127.0.0.1" });
  await until(async () => (await status(host)).state === "active", "the part does the job");
  host.fail["settings.read"] = true;
  const unread = await status(host);
  assert.equal(unread.state, "unread");
  await status(host);
  assert.equal(
    host.logs.filter((line) => line.includes(`${jobStatusRpc.name} failed`)).length,
    1,
    host.logs.join("\n"),
  );
  assert.equal(await bindable(port), false, "the part still holds the port");
  host.fail["settings.read"] = false;
  assert.equal((await status(host)).state, "active");
});

test("TK5: turning off closes the listener and frees the port; the part does nothing then", async (t) => {
  const host = createHost();
  const on = await startedOnFreePort(t, host, {
    activeIn: "agentbox",
    stage2Enabled: true,
    listenAddress: "127.0.0.1",
  });
  const port = on.listenPort;
  await until(async () => (await status(host)).state === "active", "the part does the job");
  assert.equal(await bindable(port), false, "the part holds the port");
  await host.setSettings(turnOff(savedDocument(host, on)));
  await until(() => bindable(port), "the port is free");
  assert.equal((await status(host)).state, "inactive");
  const opened = await host.open(openRequest("agent-1"));
  assert.equal(opened.env.SWITCHBOARD_BADGE, undefined);
});

/**
 * The part's writes of its data folder, by file names, with where the job was as each began; the next write `hold`
 * matches waits until `release`. And how many of the keys' changes were queued so far (`queued`).
 */
function keyWrites(t: TestContext, part: StartedPart, activeIn: () => string | null | undefined) {
  const writes: Array<{ names: string[]; activeIn: string | null | undefined }> = [];
  let holding: ((names: string[]) => boolean) | null = null;
  let release: (() => void) | null = null;
  const queued = { setTokenHash: 0 };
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

// The wait in the keys' queue is a wait like any other: the change's decision is the settings read when its turn
// comes, right before its files (SL5). It needs a change already in the queue to wait behind.
test("SL5: a Turn Off saved while token.set waits in the keys' queue behind another token write refuses the token, and it stores nothing", async (t) => {
  const host = createHost();
  let doc: Settings = savedDocument(host, { activeIn: "agentbox" });
  const part = await started(t, host, doc);
  await until(async () => (await status(host)).state === "active", "the part does the job");
  const keys = keyWrites(t, part, () => doc.activeIn);
  keys.hold(isTokenWrite);
  const first = host.rpc(setTokenRpc.name, { token: "the-first-token" });
  await until(() => keys.held, "the first token's write is held");
  const token = host.rpc(setTokenRpc.name, { token: "the-owner-token" }).then(
    () => null,
    (error: unknown) => messageOf(error),
  );
  await until(() => keys.queued.setTokenHash === 2, "the second token's write waits in the queue");
  doc = turnOff(doc);
  await host.setSettings(doc);
  await until(async () => (await status(host)).state === "inactive", "the job is given up here");
  keys.release();
  // The write held was checked before the Turn Off: it is in its rest window and still lands.
  assert.deepEqual(await first, { set: true });
  assert.equal(await token, rpcError.tokenWithoutJob().message);
  assert.deepEqual(
    keys.writes.map((w) => w.names),
    [["fingerprint", "token-sha256"]],
  );
  assert.equal(
    keyFile(host, "token-sha256"),
    sha256("the-first-token"),
    "the first token's hash, not the refused one's",
  );
});

/** A project ID as the settings hold one. */
const projectId = fc.constantFrom("prj_aaaaaaaaaaaaaaaa", "prj_bbbbbbbbbbbbbbbb", "prj-c");
const text = fc.string({ maxLength: 12 });

/** Any messages document Paseo can hold, as raw values the schema reads (defaults and leniency included). */
const rawDocument = fc.record(
  {
    schedules: fc.array(
      fc.record(
        { scheduleId: text, push: fc.boolean(), since: fc.oneof(text, fc.integer()) },
        { requiredKeys: ["scheduleId"] },
      ),
      { maxLength: 3 },
    ),
    pushLanguage: fc.constantFrom("en", "de"),
    stage2Enabled: fc.boolean(),
    listenAddress: fc.option(fc.constantFrom("127.0.0.1", "192.0.2.10", "", "::1")),
    listenPort: fc.option(fc.integer({ min: -5, max: 70000 })),
    agentAddress: fc.option(fc.constantFrom("http://192.0.2.10:17400", "not an address")),
    allowSameProject: fc.dictionary(projectId, fc.oneof(fc.boolean(), text)),
    pairs: fc.array(
      fc.record(
        {
          fromProject: projectId,
          toProject: projectId,
          provider: text,
          model: text,
          mode: text,
          archiveWhenDone: fc.oneof(fc.boolean(), text),
        },
        { requiredKeys: ["fromProject", "toProject", "provider", "model"] },
      ),
      { maxLength: 3 },
    ),
    rateLimitPerHour: fc.integer({ min: 1, max: 1000 }),
    agentSchedules: fc.dictionary(
      projectId,
      fc.oneof(fc.record({ enabled: fc.boolean(), cap: fc.integer({ min: 0, max: 30 }) }, { requiredKeys: [] }), text),
    ),
    silentConfirmed: fc.dictionary(text, text, { maxKeys: 3 }),
    activeIn: fc.constantFrom("not-here", "agentbox", null),
    messagesService: fc.option(fc.constantFrom("web-shop", "research-notes")),
  },
  { requiredKeys: [] },
);
const anyDocument = rawDocument.map((raw) => settingsSchema.parse(raw));

test("TK7: switchTo and turnOff are safe on any document: valid, idempotent, and they change only what they name", () => {
  fc.assert(
    fc.property(anyDocument, (doc) => {
      const to = switchTo(doc);
      assert.equal(settingsSchema.safeParse(to).success, true);
      assert.equal(to.activeIn, "agentbox");
      assert.deepEqual({ ...to, activeIn: doc.activeIn }, doc, "switchTo changes only activeIn");
      assert.equal(switchTo(to), to, "switching to again writes nothing");

      const off = turnOff(doc);
      assert.equal(settingsSchema.safeParse(off).success, true);
      assert.equal(off.activeIn, "not-here");
      assert.deepEqual({ ...off, activeIn: doc.activeIn }, doc, "turnOff changes only activeIn");
      assert.equal(turnOff(off), off, "turning off again writes nothing");
    }),
    propertyOptions({ seed: 45, numRuns: 100 }),
  );
});
