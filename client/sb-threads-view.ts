import { REPLY_LIMIT, THREAD_DAYS, THREAD_STATES, type TakeoverStatus, type ThreadRow } from "../shared/switchboard/rpc";
import type { Settings } from "../shared/switchboard/settings";
import { clock } from "./clock";
import type { Tone } from "./colors";
import { PHASE_TEXTS, phaseView, type Known } from "./sb-phase";
import { agoText } from "./sb-runs-view";
import { SUMMARY_TEXTS } from "./ui-texts";

/*
 * What the threads screen (client/sb-threads-screen.tsx) and the Messages tab's Threads card show, without React:
 * Switchboard's thread rows (its `client/draft.ts`) in the plugin's look. Per thread its title, its two projects, the
 * state of its message agent and a hint; never a message or reply text, which the threads RPC does not carry. A list
 * read only in part is never shown: the part refuses it, and a read that failed hides the list read before it.
 */

/** Every text of the screen and of the Messages tab's Threads card, in one place. */
export const THREADS_TEXTS = {
  /** The sidebar footer row and the command center entry that open the screen. */
  entry: "Messages",
  /** The screen's title. */
  title: "Threads",
  intro: `Each message between projects starts a thread. Here are those of the last ${THREAD_DAYS} days.`,
  open: "Open",
  finished: "Finished",
  sectionLabel: (title: string, count: number) => `${title}, ${count}`,
  counts: (open: number, finished: number) => `${open} open · ${finished} finished`,
  reading: "Reading the threads…",
  unreadSummary: "The threads can't be read",
  unread: "The threads can't be read right now; the plugin log says why.",
  none: `No threads in the last ${THREAD_DAYS} days. One appears when an agent messages another project.`,
  noneOpen: `No open threads in the last ${THREAD_DAYS} days.`,
  untitled: "(no title)",
  repliesLeft: (count: number) => (count === 1 ? "1 reply left" : `${count} replies left`),
  noReplies: "takes no more replies",
  markedDone: "marked done",
  sender: { archived: "sender archived", gone: "sender gone", unknown: "sender unknown" },
  states: { working: "Busy", waiting: "Needs a look", done: "Done", error: "Failed", archived: "Archived" },
  meaning: {
    working: "The agent is working on the message or a reply.",
    waiting: "The agent stopped and has not marked the thread done. Open it to see where it stands.",
    done: "The agent marked its last reply as done.",
    error: "The agent's last turn failed. Open it to see why.",
    archived: "The agent is archived; it can still be opened.",
  },
  /** What a screen reader reads for a row, which opens the thread's agent. */
  spoken: (title: string, from: string, to: string, word: string, hint: string) => `Open the chat of ${title}: ${from} to ${to}, ${word}, ${hint}`,
  /** The route's words for a screen reader, where the arrow between the two names is not read. */
  route: (from: string, to: string) => `${from} to ${to}`,
  about: {
    title: "What a thread is",
    hint: "How threads start and end, and what each state means.",
    what:
      "A thread starts when an agent in one project sends a message to another project. A new agent starts there, with " +
      `the provider, model and mode set for that route in Connections, and may answer up to ${REPLY_LIMIT} times.`,
    when:
      `Threads stay here for ${THREAD_DAYS} days; after that they take no more replies. A thread's agent is archived once ` +
      'it marks its answer done, if its route has "Archive when done" on.',
    senders:
      'A thread\'s hint says "sender archived" or "sender gone" when the agent that sent the message is archived or no ' +
      'longer exists; replies to it are then dropped. "Sender unknown": it could not be read just now.',
  },
  /** The Messages tab's Threads card. */
  card: {
    title: "Threads",
    counts: (open: number, finished: number) => `${open} open · ${finished} finished in the last ${THREAD_DAYS} days`,
    none: `No threads in the last ${THREAD_DAYS} days`,
    unread: "The threads can't be read right now.",
    open: "Open Threads",
  },
} as const;

const TONES: Record<ThreadRow["state"], Tone> = { working: "active", waiting: "warning", done: "success", error: "danger", archived: "muted" };

/** Every state's word, in the order of a thread's life: the sizers of a row's pill slot. */
export const THREAD_WORDS: readonly string[] = THREAD_STATES.map((state) => THREADS_TEXTS.states[state]);

/** The legend of the thread states, in the order of a thread's life: each state's pill and what it means. */
export function threadLegend(): { tone: Tone; word: string; meaning: string }[] {
  return THREAD_STATES.map((state) => ({ tone: TONES[state], word: THREADS_TEXTS.states[state], meaning: THREADS_TEXTS.meaning[state] }));
}

/** A thread is finished once its message agent is archived, or at rest with its record done; else it is open. */
export const openThread = (row: ThreadRow): boolean => row.state !== "archived" && row.state !== "done";

/** The threads as the screen lists them, newest first: the open ones, those in error first, and the finished ones. */
export function threadGroups(rows: readonly ThreadRow[]): { open: ThreadRow[]; finished: ThreadRow[] } {
  const newest = [...rows].sort((a, b) => Date.parse(b.created) - Date.parse(a.created));
  const open = newest.filter(openThread);
  return {
    open: [...open.filter((row) => row.state === "error"), ...open.filter((row) => row.state !== "error")],
    finished: newest.filter((row) => !openThread(row)),
  };
}

/** A project of a thread: its ID, for its mark, and its name, else its ID. */
export interface ThreadProject {
  id: string;
  name: string;
}

/** One thread on the screen. */
export interface ThreadLine {
  agentId: string;
  title: string;
  from: ThreadProject;
  to: ThreadProject;
  hint: string;
  pill: { tone: Tone; word: string };
  /** What a screen reader reads for the row. */
  spoken: string;
}

const projectOf = (project: ThreadRow["fromProject"]): ThreadProject => ({ id: project.id, name: project.name ?? project.id });

/**
 * One thread: its title, its two projects (by name, else by ID), the pill of its message agent's state, and a hint
 * with its age, the replies left, done unless the pill says it, and the origin agent unless open.
 */
export function threadLine(row: ThreadRow, now: Date): ThreadLine {
  const hint = [agoText(Date.parse(row.created), now), row.repliesLeft > 0 ? THREADS_TEXTS.repliesLeft(row.repliesLeft) : THREADS_TEXTS.noReplies];
  if (row.done && row.state !== "done") hint.push(THREADS_TEXTS.markedDone);
  if (row.origin !== "open") hint.push(THREADS_TEXTS.sender[row.origin]);
  const title = row.title ?? THREADS_TEXTS.untitled;
  const from = projectOf(row.fromProject);
  const to = projectOf(row.toProject);
  const word = THREADS_TEXTS.states[row.state];
  return {
    agentId: row.agentId,
    title,
    from,
    to,
    hint: hint.join(" · "),
    pill: { tone: TONES[row.state], word },
    spoken: THREADS_TEXTS.spoken(title, from.name, to.name, word, hint.join(" · ")),
  };
}

/** What a read of the threads gives: the list and when it was read, or why there is none. */
export type ThreadsRead = { state: "reading" } | { state: "failed"; error: string } | { state: "read"; value: readonly ThreadRow[]; at: number };

/** A query of the threads RPC, as TanStack Query answers it. */
export interface ThreadsQuery {
  data: { threads: readonly ThreadRow[] } | undefined;
  isError: boolean;
  error: unknown;
  dataUpdatedAt: number;
}

/**
 * The threads as read. A read that failed wins over the list read before it: the part answers a list only when it
 * read it whole, and a list kept from before a failed read again would be shown as if it were current.
 */
export function threadsRead(query: ThreadsQuery): ThreadsRead {
  if (query.isError) return { state: "failed", error: query.error instanceof Error && query.error.message !== "" ? query.error.message : THREADS_TEXTS.unread };
  if (query.data === undefined) return { state: "reading" };
  return { state: "read", value: query.data.threads, at: query.dataUpdatedAt };
}

/** The Messages tab's Threads card: how many threads are open and finished, or why that can't be told. */
export function threadsCard(read: Known<readonly ThreadRow[]>): string {
  if (read.state === "reading") return THREADS_TEXTS.reading;
  if (read.state === "failed") return THREADS_TEXTS.card.unread;
  if (read.value.length === 0) return THREADS_TEXTS.card.none;
  const groups = threadGroups(read.value);
  return THREADS_TEXTS.card.counts(groups.open.length, groups.finished.length);
}

export interface ThreadsInput {
  /** The messages document as saved now, or null while it is loaded or can't be read. */
  values: Settings | null;
  /** Whether the document is still being loaded. */
  loading: boolean;
  /** Where the job is (the status RPC), for the phase's sentence. */
  status: Known<TakeoverStatus>;
  read: ThreadsRead;
  now: Date;
}

export interface ThreadsView {
  /**
   * The screen's one sentence, and whether it offers Open in Messages: the job's phase's while this plugin does not
   * do the job (`phaseView`, as in every tab), that messages are off once it does; null while they are on.
   */
  note: { text: string; jump: boolean } | null;
  counts: string;
  updated: string | null;
  /** Why the threads can't be read; then no thread is shown. */
  notice: string | null;
  /** What the screen says when there is no thread in the last 7 days. */
  empty: string | null;
  open: ThreadLine[];
  finished: ThreadLine[];
  /** The open section's sentence when only finished threads are listed. */
  noneOpen: string | null;
}

/** The screen's one sentence: where the job is while it is not here, then whether messages are on. */
function noteOf(values: Settings | null, loading: boolean, status: Known<TakeoverStatus>): ThreadsView["note"] {
  if (values === null) return { text: loading ? PHASE_TEXTS.reading : PHASE_TEXTS.unread, jump: true };
  const note = phaseView(values, status).note;
  if (note !== null) return note;
  return values.stage2Enabled ? null : { text: PHASE_TEXTS.messagesOff, jump: true };
}

/** The threads screen as `input` shows it. It only reads, so it shows the same whoever does the job. */
export function threadsView({ values, loading, status, read, now }: ThreadsInput): ThreadsView {
  const note = noteOf(values, loading, status);
  if (read.state !== "read") {
    return {
      note,
      counts: read.state === "reading" ? THREADS_TEXTS.reading : THREADS_TEXTS.unreadSummary,
      updated: null,
      notice: read.state === "failed" ? read.error : null,
      empty: null,
      open: [],
      finished: [],
      noneOpen: null,
    };
  }
  const groups = threadGroups(read.value);
  return {
    note,
    counts: THREADS_TEXTS.counts(groups.open.length, groups.finished.length),
    updated: SUMMARY_TEXTS.updated(clock(read.at, now.getTime())),
    notice: null,
    empty: read.value.length === 0 ? THREADS_TEXTS.none : null,
    open: groups.open.map((row) => threadLine(row, now)),
    finished: groups.finished.map((row) => threadLine(row, now)),
    noneOpen: read.value.length > 0 && groups.open.length === 0 ? THREADS_TEXTS.noneOpen : null,
  };
}
