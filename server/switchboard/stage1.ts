// Stage 1: the `agent.turn.after` hook. The run is decided (`run-decision.ts`) and marked, then acted on;
// every write decides the run again itself (`writes.ts`).
import type { LogText } from "../log-text";
import type { PaseoCalls } from "../stop";
import type { TurnAfter } from "./run-decision";
import { createSerialQueue } from "./serial";
import { stage1Text } from "./texts";
import { archiveRun, archiveRunWorkspace, markRun, pushReport, type RunWriteDeps } from "./writes";

export interface Stage1Deps extends RunWriteDeps {
  /** The plugin's log; the lines are built in `texts.ts`. */
  log: (line: LogText) => void;
}

export function createStage1(stage: Stage1Deps) {
  /** Marks the run, then acts. Returns the decision's log line, or null for a run left alone. */
  async function handle(deps: RunWriteDeps, event: TurnAfter, paseo: PaseoCalls): Promise<LogText | null> {
    const runId = event.agent.id;
    const marked = await markRun(deps, event, paseo);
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
   * The `agent.turn.after` handler. It never throws; one run is handled at a time. `reads` replaces the deps' reads
   * for this event: the turn handler's reads under its one time limit.
   */
  function turnAfter(event: TurnAfter, paseo: PaseoCalls, reads: RunWriteDeps["reads"] = stage.reads): Promise<void> {
    const runId = event.agent.id;
    return queue.run(runId, async () => {
      try {
        const line = await handle({ ...stage, reads }, event, paseo);
        if (line !== null) stage.log(line);
      } catch (error) {
        stage.log(stage1Text.unexpected(runId, error));
      }
    });
  }

  const queue = createSerialQueue();
  return { turnAfter };
}
