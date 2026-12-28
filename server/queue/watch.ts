// What a started entry's chat does, as Paseo says it: one look at a chat. Reads alone. What a look says decides no more
// than where the entry stands (`SeenStep`): nothing seen of a chat closes an entry or lets another start.
//
// That a chat works says nothing of its task, and that it rests says nothing of how its last turn ended. So a chat at rest
// is judged by its last turn as its history has it. Paseo writes a turn's numbers (`turnMetrics`) to a turn that came to
// its end and to no other: a failed one leaves its error with the chat, and one that someone or the end of the daemon
// stopped leaves nothing. Such a turn was interrupted if this process never saw the chat after it came up (`first`), as
// a turn stopped since was stopped by the owner.
//
// What Paseo doesn't say, or not in time, is `unknown`: the entry stays as it was, and nothing starts meanwhile.
import { messageOf } from "../../shared/one-line";
import { works } from "../agent-reopen";
import type { ClaudeAccounts } from "../claude-accounts";
import type { Deadline } from "../deadline";
import type { Lifetime } from "../lifetime";
import type { PaseoCalls } from "../stop";
import type { StartedEntry } from "./format";
import type { SeenStep } from "./rules";

export const WATCH_LIMITS = {
  /** For a look at one chat, all its calls together. */
  lookMs: 20_000,
  /** For one call. */
  callMs: 10_000,
  /** The most pages read back of one turn: 200 entries or 512 KiB each. */
  pages: 10,
  /** From when an entry works to when a chat without a trace of its turn counts as at rest: the turn has yet to begin. */
  beginsMs: 120_000,
};

type Agent = NonNullable<Awaited<ReturnType<ReturnType<PaseoCalls["agents"]["ref"]>["refresh"]>>>["agent"];
type Page = Awaited<ReturnType<ReturnType<PaseoCalls["agents"]["ref"]>["timeline"]["refetch"]>>;

/** What a chat at work does: a turn, something in the background alone, or nothing until the Claude accounts part goes on. */
export type Doing = "turn" | "background" | "account";

export type Sight =
  | { is: "seen"; step: Extract<SeenStep, { do: "works" }>; doing: Doing; sure: boolean }
  /** `sure`: a later look at the same chat in this process is no `first` one any more. */
  | { is: "seen"; step: Extract<SeenStep, { do: "needsYou" | "yourTurn" }>; doing: null; sure: boolean }
  /** `chat`: Paseo answered about the chat itself, only not about its last turn. */
  | { is: "unknown"; chat: boolean };

/** How the last turn of a chat at rest ended: by itself, or with nothing that says so; `unread`: it can't be told. */
type LastTurn = "ended" | "noEnd" | "none" | "unread";

export interface WatchDeps {
  /** The plugin's own client of Paseo, asked for at each look; one that throws counts as no answer. */
  paseo: () => Pick<PaseoCalls, "agents">;
  time: Pick<Lifetime, "deadline">;
  accounts: Pick<ClaudeAccounts, "seesTo">;
}

/** Whether the chat of `entry` had a turn under way by what the queue knows, so that a restart may have interrupted it. */
export const hadTurn = (entry: StartedEntry): boolean =>
  entry.state === "working" || (entry.state === "needsYou" && entry.why === "question");

export class QueueWatch {
  readonly #deps: WatchDeps;
  /** The chats whose last turn was seen to have ended, by Paseo's time of the change they were seen at. */
  readonly #ended = new Map<string, string>();

  constructor(deps: WatchDeps) {
    this.#deps = deps;
  }

  /**
   * Looks at the chat of `entry` at `now`, the wall clock in ms. `first`: this process has not seen it yet, so it may
   * have been cut off by the end of the one before. Never rejects.
   */
  async look(entry: StartedEntry, first: boolean, now: number): Promise<Sight> {
    const { agentId } = entry.start;
    const time = this.#deps.time.deadline(WATCH_LIMITS.lookMs);
    try {
      const chat = await this.#chat(time, agentId);
      if (chat === "gone") return seen({ do: "yourTurn", agentId, why: "gone" });
      if (chat === null) return { is: "unknown", chat: false };
      return await this.#judge(time, entry, chat, first, now);
    } catch {
      return { is: "unknown", chat: false };
    } finally {
      time.release();
    }
  }

  /** Lets go of what is remembered of every chat but these. */
  keep(agentIds: ReadonlySet<string>): void {
    for (const id of this.#ended.keys()) if (!agentIds.has(id)) this.#ended.delete(id);
  }

  async #judge(time: Deadline, entry: StartedEntry, chat: Agent, first: boolean, now: number): Promise<Sight> {
    const { agentId } = entry.start;
    if (chat.archivedAt != null) return seen({ do: "yourTurn", agentId, why: "archived" });
    if (chat.pendingPermissions.length > 0) return needsYou(agentId, "question");
    if (works(chat)) {
      const background = !(chat.status === "running" || chat.status === "initializing" || chat.activeTurn);
      return working(agentId, background && !chat.nextTurnPending ? "background" : "turn");
    }
    // Its turn failed at an account's limit, and it goes on by itself.
    if (this.#deps.accounts.seesTo(agentId) !== null) return working(agentId, "account");
    const last = await this.#lastTurn(time, chat);
    if (last === null) return { is: "unknown", chat: true };
    if (last === "ended") return seen({ do: "yourTurn", agentId, why: "rests" });
    if (chat.lastError !== undefined && chat.lastError !== "") return needsYou(agentId, "failed", chat.lastError);
    // Paseo took the task, and its turn may begin a moment later.
    const begins = entry.state === "working" && now >= entry.since && now - entry.since < WATCH_LIMITS.beginsMs;
    if (begins) return { ...working(agentId, "turn"), sure: false };
    if (last !== "noEnd") return needsYou(agentId, "unclear");
    if (hadTurn(entry) && first) return needsYou(agentId, "interrupted");
    // Told to go on, and at rest all the same after a restart: interrupted once more.
    if (first && entry.state === "needsYou" && entry.continued)
      return seen({ do: "needsYou", agentId, why: "interrupted", detail: null, anew: true });
    // Nothing new of one that needs its owner already.
    if (entry.state === "needsYou" && !hadTurn(entry)) return needsYou(agentId, entry.why, entry.detail);
    return seen({ do: "yourTurn", agentId, why: "rests" });
  }

  /** The chat as Paseo has it now, `gone` on its own word alone, null when it doesn't say. */
  async #chat(time: Deadline, agentId: string): Promise<Agent | "gone" | null> {
    const agent = this.#deps.paseo().agents.ref(agentId);
    const found = await time.run(WATCH_LIMITS.callMs, () => agent.refresh());
    if (found !== null) return found.agent;
    // Paseo says "none" also of a chat in no project; its history comes with the chat all the same (`start.ts`).
    try {
      const page = await time.run(WATCH_LIMITS.callMs, () => agent.timeline.refetch({ direction: "tail", limit: 1 }));
      return page.agent;
    } catch (error) {
      return messageOf(error) === `Agent not found: ${agentId}` ? "gone" : null;
    }
  }

  /** How the last turn of `chat` ended; null without an answer. Read once for each change of the chat. */
  async #lastTurn(time: Deadline, { id, updatedAt }: Agent): Promise<LastTurn | null> {
    if (this.#ended.get(id) === updatedAt) return "ended";
    const last = await this.#readBack(time, id);
    if (last === "ended") this.#ended.set(id, updatedAt);
    return last;
  }

  /**
   * Reads the last turn of the chat `id` from its end. Paseo marks a turn's last answer, or without one its last entry
   * but a prompt (`findTimelineTurnFooter`), and cuts a page at 200 entries or 512 KiB, also within a turn
   * (`TIMELINE_PAGE_BUDGET`, both 0.23.0): so while a page has neither mark nor answer, the turn's page before it is read.
   */
  async #readBack(time: Deadline, id: string): Promise<LastTurn | null> {
    let page: Page | null = null;
    for (let read = 0; read < WATCH_LIMITS.pages; read++) {
      const cursor: Page["startCursor"] = page && page.startCursor;
      const later: TurnEntry | undefined = page?.entries[0];
      try {
        page = await time.run(WATCH_LIMITS.callMs, () =>
          this.#deps
            .paseo()
            .agents.ref(id)
            .timeline.refetch({
              ...(cursor ? { direction: "before", cursor } : { direction: "tail" }),
              limit: 1,
              wholeTurns: true,
            }),
        );
      } catch {
        return null;
      }
      // The history changed since the page before, so Paseo served the end of it once more.
      if (later && (page.reset || page.staleCursor)) return null;
      if (page.error !== null || page.gap || page.staleCursor) return "unread";
      const { entries } = page;
      const [first, last] = [entries[0], entries.at(-1)];
      if (first === undefined || last === undefined) return later ? "unread" : "none";
      // The page before may end with the turn before.
      if (later && !continuesTurn(last, later)) return "noEnd";
      if (entries.some((entry) => entry.turnMetrics !== undefined)) return "ended";
      if (!page.hasOlder || entries.some(({ item }) => item.type === "assistant_message")) return "noEnd";
      // A prompt with a turn ID may have come into a turn under way; one without begins its turn.
      if (first.turnId === undefined && beginsTurn(first.item)) return "noEnd";
      if (page.startCursor === null) return "unread";
    }
    return "unread";
  }
}

/** What an entry of a chat's history says of its turn. */
export type TurnEntry = Pick<Page["entries"][number], "item" | "turnId">;

/** The tool calls Paseo makes of a prompt it delivered itself. */
const DELIVERED: ReadonlySet<string> = new Set([
  "heartbeat",
  "agent_message",
  "agent_finished",
  "agent_errored",
  "agent_needs_permission",
  "agent_closed",
]);

/** Whether `item` begins a turn where no turn ID says so (Paseo's `isTimelineTurnTrigger`, 0.23.0). */
const beginsTurn = (item: TurnEntry["item"]): boolean =>
  item.type === "user_message" ||
  item.type === "provider_switch" ||
  (item.type === "tool_call" && DELIVERED.has(item.name));

/**
 * Whether `next` belongs to the turn of the entry before it, as Paseo tells it (`continuesTimelineTurn`, 0.23.0). Not
 * every entry has a turn ID: the error Paseo writes after a failed turn has none.
 */
export const continuesTurn = (before: TurnEntry, next: TurnEntry): boolean =>
  before.turnId !== undefined && next.turnId !== undefined ? before.turnId === next.turnId : !beginsTurn(next.item);

const seen = (step: Extract<SeenStep, { do: "needsYou" | "yourTurn" }>): Sight => ({
  is: "seen",
  step,
  doing: null,
  sure: true,
});

const working = (agentId: string, doing: Doing) => ({
  is: "seen" as const,
  step: { do: "works" as const, agentId },
  doing,
  sure: true,
});

const needsYou = (
  agentId: string,
  why: Extract<SeenStep, { do: "needsYou" }>["why"],
  detail: string | null = null,
): Sight => seen({ do: "needsYou", agentId, why, detail });
