// Stage 1: the `agent.turn.after` hook. The run is decided (`run-decision.ts`) and marked, then acted on;
// every write decides the run again itself (`writes.ts`). A silent run that still does something in its background waits:
// it is looked at every minute, and decided again as at a turn's end, until nothing of it runs (invariant SR12).
import type { Registration } from "../lifetime";
import type { LogText } from "../log-text";
import type { PaseoCalls } from "../stop";
import { BACKGROUND_LOOK_MS } from "./limits";
import type { TurnAfter, Waited } from "./run-decision";
import { createSerialQueue } from "./serial";
import { stage1Text } from "./texts";
import { archiveRun, archiveRunWorkspace, markRun, pushReport, type RunWriteDeps } from "./writes";

export interface Stage1Deps extends Omit<RunWriteDeps, "waited"> {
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
  let looking = false;

  /** Marks the run, then acts. Returns the decision's log line, or null for a run left alone. */
  async function handle(deps: RunWriteDeps, event: TurnAfter, paseo: PaseoCalls): Promise<LogText | null> {
    const runId = event.agent.id;
    const { waited } = deps;
    /** A turn that ended while the run was decided is its latest then. */
    const wait = (now: Waited) => waiting.set(runId, { event: waiting.get(runId)?.event ?? event, paseo, waited: now });
    const marked = await markRun(deps, event, paseo);
    if (marked.kind === "waits") {
      const { lastUserMessageAt, rested } = marked;
      const since = waited ?? { turnId: event.turnId, lastUserMessageAt };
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
   * Notes the end of a turn of a run that waits, before any read: one that fails or runs late then loses no end, and the
   * looks decide on it. An own turn that did not complete stays the one decided on, whatever came after.
   */
  function ended(event: TurnAfter): void {
    const run = waiting.get(event.agent.id);
    if (run?.event.outcome.kind === "completed") run.event = event;
  }

  /**
   * The `agent.turn.after` handler. It never throws; one run is handled at a time. `reads` replaces the deps' reads
   * for this event: the turn handler's reads under its one time limit.
   */
  function turnAfter(event: TurnAfter, paseo: PaseoCalls, reads: RunWriteDeps["reads"] = stage.reads): Promise<void> {
    const runId = event.agent.id;
    return queue.run(runId, async () => {
      try {
        const run = waiting.get(runId);
        const waited = run === undefined ? null : { ...run.waited, rested: true };
        const line = await handle({ ...stage, reads, waited }, run?.event ?? event, paseo);
        if (line !== null) stage.log(line);
      } catch (error) {
        stage.log(stage1Text.unexpected(runId, error));
      }
    });
  }

  /** Decides a run that waits again, as at the end of its latest turn; none while the part doesn't do the job. */
  function look(runId: string): Promise<void> {
    return queue.run(runId, async () => {
      const run = waiting.get(runId);
      if (run === undefined) return;
      const { event, paseo, waited } = run;
      try {
        const settings = await stage.reads(paseo).settings();
        if (settings.state !== "ready") return;
        if (!stage.active(settings.values)) return void waiting.delete(runId);
        const line = await handle({ ...stage, waited }, event, paseo);
        if (line !== null) stage.log(line);
      } catch (error) {
        waiting.delete(runId);
        stage.log(stage1Text.unexpected(runId, error));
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
