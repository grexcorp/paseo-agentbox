// Helpers shared by the stage-1 tests: start the part on a fake host with the job moved to this plugin, add
// a run, fire its `agent.turn.after` event, and read what the part did. Ported from Switchboard's
// `test/runs.ts`; the part starts through `startPart` instead of Switchboard's `createPlugin`.
import { AsyncLocalStorage } from "node:async_hooks";
import type { TestContext } from "node:test";
import {
  answer,
  openPart,
  prompt,
  startPart,
  type FakeAgent,
  type Host,
  type PacedCall,
  type PartOptions,
  wallAt,
} from "./harness";

export const NOW = "2026-12-04T08:30:00.000Z";
export const RUN_RECORD_KEY = "switchboard/handled";

/** The messages document most stage-1 tests start with: one enabled schedule with push on. */
const ONE_SCHEDULE = { schedules: [{ scheduleId: "sched-1", push: true }] };

/**
 * `settings` with the job moved to this plugin (`activeIn: "agent-vault"`), unless it names `activeIn`
 * itself; anything but a plain object stays as it is (an invalid document stays invalid).
 */
export function active(settings: unknown): unknown {
  if (typeof settings !== "object" || settings === null || Array.isArray(settings) || "activeIn" in settings)
    return settings;
  return { ...settings, activeIn: "agent-vault" };
}

const partOptions = (settings: unknown, deps: PartOptions["deps"]): PartOptions => ({
  settings: active(settings),
  time: wallAt(() => new Date(NOW)),
  deps,
});

/** The part on a fake host with `settings` (made active, see `active`), stopped when the test ends. */
export async function start(
  t: TestContext,
  settings: unknown = ONE_SCHEDULE,
  deps: PartOptions["deps"] = {},
): Promise<Host> {
  return (await startPart(t, partOptions(settings, deps))).host;
}

/**
 * The part on a fake host, stopped by `close`; for a test that starts one per generated case.
 * Within one test, close each before opening the next.
 */
export async function open(
  settings: unknown = ONE_SCHEDULE,
  deps: PartOptions["deps"] = {},
): Promise<{ host: Host; close(): Promise<void> }> {
  const { host, close } = await openPart(partOptions(settings, deps));
  return { host, close };
}

export interface RunOptions extends Partial<FakeAgent> {
  /** The first answer, as one assistant message of the first turn. */
  says?: string;
  scheduleId?: string | null;
}

export function addRun(host: Host, options: RunOptions = {}): FakeAgent {
  const { says = "silent", scheduleId = "sched-1", ...over } = options;
  const id = over.id ?? "run-1";
  const workspaceId = "workspaceId" in over ? over.workspaceId : `ws-${id}`;
  if (workspaceId && !host.workspaces.has(workspaceId)) {
    host.workspaces.set(workspaceId, {
      id: workspaceId,
      projectId: "prj-a",
      projectName: "Alpha",
      cwd: "/projects/alpha",
      archivedAt: null,
    });
  }
  const agent: FakeAgent = {
    id,
    workspaceId,
    cwd: "/projects/alpha",
    provider: "claude",
    title: "Status report",
    labels: scheduleId === null ? {} : { "paseo.schedule-id": scheduleId, "paseo.schedule-run": `run-of-${id}` },
    metadata: {},
    archivedAt: null,
    pendingPermissions: [],
    background: false,
    timeline: [prompt("Write the status report.", "t1"), answer(says, "t1")],
    ...over,
  };
  host.agents.set(id, agent);
  return agent;
}

export function turnAfter(agent: FakeAgent, over: Record<string, unknown> = {}) {
  return {
    agent: {
      id: agent.id,
      workspaceId: agent.workspaceId ?? null,
      parentAgentId: null,
      provider: agent.provider,
      cwd: agent.cwd,
      title: agent.title,
      background: agent.background,
      metadata: structuredClone(agent.metadata),
    },
    turnId: "t1",
    outcome: { kind: "completed" },
    ...over,
  };
}

/**
 * Runs `meanwhile` when the part writes a run record, before the write takes effect: what
 * happens between stage 1's decision and its last check.
 */
export function duringRunRecordWrite(host: Host, meanwhile: () => void): void {
  const ref = host.paseo.agents.ref;
  host.paseo.agents.ref = (id: string) => {
    const handle = ref(id);
    const setMetadata = handle.setMetadata;
    handle.setMetadata = async (patch) => {
      meanwhile();
      return setMetadata(patch);
    };
    return handle;
  };
}

/**
 * Runs `meanwhile` while the part reads a run's timeline for the `nth` time (1 for the first), before the read
 * answers: what happens while that read is under way.
 */
export function duringTimelineRead(host: Host, nth: number, meanwhile: () => Promise<void> | void): void {
  let reads = 0;
  const ref = host.paseo.agents.ref;
  host.paseo.agents.ref = (id: string) => {
    const handle = ref(id);
    const refetch = handle.timeline.refetch.bind(handle.timeline);
    handle.timeline.refetch = async (options) => {
      if (++reads === nth) await meanwhile();
      return refetch(options);
    };
    return handle;
  };
}

/** Set while a turn `fireTurn` fired is handled, so that the calls of other work of the part are told apart. */
const inTurn = new AsyncLocalStorage<true>();
/** How the turn `fireTurn` fires takes a call; nothing while none is fired. */
let turnTakes: (call: PacedCall) => Promise<void> = async () => {};

/**
 * Hands a call the fake host does not pace (one of the in-process fake `paseo`'s, from its `begin`) to the turn
 * `fireTurn` fires, as one of its calls; does nothing for a call outside that turn.
 */
export const turnCall = (call: PacedCall): Promise<void> => turnTakes(call);

/**
 * Fires `agent.turn.after` with `event` and hands `each` every call its handlers make, with its index, before the
 * call takes effect: each call the fake host paces (`paced` in `harness.ts`, the settings reads included), each
 * page of the agent list and each call handed in through `turnCall`. The calls of other work of the part meanwhile (stage 2's start, and what `each` sets
 * off) are left out. Resolves to the calls, in order.
 */
export async function fireTurn(
  host: Host,
  event: unknown,
  each: (call: PacedCall, index: number) => Promise<void> | void = () => {},
): Promise<PacedCall[]> {
  const calls: PacedCall[] = [];
  const seen = async (call: PacedCall) => {
    if (inTurn.getStore() === undefined) return;
    calls.push(call);
    // Outside the turn: what `each` sets off (the part following a settings change) is not the turn's.
    await inTurn.exit(() => each(call, calls.length - 1));
  };
  const list = host.paseo.agents.list;
  host.paseo.agents.list = async (options?: Parameters<typeof list>[0]) => {
    await seen({ op: "agents.list" });
    return list(options);
  };
  host.paced.by = seen;
  turnTakes = seen;
  try {
    await inTurn.run(true, () => host.fire("agent.turn.after", event));
  } finally {
    turnTakes = async () => {};
    host.paced.by = null;
    host.paseo.agents.list = list;
  }
  return calls;
}

export const archivedAgents = (host: Host) => host.ops("agent.archive").map((c) => c.id);
export const archivedWorkspaces = (host: Host) => host.ops("workspace.archive").map((c) => c.id);
export const runRecord = (host: Host, id = "run-1") => host.agents.get(id)?.metadata[RUN_RECORD_KEY];
