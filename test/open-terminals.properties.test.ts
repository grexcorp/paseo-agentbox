// S17: which terminals are still open, told from Paseo's lists alone (server/open-terminals.ts), against a Paseo that
// knows, over random starts, ends and answers.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { APPEARS_MS, OpenTerminals, type TerminalList } from "../server/open-terminals";
import { propertyOptions } from "./property";

const options = propertyOptions({ seed: 20261231, numRuns: 2_000 });
const PROJECTS = ["p1", "p2"];
const SESSIONS = ["s1", "s2", "s3"];

/** A Paseo with the terminals of one workspace, and what the plugin makes of its lists. */
function world() {
  let now = 0;
  let made = 0;
  const terminals = new OpenTerminals(() => now);
  /** Told of and not in Paseo's list yet, with the last moment it may come there. */
  const coming: Array<{ session: string | null; until: number }> = [];
  const open = new Map<string, string | null>();
  const list = (): TerminalList => ({ asked: terminals.asked(), ids: new Set(open.keys()) });
  const arrive = (at: number) => {
    const [one] = coming.splice(at % Math.max(1, coming.length), 1);
    if (one) open.set(`t${++made}`, one.session);
  };
  const projectOf = (session: string) => PROJECTS[SESSIONS.indexOf(session) % 2]!;
  return {
    list,
    listed: (answer: TerminalList) => terminals.listed("w", answer),
    begin: (session: string | null, before: TerminalList | null) => {
      const of = session === null ? null : { projectId: projectOf(session), sessionId: session };
      terminals.starts("w", of, before);
      coming.push({ session, until: now + APPEARS_MS - 1 });
    },
    arrive,
    lose: (at: number) => {
      // Paseo could not start it.
      coming.splice(at % Math.max(1, coming.length), 1);
    },
    close: (at: number) => {
      const id = [...open.keys()][at % Math.max(1, open.size)];
      if (id !== undefined) open.delete(id);
    },
    pass: (ms: number) => {
      now += ms;
      for (let i = coming.length - 1; i >= 0; i--) if (coming[i]!.until <= now) arrive(i);
    },
    terminals,
    /** Per project and session: how many there are, and how many the plugin counts. */
    counts: () =>
      SESSIONS.map((session) => ({
        session,
        there: [...open.values(), ...coming.map((one) => one.session)].filter((s) => s === session).length,
        counted: terminals.count(projectOf(session), (id) => id === session),
      })),
  };
}

const session = fc.constantFrom<string | null>(...SESSIONS, null);
const index = fc.nat(20);
const step = fc.oneof(
  fc.record({
    kind: fc.constant("begin" as const),
    session,
    before: fc.constantFrom("read", "read", "late", "unread"),
  }),
  fc.record({ kind: fc.constant("arrive" as const), index }),
  fc.record({ kind: fc.constant("lose" as const), index }),
  fc.record({ kind: fc.constant("close" as const), index }),
  fc.record({ kind: fc.constant("ask" as const) }),
  fc.record({ kind: fc.constant("answer" as const), index }),
  fc.record({ kind: fc.constant("pass" as const), ms: fc.constantFrom(1_000, 20_000, APPEARS_MS) }),
);

test("S17: no open terminal is ever left out of the count, whatever order starts, lists and closings come in", () => {
  fc.assert(
    fc.property(fc.array(step, { maxLength: 40 }), (steps) => {
      const w = world();
      const answers: TerminalList[] = [];
      for (const s of steps) {
        if (s.kind === "begin") {
          // A list from a while ago: others started or ended since.
          const late = answers.pop() ?? null;
          w.begin(s.session, s.before === "read" ? w.list() : s.before === "late" ? late : null);
        } else if (s.kind === "ask") answers.push(w.list());
        else if (s.kind === "answer") {
          const [answer] = answers.splice(s.index % Math.max(1, answers.length), 1);
          if (answer) w.listed(answer);
        } else if (s.kind === "pass") w.pass(s.ms);
        else w[s.kind](s.index);
        for (const { session: of, there, counted } of w.counts())
          assert.ok(counted >= there, `${of}: ${counted} < ${there}`);
      }
    }),
    options,
  );
});

test("S17: where each terminal was in a list before the next one started or it was closed, the count is exact", () => {
  fc.assert(
    fc.property(fc.array(step, { maxLength: 40 }), (steps) => {
      const w = world();
      for (const s of steps) {
        if (s.kind === "begin") {
          w.begin(s.session, w.list());
          w.arrive(0);
          w.listed(w.list());
        } else if (s.kind === "close") w.close(s.index);
      }
      w.listed(w.list());
      for (const { session: of, there, counted } of w.counts()) assert.equal(counted, there, of);
      const all = w.terminals;
      for (const project of PROJECTS) all.forget(project, () => true);
      assert.deepEqual(
        PROJECTS.flatMap((p) => [...all.sessions(p), ...all.workspacesOf(p)]),
        [],
      );
    }),
    options,
  );
});
