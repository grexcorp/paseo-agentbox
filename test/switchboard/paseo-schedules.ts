// How Paseo answers `schedule create`, `schedule ls` and `schedule delete` with `--json`, on schedules kept in a plain
// object, shared by the in-process fake (`inProcessPaseo` in fake-paseo.ts) and the
// fixture program test/fixtures/paseo-cli.mjs (its behaviour `paseo`), so the contract test of the CLI seam
// (test/sb-cli-contract.test.ts) runs the same Paseo in the test process and in a started program. The executable fake
// of fake-paseo.ts (`installFakePaseo`) still keeps a copy of its own in its script, until it goes. What it mirrors
// of Paseo, with the source lines, stands in fake-paseo.ts. The fixture runs this file with Node's own type
// stripping, outside the test runner: no imports, only syntax Node can strip.

/**
 * One schedule as the fakes keep it: the fields of Paseo's `ScheduleRow` that `ls` prints (plus the prompt, which
 * Paseo's `ls` leaves out), the working directory its runs start in, and its expiry.
 */
export interface KeptSchedule {
  id: string;
  name: string | null;
  cadence: string;
  target: string;
  status: "active" | "paused" | "completed";
  nextRunAt: string | null;
  lastRunAt: string | null;
  prompt: string;
  /** The working directory; neither `ls` nor the plugin reads it, tests tell a schedule's project by it. */
  cwd: string;
  /** When Paseo completes it, from the CLI's start and `--expires-in`. */
  expiresAt: string | null;
}

/** Paseo's schedules, and how many creates made one (each new ID counts on from it). */
export interface PaseoSchedules {
  schedules: KeptSchedule[];
  counter: number;
}

/** What the CLI gave: its exit code and both outputs. */
export interface PaseoOutput {
  code: number;
  stdout: string;
  stderr: string;
}

const LS_FIELDS = ["id", "name", "cadence", "target", "status", "nextRunAt", "lastRunAt", "prompt"] as const;

/** Paseo's error shape on the error output, exit code 1. */
export function paseoFailure(code: string): PaseoOutput {
  return { code: 1, stdout: "", stderr: JSON.stringify({ error: { code, message: "failed" } }) };
}

function value(argv: readonly string[], flag: string): string | undefined {
  const end = argv.indexOf("--");
  const i = argv.indexOf(flag);
  return i >= 0 && (end < 0 || i < end) ? argv[i + 1] : undefined;
}

/**
 * Paseo carries out `paseo <argv>` on `state`, the CLI having started at `startedAt` (an ISO time): `create` adds a
 * schedule and prints its row with a new ID, `ls` prints every row that targets a new agent, `delete` removes the
 * schedule (an unknown ID too) and prints `{ id, status: "deleted" }`; anything else fails with `UNKNOWN`.
 */
export function carryOutAsPaseo(state: PaseoSchedules, argv: readonly string[], startedAt: string): PaseoOutput {
  const sub = argv[0] === "schedule" ? argv[1] : "other";
  if (sub === "create") {
    state.counter++;
    const id = (0xa0000000 + state.counter).toString(16);
    const tz = value(argv, "--timezone");
    const seconds = /^(\d+)s$/.exec(value(argv, "--expires-in") ?? "")?.[1];
    const row: KeptSchedule = {
      id,
      name: value(argv, "--name")?.trim() || null,
      cadence: `cron:${value(argv, "--cron")}${tz ? ` (${tz})` : ""}`,
      target: `new-agent:${value(argv, "--provider")}`,
      status: "active",
      nextRunAt: "2026-12-06T09:00:00.000Z",
      lastRunAt: null,
      prompt: argv[argv.length - 1]!.trim(),
      cwd: value(argv, "--cwd") ?? "",
      expiresAt: seconds === undefined ? null : new Date(Date.parse(startedAt) + Number(seconds) * 1000).toISOString(),
    };
    state.schedules.push(row);
    const { prompt: _p, cwd: _c, expiresAt: _e, ...printed } = row;
    return { code: 0, stdout: `${JSON.stringify(printed, null, 2)}\n`, stderr: "" };
  }
  if (sub === "ls") {
    const shown = argv.includes("--all")
      ? state.schedules
      : state.schedules.filter((s) => s.target.startsWith("new-agent:"));
    const rows = shown.map((s) => Object.fromEntries(LS_FIELDS.map((k) => [k, s[k]])));
    return { code: 0, stdout: `${JSON.stringify(rows, null, 2)}\n`, stderr: "" };
  }
  if (sub === "delete") {
    const i = state.schedules.findIndex((s) => s.id === argv[2]);
    if (i >= 0) state.schedules.splice(i, 1);
    return { code: 0, stdout: `${JSON.stringify({ id: argv[2], status: "deleted" })}\n`, stderr: "" };
  }
  return paseoFailure("UNKNOWN");
}
