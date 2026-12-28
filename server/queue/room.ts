// Whether there is room for one more chat: the questions of the rules (`Answers` in `rules.ts`) that are asked outside
// the queue: the Claude account, the chats at work, the box's memory and the host's.
//
// Only asks: that moves and starts nothing and tells nobody. A check of an account made for it counts like any other, so an
// agent that waited for that account goes on by it (C17). Each answer is one of three: room, none with its reason,
// or unknown with why, which is never room (docs/classes/unknown-answered-as-settled.md). Whatever fails, comes late or
// makes no sense is unknown, and every question ends within `ROOM_LIMITS.answerMs`.
//
// The answers of `ask` take time, so whoever starts asks for them first and for the host's memory last (`hostMemory`,
// which waits for nothing), as a value read early is an old one by the start (docs/classes/stale-async-read.md).
import { freemem, totalmem } from "node:os";
import { GB } from "../../shared/box-memory";
import { boxNameOf } from "../../shared/boxes";
import { works } from "../agent-reopen";
import type { Boxes } from "../boxes";
import type { AccountRoom, ClaudeAccounts } from "../claude-accounts";
import { DeadlineError, timeRanOut, type Deadline } from "../deadline";
import type { Lifetime } from "../lifetime";
import { failure, logLine, type LogText } from "../log-text";
import { openAgents } from "../open-agents";
import type { PaseoCalls } from "../stop";
import type { Order, Queue } from "./format";
import { placesHeld, type StartStep } from "./rules";

/** The limits the owner sets. */
export interface RoomLimits {
  /** How many chats may be at work at once, the new one counted. */
  chats: number;
  /** How much memory has to be free, in GB. */
  memoryGb: number;
}

/** Not known, and why, for the log. */
export interface Unknown {
  answer: "unknown";
  why: LogText;
}
/** `chats` take a place beside the one that is to start, `others` of them are none of the queue's. */
export type ChatsRoom = { answer: "room" | "none"; chats: number; others: number; most: number } | Unknown;
/** `free` and `needs` in bytes; `free` is null for a box that doesn't run, which holds nothing up. */
export type MemoryRoom =
  { answer: "room"; free: number | null; needs: number } | { answer: "none"; free: number; needs: number } | Unknown;

/** The answers that take time, by the question of the rules each is for. */
export interface SlowAnswers {
  chats: ChatsRoom;
  boxMemory: MemoryRoom;
  account: AccountRoom | { answer: "unknown"; why: "noAnswer" };
}

export const ROOM_LIMITS = {
  /** For a question as a whole: longer than the account's own bound (`OPEN_ACCOUNT_MS`). */
  answerMs: 15_000,
  /** For one page of Paseo's list. */
  pageMs: 5_000,
};

export interface RoomDeps {
  time: Pick<Lifetime, "deadline">;
  /** The plugin's own client of Paseo, asked for at each question; one that throws counts as no answer. */
  paseo: () => Pick<PaseoCalls, "agents">;
  boxes: Pick<Boxes, "memoryNow">;
  accounts: Pick<ClaudeAccounts, "roomForStart">;
  /** The host's memory in bytes; read by default. */
  host?: () => { free: number; all: number };
}

const unknown = (why: LogText): Unknown => ({ answer: "unknown", why });

/** Whether `free` bytes are enough where `needs` are needed. */
const enough = (free: number, needs: number): MemoryRoom =>
  free >= needs ? { answer: "room", free, needs } : { answer: "none", free: Math.max(0, free), needs };

/** `freemem` is what the kernel says programs can still get (`MemAvailable`), the files it would drop for them included. */
const hostNow = () => ({ free: freemem(), all: totalmem() });

/**
 * What the start of `step` asks Paseo with, and the ID of the chat it may have already: an entry tried again keeps the
 * values and the ID of its first start until no chat can come of them (`applyStart`).
 */
function startOf({ number, order }: StartStep, queue: Queue): { order: Order; agentId: string | null } {
  const entry = queue.entries.find((e) => e.number === number);
  if (entry === undefined || entry.state === "waiting") return { order, agentId: null };
  if (entry.state === "notStarted" && entry.outcome === "spent") return { order, agentId: null };
  return { order: entry.start, agentId: entry.start.agentId };
}

export class QueueRoom {
  readonly #deps: RoomDeps;

  constructor(deps: RoomDeps) {
    this.#deps = deps;
  }

  /**
   * The answers that take time for the start of `step`, all asked at once. `queue` gives the queue as it is when it is
   * called, as it may change while Paseo answers. Never rejects.
   */
  async ask(step: StartStep, queue: () => Queue, limits: RoomLimits): Promise<SlowAnswers> {
    const { order, agentId } = startOf(step, queue());
    const [chats, boxMemory, account] = await Promise.all([
      this.#within(unknown, (time) => this.#chats(time, step.number, queue, limits)),
      this.#within(unknown, () => this.#boxMemory(order.folder, limits)),
      this.#within(
        () => ({ answer: "unknown", why: "noAnswer" }) as const,
        () => this.#deps.accounts.roomForStart(order.projectId, order.model, agentId),
      ),
    ]);
    return { chats, boxMemory, account };
  }

  /** Whether the host has memory for one more chat, by its number right now. */
  hostMemory({ memoryGb }: RoomLimits): MemoryRoom {
    const { free, all } = (this.#deps.host ?? hostNow)();
    // 0 is what Node gives when it can't read the number, and none of a running host.
    if (!(free > 0 && free <= all && all < Infinity)) return unknown(logLine`the host's free memory can't be read`);
    return enough(free, memoryGb * GB);
  }

  /** `work`'s answer, or `unknown` with why once it fails or its time is up. */
  async #within<T, U>(none: (why: LogText) => U, work: (time: Deadline) => Promise<T>): Promise<T | U> {
    const time = this.#deps.time.deadline(ROOM_LIMITS.answerMs);
    try {
      return await time.run(Infinity, () => work(time));
    } catch (error) {
      return none(error instanceof DeadlineError ? timeRanOut() : failure(error));
    } finally {
      time.release();
    }
  }

  /**
   * The chats at work on the host, whoever started them, and those that hold a place of the queue, whatever they do; each
   * once. The entry that is to start, and its chat where there is one, don't count: they are the one there has to be room for.
   */
  async #chats(time: Deadline, number: number, queue: () => Queue, { chats: most }: RoomLimits): Promise<ChatsRoom> {
    const listed = await openAgents(this.#deps.paseo(), true, (ask) => time.run(ROOM_LIMITS.pageMs, ask));
    if (listed === null) return unknown(logLine`Paseo's list of agents did not end`);
    const now = queue();
    const chats = new Set(placesHeld(now, number));
    const queues = new Set(placesHeld(now, null));
    let others = 0;
    for (const { agent } of listed) {
      if (!works(agent) || queues.has(agent.id)) continue;
      chats.add(agent.id);
      others++;
    }
    return { answer: chats.size < most ? "room" : "none", chats: chats.size, others, most };
  }

  /**
   * Whether the box of the project folder has memory for one more chat: as much as is asked for, or half of what the box
   * may use where that is less, as a small box could never have more. One that doesn't run has all of it.
   */
  async #boxMemory(folder: string, { memoryGb }: RoomLimits): Promise<MemoryRoom> {
    const name = boxNameOf(folder);
    if (name === null) return unknown(logLine`the project's folder has no name a box can have`);
    const now = await this.#deps.boxes.memoryNow(name);
    if (now.is === "unknown") return unknown(now.why);
    if (now.is === "atRest") return { answer: "room", free: null, needs: memoryGb * GB };
    return enough(now.has - now.uses, Math.min(memoryGb * GB, now.has / 2));
  }
}
