// The fake `paseo` CLI for the Switchboard part's tests, inside the test process: `inProcessPaseo` takes the place of
// the real runner (`runInGroup`) in `PaseoCli`, in the same form, and keeps Paseo's schedules in memory, answering
// as test/switchboard/paseo-schedules.ts says. `fakePaseo` steers it with a plan per subcommand and is what the
// part's harness opens the part with when a test names no runner, so no test starts a program for Paseo's
// behaviour. test/sb-cli-contract.test.ts holds the in-process fake to the real runner.
//
// What blocker tests rely on, as in Paseo 0.18.2 (CLI = `packages/cli/src/commands/schedule/`,
// daemon = `packages/server/src/server/`):
// - Name and prompt: `create` keeps both trimmed at both ends and otherwise as given; a blank name is
//   none (CLI shared.ts:159 and :236 in `parseScheduleCreateInput`; daemon schedule/service.ts:68-89
//   `trimOptionalName`, `normalizePrompt`, used at :359-366). Every `create` makes a new schedule,
//   whatever its name (CLI create.ts:55 calls the daemon's plain `create`, not the MCP tools'
//   `createOrReplace`).
// - The list: `ls` prints every schedule that targets a new agent in one answer, unpaged, in
//   creation order (CLI ls.ts:18-24; daemon session/schedule/schedule-session.ts:97-110,
//   schedule/store.ts:142-171).
// - A create the CLI gave up on: the daemon carries it out all the same; nothing cancels it when the
//   CLI goes away (schedule-session.ts:67-95). `carryOut` and `created-then` stand in for that.
// - A delete answers `{ id, status: "deleted" }`, for an unknown ID too (CLI delete.ts:30-41; daemon
//   schedule/store.ts:257 removes the file with `force`).
import { allowedVariables, type GroupRunEnd, type GroupRunner } from "../../server/child-run";
import {
  carryOutAsPaseo,
  paseoFailure,
  type KeptSchedule,
  type PaseoOutput,
  type PaseoSchedules,
} from "./paseo-schedules";

/** How `fakePaseo` answers one subcommand, chosen when the call begins. */
export type CliAnswer =
  /**
   * As Paseo: `create` adds a schedule and prints its row with a new ID, `ls` prints every row, `delete` removes the
   * schedule (an unknown ID too) and prints `{ id, status: "deleted" }`.
   */
  | { kind: "paseo" }
  /** Prints `stdout` and `stderr` as given and exits with `code`, without effect. */
  | { kind: "exit"; code: number; stdout?: string; stderr?: string }
  /** Never answers and never exits by itself. */
  | { kind: "hang" }
  /** Prints `bytes` bytes of output and exits 0, without effect. */
  | { kind: "flood"; bytes: number }
  /** `create` only: adds the schedule as Paseo would, then fails as `then` says (exit 0 for "not-json" and "no-id"). */
  | { kind: "created-then"; then: "hang" | "not-json" | "no-id" | "exit" };

/** One schedule as the fake keeps it. */
export type ScheduleRow = KeptSchedule;

/** One call as the program would have got it: its arguments and its environment. */
export interface CliCall {
  argv: string[];
  env: Record<string, string>;
}

type Sub = "create" | "ls" | "delete";

/**
 * The fake `paseo` with a plan per subcommand, answering as Paseo until a test changes it with `answer`; its `runner`
 * goes into `PaseoCli`. A call carries out its effect when it begins and answers then (an `ls` prints the schedules
 * as they were at its start); `now` is the CLI's start time a schedule's expiry counts from.
 */
export function fakePaseo(now: () => string) {
  const plan: Record<Sub, CliAnswer> = { create: { kind: "paseo" }, ls: { kind: "paseo" }, delete: { kind: "paseo" } };
  const hang = () => new Promise<void>(() => undefined);
  const paseo = inProcessPaseo({
    now,
    begin: async (call) => {
      const sub = call.argv[0] === "schedule" ? (call.argv[1] as Sub) : null;
      const answer: CliAnswer = (sub !== null && plan[sub]) || { kind: "paseo" };
      if (answer.kind === "hang") return hang();
      if (answer.kind === "exit") {
        call.answer = { code: answer.code, stdout: answer.stdout ?? "", stderr: answer.stderr ?? "" };
        return;
      }
      if (answer.kind === "flood") {
        call.answer = { code: 0, stdout: "x".repeat(answer.bytes), stderr: "" };
        return;
      }
      const made = paseo.carryOut(call);
      call.answer = made;
      if (answer.kind !== "created-then") return;
      if (answer.then === "hang") return hang();
      const { id, ...row } = JSON.parse(made.stdout) as { id: string };
      if (answer.then === "not-json") call.answer = { code: 0, stdout: `Created schedule ${id}\n`, stderr: "" };
      else if (answer.then === "no-id") call.answer = { code: 0, stdout: `${JSON.stringify(row)}\n`, stderr: "" };
      else call.answer = paseoFailure("SCHEDULE_CREATE_FAILED");
    },
  });
  const find = (id: string) => paseo.schedules.findIndex((s) => s.id === id);
  return {
    /** The runner to hand to `PaseoCli` (`runner` option, or `PartOptions.runner`). */
    runner: paseo.runner,
    /** How the fake answers `schedule <sub>` from the next call on. */
    answer(sub: Sub, answer: CliAnswer) {
      plan[sub] = answer;
    },
    /** Paseo's schedules as the fake keeps them, with their prompts. */
    schedules: (): ScheduleRow[] => [...paseo.schedules],
    /** Adds a schedule to Paseo's, as the owner would in the app; returns its row. */
    add(row: Partial<ScheduleRow> & { id: string }): ScheduleRow {
      const full: ScheduleRow = {
        name: null,
        cadence: "cron:0 7 * * *",
        target: "new-agent:claude",
        status: "active",
        nextRunAt: "2026-12-06T07:00:00.000Z",
        lastRunAt: null,
        prompt: "The owner's own prompt, never for agents",
        cwd: "/projects/alpha",
        expiresAt: null,
        ...row,
      };
      paseo.schedules.push(full);
      return full;
    },
    /** Changes a schedule as Paseo would, for example to `status: "completed"`. */
    change(id: string, over: Partial<ScheduleRow>) {
      const i = find(id);
      if (i >= 0) paseo.schedules[i] = { ...paseo.schedules[i]!, ...over };
    },
    /** Removes a schedule behind the plugin's back, as a delete in the app would. */
    remove(id: string) {
      const i = find(id);
      if (i >= 0) paseo.schedules.splice(i, 1);
    },
    /** Every call so far, in order. */
    calls: (): CliCall[] => paseo.calls.map(({ argv, env }) => ({ argv, env })),
  };
}

export type FakePaseo = ReturnType<typeof fakePaseo>;

export type InProcessAnswer =
  /** As Paseo, like `{ kind: "paseo" }` above. */
  | "paseo"
  /** Fails with Paseo's error shape and exit code 1, without effect. */
  | "exit"
  /** `create` only: makes the schedule, then fails with exit code 1, like `created-then` "exit". */
  | "made-then-exit"
  /** Exits 0 and prints `{}`: JSON in the shape of no command's answer, without effect. */
  | "other-json"
  /** Exits 0 and prints text that is no JSON, without effect. */
  | "not-json"
  /** Prints more than the run reads of the output (its `maxBytes`), without effect. */
  | "flood"
  /** Prints this output as given and exits with its code; Paseo's effect, if any, was carried out before. */
  | PaseoOutput;

/** One `paseo` call of the in-process fake. */
export interface InProcessCall {
  argv: string[];
  /** The environment the program would have got: the allowed variables the daemon has set. */
  env: Record<string, string>;
  answer: InProcessAnswer;
  /** The part's time limit for the call, from the run's deadline. */
  timeoutMs: number;
  /** The run was ended first (its deadline, or the runner's cancel at the stop): the CLI gave up; Paseo may still carry it out. */
  killed: boolean;
  /** Paseo carried the call out (or refused it); it has no further effect. */
  done: boolean;
  /** When the CLI started, on the fake's clock: the CLI sets a schedule's expiry from it. */
  startedAt: string;
}

/**
 * The fake `paseo` inside the test process, for tests that must decide when each CLI call answers: its `runner` goes
 * into `PaseoCli`'s `runner` option in place of `runInGroup`, in the same form, and it keeps Paseo's schedules in
 * memory, answering as `carryOutAsPaseo` (test/switchboard/paseo-schedules.ts) says. `begin` is called as each call
 * starts (after `call.answer` may be set by it) and resolves when the call is to answer. A run ends as the real one
 * does: at its deadline (`timeout`), with more output than it reads (`tooMuchOutput`), or by its cancel
 * (`cancelled`); a call ended first is killed as far as the CLI goes, and Paseo carries it out when it is released, or
 * when `carryOut` is called. test/sb-cli-contract.test.ts holds it to the real runner.
 */
export function inProcessPaseo(hooks: { now(): string; begin(call: InProcessCall): Promise<void> }) {
  const state: PaseoSchedules = { schedules: [], counter: 0 };
  const calls: InProcessCall[] = [];

  /** Paseo carries the call out once; its output and exit code. */
  function carryOut(call: InProcessCall): PaseoOutput {
    const sub = call.argv[0] === "schedule" ? call.argv[1] : "other";
    if (typeof call.answer === "object") {
      call.done = true;
      return call.answer;
    }
    if (call.done || call.answer === "exit") {
      call.done = true;
      return paseoFailure("SCHEDULE_FAILED");
    }
    call.done = true;
    if (call.answer === "other-json") return { code: 0, stdout: "{}\n", stderr: "" };
    if (call.answer === "not-json") return { code: 0, stdout: "Created schedule\n", stderr: "" };
    if (call.answer === "flood") return { code: 0, stdout: "x".repeat(MAX_FLOOD), stderr: "" };
    const output = carryOutAsPaseo(state, call.argv, call.startedAt);
    if (sub === "create" && call.answer === "made-then-exit") return paseoFailure("SCHEDULE_CREATE_FAILED");
    return output;
  }

  const runner: GroupRunner = (spec) => {
    const call: InProcessCall = {
      argv: [...spec.argv],
      env: allowedVariables(spec.daemonEnv, spec.allowedEnv),
      answer: "paseo",
      // The limit the runner started the call's deadline with.
      timeoutMs: spec.deadline.ms,
      killed: false,
      done: false,
      startedAt: hooks.now(),
    };
    calls.push(call);
    let end: (how: GroupRunEnd) => void = () => {};
    let ended = false;
    let over = () => {};
    const done = new Promise<void>((resolve) => (over = resolve));
    const result = new Promise<GroupRunEnd>((resolve) => {
      end = (how) => {
        if (ended) return;
        ended = true;
        if (how.kind === "timeout" || how.kind === "cancelled") call.killed = true;
        over();
        resolve(how);
      };
    });
    // As the real run: it ends at its deadline whatever the call does.
    spec.deadline.run(Infinity, () => done).catch(() => end({ kind: "timeout" }));
    void hooks.begin(call).then(() => {
      const output = carryOut(call);
      if (ended) return;
      const read = (text: string) => (spec.stderr ? Buffer.byteLength(text) : 0);
      if (Buffer.byteLength(output.stdout) > spec.maxBytes || read(output.stderr) > spec.maxBytes)
        end({ kind: "tooMuchOutput" });
      else end({ kind: "exit", code: output.code, signal: null, stdout: output.stdout, stderr: output.stderr });
    });
    return { result, cancel: () => end({ kind: "cancelled" }) };
  };

  return {
    /** Paseo's schedules, with their prompts and expiry. */
    schedules: state.schedules,
    /** Every call so far, in order. */
    calls,
    /** Paseo carries out a call the CLI gave up on, now. */
    carryOut,
    /** As Paseo once time passed: every schedule whose expiry is at or before `now` is completed. */
    expire(now: string) {
      for (const s of state.schedules)
        if (s.expiresAt !== null && Date.parse(s.expiresAt) <= Date.parse(now)) s.status = "completed";
    },
    /** The runner to hand to `PaseoCli` (`runner` option) in place of `runInGroup`. */
    runner,
  };
}

/** The output a "flood" answer prints: more than `CLI_LIMITS` reads of it. */
const MAX_FLOOD = 2 * 1024 * 1024;

export type InProcessPaseo = ReturnType<typeof inProcessPaseo>;
