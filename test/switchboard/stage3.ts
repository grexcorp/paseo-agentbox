// Helpers shared by the stage-3 tests, ported from Switchboard's `test/stage3.ts` (its `clock` moved to `stage2.ts`):
// stage 2 on and listening, two projects with one agent each, the fake `paseo` first on the PATH of the part's CLI
// runner (or the in-process fake in its place), and requests to the three schedule endpoints.
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { agentSchedulesRpc, deleteAgentScheduleRpc, setTokenRpc } from "../../shared/switchboard/rpc";
import { inProcessPaseo, installFakePaseo, type CliCall, type FakePaseo, type InProcessAnswer } from "./fake-paseo";
import { createHost, wallAt, type FakeProject, type Host, type PartOptions } from "./harness";
import { REAL_CLOCK } from "../../server/time";
import { addRun } from "./runs";
import { NOW, TOKEN, addAgent, badgeOf, clock, freePort, listenOnFreePort, send, start } from "./stage2";

export const ALPHA: FakeProject = { projectId: "prj_aaaaaaaaaaaaaaaa", name: "Alpha", rootPath: "/projects/alpha" };
export const BETA: FakeProject = { projectId: "prj_bbbbbbbbbbbbbbbb", name: "Beta", rootPath: "/projects/beta" };

export const MINUTE = 60_000;
export const DAY = 24 * 60 * MINUTE;

/** The settings screen's two RPCs about agent schedules. */
export const LIST_RPC = agentSchedulesRpc.name;
export const DELETE_RPC = deleteAgentScheduleRpc.name;

export const PROMPT = "Check the build and report what changed.";
/** A request the default rules accept. */
export const VALID = {
  prompt: PROMPT,
  cron: "0 9 * * *",
  expiresIn: "7d",
  provider: "claude/sonnet",
  mode: "default",
  name: "Daily build check",
};
/** Stage 3 on for Alpha with Switchboard's defaults and one approved provider and mode. */
export const ALPHA_ON = {
  [ALPHA.projectId]: { enabled: true, allowed: [{ provider: "claude/sonnet", mode: "default" }] },
};
/** Stage 3 on for Beta as for Alpha. */
export const BETA_ON = {
  [BETA.projectId]: { enabled: true, allowed: [{ provider: "claude/sonnet", mode: "default" }] },
};

/** How `ready` starts the part beside the settings and its deps. */
export interface ReadyOptions {
  /** The fake host to start on: a new one by default, the same one for a restart on the same data. */
  host?: Host;
  /** The in-process fake `paseo` (`inProcessPaseo(…).runner`) in place of the executable on the PATH. */
  runner?: PartOptions["runner"];
  /** The fake `paseo` an earlier start installed, kept with its schedules for a restart; a new one by default. */
  cli?: FakePaseo;
  /** The daemon's environment; by default the fake `paseo` first on the PATH and an agent ID, as below. */
  env?: NodeJS.ProcessEnv;
  /** Fills the data folder before the start (`PartOptions.seed`). */
  seed?: PartOptions["seed"];
  /** The wall clock the part reads; by default that of the `time` `ready` answers, which the test moves by hand. */
  wall?: () => Date;
}

/**
 * Stage 2 on and listening, a token set, agent-1 in Alpha and agent-2 in Beta, the fake `paseo` first on the PATH of
 * the part's CLI runner and an agent ID in the daemon's environment, as when the daemon was started from an agent. The
 * rate limit is raised unless the test sets it. The part does the job (`start` in `stage2.ts`).
 */
export async function ready(
  t: TestContext,
  over: Record<string, unknown> = {},
  deps: PartOptions["deps"] = {},
  options: ReadyOptions = {},
) {
  const host = options.host ?? createHost();
  const time = clock();
  const cli = options.cli ?? installFakePaseo(host.dir);
  const initial = {
    stage2Enabled: true,
    listenAddress: "127.0.0.1",
    listenPort: await freePort(),
    rateLimitPerHour: 100,
    agentSchedules: ALPHA_ON,
    ...over,
  };
  const env = options.env ?? { PASEO_HOME: host.dir, PATH: cli.path, PASEO_AGENT_ID: "agent-daemon", LANG: "C.UTF-8" };
  const started = await start(t, initial, deps, {
    time: wallAt(options.wall ?? time.now),
    host,
    env,
    ...(options.runner ? { runner: options.runner } : {}),
    ...(options.seed ? { seed: options.seed } : {}),
  });
  const settings = await listenOnFreePort(host, initial);
  const port = settings.listenPort;
  await host.rpc(setTokenRpc.name, { token: TOKEN });
  for (const project of [ALPHA, BETA]) host.projects.set(project.projectId, project);
  addAgent(host, "agent-1", { id: ALPHA.projectId, name: ALPHA.name });
  addAgent(host, "agent-2", { id: BETA.projectId, name: BETA.name });
  const headers = (agentId: string): Record<string, string> => ({
    "content-type": "application/json",
    authorization: `Bearer ${TOKEN}`,
    "x-switchboard-agent": agentId,
    "x-switchboard-badge": badgeOf(host, agentId),
  });
  /** POST /schedules as `agentId` (agent-1 in Alpha by default). */
  const create = (body: unknown = VALID, agentId = "agent-1") =>
    send(port, {
      path: "/schedules",
      headers: headers(agentId),
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  /** GET /schedules as `agentId`, without a body. */
  const list = (agentId = "agent-1") => send(port, { method: "GET", path: "/schedules", headers: headers(agentId) });
  /** DELETE /schedules/<id> as `agentId`, without a body. */
  const remove = (id: string, agentId = "agent-1") =>
    send(port, { method: "DELETE", path: `/schedules/${id}`, headers: headers(agentId) });
  /** Replaces the whole settings document, keeping the listener where it is. */
  const settle = (next: Record<string, unknown>) => host.setSettings({ ...settings, ...next });
  return { ...started, port, time, cli, env, headers, create, list, remove, settle };
}

/**
 * How the in-process fake answers: `ls` after `lsMs` by the clock of the RPC's `Deadline` (`REAL_CLOCK`); "hang"
 * never; for `create`, "made-then-hang" makes the schedule, then never answers, like `created-then` "hang".
 */
export interface InProcessPlan {
  lsMs: number;
  ls: InProcessAnswer | "hang";
  create: InProcessAnswer | "hang" | "made-then-hang";
  delete: InProcessAnswer | "hang";
}

/**
 * The fake `paseo` inside the test process for one test, answering as Paseo at once until the test
 * changes `plan`; its `runner` goes to `ready`. No call starts a process, so no call's duration grows with
 * the machine's load: an `ls` takes `plan.lsMs` by the clock of the RPC's `Deadline` (`REAL_CLOCK`), and only a
 * call that hangs meets its time limit. A test with a short CLI time limit uses it, so that only the call meant to
 * meet the limit does.
 */
export function inProcess() {
  const plan: InProcessPlan = { lsMs: 0, ls: "paseo", create: "paseo", delete: "paseo" };
  const paseo = inProcessPaseo({
    now: () => NOW,
    begin: (call) => {
      const sub = call.argv[1];
      const answer = sub === "ls" ? plan.ls : sub === "create" ? plan.create : sub === "delete" ? plan.delete : "paseo";
      if (answer === "made-then-hang") paseo.carryOut(call);
      if (answer === "hang" || answer === "made-then-hang") return new Promise(() => undefined);
      call.answer = answer;
      return monotonicDelay(sub === "ls" ? plan.lsMs : 0);
    },
  });
  return { paseo, plan, runner: paseo.runner };
}

/**
 * Resolves once `REAL_CLOCK.now()`, the clock the RPC's one time limit (its `Deadline`) is kept on, has moved `ms` on.
 * A plain `setTimeout(ms)`, or a wait on `Date.now()`, which counts whole ms, can end before `ms` have passed by that
 * clock, which leaves the next call up to 1 ms more of the RPC's limit than the test allows for.
 */
export function monotonicDelay(ms: number): Promise<void> {
  const until = REAL_CLOCK.now() + ms;
  return new Promise((resolve) => {
    const step = () => (REAL_CLOCK.now() >= until ? resolve() : setTimeout(step, until - REAL_CLOCK.now()));
    step();
  });
}

/** The `schedule <sub>` calls the fake `paseo` saw. */
export const callsOf = (cli: FakePaseo, sub: "create" | "ls" | "delete") =>
  cli.calls().filter((c) => c.argv[0] === "schedule" && c.argv[1] === sub);

/** The `schedule create` calls the fake `paseo` saw. */
export const creates = (cli: FakePaseo) => callsOf(cli, "create");

/** The `--name` a `schedule create` call passed. */
export const nameIn = (argv: readonly string[]): string => argv[argv.indexOf("--name") + 1]!;

/** A mark's form (Switchboard's GLOSSARY "Mark"): the project ID, a random value, the expiry in ms and the signature, after " #". */
export const MARK_FORM = / #([0-9a-z_]+)\.([0-9a-f]{16})\.([0-9]+)\.([0-9a-f]{16})$/;

/** The mark of a `schedule create` call, at the end of its `--name` after " #". Fails when the name carries none. */
export function markIn(argv: readonly string[]): string {
  const mark = MARK_FORM.exec(nameIn(argv))?.[0]?.slice(2);
  assert.ok(mark !== undefined, `the name ${JSON.stringify(nameIn(argv))} ends in a mark`);
  return mark;
}

/** A `schedule create` call's arguments with the mark taken off its name, to compare with Switchboard's. */
export function unmarked(argv: readonly string[]): string[] {
  const mark = markIn(argv);
  return argv.map((arg, i) => (i === argv.indexOf("--name") + 1 ? arg.slice(0, -` #${mark}`.length) : arg));
}

/** The 404 body every identity refusal gets, to compare refusals with. */
export function identityRefusal(port: number) {
  return send(port, { path: "/schedules", headers: { authorization: "Bearer wrong-token" }, body: "{}" });
}

/** The CLI calls a refusal must not have made: every call, the default. */
export const ANY_CALL = (_call: CliCall) => true;
/** Every call but `ls`: for a refusal decided after the decision read Paseo's list (no create, no delete). */
export const ANY_BUT_LS = (call: CliCall) => call.argv[1] !== "ls";

/** Asserts a refusal with `status` and none of the CLI calls `barred` selects; a 404 must have the identity refusal's body. */
export async function refusedWithoutCli(
  cli: FakePaseo,
  answer: { status: number; body: string },
  status: number,
  what: string,
  port?: number,
  barred: (call: CliCall) => boolean = ANY_CALL,
) {
  assert.equal(answer.status, status, what);
  if (status === 404 && port !== undefined) assert.equal(answer.body, (await identityRefusal(port)).body, what);
  assert.deepEqual(cli.calls().filter(barred), [], `${what}: no CLI call${barred === ANY_CALL ? "" : " but ls"}`);
}

/** Alpha's rules with some values changed. */
export const alphaWith = (over: Record<string, unknown>) => ({
  [ALPHA.projectId]: { ...ALPHA_ON[ALPHA.projectId], ...over },
});

/**
 * A run of `scheduleId` placed in `project` (Paseo's `projectKey` is its project ID), as a run of an agent schedule of
 * that project is; `addRun` places its runs in another project.
 */
export function addRunIn(host: Host, project: FakeProject, options: Parameters<typeof addRun>[1] = {}) {
  const id = options.id ?? "run-1";
  host.workspaces.set(`ws-${id}`, {
    id: `ws-${id}`,
    projectId: project.projectId,
    projectName: project.name,
    cwd: project.rootPath,
    archivedAt: null,
  });
  return addRun(host, options);
}

/** A run of `scheduleId` placed in Alpha's project, as a run of an agent schedule of Alpha is. */
export const addAlphaRun = (host: Host, options: Parameters<typeof addRun>[1] = {}) => addRunIn(host, ALPHA, options);
