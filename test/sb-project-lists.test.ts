// Paseo's project list has no cap, so the part's reads look a project up in it through a map made once, never by a
// walk of the list per item (docs/classes/more-than-linear-work.md). The pair
// notes have their own test (SN7 in `sb-pair-notes.test.ts`); these are the threads screen, the agent instructions
// and the schedule list.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DataFolder } from "../server/data-dir";
import { instructionsFor } from "../server/switchboard/instructions";
import { THREAD_KEY, newMark, sealThread } from "../server/switchboard/keys";
import type { PaseoProject, Reads } from "../server/switchboard/reads";
import { RUN_RECORD_KEY } from "../server/switchboard/run-decision";
import { readScheduleList } from "../server/switchboard/schedule-list";
import { RECENT_RUNS } from "../shared/switchboard/rpc";
import { MAX_THREADS, ThreadState } from "../server/switchboard/thread-state";
import { readThreads } from "../server/switchboard/threads";
import { MAX_LIST, settingsSchema } from "../shared/switchboard/settings";
import { costsOnePassMore, linearOnLongList, type Sizes } from "./linear-cost";
import { fakeReads } from "./switchboard/fake-reads";

/**
 * Paseo's project list grown to `n` projects; none of them is one a test looks up but the last, so a walk reads to its
 * end. Every tenth has the ID of the one before (the lookups keep the first of an ID), and every second shares one
 * display name, so a lookup by name meets a bucket of half the list.
 */
const listed = (n: number): PaseoProject[] =>
  Array.from(
    { length: n },
    (_, i) =>
      ({
        projectId: `prj_listed_${i % 10 === 9 ? i - 1 : i}`,
        projectDisplayName: i % 2 === 0 ? "Listed" : `Listed ${i}`,
        projectRootPath: `/projects/listed-${i}`,
      }) as unknown as PaseoProject,
  );

const LONG = 50_000;
const SECRET = Buffer.alloc(32, 7);
const NOW = new Date("2026-12-04T08:30:00.000Z");

/** One pass over the long list, as the map the reads make: each project by its ID once. */
const onePass = (projects: readonly PaseoProject[]) => () => new Map(projects.map((p) => [p.projectId, p])).size;

/*
 * Input shapes of the threads screen's and the agent instructions' tests (docs/classes/more-than-linear-work.md):
 * Paseo's projects grow (`listed`); the threads and the rules stand at their caps, which the server and the schema
 * hold. The hit at the end or missing: half the threads are from the last ID listed, the rest and every rule's
 * target from projects no list holds. Shared keys: half the threads from one project, every rule from one project, and
 * half of Paseo's projects under one name. Duplicates: every tenth project's ID twice (`listed`). Chains do not apply:
 * a thread and a rule refer to projects, not to another thread or rule.
 */

test("the threads screen looks each thread's two projects up through one map: the cap of threads against 50,000 projects", async () => {
  const data = new DataFolder(join(mkdtempSync(join(tmpdir(), "av-sb-lists-")), "data"), { land: (write) => write() });
  const threads = await ThreadState.open(data);
  const agents = Array.from({ length: MAX_THREADS }, (_, i) => {
    const id = `agent-${i}`;
    const fields = {
      v: 1 as const,
      fromAgent: "origin",
      fromProject: i % 2 === 0 ? `prj_listed_${LONG - 2}` : `prj_from_${i}`,
      toProject: `prj_to_${i}`,
      created: NOW.toISOString(),
      replies: 0,
    };
    return {
      agent: {
        id,
        title: null,
        status: "idle",
        archivedAt: null,
        metadata: { [THREAD_KEY]: sealThread(SECRET, id, fields) },
      },
    };
  });
  const reads = (projects: PaseoProject[]): Reads =>
    fakeReads({
      recentAgents: async () => ({ ok: true, value: agents as never }),
      projects: async () => ({ ok: true, value: projects }),
      agent: async () => ({ state: "unknown" }),
    });
  const [short, long] = [listed(1), listed(LONG)];
  const read = await readThreads(reads(long), SECRET, threads, NOW);
  assert.equal(read.length, MAX_THREADS);
  assert.equal(read.filter((row) => row.fromProject.name === "Listed").length, MAX_THREADS / 2);
  await costsOnePassMore("readThreads", {
    short: () => readThreads(reads(short), SECRET, threads, NOW),
    long: () => readThreads(reads(long), SECRET, threads, NOW),
    pass: onePass(long),
  });
});

test("the agent instructions look each rule's target up through one map: the cap of rules against 50,000 projects", async () => {
  const from = "prj_from";
  const values = settingsSchema.parse({
    stage2Enabled: true,
    listenAddress: "127.0.0.1",
    listenPort: 8787,
    pairs: Array.from({ length: MAX_LIST }, (_, i) => ({
      fromProject: from,
      toProject: `prj_to_${i}`,
      provider: "claude",
      model: "opus",
    })),
  });
  const [short, long] = [listed(1), listed(LONG)];
  // A rule into a project a message reaches counts, so its reply text is there even though Paseo lists none of the
  // other targets.
  const to0 = {
    projectId: "prj_to_0",
    projectDisplayName: "To 0",
    projectRootPath: "/projects/to-0",
  } as unknown as PaseoProject;
  assert.notEqual(instructionsFor(values, `prj_to_0`, [...long, to0]), null);
  await costsOnePassMore("instructionsFor", {
    short: () => instructionsFor(values, from, short),
    long: () => instructionsFor(values, from, long),
    pass: onePass(long),
  });
});

/**
 * The rule list holds at most `MAX_LIST` rules, which the settings' schema holds, so the rules grow up to it and not
 * past: `n` rules from one project, each to a project of its own, so each target is looked up by its name (the `named`
 * lookup runs), and the rules are checked against each other once per rule if a rule's check walks all rules. Paseo
 * lists the targets with every tenth one's ID on the one before it (so that target is in no list), and every second
 * under one shared name (a name no project has alone, so it reaches none): the others are named and reached.
 */
const toListed = (n: number) => ({
  values: settingsSchema.parse({
    stage2Enabled: true,
    listenAddress: "127.0.0.1",
    listenPort: 8787,
    pairs: Array.from({ length: n }, (_, i) => ({
      fromProject: "prj_from",
      toProject: `prj_to_${i}`,
      provider: "claude",
      model: "opus",
    })),
  }),
  projects: Array.from(
    { length: n },
    (_, i) =>
      ({
        projectId: `prj_to_${i % 10 === 9 ? i - 1 : i}`,
        projectDisplayName: i % 2 === 0 ? "To" : `To ${i}`,
        projectRootPath: `/projects/to-${i}`,
      }) as unknown as PaseoProject,
  ),
});

test("the agent instructions check each rule through one index of the rules, and name each listed target: 50, 160 and 500 rules (MAX_LIST), each to a project Paseo lists or none listed", () => {
  const { values, projects } = toListed(MAX_LIST);
  const told = instructionsFor(values, "prj_from", projects);
  assert.equal(told?.includes(`To ${MAX_LIST - 3}`), true);
  assert.equal(told?.includes(`To ${MAX_LIST - 1}`), false);
  // Without the targets listed, the check of the rules is most of the work; with them, each target's name is looked up.
  linearOnLongList(
    "instructionsFor, no target listed",
    "rules",
    { at: [50, 160, MAX_LIST], ceilingMs: 10 },
    toListed,
    ({ values }) => instructionsFor(values, "prj_from", []),
  );
  linearOnLongList(
    "instructionsFor, each target listed",
    "rules",
    { at: [50, 160, MAX_LIST], ceilingMs: 10 },
    toListed,
    ({ values, projects }) => instructionsFor(values, "prj_from", projects),
  );
});

/*
 * Input shapes of the schedule list's test (docs/classes/more-than-linear-work.md): Paseo's projects and its agents
 * (the runs) each grow in their own case against 10,000 schedules, about the most Paseo's list holds. The hit at the
 * end or missing: the rows' projects are none Paseo lists, and the runs of one bucket are those of the last schedule.
 * Shared keys: half of the runs are of that one schedule (its bucket keeps the newest few, the loop reads them all),
 * the others each of a schedule of its own. Duplicates: each run's schedule ID is on a run before it too. Chains do
 * not apply: a run refers to its schedule, not to another run.
 */
test("the schedule list looks each row's project up through one map: 10,000 agent schedules against 50,000 projects, and its runs in one pass: 50,000 runs", async () => {
  // About what Paseo's schedule list holds at the CLI's output limit (1 MiB) with rows of about 100 bytes.
  const rows = new Map(
    Array.from({ length: 10_000 }, (_, i) => {
      const id = `s${String(i).padStart(7, "0")}`;
      const name = `Report #${newMark(SECRET, `prj_gone_${i}`, new Date(NOW.getTime() + 86_400_000)).mark}`;
      return [
        id,
        {
          id,
          name,
          cron: "0 9 * * *",
          timezone: null,
          everyMs: null,
          status: "active",
          nextRunAt: null,
          lastRunAt: null,
        },
      ] as const;
    }),
  );
  // `n` runs, newest first: the first half of the last schedule, the rest each of a schedule in turn, every second
  // one done with nothing to report.
  const ids = [...rows.keys()];
  const runs = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      agent: {
        id: `run-${i}`,
        labels: { "paseo.schedule-id": i < n / 2 ? ids.at(-1)! : ids[i % ids.length]! },
        createdAt: new Date(NOW.getTime() - (i + 1) * 1000).toISOString(),
        metadata: i % 2 === 0 ? { [RUN_RECORD_KEY]: { outcome: "archived", at: NOW.toISOString() } } : {},
        status: "idle",
        archivedAt: null,
        title: null,
      },
      project: null,
    }));
  const [oneRun, longRuns] = [runs(1), runs(LONG)];
  const reads = (projects: PaseoProject[], agents: ReturnType<typeof runs>): Reads =>
    fakeReads({
      scheduleList: async () => ({ ok: true, rows }),
      recentAgents: async () => ({ ok: true, value: agents as never }),
      projects: async () => ({ ok: true, value: projects }),
    });
  const [short, long] = [listed(1), listed(LONG)];
  const read = await readScheduleList(reads(long, longRuns), SECRET, NOW);
  assert.equal(read.schedules.filter((s) => s.agent && s.project !== null).length, rows.size);
  assert.equal(read.schedules.at(-1)!.recent.length, RECENT_RUNS);
  assert.notEqual(read.schedules.at(-1)!.lastSilentAt, null);
  await costsOnePassMore("readScheduleList", {
    short: () => readScheduleList(reads(short, oneRun), SECRET, NOW),
    long: () => readScheduleList(reads(long, oneRun), SECRET, NOW),
    pass: onePass(long),
  });
  await costsOnePassMore("readScheduleList, runs", {
    short: () => readScheduleList(reads(short, oneRun), SECRET, NOW),
    long: () => readScheduleList(reads(short, longRuns), SECRET, NOW),
    pass: () => new Map(longRuns.map((r) => [r.agent.labels["paseo.schedule-id"], r])).size,
  });
});
