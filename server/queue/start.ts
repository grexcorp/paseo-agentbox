// The start of a chat for an entry of the queue: the one part of the queue that asks Paseo. Reserved in the store
// first (`store.ts`), then: create the chat without the task, look where it landed, send the task, write that it works.
// Whatever is cut off, answers late, twice or not at all, there is never a second chat, never a task sent twice and
// never a dead end:
//
// - Paseo knows a chat by the agent ID and the key it was asked with and a message by its ID, all of them in the file
//   before Paseo is asked, so it makes nothing twice. A create asked once more joins the one under way or answers with
//   its chat. What is asked with them must stay the same (`createOf`, `taskText`): Paseo refuses a known key or message
//   ID with another request.
// - An entry gets new IDs only once Paseo itself said that the old ones came to nothing and has no chat of them
//   (`spent`), and never once a send of its task has begun, which is in the file before Paseo is asked (`spentOutcome`
//   in `rules.ts`). What Paseo did not say, or not in time, is `unclear` and nothing else, and an answer after its
//   deadline is put away.
// - A task whose arrival is not known is never sent again by itself. *Try Again* reads the chat's history first and
//   sends only when all of it was read and the task isn't there, as Paseo may have forgotten the message by then, and
//   only once Paseo says again that this chat is made. That closes a creation it had left open, so it never says of this
//   chat, deleted since, that none came of it.
// - Each call to Paseo has a deadline, and so has the whole of a start: then the entry is `notStarted`, which *Skip*
//   closes without asking Paseo anything.
//
// Starts, *Try Again* and the looks run one after another in this process. One found `starting` with none of them
// under way was cut off; `look` finds out what became of it.
import { messageOf } from "../../shared/one-line";
import { modelRef } from "../../shared/paseo-values";
import { QUEUE_LIMITS } from "../../shared/queue-status";
import type { ClaudeAccounts } from "../claude-accounts";
import { DeadlineError, type Deadline } from "../deadline";
import { SerialQueue } from "../host-lock";
import type { Lifetime } from "../lifetime";
import type { PaseoCalls } from "../stop";
import type { StartedEntry } from "./format";
import { spentOutcome, type Answers, type SeenStep, type StartStep, type Step } from "./rules";
import type { Outcome, QueueStore, StartOrder } from "./store";

export interface StartLimits {
  /** For a whole start, all its calls together: so long at most does an entry stay `starting`, and *Skip* waits. */
  startMs: number;
  /** For a look at a start that was cut off, and for the tidying after a *Skip*, all calls together. */
  lookMs: number;
  /** For the create: Paseo runs the plugins' hooks in it, which get 30 s each. */
  createMs: number;
  /** For the send: Paseo opens a chat whose process has ended before it answers. */
  sendMs: number;
  /** For every other call. */
  callMs: number;
}

export const START_LIMITS: StartLimits = {
  startMs: QUEUE_LIMITS.startMs,
  lookMs: 30_000,
  createMs: 60_000,
  sendMs: 30_000,
  callMs: 10_000,
};

/** Entries read at once of a chat's history, and the most pages of it: one longer than that counts as not read. */
const PAGE = 50;
const MAX_PAGES = 40;

/** What an entry not started says when Paseo gave no words of its own. */
export const START_TEXTS = {
  noAnswer: "Paseo didn't answer in time, so it isn't known whether there's a chat.",
  notAsked: "Paseo couldn't be asked whether there's a chat.",
  noChat: "Paseo has no chat for this entry, but may still be making it.",
  chatGone: "The chat is gone, and it may have had its task.",
  notSaved: "The queue couldn't be saved, so the chat got no task.",
  cutOff: "Paseo was cut off while it made the chat, and there's none now.",
  taskUnknown: "It's not clear whether the chat got its task.",
  noTask: "There's a chat, but its history doesn't show the task.",
  notSent: "There's a chat, but it got no task yet.",
  noProject: "Paseo didn't say which project the chat is in, so it got no task.",
  elsewhere: "The chat was made in another project, so it was archived without its task.",
  elsewhereOpen: "The chat was made in another project and got no task. It may still be open.",
} as const;

/** The end of every task. A change of it makes a task sent before the change another message to Paseo. */
export const TASK_END = "If you have a question, ask it with your question tool, not only in the text of your answer.";

/** The task as it is sent: the same text at every try. */
export const taskText = (text: string): string => `${text}\n\n${TASK_END}`;

/** Marks the chat for whoever looks at it in Paseo. Nothing is decided by it: an agent can change it. */
export const QUEUE_LABEL = { agentbox: "queue" } as const;

type CreateOptions = Parameters<PaseoCalls["agents"]["create"]>[0];
type CreationSnapshot = Parameters<NonNullable<CreateOptions["onEvent"]>>[0];
type Found = NonNullable<Awaited<ReturnType<ReturnType<PaseoCalls["agents"]["ref"]>["refresh"]>>>;
type HistoryPage = Awaited<ReturnType<ReturnType<PaseoCalls["agents"]["ref"]>["timeline"]["refetch"]>>;

/** What Paseo is asked for a chat with: the same at every try, but `onEvent`, which never leaves this process. */
const createOf = ({ title, start }: StartedEntry): CreateOptions => ({
  agentId: start.agentId,
  idempotencyKey: start.key,
  cwd: start.folder,
  title,
  config: { provider: modelRef("claude", start.model), modeId: start.mode },
  labels: { ...QUEUE_LABEL },
});

/** The chat of an ID at Paseo: `none` only on Paseo's own word. */
type Chat =
  | { is: "there"; projectId: string | null; archived: boolean; atWork: boolean }
  | { is: "none" }
  | { is: "unknown"; detail: string };

/** What a create came to. `over`: Paseo said that it ended without a chat, and will not go on with it by itself. */
type Created = { is: "made" } | { is: "over"; detail: string } | { is: "unknown"; detail: string };

/** What a chat's history shows: `absent` and `empty` (no message of anyone) only once all of it was read. */
type History = { task: "there" | "absent" | "unknown"; empty: boolean };

/** What a start or a look came to, and what became of writing it. Not written, the entry is still as it was. */
export interface Settled {
  step: SeenStep;
  noted: Outcome;
}

/** What became of a skipped entry's chat: `left` when it is not known to be empty and at rest, or not known at all. */
export type Tidied = "none" | "archived" | "left";

export interface StarterDeps {
  store: QueueStore;
  /** The plugin's own client of Paseo, asked for at each call; one that throws counts as Paseo not asked. */
  paseo: () => Pick<PaseoCalls, "agents">;
  time: Pick<Lifetime, "deadline">;
  /** Told of the model of a chat before it is asked for, so that it opens with the account that has room for it. */
  accounts: Pick<ClaudeAccounts, "chatToCome">;
  limits?: Partial<StartLimits>;
}

export class QueueStarter {
  readonly #store: QueueStore;
  readonly #paseo: () => Pick<PaseoCalls, "agents">;
  readonly #time: Pick<Lifetime, "deadline">;
  readonly #accounts: StarterDeps["accounts"];
  readonly #limits: StartLimits;
  /** One start or look at a time: a look never judges a start that is under way. */
  readonly #line = new SerialQueue();

  constructor({ store, paseo, time, accounts, limits }: StarterDeps) {
    this.#store = store;
    this.#paseo = paseo;
    this.#time = time;
    this.#accounts = accounts;
    this.#limits = { ...START_LIMITS, ...limits };
  }

  /**
   * Starts the entry of `step` as `QueueStore.start` does. Answers as soon as the start has begun or is refused;
   * `settled` answers once the chat has its task or the entry is `notStarted`, at most `startMs` later.
   */
  start(
    revision: number,
    step: StartStep,
    answers: () => Answers,
  ): Promise<Outcome | { is: "begun"; settled: Promise<Settled> }> {
    return new Promise((resolve, reject) => {
      this.#line
        .run(async () => {
          const made = await this.#store.start(revision, step, answers, (order) => this.#begin(order));
          if (made.is !== "begun") return resolve(made);
          const settled = made.answer.then((seen) => this.#note(seen));
          resolve({ is: "begun", settled });
          await settled;
        })
        .catch(reject);
    });
  }

  /**
   * Finds out what became of a start that was cut off, or that is still unclear. Only reads at Paseo. An entry left
   * `starting` becomes `working` when its chat's history shows the task, else `notStarted`; one `notStarted` becomes
   * `working` once the history shows the task, as Paseo delivers a task it took by itself. Null when there is none, or
   * nothing new of it. For the first look after a start of the plugin, and for every later one.
   */
  look(): Promise<Settled | null> {
    return this.#line.run(async () => {
      const held = await this.#store.read();
      if (held.is !== "read") return null;
      const entry = held.queue.entries.find((e) => e.state === "starting" || e.state === "notStarted");
      if (entry === undefined || (entry.state === "notStarted" && entry.outcome === "spent")) return null;
      const step = await this.#within(this.#limits.lookMs, (time) => this.#whatBecame(time, entry));
      if (entry.state === "notStarted" && step.do !== "works") return null;
      return this.#note(step);
    });
  }

  /**
   * Skips the entry `number`, which asks Paseo nothing. When it was one not started, its chat is archived afterwards,
   * once all of its history shows that nobody ever wrote to it (`tidied`).
   */
  async skip(
    revision: number,
    number: number,
    others: "stay" | "start",
  ): Promise<{ made: Outcome; tidied: Promise<Tidied> }> {
    const made = await this.#store.change(revision, { do: "skip", number, others });
    const closed = made.is === "saved" ? made.queue.closed.find((c) => c.number === number) : undefined;
    // Only an entry closed as not started keeps its text.
    if (closed === undefined || closed.text === null) return { made, tidied: Promise.resolve("none") };
    const tidied = this.#line.run(() => this.#within(this.#limits.lookMs, (time) => this.#tidy(time, closed.agentId)));
    return { made, tidied };
  }

  /** A start just handed out, or one handed out once more: what it came to. Never rejects. */
  #begin({ entry, again }: StartOrder): Promise<SeenStep> {
    return this.#within(this.#limits.startMs, async (time) => {
      const { agentId } = entry.start;
      let chat: Chat = again ? await this.#chat(time, agentId) : { is: "none" };
      const wasThere = chat.is === "there";
      // One that may have had its task and is gone is not asked for again: should Paseo have forgotten its creation, it
      // would make the chat anew.
      if (chat.is === "none" && !entry.start.sent) {
        this.#accounts.chatToCome(agentId, entry.start.model);
        const created = await this.#create(time, entry);
        // Asked after the create, whatever it answered: only then does "none" say anything about it.
        chat = await this.#chat(time, agentId);
        if (created.is === "over" && chat.is === "none") {
          this.#accounts.chatToCome(agentId, null);
          return spent(entry, created.detail);
        }
        if (created.is !== "made")
          return chat.is === "there"
            ? unclear(agentId, START_TEXTS.notSent)
            : notStarted(agentId, "unclear", created.detail, false);
      }
      if (chat.is !== "there") return withoutChat(entry, chat);
      if (again) {
        const { task } = await this.#history(time, agentId, entry);
        if (task === "there") return { do: "works", agentId };
        if (task === "unknown") return unclear(agentId, START_TEXTS.taskUnknown);
      }
      if (chat.projectId === null) return unclear(agentId, START_TEXTS.noProject);
      if (chat.projectId !== entry.start.projectId) {
        return (await this.#archiveEmpty(time, agentId, chat))
          ? spent(entry, START_TEXTS.elsewhere)
          : unclear(agentId, START_TEXTS.elsewhereOpen);
      }
      if (wasThere && (await this.#create(time, entry)).is !== "made") return unclear(agentId, START_TEXTS.noTask);
      return this.#send(time, entry);
    });
  }

  /** What Paseo has of a start nobody follows any more. Creates and sends nothing. Never rejects. */
  async #whatBecame(time: Deadline, entry: StartedEntry): Promise<SeenStep> {
    const { agentId, projectId } = entry.start;
    const chat = await this.#chat(time, agentId);
    if (chat.is !== "there") return withoutChat(entry, chat);
    const { task } = await this.#history(time, agentId, entry);
    if (task === "there") return { do: "works", agentId };
    if (task === "unknown") return unclear(agentId, START_TEXTS.taskUnknown);
    if (chat.archived && chat.projectId !== null && chat.projectId !== projectId)
      return spent(entry, START_TEXTS.elsewhere);
    return unclear(agentId, START_TEXTS.noTask);
  }

  /** Asks Paseo for the chat, without its task; for one it has made it only says so again. */
  async #create(time: Deadline, entry: StartedEntry): Promise<Created> {
    // The client's error holds Paseo's words only; whether it was a no for good stands in what it reports of the
    // creation (`CreationSnapshot`), and that comes before the error.
    const told: { last: CreationSnapshot | null } = { last: null };
    try {
      await time.run(this.#limits.createMs, () =>
        this.#paseo().agents.create({ ...createOf(entry), onEvent: (snapshot) => (told.last = snapshot) }),
      );
      return { is: "made" };
    } catch (error) {
      if (error instanceof DeadlineError) return { is: "unknown", detail: START_TEXTS.noAnswer };
      const { last } = told;
      if (last?.phase !== "failed" || last.outcomeUnknown === undefined)
        return { is: "unknown", detail: messageOf(error) };
      // Either way Paseo does not go on with this key: it tries again only when asked, or never.
      return { is: "over", detail: last.outcomeUnknown ? START_TEXTS.cutOff : (last.error ?? messageOf(error)) };
    }
  }

  /** The chat `agentId` as Paseo has it now. */
  async #chat(time: Deadline, agentId: string): Promise<Chat> {
    let found: Found | null;
    try {
      found = await time.run(this.#limits.callMs, () => this.#paseo().agents.ref(agentId).refresh());
    } catch (error) {
      return { is: "unknown", detail: error instanceof DeadlineError ? START_TEXTS.noAnswer : START_TEXTS.notAsked };
    }
    if (found === null) return this.#noneAtAll(time, agentId);
    const projectId = found.project?.projectKey;
    const { status, archivedAt } = found.agent;
    return {
      is: "there",
      projectId: typeof projectId === "string" && projectId !== "" ? projectId : null,
      archived: archivedAt != null,
      atWork: status === "running" || status === "initializing",
    };
  }

  /**
   * Paseo says "no chat" also of one whose workspace is in no project, to a client that does not know such workspaces.
   * Its history is not held back, so only when Paseo doesn't know the chat there either is there none. It says so in one
   * sentence about this ID (`AgentNotFoundError` in its agent/agent-loading.ts); a history has other errors too.
   */
  async #noneAtAll(time: Deadline, agentId: string): Promise<Chat> {
    try {
      await time.run(this.#limits.callMs, () =>
        this.#paseo().agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 1 }),
      );
      return { is: "unknown", detail: START_TEXTS.noProject };
    } catch (error) {
      if (messageOf(error) === `Agent not found: ${agentId}`) return { is: "none" };
      return { is: "unknown", detail: START_TEXTS.notAsked };
    }
  }

  /**
   * Whether the chat's history shows the task: its message ID, or exactly its text, as Paseo's own search for a
   * message does after a restart (a history read anew from Claude has lost the ID). Read from the end, page by page.
   */
  async #history(time: Deadline, agentId: string, entry: StartedEntry | null): Promise<History> {
    const text = entry && taskText(entry.text).trim();
    let empty = true;
    let cursor: HistoryPage["startCursor"] = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      let read: HistoryPage;
      const from = cursor;
      try {
        read = await time.run(this.#limits.callMs, () =>
          this.#paseo()
            .agents.ref(agentId)
            .timeline.refetch(
              from ? { direction: "before", cursor: from, limit: PAGE } : { direction: "tail", limit: PAGE },
            ),
        );
      } catch {
        return { task: "unknown", empty: false };
      }
      // `reset`: the history changed since the page before, so Paseo served the end of it once more.
      if (read.error !== null || read.gap || read.staleCursor || (from !== null && read.reset))
        return { task: "unknown", empty: false };
      for (const { item } of read.entries) {
        if (item.type !== "user_message") continue;
        empty = false;
        const { clientMessageId, messageId } = item;
        const key = entry?.start.key;
        if (key !== undefined && (clientMessageId === key || messageId === key || item.text.trim() === text))
          return { task: "there", empty };
      }
      if (!read.hasOlder) return { task: "absent", empty };
      if (read.startCursor === null) break;
      cursor = read.startCursor;
    }
    return { task: "unknown", empty: false };
  }

  /** Sends the task. Any answer but a yes leaves open whether Paseo took it: its no may come after it did. */
  async #send(time: Deadline, entry: StartedEntry): Promise<SeenStep> {
    const { agentId, key } = entry.start;
    // From here on the chat may have its task, also when this process ends at once.
    const marked = await this.#write({ do: "sends", agentId });
    if (marked.is !== "saved" && marked.is !== "same") return unclear(agentId, START_TEXTS.notSaved);
    try {
      await time.run(this.#limits.sendMs, () =>
        this.#paseo().agents.ref(agentId).send(taskText(entry.text), { messageId: key, activeTurnBehavior: "queue" }),
      );
      return { do: "works", agentId };
    } catch (error) {
      const { task } = await this.#history(time, agentId, entry);
      if (task === "there") return { do: "works", agentId };
      return unclear(agentId, error instanceof DeadlineError ? START_TEXTS.taskUnknown : messageOf(error));
    }
  }

  /**
   * Archives a chat that is not to be used, `chat` as just looked at, but only when nobody ever wrote to it and nothing
   * runs in it: else it is someone's by now. Whether it is archived.
   */
  async #archiveEmpty(time: Deadline, agentId: string, chat: Extract<Chat, { is: "there" }>): Promise<boolean> {
    if (chat.archived) return true;
    if (chat.atWork || !(await this.#history(time, agentId, null)).empty) return false;
    try {
      await time.run(this.#limits.callMs, () => this.#paseo().agents.ref(agentId).archive());
      return true;
    } catch {
      return false;
    }
  }

  /** Tidies the chat of a skipped entry away. */
  async #tidy(time: Deadline, agentId: string): Promise<Tidied> {
    const chat = await this.#chat(time, agentId);
    if (chat.is === "none") return "none";
    return chat.is === "there" && (await this.#archiveEmpty(time, agentId, chat)) ? "archived" : "left";
  }

  /** `work` under a deadline of its own. */
  async #within<T>(ms: number, work: (time: Deadline) => Promise<T>): Promise<T> {
    const time = this.#time.deadline(ms);
    try {
      return await work(time);
    } finally {
      time.release();
    }
  }

  async #note(step: SeenStep): Promise<Settled> {
    return { step, noted: await this.#write(step) };
  }

  /** Writes `step` on the queue of now: it is about this chat alone, whatever else changed meanwhile. */
  async #write(step: Step): Promise<Outcome> {
    for (;;) {
      const held = await this.#store.read();
      if (held.is !== "read") return held;
      const made = await this.#store.change(held.queue.revision, step);
      if (made.is !== "refused" || made.refusal.why !== "stale") return made;
    }
  }
}

const notStarted = (agentId: string, outcome: "spent" | "unclear", detail: string, chat: boolean): SeenStep => ({
  do: "notStarted",
  agentId,
  outcome,
  chat,
  detail,
});

/** What a start is whose chat is there, but maybe without its task. */
const unclear = (agentId: string, detail: string): SeenStep => notStarted(agentId, "unclear", detail, true);

/** What a start is whose chat came to nothing: new IDs at the next *Try Again*, if its task was never sent. */
const spent = ({ start }: StartedEntry, detail: string): SeenStep =>
  notStarted(start.agentId, spentOutcome(start), detail, false);

/** What a start is without a chat known at Paseo. */
function withoutChat({ start }: StartedEntry, chat: Exclude<Chat, { is: "there" }>): SeenStep {
  const none = start.sent ? START_TEXTS.chatGone : START_TEXTS.noChat;
  return notStarted(start.agentId, "unclear", chat.is === "none" ? none : chat.detail, false);
}
