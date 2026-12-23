import type { JobRead } from "./sb-job-reads";
import { REPLY_LIMIT, THREAD_DAYS, THREAD_STATES, type JobStatus, type ThreadRow } from "../shared/switchboard/rpc";
import type { Settings } from "../shared/switchboard/settings";
import type { Tone } from "./colors";
import { PHASE_TEXTS, phaseView } from "./sb-phase";
import type { Known } from "./known";
import { agoText } from "./sb-runs-view";
import type { PillWord } from "./ui-texts";

/*
 * What the threads screen (client/sb-threads-screen.tsx) and the Messages tab's row Threads show, without React:
 * Switchboard's thread rows (its `client/draft.ts`) in the plugin's look. Per thread its title, its two projects, the
 * state of its message agent and a hint; never a message or reply text, which the threads RPC does not carry. A list
 * read only in part is never shown: the part refuses it, and a read that failed hides the list read before it.
 */

/** Every text of the screen and of the Messages tab's row Threads, in one place. */
export const THREADS_TEXTS = {
  /** The sidebar footer row and the command center entry that open the screen, named as its title. */
  entry: "Threads",
  /** The screen's title, which Paseo writes over it; the page doesn't say it again. */
  title: "Threads",
  intro: `Each message between projects starts a thread. Here are those of the last ${THREAD_DAYS} days.`,
  open: "Open",
  finished: "Finished",
  /** The head while there is no thread to group: none read, or none in the last days. */
  recent: `Last ${THREAD_DAYS} days`,
  section: (title: string, count: number) => (count === 0 ? title : `${title} · ${count}`),
  reading: "Reading the threads…",
  unread: "The threads can't be read right now; the plugin log says why.",
  none: `No threads in the last ${THREAD_DAYS} days. One appears when an agent messages another project.`,
  noneOpen: `No open threads in the last ${THREAD_DAYS} days.`,
  untitled: "(no title)",
  repliesLeft: (count: number) => (count === 1 ? "1 reply left" : `${count} replies left`),
  noReplies: "takes no more replies",
  markedDone: "marked done",
  sender: { archived: "sender archived", gone: "sender gone", unknown: "sender unknown" },
  states: { working: "Busy", waiting: "Needs a look", done: "Done", error: "Not working", archived: "Archived" },
  meaning: {
    working: "The agent is working on the message or a reply.",
    waiting: "The agent stopped and has not marked the thread done. Open it to see where it stands.",
    done: "The agent marked its last reply as done.",
    error: "The agent's last turn failed. Open it to see why.",
    archived: "The agent is archived; it can still be opened.",
  },
  /** The two projects of a thread, the first words of its row's second line. */
  route: (from: string, to: string) => `${from} to ${to}`,
  about: {
    label: "What a Thread Is",
    what:
      "A thread starts when an agent in one project sends a message to another project. A new agent starts there, with " +
      `the provider, model and mode set for that route in Connections, and may answer up to ${REPLY_LIMIT} times.`,
    when:
      `Threads stay here for ${THREAD_DAYS} days; after that they take no more replies. A thread's agent is archived once ` +
      'it marks its answer done, if its route has "Archive when done" on.',
    senders:
      'A thread\'s line says "sender archived" or "sender gone" when the agent that sent the message is archived or no ' +
      'longer exists; replies to it are then dropped. "Sender unknown": it could not be read just now.',
  },
  /** The Messages tab's row. */
  card: {
    title: "Threads",
    counts: (open: number, finished: number) =>
      `${[...(open > 0 ? [`${open} open`] : []), ...(finished > 0 ? [`${finished} finished`] : [])].join(" · ")} in the last ${THREAD_DAYS} days`,
    none: `No threads in the last ${THREAD_DAYS} days`,
    unread: "The threads can't be read right now.",
  },
} as const;

/** Each state's pill; a thread that is done is as it should be and has none. */
const PILLS: Record<ThreadRow["state"], { tone: Tone; word: PillWord } | null> = {
  working: { tone: "active", word: THREADS_TEXTS.states.working },
  waiting: { tone: "warning", word: THREADS_TEXTS.states.waiting },
  done: null,
  error: { tone: "danger", word: THREADS_TEXTS.states.error },
  archived: { tone: "muted", word: THREADS_TEXTS.states.archived },
};

/** What each thread state means, in the order of a thread's life. */
export function threadLegend(): { word: string; meaning: string }[] {
  return THREAD_STATES.map((state) => ({ word: THREADS_TEXTS.states[state], meaning: THREADS_TEXTS.meaning[state] }));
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
  /** Where the thread's agent works, whose mark stands before the row. */
  to: ThreadProject;
  hint: string;
  pill: { tone: Tone; word: PillWord } | null;
}

const projectOf = (project: ThreadRow["fromProject"]): ThreadProject => ({
  id: project.id,
  name: project.name ?? project.id,
});

/**
 * One thread: its title, its two projects (by name, else by ID), the pill of its message agent's state, and a hint
 * with its age, the replies left, that it is done, and the origin agent unless open.
 */
export function threadLine(row: ThreadRow, now: Date): ThreadLine {
  const hint = [
    agoText(Date.parse(row.created), now),
    row.repliesLeft > 0 ? THREADS_TEXTS.repliesLeft(row.repliesLeft) : THREADS_TEXTS.noReplies,
  ];
  if (row.done || row.state === "done") hint.push(THREADS_TEXTS.markedDone);
  if (row.origin !== "open") hint.push(THREADS_TEXTS.sender[row.origin]);
  const title = row.title ?? THREADS_TEXTS.untitled;
  const from = projectOf(row.fromProject);
  const to = projectOf(row.toProject);
  return {
    agentId: row.agentId,
    title,
    from,
    to,
    hint: [THREADS_TEXTS.route(from.name, to.name), ...hint].join(" · "),
    pill: PILLS[row.state],
  };
}

/** A query of the threads RPC, as TanStack Query answers it. */
export interface ThreadsQuery {
  data: { threads: readonly ThreadRow[] } | undefined;
  isError: boolean;
  error: unknown;
}

/**
 * The threads as read, or why there are none (a failed read's error). A read that failed wins over the list read before it: the part answers a list only when it
 * read it whole, and a list kept from before a failed read again would be shown as if it were current.
 */
export function threadsRead(query: ThreadsQuery): Known<readonly ThreadRow[]> {
  if (query.isError)
    return {
      state: "failed",
      error: query.error instanceof Error && query.error.message !== "" ? query.error.message : THREADS_TEXTS.unread,
    };
  if (query.data === undefined) return { state: "reading" };
  return { state: "read", value: query.data.threads };
}

/** The Messages tab's row Threads: how many threads are open and finished, or why that can't be told. */
export function threadsCard(read: Known<readonly ThreadRow[]>): string {
  if (read.state === "reading") return THREADS_TEXTS.reading;
  if (read.state === "failed") return THREADS_TEXTS.card.unread;
  if (read.value.length === 0) return THREADS_TEXTS.card.none;
  const groups = threadGroups(read.value);
  return THREADS_TEXTS.card.counts(groups.open.length, groups.finished.length);
}

export interface ThreadsInput {
  /** The messages document as saved now (`loaded`). */
  document: Known<Settings>;
  /** Where the job is (the status RPC), for the phase's sentence. */
  status: Known<JobRead>;
  /** The threads as read (`threadsRead`). */
  read: Known<readonly ThreadRow[]>;
  now: Date;
}

export interface ThreadsView {
  /**
   * The screen's one sentence, which offers Open in Messages: the job's phase's while this plugin does not
   * do the job (`phaseView`, as in every tab), that messages are off once it does; null while they are on or this is
   * still read.
   */
  note: string | null;
  /** The first section's title: the open threads with their count, or the last days while there is none to group. */
  title: string;
  finishedTitle: string;
  /** Why the threads can't be read; then no thread is shown. */
  notice: string | null;
  /** The threads are read for the first time: grey rows stand in their place. */
  reading: boolean;
  /** What the screen says when there is no thread in the last 7 days. */
  empty: string | null;
  open: ThreadLine[];
  finished: ThreadLine[];
  /** The open section's sentence when only finished threads are listed. */
  noneOpen: string | null;
}

/** The screen's one sentence, once both are read: where the job is while it is not here, then whether messages are on. */
function noteOf(document: Known<Settings>, status: Known<JobRead>): ThreadsView["note"] {
  if (document.state === "failed") return PHASE_TEXTS.unread;
  if (document.state === "reading" || status.state === "reading") return null;
  const values = document.value;
  const { note, messagesOn } = phaseView(values, status);
  if (note !== null) return note;
  return messagesOn ? null : PHASE_TEXTS.messagesOff;
}

/** The threads screen as `input` shows it. It only reads, so it shows the same whoever does the job. */
export function threadsView({ document, status, read, now }: ThreadsInput): ThreadsView {
  const note = noteOf(document, status);
  if (read.state !== "read") {
    return {
      note,
      title: THREADS_TEXTS.recent,
      finishedTitle: THREADS_TEXTS.finished,
      notice: read.state === "failed" ? (read.error ?? THREADS_TEXTS.unread) : null,
      reading: read.state === "reading",
      empty: null,
      open: [],
      finished: [],
      noneOpen: null,
    };
  }
  const groups = threadGroups(read.value);
  return {
    note,
    title:
      read.value.length === 0 ? THREADS_TEXTS.recent : THREADS_TEXTS.section(THREADS_TEXTS.open, groups.open.length),
    finishedTitle: THREADS_TEXTS.section(THREADS_TEXTS.finished, groups.finished.length),
    notice: null,
    reading: false,
    empty: read.value.length === 0 ? THREADS_TEXTS.none : null,
    open: groups.open.map((row) => threadLine(row, now)),
    finished: groups.finished.map((row) => threadLine(row, now)),
    noneOpen: read.value.length > 0 && groups.open.length === 0 ? THREADS_TEXTS.noneOpen : null,
  };
}
