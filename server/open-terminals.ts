import type { Registration } from "./lifetime";
import type { PaseoCalls } from "./stop";

/*
 * Which of the terminals that got a session are still open (invariant S17), for the count of those to open again. Paseo
 * tells a plugin of a terminal only before it starts, without an ID, and its list names terminals by ID, without their
 * variables. So a terminal is told by what its workspace's list has more than before it started. Where that leaves two
 * possible, they are counted together: the count may be too high until those are closed too, never too low.
 */

/** How long a start waits for the list of a workspace's terminals, and the panel's status too. */
export const TERMINALS_MS = 1_000;
/** How long after its start a terminal may still be missing in the list: Paseo gives its terminal worker 10 seconds. */
export const APPEARS_MS = 60_000;

/** When a list was asked for: before or after a start, which the answers' order doesn't tell. */
export interface Asked {
  readonly turn: number;
  readonly at: number;
}

/** The IDs of a workspace's open terminals, as asked for at one moment. */
export interface TerminalList {
  readonly ids: ReadonlySet<string>;
  readonly asked: Asked;
}

/** A start with a session, in whatever form the sessions' keeper knows it (`S`). */
interface Started<S> {
  readonly projectId: string;
  readonly session: S;
}

/** Starts of which each may be any of the same terminals; most hold one start and its one terminal. */
interface Batch<S> {
  /** What each start got; null for one without a session, or whose session was dismissed. */
  starts: Array<Started<S> | null>;
  /** Their terminals that are in the list. */
  open: Set<string>;
  /** How many of their terminals were ever in the list. */
  seen: number;
  /** The last list asked for before the last of the starts, and when that was. */
  after: Asked;
}

interface Workspace<S> {
  batches: Array<Batch<S>>;
  /** The terminals of the last list taken; null before the first, which so may name older ones. */
  known: ReadonlySet<string> | null;
  /** The turn of the last list taken. */
  turn: number;
}

const waits = (batch: Batch<unknown>): boolean => batch.seen < batch.starts.length;
/** How many of a batch's terminals may be open: those in the list, and those that were not in one yet. */
const openIn = (batch: Batch<unknown>): number => batch.open.size + Math.max(0, batch.starts.length - batch.seen);
const hasSession = (batch: Batch<unknown>): boolean => batch.starts.some((start) => start !== null);

export class OpenTerminals<S> {
  private readonly workspaces = new Map<string, Workspace<S>>();
  private turn = 0;

  constructor(private readonly now: () => number) {}

  /** Called right before a list is asked for. */
  asked(): Asked {
    return { turn: ++this.turn, at: this.now() };
  }

  /**
   * A terminal of the workspace is about to start, with the session `of` or without one (null). `before`: the list asked
   * for before that, null when it could not be read.
   */
  starts(workspaceId: string, of: Started<S> | null, before: TerminalList | null): void {
    this.tidy();
    const workspace = this.workspaces.get(workspaceId) ?? { batches: [], known: null, turn: 0 };
    if (before) this.take(workspace, before);
    workspace.batches.push({ starts: [of], open: new Set(), seen: 0, after: { turn: this.turn, at: this.now() } });
    this.workspaces.set(workspaceId, workspace);
  }

  /** The list of a workspace's terminals was read. */
  listed(workspaceId: string, list: TerminalList): void {
    const workspace = this.workspaces.get(workspaceId);
    if (!workspace) return;
    this.take(workspace, list);
    this.tidy();
  }

  /** One without a session is kept only while it may still be taken for another. */
  private tidy(): void {
    for (const [id, workspace] of this.workspaces) {
      workspace.batches = workspace.batches.filter(
        (batch) => hasSession(batch) || (waits(batch) && this.now() - batch.after.at < APPEARS_MS),
      );
      if (workspace.batches.length === 0) this.workspaces.delete(id);
    }
  }

  private take(workspace: Workspace<S>, { ids, asked }: TerminalList): void {
    // An answer to an earlier question that came later.
    if (asked.turn <= workspace.turn) return;
    workspace.turn = asked.turn;
    for (const { open } of workspace.batches) for (const id of open) if (!ids.has(id)) open.delete(id);
    // A start since the question may be in the list or not: the next one tells whose the new terminals are.
    if (workspace.batches.every(({ after }) => after.turn < asked.turn)) {
      const { known } = workspace;
      const fresh = [...ids].filter((id) => !known?.has(id));
      workspace.known = ids;
      const waiting = workspace.batches.filter(waits);
      if (fresh.length > 0 && waiting.length > 0) {
        workspace.batches = [
          ...workspace.batches.filter((batch) => !waits(batch)),
          joined(waiting, fresh, known !== null),
        ];
      }
      for (const batch of workspace.batches)
        if (asked.at - batch.after.at >= APPEARS_MS) batch.seen = Math.max(batch.seen, batch.starts.length);
    }
    workspace.batches = workspace.batches.filter((batch) => openIn(batch) > 0);
  }

  /** How many terminals of the project may be open whose session `which` picks: at least as many as there are. */
  count(projectId: string, which: (session: S) => boolean): number {
    let count = 0;
    for (const batch of this.batches()) {
      const picked = batch.starts.filter((of) => of?.projectId === projectId && which(of.session)).length;
      count += Math.min(picked, openIn(batch));
    }
    return count;
  }

  /** The sessions of the project's terminals that may be open. */
  sessions(projectId: string): Set<S> {
    const starts = [...this.batches()].flatMap((batch) => batch.starts);
    return new Set(starts.flatMap((of) => (of?.projectId === projectId ? [of.session] : [])));
  }

  /** The workspaces with such terminals. */
  workspacesOf(projectId: string): string[] {
    return [...this.workspaces].flatMap(([id, { batches }]) =>
      batches.some(({ starts }) => starts.some((of) => of?.projectId === projectId)) ? [id] : [],
    );
  }

  /** Counts the project's terminals whose session `which` picks no more. */
  forget(projectId: string, which: (session: S) => boolean): void {
    for (const batch of this.batches())
      batch.starts = batch.starts.map((of) => (of?.projectId === projectId && which(of.session) ? null : of));
    this.tidy();
  }

  private *batches(): Iterable<Batch<S>> {
    for (const { batches } of this.workspaces.values()) yield* batches;
  }
}

/** The starts of `waiting` as one batch with the terminals `fresh`, all of which are theirs only where that is `sure`. */
function joined<S>(waiting: ReadonlyArray<Batch<S>>, fresh: readonly string[], sure: boolean): Batch<S> {
  return {
    starts: waiting.flatMap(({ starts }) => starts),
    open: new Set([...waiting.flatMap(({ open }) => [...open]), ...fresh]),
    seen: waiting.reduce((sum, { seen }) => sum + seen, sure ? fresh.length : 0),
    after: {
      turn: Math.max(...waiting.map(({ after }) => after.turn)),
      at: Math.max(...waiting.map(({ after }) => after.at)),
    },
  };
}

/** The workspace's open terminals, or null when Paseo doesn't say in time or at all: then nothing changes. */
export async function listTerminals(
  paseo: PaseoCalls,
  workspaceId: string,
  terminals: Pick<OpenTerminals<unknown>, "asked">,
  lifetime: Pick<Registration, "within">,
): Promise<TerminalList | null> {
  const asked = terminals.asked();
  try {
    const read = paseo.terminals.list({ workspaceId });
    const list = await lifetime.within(TERMINALS_MS, read, { resolve: null });
    return list && { ids: new Set(list.entries.map(({ id }) => id)), asked };
  } catch {
    return null;
  }
}
