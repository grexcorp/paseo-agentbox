import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { SessionManager } from "../server/sessions";
import { MockInfisical } from "./mock-infisical";
import {
  ALL_INVARIANTS,
  BUNDLES,
  CREATED_WS,
  ENTRY_POOL,
  ManualPacer,
  PROJECTS,
  SERVICE_HOSTS,
  WORKSPACES,
  World,
  closingRounds,
  describeEvent,
  lastOp,
  runScheduled,
  settleManual,
  waitUntil,
  type Invariant,
  type MockName,
  type ModelConfig,
  type ModelEvent,
  type Violation,
} from "./session-model";
import { propertyOptions } from "./property";

/*
 * The session invariants (listed in test/session-model.ts) over random sequences of events, run
 * against the real plugin and two mock Infisicals. Which event starts when, and when each request
 * reaches Infisical and each answer reaches the plugin, comes from fast-check's scheduler, so a
 * run follows from its seed. A failure prints the seed, the path, the events and what happened.
 * Set FC_SEED and FC_RUNS to explore further. Runs repeat exactly when this file runs alone
 * (node --import tsx --test test/session.model.test.ts); next to other busy processes, file access
 * can end at another point and change the interleaving.
 *
 * All invariants are checked in full, including the parts PR 2 found the code did not keep yet
 * (S1-strict, S2-latest, S3-asked); the examples further down are the smallest cases it found.
 *
 * Since the review of PR 3 the events also include launches and stops that run out of time,
 * answers of Infisical that get lost after the request went through, and the clock moving on (6
 * minutes or 13 hours); after each run come the leftover and renewal rounds (S1-lost, S5-renew),
 * and every revocation is checked against S1-over. One narrowing: a stop that ran out of time is
 * not held to S1-known and S1-strict (Paseo ends the plugin then, and the next start's check for
 * leftovers revokes what is left); instead it must say so in the log (S1-stop). S1 itself, once
 * everything has settled, still applies to it.
 *
 * Since the final review, events also write a project's entries another way that reaches the same
 * services (the session is kept then), S7 is checked after every settle, and a run with a stop
 * goes on: S1-lost is checked at the stop, then the plugin starts anew on the same data and the
 * final rounds run as for other runs.
 *
 * Since adding a service no longer ends a session, events also add one entry to a project's (random entries seldom hold
 * all the ones before), and half the runs start with a session in use in each project, so S1-over sees sessions that go
 * on.
 *
 * Every launch runs programs (the stand-in for Podman) before it asks for its session. The model waits for them before the
 * next event (`World.quiet`), as it does for files; else the events had passed before most runs had a session at all, and
 * the invariants held over nothing. `LEAST_SHARE` keeps count of that. Answers of Infisical get lost mostly where it
 * matters: an event can lose only those to a new session or a revocation, which few of all answers are.
 */

const params = propertyOptions({ seed: 20261203, numRuns: 400 });

const mocks = {} as Record<MockName, MockInfisical>;
before(async () => {
  mocks.A = await new MockInfisical().start();
  mocks.B = await new MockInfisical().start();
});
after(async () => {
  await mocks.A.stop();
  await mocks.B.stop();
});

/** Assignment entries; whole bundles are likelier, so catalog changes matter more often. */
const entriesArb = (minLength: number) =>
  fc.uniqueArray(
    fc.oneof(
      { weight: 3, arbitrary: fc.constantFrom("bundle:core", "bundle:extra") },
      {
        weight: 2,
        arbitrary: fc.constantFrom(...ENTRY_POOL.filter((e) => !e.startsWith("bundle:") || e === "bundle:gone")),
      },
    ),
    { minLength, maxLength: 3 },
  );
/** Most launches go to the two workspaces of prj-a, so they often meet. */
const workspaceArb = fc.oneof(
  { weight: 6, arbitrary: fc.constantFrom("wsA1", "wsA2") },
  { weight: 2, arbitrary: fc.constantFrom("wsB1", "wsC1") },
  { weight: 1, arbitrary: fc.constantFrom("wsU0", ...CREATED_WS) },
);

const configArb: fc.Arbitrary<ModelConfig> = fc.record({
  onFailure: fc.constantFrom("start-without" as const, "block" as const),
  conn: fc.constantFrom("A" as const, "B" as const),
  assignA: entriesArb(1),
  assignB: entriesArb(1),
  defaults: entriesArb(1),
  inUse: fc.boolean(),
});

const eventArb: fc.Arbitrary<ModelEvent> = fc.oneof(
  {
    weight: 14,
    arbitrary: fc.record({
      t: fc.constant("launch" as const),
      kind: fc.constantFrom("agent" as const, "terminal" as const, "command" as const),
      ws: workspaceArb,
      // Some launches run out of time somewhere along the way.
      short: fc.oneof({ weight: 5, arbitrary: fc.constant(false) }, { weight: 1, arbitrary: fc.constant(true) }),
    }),
  },
  { weight: 2, arbitrary: fc.record({ t: fc.constant("revoke" as const), project: fc.constantFrom(...PROJECTS) }) },
  {
    weight: 2,
    arbitrary: fc.record({
      t: fc.constant("assign" as const),
      project: fc.constantFrom("prj-a", "prj-b", "default"),
      entries: fc.oneof({ weight: 4, arbitrary: entriesArb(1) }, { weight: 1, arbitrary: fc.constant<string[]>([]) }),
    }),
  },
  {
    weight: 6,
    arbitrary: fc.record({
      t: fc.constant("add" as const),
      project: fc.constantFrom("prj-a", "prj-b", "default"),
      entry: fc.constantFrom(...ENTRY_POOL),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      t: fc.constant("reexpress" as const),
      project: fc.constantFrom("prj-a", "prj-b", "default"),
      pick: fc.integer({ min: 0, max: 3 }),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      t: fc.constant("proxy" as const),
      pick: fc.integer({ min: 0, max: 1 }),
      caFile: fc.integer({ min: 0, max: 1 }),
      git: fc.boolean(),
      general: fc.boolean(),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      t: fc.constant("connection" as const),
      to: fc.constantFrom("A" as const, "B" as const, "A-other" as const),
      pick: fc.integer({ min: 0, max: 1 }),
    }),
  },
  { weight: 1, arbitrary: fc.constant({ t: "credSave" as const }) },
  { weight: 1, arbitrary: fc.constant({ t: "credDelete" as const }) },
  {
    weight: 4,
    arbitrary: fc.record({
      t: fc.constant("catalog" as const),
      service: fc.constantFrom(...Object.keys(SERVICE_HOSTS)),
      bundle: fc.constantFrom(...BUNDLES),
      refresh: fc.oneof({ weight: 4, arbitrary: fc.constant(true) }, { weight: 1, arbitrary: fc.constant(false) }),
    }),
  },
  { weight: 1, arbitrary: fc.record({ t: fc.constant("untrusted" as const), ws: fc.constantFrom(...CREATED_WS) }) },
  {
    weight: 1,
    arbitrary: fc.record({ t: fc.constant("trust" as const), ws: fc.constantFrom("wsU0", ...CREATED_WS) }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      t: fc.constant("glitch" as const),
      mock: fc.constantFrom("A" as const, "B" as const),
      n: fc.integer({ min: 1, max: 3 }),
      // The request goes through, the answer is lost: a session may exist that the plugin does not know.
      lost: fc.boolean(),
      changes: fc.boolean(),
    }),
  },
  { weight: 1, arbitrary: fc.record({ t: fc.constant("status" as const), project: fc.constantFrom(...PROJECTS) }) },
  // Six minutes make the checks for leftovers due; 13 hours put sessions past half their lifetime.
  { weight: 1, arbitrary: fc.record({ t: fc.constant("time" as const), minutes: fc.constantFrom(6, 13 * 60) }) },
  {
    weight: 1,
    arbitrary: fc.record({
      t: fc.constant("stop" as const),
      short: fc.oneof({ weight: 2, arbitrary: fc.constant(false) }, { weight: 1, arbitrary: fc.constant(true) }),
      // Some stops' reads of the settings run out of their share of the stop's time.
      readShort: fc.oneof({ weight: 2, arbitrary: fc.constant(false) }, { weight: 1, arbitrary: fc.constant(true) }),
    }),
  },
);

const eventsArb = fc.array(eventArb, { minLength: 1, maxLength: 24, size: "max" });

/**
 * In what share of the runs each invariant has something to check at the least (`World.tried`): about half of what 400
 * runs came to, and less for the few that seldom do, whose number differs more from seed to seed. A change of the events
 * or of the plugin that takes away what an invariant is about fails the model with this, where it would else go on
 * holding over nothing.
 */
const LEAST_SHARE: Record<Invariant, number> = {
  S1: 0.23,
  "S1-known": 0.2,
  "S1-strict": 0.07,
  "S1-handout": 0.18,
  "S1-stop": 0.01,
  "S1-lost": 0.0025,
  "S1-over": 0.09,
  S2: 0.34,
  "S2-latest": 0.37,
  S3: 0.14,
  "S3-asked": 0.14,
  S4: 0.06,
  "S5-renew": 0.37,
  S6: 0.46,
  S7: 0.02,
};

/** Runs the property and answers in how many of its runs each invariant had something to check. */
async function property(which: Set<Invariant>): Promise<{ runs: number; tried: Map<Invariant, number> }> {
  const tried = new Map(ALL_INVARIANTS.map((inv) => [inv, 0]));
  let runs = 0;
  await fc.assert(
    fc.asyncProperty(configArb, eventsArb, fc.scheduler(), async (config, events, s) => {
      const { violations, world } = await runScheduled(mocks, config, events, s, which);
      runs++;
      for (const inv of world.tried) tried.set(inv, tried.get(inv)! + 1);
      if (violations.length > 0) {
        throw new Error(
          [
            "Violations:",
            ...violations.map((v) => `  ${v.inv}: ${v.message}`),
            "Events:",
            ...events.map((e, i) => `  ${i + 1}. ${describeEvent(e)}`),
            "What happened:",
            world.story(),
          ].join("\n"),
        );
      }
    }),
    params,
  );
  return { runs, tried };
}

test("session model: S1, S2, S3, S4, S5-renew, S6 and S7 hold in full over random event sequences", async () => {
  const { runs, tried } = await property(new Set(ALL_INVARIANTS));
  // Fewer runs, set by hand, say too little about the shares.
  if (runs < 400) return;
  const seldom = ALL_INVARIANTS.filter((inv) => tried.get(inv)! / runs < LEAST_SHARE[inv]);
  assert.deepEqual(
    seldom.map((inv) => `${inv}: ${tried.get(inv)} of ${runs} runs`),
    [],
    "the events seldom lead to what these invariants are about, so that they hold says little",
  );
});

// ---- The smallest cases found, as fixed examples ----

const EXAMPLE_CONFIG: ModelConfig = {
  onFailure: "start-without",
  conn: "A",
  assignA: ["bundle:core"],
  assignB: ["svc-git"],
  defaults: ["svc-git"],
  inUse: false,
};

/**
 * Starts the plugin, runs `steps`, lets everything settle, runs the closing rounds (after a stop,
 * a new start on the same data; a launch per project; the leftover and renewal rounds; a stop) and
 * returns what the checks found for `which`. Gates open at once unless a step holds them.
 */
async function example(
  which: Invariant[],
  steps: (w: World, pacer: ManualPacer) => Promise<void>,
): Promise<Violation[]> {
  const pacer = new ManualPacer();
  const w = new World(mocks, pacer, EXAMPLE_CONFIG);
  try {
    w.start();
    await settleManual(w);
    await steps(w, pacer);
    await settleManual(w);
    return await closingRounds(w, () => settleManual(w), new Set(which));
  } finally {
    w.dispose();
  }
}

const CREATE_ANSWER = /^<- .* create session/;
const REVOKE_REQUEST = /^-> .* revoke/;
const CATALOG_ANSWER = /^<- .* list services/;

/** A launch whose session Infisical has created but whose answer the plugin has not yet had. */
async function launchUnderWay(w: World, pacer: ManualPacer): Promise<void> {
  pacer.hold(CREATE_ANSWER);
  w.run({ t: "launch", kind: "agent", ws: "wsA1" }, 0);
  await waitUntil(w, () => pacer.waiting(CREATE_ANSWER) > 0);
}

/**
 * An operation started while `held` is held waits for it: it has not completed once everything
 * else has gone quiet. Then `held` goes through and the operation completes. The wait is short,
 * well within the time a stop has (Paseo ends a plugin 2 s after asking it to stop).
 */
async function waitsFor(w: World, pacer: ManualPacer, held: RegExp, done: () => boolean): Promise<void> {
  await w.quiet();
  await new Promise((r) => setTimeout(r, 100));
  await w.quiet();
  assert.equal(done(), false, "the operation completed while what it must wait for was held");
  pacer.release(held);
  await waitUntil(w, done);
}

/*
 * The examples below are the cases PR 2 found. There, each operation completed while Infisical's
 * answer to a request under way was held, and the late session was revoked only afterwards. Now
 * an operation waits for what is under way, so it cannot complete while that answer is held: each
 * example checks that it waits, lets the answer through, and then checks the invariant.
 */

test("example: a panel revoke waits for a session of the project that is being created", async () => {
  // Launch in wsA1, hold Infisical's answer to the session request, panel revoke of prj-a.
  const found = await example(["S1-strict"], async (w, pacer) => {
    await launchUnderWay(w, pacer);
    w.run({ t: "revoke", project: "prj-a" }, 1);
    const op = lastOp(w);
    await waitsFor(w, pacer, CREATE_ANSWER, () => op.end !== null);
  });
  assert.deepEqual(found, []);
});

test("example: a stop waits for a session that is being created", async () => {
  const found = await example(["S1-strict"], async (w, pacer) => {
    await launchUnderWay(w, pacer);
    w.run({ t: "stop" }, 1);
    const op = lastOp(w);
    await waitsFor(w, pacer, CREATE_ANSWER, () => op.end !== null);
  });
  assert.deepEqual(found, []);
});

test("example: a connection change waits for a session that is being created", async () => {
  // The change to Infisical B completes when the plugin first uses the new client.
  const found = await example(["S1-strict"], async (w, pacer) => {
    await launchUnderWay(w, pacer);
    w.run({ t: "connection", to: "B", pick: 0 }, 1);
    await waitsFor(w, pacer, CREATE_ANSWER, () => w.ops.some((o) => o.kind === "connection" && o.end !== null));
  });
  assert.deepEqual(found, []);
});

test("example: a credential change waits for a session that is being created", async () => {
  const found = await example(["S1-strict"], async (w, pacer) => {
    await launchUnderWay(w, pacer);
    w.run({ t: "credSave" }, 1);
    const op = lastOp(w);
    await waitsFor(w, pacer, CREATE_ANSWER, () => op.end !== null);
  });
  assert.deepEqual(found, []);
});

/** A session in use, then a connection change whose revocation hangs, then a credential save. */
async function credentialsDuringConnectionChange(w: World, pacer: ManualPacer): Promise<void> {
  w.run({ t: "launch", kind: "agent", ws: "wsA1" }, 0);
  await settleManual(w);
  pacer.hold(REVOKE_REQUEST);
  w.run({ t: "connection", to: "B", pick: 0 }, 1);
  await waitUntil(w, () => pacer.waiting(REVOKE_REQUEST) > 0);
  w.run({ t: "credSave" }, 2);
  const op = lastOp(w);
  await waitsFor(w, pacer, REVOKE_REQUEST, () => op.end !== null);
}

test("example: a credential change during a connection change runs after it", async () => {
  // Launch in wsA1, hold revocations, change the connection to Infisical B, save credentials.
  // PR 2 found that the save revoked nothing and answered unrevoked: 0 while the old session was
  // still active.
  const found = await example(["S1-strict"], credentialsDuringConnectionChange);
  assert.deepEqual(found, []);
});

test("example: a credential change during a connection change keeps the settings as saved", async () => {
  // Same sequence. PR 2 found that the credential change applied the settings applied last
  // (Infisical A), so the plugin ended up on A while the settings said B.
  const found = await example(["S2-latest"], credentialsDuringConnectionChange);
  assert.deepEqual(found, []);
});

test("example: a stop during a credential change", async () => {
  // Found at FC_RUNS=2000 during PR 3: catalog refresh, launch in wsA1 with the answer to the
  // session request held, save credentials, a new assignment and another launch, stop. The save must still revoke the session of the old credentials, and
  // no launch may decide on a session once the stop began.
  const found = await example(["S1-strict", "S1-handout", "S2", "S2-latest", "S3"], async (w, pacer) => {
    // A refresh first, so S3 compares later launches with the assignment as saved.
    w.run({ t: "catalog", service: "svc-mail", bundle: "extra", refresh: true }, 0);
    await settleManual(w);
    await launchUnderWay(w, pacer);
    // Each one in turn reaches the host lock before the next begins.
    w.run({ t: "credSave" }, 1);
    const save = lastOp(w);
    await w.quiet();
    w.run({ t: "assign", project: "prj-a", entries: ["svc-api2"] }, 2);
    w.run({ t: "launch", kind: "agent", ws: "wsA1" }, 3);
    await w.quiet();
    w.run({ t: "stop" }, 4);
    await waitsFor(w, pacer, CREATE_ANSWER, () => save.end !== null);
  });
  assert.deepEqual(found, []);
});

test("example: an assignment saved while a connection change revokes reaches the launches waiting for it", async () => {
  // Found at FC_RUNS=2000 during PR 3: catalog refresh, launch in wsA1, hold revocations, change
  // the connection to Infisical B, save a new assignment of prj-a, launch in wsA1, let the
  // revocations through. The launch waits for the change and must get the new assignment.
  const found = await example(["S2", "S2-latest", "S3"], async (w, pacer) => {
    w.run({ t: "catalog", service: "svc-mail", bundle: "extra", refresh: true }, 0);
    await settleManual(w);
    w.run({ t: "launch", kind: "agent", ws: "wsA1" }, 1);
    await settleManual(w);
    pacer.hold(REVOKE_REQUEST);
    w.run({ t: "connection", to: "B", pick: 0 }, 2);
    await waitUntil(w, () => pacer.waiting(REVOKE_REQUEST) > 0);
    w.run({ t: "assign", project: "prj-a", entries: ["svc-api2"] }, 3);
    w.run({ t: "launch", kind: "agent", ws: "wsA1" }, 4);
    await w.quiet();
    pacer.release(REVOKE_REQUEST);
  });
  assert.deepEqual(found, []);
});

test(
  "example: a catalog refresh does not join a read that began before it was asked for",
  // Hold Infisical's answer to the catalog read; svc-mail joins bundle core and the panel
  // refreshes; svc-api leaves bundle core and the panel refreshes again; let the answer through;
  // launch in wsA1 (prj-a = [bundle:core]). The second refresh reads again after the first.
  async () => {
    const found = await example(["S3", "S3-asked"], async (w, pacer) => {
      pacer.hold(CATALOG_ANSWER);
      w.run({ t: "catalog", service: "svc-mail", bundle: "core", refresh: true }, 0);
      await waitUntil(w, () => pacer.waiting(CATALOG_ANSWER) > 0);
      w.run({ t: "catalog", service: "svc-api", bundle: "core", refresh: true }, 1);
      await w.quiet();
      pacer.release(CATALOG_ANSWER);
    });
    assert.deepEqual(found, []);
  },
);

/*
 * Cases from the review of PR 3. Each failed before its fix.
 */

const CREATE_REQUEST = /^-> .* create session/;
const LIST_SESSIONS_ANSWER = /^<- .* list sessions/;
const LOOKUP_A2 = /^-> workspace lookup of wsA2/;
const LAUNCH_BUDGET = /^budget of launch/;
const STOP_BUDGET = /^budget of the stop/;

test("example: a launch that runs out of time during its workspace lookup does not stop renewals", async () => {
  // Launch in wsA1; svc-mail joins bundle core and the panel refreshes, so prj-a's session should
  // be renewed; a launch in wsA2 runs out of time while its workspace is looked up. Before the
  // fix, that launch went on, marked a renewal as under way and failed to start it: prj-a never
  // renewed again.
  const found = await example(["S5-renew", "S1-over"], async (w, pacer) => {
    w.run({ t: "launch", kind: "agent", ws: "wsA1" }, 0);
    await settleManual(w);
    w.run({ t: "catalog", service: "svc-mail", bundle: "core", refresh: true }, 1);
    await settleManual(w);
    pacer.hold(LOOKUP_A2);
    pacer.hold(LAUNCH_BUDGET);
    w.run({ t: "launch", kind: "agent", ws: "wsA2", short: true }, 2);
    await waitUntil(w, () => pacer.waiting(LOOKUP_A2) > 0 && pacer.waiting(LAUNCH_BUDGET) > 0);
    pacer.release(LAUNCH_BUDGET);
    // The lookup is the box's wrap's, which waits on the hook's own bound; the session's part, which comes after it
    // and finds the workspace looked up, has run out of its time by then.
    await w.quiet();
    pacer.release(LOOKUP_A2);
    await waitUntil(w, () => w.launches.at(-1)!.end !== null);
    assert.equal(w.launches.at(-1)!.env?.AGENT_VAULT_PROXY, undefined, "the launch gave up on its session");
  });
  assert.deepEqual(found, []);
});

test("example: a session request without an answer while leftovers are listed is looked for later", async () => {
  // A credential save makes a new client, whose check for leftovers lists the sessions (answer
  // held); meanwhile a launch's session request goes through but its answer is lost. Before the
  // fix, the check, whose list was read before that session existed, ended the follow-up.
  const found = await example(["S1-lost"], async (w, pacer) => {
    pacer.hold(LIST_SESSIONS_ANSWER);
    w.run({ t: "credSave" }, 0);
    await waitUntil(w, () => pacer.waiting(LIST_SESSIONS_ANSWER) > 0);
    pacer.hold(CREATE_REQUEST);
    w.run({ t: "launch", kind: "agent", ws: "wsA1" }, 1);
    await waitUntil(w, () => pacer.waiting(CREATE_REQUEST) > 0);
    w.run({ t: "glitch", mock: "A", n: 1, lost: true }, 2);
    pacer.release(CREATE_REQUEST);
    await waitUntil(w, () => w.launches.at(-1)!.end !== null);
    pacer.release(LIST_SESSIONS_ANSWER);
  });
  assert.deepEqual(found, []);
});

test("example: a session request without an answer is looked for after a connection change", async () => {
  // A launch's session request goes through, its answer is lost; then the connection changes to
  // Infisical B. Before the fix, the check for the new connection replaced the one for the old.
  const found = await example(["S1-lost"], async (w, pacer) => {
    pacer.hold(CREATE_REQUEST);
    w.run({ t: "launch", kind: "agent", ws: "wsA1" }, 0);
    await waitUntil(w, () => pacer.waiting(CREATE_REQUEST) > 0);
    w.run({ t: "glitch", mock: "A", n: 1, lost: true }, 1);
    pacer.release(CREATE_REQUEST);
    await settleManual(w);
    w.run({ t: "connection", to: "B", pick: 0 }, 2);
  });
  assert.deepEqual(found, []);
});

test("example: an assignment changed and changed back does not revoke a session that fits", async () => {
  // A session of prj-a is being created (answer held); prj-a's assignment changes and changes
  // back. Before the fix, the revocation for the first change ran in prj-a's turn with that
  // change's settings, after the change back, and revoked the session that fits.
  const found = await example(["S1-over", "S1", "S2", "S3"], async (w, pacer) => {
    await launchUnderWay(w, pacer);
    w.run({ t: "assign", project: "prj-a", entries: ["svc-git"] }, 1);
    await w.quiet();
    w.run({ t: "assign", project: "prj-a", entries: ["bundle:core"] }, 2);
    await w.quiet();
    pacer.release(CREATE_ANSWER);
  });
  assert.deepEqual(found, []);
});

test("example: services added in the settings and to a whole bundle in Infisical do not revoke a session", async () => {
  // prj-a has a session for bundle core; svc-mail is assigned too, then the whole bundle extra, whose svc-api2 has the
  // host of svc-api, then svc-mail joins bundle core and the panel refreshes. Before the fix, each ended the session.
  const found = await example(["S1-over", "S2-latest", "S3", "S7"], async (w) => {
    w.run({ t: "launch", kind: "agent", ws: "wsA1" }, 0);
    await settleManual(w);
    w.run({ t: "assign", project: "prj-a", entries: ["bundle:core", "svc-mail"] }, 1);
    await settleManual(w);
    w.run({ t: "launch", kind: "agent", ws: "wsA2" }, 2);
    await settleManual(w);
    assert.deepEqual(
      w.sessions.map((s) => s.services.length),
      [2, 3],
      "the next launch gets what was added",
    );
    w.run({ t: "assign", project: "prj-a", entries: ["bundle:core", "bundle:extra"] }, 3);
    await settleManual(w);
    w.run({ t: "catalog", service: "svc-mail", bundle: "core", refresh: true }, 4);
    await settleManual(w);
    assert.deepEqual(
      w.sessions.map((s) => s.revoked),
      [null, null],
    );
  });
  assert.deepEqual(found, []);
});

test("example: a service granted again only after the assignment changed may come with a later launch, alone or in a whole bundle", async () => {
  // prj-a and prj-b have a session without a service that Infisical grants at that moment; it is taken away, then the
  // project's assignment changes to one that names it, then Infisical grants it again. Before the model knew this case,
  // S2-latest looked only at what was granted when the session was asked for and failed here (seeds 750200946 and
  // -52285121), though no launch waits for a service that was not granted when it was assigned.
  let w!: World;
  const found = await example(["S1-over", "S2-latest", "S3", "S5-renew"], async (world) => {
    w = world;
    const steps: ModelEvent[] = [
      { t: "catalog", service: "svc-mail", bundle: "core", refresh: true },
      { t: "assign", project: "prj-a", entries: ["svc-api", "svc-git"] },
      { t: "assign", project: "prj-b", entries: ["svc-api"] },
      { t: "launch", kind: "agent", ws: "wsA1" },
      { t: "launch", kind: "agent", ws: "wsB1" },
      { t: "catalog", service: "svc-mail", bundle: "core", refresh: false },
      { t: "catalog", service: "svc-mail", bundle: "extra", refresh: true },
      { t: "assign", project: "prj-a", entries: ["bundle:core"] },
      { t: "assign", project: "prj-b", entries: ["svc-api", "svc-mail"] },
      { t: "catalog", service: "svc-mail", bundle: "core", refresh: true },
    ];
    for (const [i, step] of steps.entries()) {
      w.run(step, i);
      await settleManual(w);
    }
  });
  assert.deepEqual(found, []);
  assert.deepEqual(gotServices(w, "prj-a", 3), ["svc-api svc-git", "svc-api svc-git", "svc-api svc-git svc-mail"]);
  assert.deepEqual(gotServices(w, "prj-b", 3), ["svc-api", "svc-api", "svc-api svc-mail"]);
});

/** What the first launches of the project got: the services of each one's session. */
function gotServices(w: World, project: string, launches: number): Array<string | undefined> {
  return w.launches
    .filter((l) => l.project === project)
    .slice(0, launches)
    .map((l) => w.sessions.find((s) => l.env!.AGENT_VAULT_PROXY?.includes(s.token))?.services.join(" "));
}

/** svc-mail in bundle extra, where it starts, taken away or granted again; the plugin reads the list after it. */
const TOGGLE_MAIL: ModelEvent = { t: "catalog", service: "svc-mail", bundle: "extra", refresh: true };
const ONLY_API: ModelEvent = { t: "assign", project: "prj-a", entries: ["svc-api"] };
const API_AND_MAIL: ModelEvent = { t: "assign", project: "prj-a", entries: ["svc-api", "svc-mail"] };
const LAUNCH_A: ModelEvent = { t: "launch", kind: "agent", ws: "wsA1" };

/** Runs the events one after another, each once the one before has settled. */
async function oneByOne(w: World, steps: ModelEvent[]): Promise<void> {
  for (const [i, step] of steps.entries()) {
    w.run(step, i);
    await settleManual(w);
  }
}

for (const { what, steps } of [
  { what: "granted since the session was asked for", steps: [API_AND_MAIL] },
  { what: "taken away and granted again since", steps: [API_AND_MAIL, TOGGLE_MAIL, TOGGLE_MAIL] },
]) {
  const before = [ONLY_API, TOGGLE_MAIL, LAUNCH_A, TOGGLE_MAIL];

  test(`example: a service granted when it was assigned comes with the next launch, ${what}`, async () => {
    let w!: World;
    const found = await example(["S2-latest"], async (world) => {
      w = world;
      await oneByOne(w, [...before, ...steps]);
    });
    assert.deepEqual(found, []);
    assert.deepEqual(gotServices(w, "prj-a", 2), ["svc-api", "svc-api svc-mail"]);
  });

  test(`example: S2-latest reports a plugin that forgets a service granted when it was assigned, ${what}`, async (t) => {
    const real = SessionManager.prototype.revokeChanged;
    t.mock.method(
      SessionManager.prototype,
      "revokeChanged",
      function (this: SessionManager, ...args: Parameters<typeof real>) {
        const changed = real.apply(this, args);
        for (const state of this["projects"].values()) void state.queue.run(() => void (state.due = []));
        return changed;
      },
    );
    const found = await example(["S2-latest"], (w) => oneByOne(w, [...before, ...steps]));
    assert.deepEqual(
      found.map((v) => v.message),
      ["launch #2 after everything settled got session #1 without svc-mail, assigned in the settings"],
    );
  });
}

test("example: a service switched off and on again before the plugin read the settings is no change of the assignment", async () => {
  // svc-mail is assigned while it is taken away, then granted again; the saves without and with it are read as one, so
  // the plugin sees no change and the next launch does not wait. S2-latest failed here while it judged by the last save.
  let w!: World;
  const found = await example(["S2-latest", "S5-renew"], async (world) => {
    w = world;
    await oneByOne(w, [ONLY_API, LAUNCH_A, TOGGLE_MAIL, API_AND_MAIL, TOGGLE_MAIL]);
    w.run(ONLY_API, 5);
    w.run(API_AND_MAIL, 6);
  });
  assert.deepEqual(found, []);
  assert.deepEqual(gotServices(w, "prj-a", 3), ["svc-api", "svc-api", "svc-api svc-mail"]);
});

test("example: an assignment saved while a session is prepared counts from the project's turn after it", async () => {
  // A launch waits for the service list; svc-mail is assigned; the session is asked for with what was assigned before.
  // svc-mail is taken away before that session arrives, and granted again after the change had its turn. S2-latest
  // failed here while it took the change as in the session, which was asked for after the save.
  let w!: World;
  const found = await example(["S2-latest", "S5-renew"], async (world, pacer) => {
    w = world;
    w.run(ONLY_API, 0);
    pacer.hold(CATALOG_ANSWER);
    await w.quiet();
    w.run(LAUNCH_A, 1);
    await waitUntil(w, () => pacer.waiting(CATALOG_ANSWER) > 0);
    w.run(API_AND_MAIL, 2);
    await w.quiet();
    pacer.hold(CREATE_ANSWER);
    pacer.release(CATALOG_ANSWER);
    await waitUntil(w, () => pacer.waiting(CREATE_ANSWER) > 0);
    w.run(TOGGLE_MAIL, 3);
    await waitUntil(w, () => w.refreshes.at(-1)!.end !== null);
    pacer.release(CREATE_ANSWER);
    await settleManual(w);
    await oneByOne(w, [TOGGLE_MAIL]);
  });
  assert.deepEqual(found, []);
  assert.deepEqual(gotServices(w, "prj-a", 3), ["svc-api", "svc-api", "svc-api svc-mail"]);
});

test("example: a service list read only after a launch says nothing about that launch", async () => {
  // svc-mail is assigned while granted, taken away, and granted again without a read of the list. The launch in prj-a
  // gets the session it can have; the one in prj-b reads the list, by then older than a minute.
  const found = await example(["S2-latest"], async (w) => {
    await oneByOne(w, [ONLY_API, LAUNCH_A, API_AND_MAIL, TOGGLE_MAIL]);
    await oneByOne(w, [
      { t: "catalog", service: "svc-mail", bundle: "extra", refresh: false },
      { t: "time", minutes: 6 },
    ]);
  });
  assert.deepEqual(found, []);
});

test("example: a stop that runs out of time says so", async () => {
  // A session is being created (answer held) when the plugin stops; the stop's time runs out
  // first. Paseo ends the plugin then; the log must say that sessions may stay active.
  const found = await example(["S1-stop", "S1"], async (w, pacer) => {
    await launchUnderWay(w, pacer);
    pacer.hold(STOP_BUDGET);
    w.run({ t: "stop", short: true }, 1);
    const op = lastOp(w);
    await waitUntil(w, () => pacer.waiting(STOP_BUDGET) > 0);
    pacer.release(STOP_BUDGET);
    await waitUntil(w, () => op.end !== null);
    pacer.release(CREATE_ANSWER);
  });
  assert.deepEqual(found, []);
});

test("example: a stop that ran out of time ends the session a start still asks for afterwards", async () => {
  // The start has not read the services yet when the plugin stops, and asks for its session once the stop's time has run out.
  const found = await example(["S1-over", "S1"], async (w, pacer) => {
    pacer.hold(CATALOG_ANSWER);
    w.run({ t: "launch", kind: "agent", ws: "wsA1" }, 0);
    await waitUntil(w, () => pacer.waiting(CATALOG_ANSWER) > 0);
    pacer.hold(STOP_BUDGET);
    w.run({ t: "stop", short: true }, 1);
    const op = lastOp(w);
    await waitUntil(w, () => pacer.waiting(STOP_BUDGET) > 0);
    pacer.release(STOP_BUDGET);
    await waitUntil(w, () => op.end !== null);
    pacer.release(CATALOG_ANSWER);
    await settleManual(w);
    const [session] = w.sessions;
    assert.ok(session && session.asked > op.end!, "asked for after the stop's end");
    assert.ok(session.revoked !== null, "and ended by it all the same");
  });
  assert.deepEqual(found, []);
});

test("example: a stop that ended within its time is no excuse for a session asked for and revoked after it", async () => {
  // Added by hand: the plugin asks for none by then. Before, S1-over took every stop as an excuse, however long over.
  const found = await example(["S1-over"], async (w) => {
    w.run({ t: "launch", kind: "agent", ws: "wsA1" }, 0);
    await settleManual(w);
    w.run({ t: "stop" }, 1);
    await settleManual(w);
    const { end } = lastOp(w);
    const [session] = w.sessions;
    assert.ok(session && end !== null, "the stop is over");
    const later = { n: 2, id: "later", token: "later", asked: end + 1, created: end + 2, delivered: end + 3 };
    w.sessions.push({ ...session, ...later, revokeAsked: end + 4, revoked: end + 5 });
  });
  assert.deepEqual(
    found.map(({ inv }) => inv),
    ["S1-over"],
  );
});

test("example: a panel revoke does not hold up launches in other projects", async () => {
  // prj-b has a session; prj-a's session request hangs at Infisical; prj-a and prj-c are revoked
  // from the panel. A launch in prj-b must not wait for any of that.
  const pacer = new ManualPacer();
  const w = new World(mocks, pacer, EXAMPLE_CONFIG);
  try {
    w.start();
    await settleManual(w);
    w.run({ t: "launch", kind: "agent", ws: "wsB1" }, 0);
    await settleManual(w);
    await launchUnderWay(w, pacer);
    w.run({ t: "revoke", project: "prj-a" }, 2);
    w.run({ t: "revoke", project: "prj-c" }, 3);
    w.run({ t: "launch", kind: "agent", ws: "wsB1" }, 4);
    const launch = w.launches.at(-1)!;
    // Waits for the launch itself, not for a fixed time: on a busy machine it may take longer than any such time.
    await waitUntil(w, () => launch.end !== null).catch(() => assert.fail("the launch in prj-b waited for prj-a"));
    assert.ok(launch.env?.AGENT_VAULT_PROXY, "and got its session");
    pacer.release(CREATE_ANSWER);
    await settleManual(w);
    assert.deepEqual(w.check(new Set(ALL_INVARIANTS)), []);
    w.run({ t: "stop" }, 5);
    await settleManual(w);
  } finally {
    w.dispose();
  }
});

/*
 * Cases from the final review. Each failed before its fix.
 */

test("example: a session kept for entries written another way is revoked when a service leaves the bundle", async () => {
  // prj-a gets svc-api and svc-git as single entries, which are all of bundle core, and a session;
  // the entries are written as the whole bundle core (same services, so the session is kept); then
  // svc-api leaves bundle core and the panel refreshes. Before the fix, the session was checked
  // against the entries it was fetched for, still reached svc-api and stayed active.
  const found = await example(["S7", "S1-over"], async (w) => {
    w.run({ t: "assign", project: "prj-a", entries: ["svc-api", "svc-git"] }, 0);
    await settleManual(w);
    w.run({ t: "launch", kind: "agent", ws: "wsA1" }, 1);
    await settleManual(w);
    w.run({ t: "reexpress", project: "prj-a", pick: 0 }, 2);
    await settleManual(w);
    assert.deepEqual(w.h.settings().assignments["prj-a"], ["bundle:core"]);
    assert.equal(w.sessions.filter((s) => s.revoked === null).length, 1, "the session is kept");
    w.run({ t: "catalog", service: "svc-api", bundle: "core", refresh: true }, 3);
  });
  assert.deepEqual(found, []);
});

test("example: a session request without an answer before a stop is looked for at the stop", async () => {
  // A launch's session request goes through, its answer is lost; then the plugin stops. Before the
  // fix, the stop dropped the pending check: the session stayed active and the log said nothing.
  const found = await example(["S1-lost"], async (w, pacer) => {
    pacer.hold(CREATE_REQUEST);
    w.run({ t: "launch", kind: "agent", ws: "wsA1" }, 0);
    await waitUntil(w, () => pacer.waiting(CREATE_REQUEST) > 0);
    w.run({ t: "glitch", mock: "A", n: 1, lost: true }, 1);
    pacer.release(CREATE_REQUEST);
    await settleManual(w);
    assert.equal(w.sessions.filter((s) => s.lost).length, 1, "Infisical created the session");
    w.run({ t: "stop" }, 2);
  });
  assert.deepEqual(found, []);
});

test("example: a session request without an answer at a stop that overtakes a connection change is not left to the next start", async () => {
  // A launch's session request waits; the connection changes to another identity (the change waits
  // for the launch) and the plugin stops, with too little time. The session request goes through,
  // its answer is lost, and so is the answer to the stop's check for leftovers. Before the fix, the
  // log said the next start's check revokes the session, but the next start uses the new
  // connection, which cannot see it: it stayed active and the log did not say so.
  const found = await example(["S1-lost", "S1-stop", "S1"], async (w, pacer) => {
    pacer.hold(CREATE_REQUEST);
    w.run({ t: "launch", kind: "agent", ws: "wsA1" }, 0);
    await waitUntil(w, () => pacer.waiting(CREATE_REQUEST) > 0);
    w.run({ t: "connection", to: "A-other", pick: 0 }, 1);
    await w.quiet();
    pacer.hold(STOP_BUDGET);
    pacer.hold(LIST_SESSIONS_ANSWER);
    w.run({ t: "stop", short: true }, 2);
    const op = lastOp(w);
    w.run({ t: "glitch", mock: "A", n: 2, lost: true }, 3);
    pacer.release(CREATE_REQUEST);
    await waitUntil(w, () => pacer.waiting(LIST_SESSIONS_ANSWER) > 0 && pacer.waiting(STOP_BUDGET) > 0);
    assert.equal(w.sessions.filter((s) => s.lost).length, 1, "Infisical created the session");
    pacer.release(STOP_BUDGET);
    await waitUntil(w, () => op.end !== null);
    pacer.release(LIST_SESSIONS_ANSWER);
    await settleManual(w);
    const claims = w.logs.filter((l) => /next start's check for leftovers revokes/.test(l));
    assert.deepEqual(claims, [], "the log leaves nothing to the next start, which uses the new connection");
  });
  assert.deepEqual(found, []);
});

test("example: a session request without an answer before a stop that cannot read the settings in its share may stay, and the log says so", async () => {
  // A launch's session request goes through, its answer is lost; then the plugin stops with too
  // little time, and its read of the settings runs out of its share. The stop cannot tell whether
  // the next start uses this connection, so it leaves nothing to it and the log says the sessions
  // of the connection in use at the stop may stay active until they expire (P5). Before the model
  // knew this case, S1-lost excused only a replaced connection and failed here.
  let line: string[] = [];
  const found = await example(["S1-lost"], async (w, pacer) => {
    pacer.hold(CREATE_REQUEST);
    w.run({ t: "launch", kind: "agent", ws: "wsA1" }, 0);
    await waitUntil(w, () => pacer.waiting(CREATE_REQUEST) > 0);
    w.run({ t: "glitch", mock: "A", n: 1, lost: true }, 1);
    pacer.release(CREATE_REQUEST);
    await settleManual(w);
    assert.equal(w.sessions.filter((s) => s.lost).length, 1, "Infisical created the session");
    pacer.hold(STOP_BUDGET);
    pacer.hold(LIST_SESSIONS_ANSWER);
    w.run({ t: "stop", short: true, readShort: true }, 2);
    const op = lastOp(w);
    await waitUntil(w, () => pacer.waiting(LIST_SESSIONS_ANSWER) > 0 && pacer.waiting(STOP_BUDGET) > 0);
    pacer.release(STOP_BUDGET);
    await waitUntil(w, () => op.end !== null);
    pacer.release(LIST_SESSIONS_ANSWER);
    await settleManual(w);
    line = w.logs.filter((l) => /connection in use at the stop .*may stay active until they expire/.test(l));
  });
  assert.equal(line.length, 1, "the stop's log says the sessions of the connection in use may stay");
  assert.deepEqual(found, []);
});

test("example: a session request without an answer at a stop that overtakes a connection change and cannot read the settings in its share may stay, and the log says so", async () => {
  // As the two examples above together: a launch's session request waits, the connection changes to
  // another identity (the change waits for the launch), and the plugin stops with too little time;
  // its read of the settings runs out of its share. The session request goes through, its answer is
  // lost, and so is the answer to the stop's check for leftovers. The stop cannot tell that the
  // change was saved, so it retires no client and the log says the sessions of the connection in use
  // at the stop may stay active until they expire; the next start uses the new connection, which
  // cannot see the session. Before the model knew this case, S1-lost took only a retired client as
  // replaced and failed here after the restart (seed -1157612752).
  let line: string[] = [];
  const found = await example(["S1-lost", "S1-stop", "S1"], async (w, pacer) => {
    pacer.hold(CREATE_REQUEST);
    w.run({ t: "launch", kind: "agent", ws: "wsA1" }, 0);
    await waitUntil(w, () => pacer.waiting(CREATE_REQUEST) > 0);
    w.run({ t: "connection", to: "A-other", pick: 0 }, 1);
    await w.quiet();
    pacer.hold(STOP_BUDGET);
    pacer.hold(LIST_SESSIONS_ANSWER);
    w.run({ t: "stop", short: true, readShort: true }, 2);
    const op = lastOp(w);
    w.run({ t: "glitch", mock: "A", n: 2, lost: true }, 3);
    pacer.release(CREATE_REQUEST);
    await waitUntil(w, () => pacer.waiting(LIST_SESSIONS_ANSWER) > 0 && pacer.waiting(STOP_BUDGET) > 0);
    assert.equal(w.sessions.filter((s) => s.lost).length, 1, "Infisical created the session");
    pacer.release(STOP_BUDGET);
    await waitUntil(w, () => op.end !== null);
    pacer.release(LIST_SESSIONS_ANSWER);
    await settleManual(w);
    line = w.logs.filter((l) => /connection in use at the stop .*may stay active until they expire/.test(l));
  });
  assert.equal(line.length, 1, "the stop's log says the sessions of the connection in use may stay");
  assert.deepEqual(found, []);
});

test("example: a session request without an answer at a stop that overtakes a connection change is not excused when the connection changes back before the next start", async () => {
  // As the example above, but after the stop the connection changes back to the one in use at the
  // stop, so the next start uses it again: it was not replaced, and its lost session must not be
  // excused as one of a replaced connection; the next start's check for leftovers revokes it. Before
  // the fix, S1-lost judged by the settings saved at the stop and excused it, so a plugin whose next
  // start left it active went unnoticed.
  const found = await example(["S1-lost"], async (w, pacer) => {
    pacer.hold(CREATE_REQUEST);
    w.run({ t: "launch", kind: "agent", ws: "wsA1" }, 0);
    await waitUntil(w, () => pacer.waiting(CREATE_REQUEST) > 0);
    w.run({ t: "connection", to: "A-other", pick: 0 }, 1);
    await w.quiet();
    pacer.hold(STOP_BUDGET);
    pacer.hold(LIST_SESSIONS_ANSWER);
    w.run({ t: "stop", short: true, readShort: true }, 2);
    const op = lastOp(w);
    w.run({ t: "glitch", mock: "A", n: 2, lost: true }, 3);
    pacer.release(CREATE_REQUEST);
    await waitUntil(w, () => pacer.waiting(LIST_SESSIONS_ANSWER) > 0 && pacer.waiting(STOP_BUDGET) > 0);
    assert.equal(w.sessions.filter((s) => s.lost).length, 1, "Infisical created the session");
    pacer.release(STOP_BUDGET);
    await waitUntil(w, () => op.end !== null);
    pacer.release(LIST_SESSIONS_ANSWER);
    await settleManual(w);
    w.run({ t: "connection", to: "A", pick: 0 }, 4);
  });
  assert.deepEqual(found, []);
});
