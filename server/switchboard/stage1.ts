// Stage 1: the `agent.turn.after` hook. The run is decided (`run-decision.ts`) and marked, then acted on;
// every write decides the run again itself (`writes.ts`). A silent run that still does something in its background waits:
// it is looked at every minute, and decided again as at a turn's end, until nothing of it runs (invariant SR12).
import type { Deadline } from "../deadline";
import type { Registration } from "../lifetime";
import type { LogText } from "../log-text";
import type { PaseoCalls } from "../stop";
import { BACKGROUND_LOOK_MS } from "./limits";
import type { TurnAfter, Waited } from "./run-decision";
import { createSerialQueue } from "./serial";
import { stage1Text } from "./texts";
import { archiveRun, archiveRunWorkspace, markRun, pushReport, type RunWriteDeps } from "./writes";

export interface Stage1Deps extends Omit<RunWriteDeps, "waited" | "overtaken"> {
  /** The part's registration, for the looks at the runs that wait: none comes once the stop has begun. */
  looks: Pick<Registration, "later" | "background">;
  /** The plugin's log; the lines are built in `texts.ts`. */
  log: (line: LogText) => void;
}

/**
 * A silent run that waits for its background work to end: the end of its latest turn (`ended`), which the looks decide on,
 * and what held as the wait began. Kept in memory alone: a run that waited as the plugin ended stays open.
 */
interface WaitingRun {
  event: TurnAfter;
  paseo: PaseoCalls;
  waited: Waited;
}

export function createStage1(stage: Stage1Deps) {
  const waiting = new Map<string, WaitingRun>();
  /** The end to decide on of each agent with a turn's end or a look being handled (`ended`), and how many of them are. */
  const handled = new Map<string, { event: TurnAfter; under: number }>();
  /** Whether the end noted for the run is another than `event`, on which it is being decided. */
  const overtaken = (event: TurnAfter) => (handled.get(event.agent.id)?.event ?? event) !== event;
  let looking = false;

  /** Marks the run, then acts. Returns the decision's log line, or null for a run left alone. */
  async function handle(deps: RunWriteDeps, event: TurnAfter, paseo: PaseoCalls): Promise<LogText | null> {
    const runId = event.agent.id;
    const { waited } = deps;
    /** A turn that ended while the run was decided is its latest then. */
    const wait = (now: Waited) => waiting.set(runId, { event: handled.get(runId)?.event ?? event, paseo, waited: now });
    const readAt = deps.now().toISOString();
    const marked = await markRun(deps, event, paseo);
    if (marked.kind === "waits") {
      const { lastUserMessageAt, rested } = marked;
      const since = waited ?? { turnId: event.turnId, lastUserMessageAt, readAt };
      wait({ ...since, rested });
      lookLater();
      return waited === null ? stage1Text.waits(runId, marked.scheduleId) : null;
    }
    // What can't be read now may be at the next look.
    if (marked.kind === "unread" && waited !== null) {
      wait({ ...waited, rested: false });
      return null;
    }
    waiting.delete(runId);
    if (marked.kind === "nothing") return null;
    if (marked.kind === "unread") return stage1Text.unexpected(runId, marked.error);
    if (marked.kind === "not-marked") return stage1Text.runRecordFailed(runId, marked.scheduleId, marked.error);
    if (marked.kind === "stopped") return stage1Text.stopped(runId, marked.scheduleId);
    const { decision } = marked;
    const { scheduleId } = decision;
    switch (decision.row) {
      case "skip":
        return stage1Text.skipped(runId, scheduleId, decision.reason);
      case "report":
        return stage1Text.reported(runId, scheduleId, await pushReport(deps, event, paseo, scheduleId));
      case "archive": {
        const archived = await archiveRun(deps, event, paseo, scheduleId);
        if (archived.kind === "kept") return stage1Text.notArchived(runId, scheduleId, archived.reason);
        if (archived.kind === "failed") return stage1Text.archiveFailed(runId, scheduleId, archived.error);
        if (archived.kind === "stopped") return stage1Text.archiveStopped(runId, scheduleId);
        return stage1Text.archived(runId, scheduleId, await archiveRunWorkspace(deps, event, paseo, archived));
      }
    }
  }

  /**
   * Notes the end of a turn, before any read: one that fails or runs late then loses no end, and what is decided meanwhile
   * and the looks go by it. One that did not complete stays the one decided on, whatever came after. The caller calls what
   * it returns once it has handled the end: only that of a run that waits is kept longer.
   */
  function ended(event: TurnAfter): () => void {
    const runId = event.agent.id;
    const run = waiting.get(runId);
    const known = run?.event ?? handled.get(runId)?.event;
    const now = known === undefined || known.outcome.kind === "completed" ? event : known;
    if (run !== undefined) run.event = now;
    const noted = handled.get(runId) ?? { event: now, under: 0 };
    noted.event = now;
    noted.under++;
    handled.set(runId, noted);
    return () => {
      if (--noted.under === 0) handled.delete(runId);
    };
  }

  /**
   * The `agent.turn.after` handler. It never throws; one run is handled at a time. `reads` replaces the deps' reads
   * for this event: the turn handler's reads under `deadline`, its one time limit. The wait for the run's turn is within
   * it too: behind a look that takes longer the end is left to the next look, which decides on it as noted (`ended`).
   */
  async function turnAfter(
    event: TurnAfter,
    paseo: PaseoCalls,
    reads: RunWriteDeps["reads"],
    deadline: Deadline,
  ): Promise<void> {
    const runId = event.agent.id;
    let state: "queued" | "begun" | "late" = "queued";
    let begin = () => {};
    const begun = new Promise<void>((resolve) => (begin = resolve));
    const done = queue.run(runId, async () => {
      if (state === "late") return;
      state = "begun";
      begin();
      try {
        const run = waiting.get(runId);
        const waited = run === undefined ? null : { ...run.waited, rested: true };
        const line = await handle({ ...stage, reads, waited, overtaken }, run?.event ?? event, paseo);
        if (line !== null) stage.log(line);
      } catch (error) {
        stage.log(stage1Text.unexpected(runId, error));
      }
    });
    await deadline.wait(begun, { resolve: undefined });
    if (state === "queued") state = "late";
    else await done;
  }

  /** Decides a run that waits again, as at the end of its latest turn; none while the part doesn't do the job. */
  function look(runId: string): Promise<void> {
    return queue.run(runId, async () => {
      const run = waiting.get(runId);
      if (run === undefined) return;
      const { event, paseo, waited } = run;
      const over = ended(event);
      try {
        const settings = await stage.reads(paseo).settings();
        if (settings.state !== "ready") return;
        if (!stage.active(settings.values)) return void waiting.delete(runId);
        const line = await handle({ ...stage, waited, overtaken }, event, paseo);
        if (line !== null) stage.log(line);
      } catch (error) {
        waiting.delete(runId);
        stage.log(stage1Text.unexpected(runId, error));
      } finally {
        over();
      }
    });
  }

  /** Looks at every run that waits in `BACKGROUND_LOOK_MS`, and again that long after, for as long as one does. */
  function lookLater(): void {
    if (looking || waiting.size === 0) return;
    looking = true;
    stage.looks.later(BACKGROUND_LOOK_MS, () =>
      stage.looks.background(async () => {
        await Promise.all([...waiting.keys()].map(look));
        looking = false;
        lookLater();
      }),
    );
  }

  const queue = createSerialQueue();
  return { turnAfter, ended };
}
