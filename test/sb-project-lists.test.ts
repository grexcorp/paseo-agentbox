// Paseo's project list has no cap, so the part's reads look a project up in it through a map made once, never by a
// walk of the list per item (CONTRIBUTING.md, "Known classes": more than linear work on lists from outside). The pair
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
import { readScheduleList } from "../server/switchboard/schedule-list";
import { MAX_THREADS, ThreadState } from "../server/switchboard/thread-state";
import { readThreads } from "../server/switchboard/threads";
import { MAX_LIST, settingsSchema } from "../shared/switchboard/settings";
import { costsOnePassMore } from "./linear-cost";
import { fakeReads } from "./switchboard/fake-reads";

/** Paseo's project list grown to `n` projects; none of them is one a test looks up, so a walk reads to its end. */
const listed = (n: number): PaseoProject[] =>
  Array.from(
    { length: n },
    (_, i) =>
      ({
        projectId: `prj_listed_${i}`,
        projectDisplayName: `Listed ${i}`,
        projectRootPath: `/projects/listed-${i}`,
      }) as unknown as PaseoProject,
  );

const LONG = 50_000;
const SECRET = Buffer.alloc(32, 7);
const NOW = new Date("2026-12-04T08:30:00.000Z");

/** One pass over the long list, as the map the reads make: each project by its ID once. */
const onePass = (projects: readonly PaseoProject[]) => () => new Map(projects.map((p) => [p.projectId, p])).size;

test("the threads screen looks each thread's two projects up through one map: the cap of threads against 50,000 projects", async () => {
  const data = new DataFolder(join(mkdtempSync(join(tmpdir(), "av-sb-lists-")), "data"), { land: (write) => write() });
  const threads = await ThreadState.open(data);
  const agents = Array.from({ length: MAX_THREADS }, (_, i) => {
    const id = `agent-${i}`;
    const fields = {
      v: 1 as const,
      fromAgent: "origin",
      fromProject: `prj_from_${i}`,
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
  assert.equal((await readThreads(reads(long), SECRET, threads, NOW)).length, MAX_THREADS);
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

test("the schedule list looks each row's project up through one map: 10,000 agent schedules against 50,000 projects", async () => {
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
  const reads = (projects: PaseoProject[]): Reads =>
    fakeReads({
      scheduleList: async () => ({ ok: true, rows }),
      recentAgents: async () => ({ ok: true, value: [] }),
      projects: async () => ({ ok: true, value: projects }),
    });
  const [short, long] = [listed(1), listed(LONG)];
  const read = await readScheduleList(reads(long), SECRET, NOW);
  assert.equal(read.schedules.filter((s) => s.agent && s.project !== null).length, rows.size);
  await costsOnePassMore("readScheduleList", {
    short: () => readScheduleList(reads(short), SECRET, NOW),
    long: () => readScheduleList(reads(long), SECRET, NOW),
    pass: onePass(long),
  });
});
