// The queue's planner: joins the store, the room, the start and the watch, and is all the plugin has of the queue. It
// looks at what is there, writes what it saw, tells the owner what needs him, and starts the next entry when all that a
// start needs is known and yes. It acts by itself only in box mode, with a client of Paseo of the plugin's own and with
// the queue turned on: without one of them it reads nothing, asks nobody and has no timer.
//
// One look (`#round`) at a time, in this order: the settings, the file (one that couldn't be written is written again
// first), a start that was cut off, the chats of the started entries, the pushes, the next start. So after a restart
// nothing starts before every chat is known. A look comes once a minute while an entry is open, and a moment after
// something happened: a turn ended, a question came, a chat was archived, a press, a change of the settings.
//
// The order against values that grow old: what takes time is asked first, all at once; then the settings once more; and
// what is in memory (the stop, the settings as told since, the host's memory) last, by the store itself, right before
// and right after it writes the reservation (`QueueStore.start`). A start under way holds up no look: it goes on beside
// it, and the next one waits for its end and two minutes more, so that the new chat shows in the memory.
//
// The owner is told by a push what Paseo can't know. That he is told of entries is written first (`told`), so such a push
// may get lost but never comes twice. That the queue stands still for another reason is kept in memory alone, as its file
// may be what fails: a new process tells it once more. A push and a log line name the project and the entry's number,
// never its title or text.
import { createHash } from "node:crypto";
import { CONTINUE_PROMPT } from "../../shared/claude-texts";
import type { QueueSettings } from "../../shared/queue-settings";
import { sameData } from "../../shared/same-data";
import type { WaitReason } from "../../shared/queue-status";
import type { SetupLine } from "../../shared/setup-checklist";
import type { Boxes } from "../boxes";
import type { ClaudeAccounts } from "../claude-accounts";
import type { DataFolder } from "../data-dir";
import type { Lifetime, Registration } from "../lifetime";
import { failure, logLine, outside, type LogText } from "../log-text";
import { setupRoom } from "../setup-checklist";
import type { PaseoCalls, PluginHost } from "../stop";
import { wallMs } from "../time";
import type { Entry, Order, Queue, StartedEntry, Told } from "./format";
import { queuePush, type QueuePush } from "./pushes";
import { QueueRoom, type RoomDeps } from "./room";
import type { QueueSettingsStore } from "./settings";
import {
  nextUp,
  whatHolds,
  type Answer,
  type Hold,
  type OwnerStep,
  type Refusal,
  type StartStep,
  type Step,
} from "./rules";
import { QueueStarter } from "./start";
import {
  answersOf,
  causeOf,
  holdReason,
  missingChoices,
  queueStatus,
  unseen,
  type Cause,
  type ChatFact,
  type Facts,
  type Here,
  type Measured,
  stands,
  type Project,
  type QueueStatus,
  type SettingsNow,
  type Standstill,
} from "./status";
import { QueueStore, type Outcome } from "./store";
import { hadTurn, QueueWatch } from "./watch";

/** Between two looks while an entry is open. */
export const BEAT_MS = 60_000;
/** From something that happened to the look at it: what comes together is looked at once. */
export const SOON_MS = 1_000;
/** From the end of a start to the next one, so that the new chat shows in the memory. */
export const REST_MS = 120_000;
/** How long an entry waits for its owner before he is told, once for each. */
export const WAITS_MS = { "2h": 2 * 3_600_000, "24h": 24 * 3_600_000 } as const;
/** From when an entry was interrupted, or is unclear, to the push of it: after a restart Paseo may go on by itself. */
export const SETTLES_MS = 50_000;
/** From when Paseo says nothing of one chat, though it answers else, to when that is unclear for its owner. */
export const UNREAD_MS = 10 * 60_000;
/** For each question the planner asks by itself: the settings, the projects, the setup. */
const ASK_MS = 15_000;
/** For *Continue*: Paseo opens a chat whose process has ended before it answers. */
const CONTINUE_MS = 30_000;

/** The settings as the planner reads them, hears of a change of them, and closes them. */
export type QueueSettingsHandle = Pick<QueueSettingsStore, "read" | "subscribe" | "close">;

export interface PlannerDeps {
  /** Whether the daemon runs in box mode. */
  boxMode: boolean;
  host: Pick<PluginHost, "whenOwnPaseo" | "notify">;
  lifetime: Lifetime;
  data: DataFolder;
  settings: QueueSettingsHandle;
  setup: (paseo: PaseoCalls) => Promise<readonly SetupLine[]>;
  boxes: Pick<Boxes, "memoryNow">;
  accounts: Pick<ClaudeAccounts, "roomForStart" | "chatToCome" | "seesTo" | "gatewaySet" | "label">;
  log: (line: LogText) => void;
  /** The wall clock in ms. */
  now?: () => number;
  /** For tests: the queue's file, and the host's memory. */
  store?: QueueStore;
  memory?: RoomDeps["host"];
}

/** What a press gets when nothing was tried: there is no queue on this host, or the plugin has stopped. */
export type NotTried = { is: "notHere" } | { is: "stopped" };

export class QueuePlanner {
  readonly #deps: PlannerDeps;
  readonly #life: Registration;
  readonly #now: () => number;
  readonly #store: QueueStore;
  readonly #starter: QueueStarter;
  readonly #room: QueueRoom;
  readonly #watch: QueueWatch;
  /** The plugin's own client, once it counts. */
  #paseo: PaseoCalls | null = null;
  #settings: SettingsNow = { is: "unread" };
  /** Goes up with each change of the settings, as it is told. */
  #changes = 0;
  /** After how many of them the settings held were read. */
  #settingsOf = 0;
  /** The look under way, and whether another one is to follow it. */
  #looking: Promise<void> | null = null;
  #again = false;
  #timer: { at: number; cancel: () => void } | null = null;
  /** The start under way, to its end. */
  #starting: Promise<void> | null = null;
  #restsUntil: number | null = null;
  /** Whether the file was read once by this process: the first time tells of a start made just before a restart. */
  #restored = false;
  /** Whether the queue was on, with its file read, when the settings were last known. */
  #wasOn = false;
  #projects: Project[] | null = null;
  /** What Paseo said of them last, for their names alone, once it is no longer asked (`#quiet`). */
  #projectsBefore: Project[] | null = null;
  #measured: Measured | null = null;
  /** The setup's newest answer where it was asked alone. */
  #setup: Facts["setup"] = null;
  readonly #chats = new Map<string, ChatFact>();
  /** The chats seen since this process began: one stopped before that was interrupted. */
  readonly #seen = new Set<string>();
  /** Since when Paseo says nothing of a chat, though it answers else. */
  readonly #unread = new Map<string, number>();
  /** Why the queue stands still without an entry of its own to blame, since when, and whether the owner was told. */
  #stood: { why: Standstill; since: number; told: boolean } | null = null;

  constructor(deps: PlannerDeps) {
    const { lifetime, accounts, boxes } = deps;
    this.#deps = deps;
    this.#now = deps.now ?? wallMs;
    this.#life = lifetime.own("begin", () => undefined);
    // What waits for Paseo ends as the stop begins; the file's reads and writes have limits of their own.
    const time = { deadline: (ms: number) => lifetime.deadline(ms, this.#life.signal) };
    const paseo = (): PaseoCalls => {
      if (this.#paseo === null) throw new Error("the plugin has no client of Paseo yet");
      return this.#paseo;
    };
    this.#store = deps.store ?? new QueueStore(deps.data, lifetime, { now: this.#now });
    this.#starter = new QueueStarter({ store: this.#store, paseo, time, accounts });
    this.#room = new QueueRoom({ time, paseo, boxes, accounts, ...(deps.memory ? { host: deps.memory } : {}) });
    this.#watch = new QueueWatch({ paseo, time, accounts });
    if (this.#here !== "here") return;
    // The last step: what a start or a press still writes has ended by then, or never will.
    // The settings first: whoever has the queue's file changes them alone.
    lifetime.own("report", async () => {
      await deps.settings.close();
      await this.#store.close();
    });
    const looks = () => {
      if (this.#paseo !== null) this.#life.background(() => this.#lookNow());
    };
    deps.settings.subscribe(() => {
      this.#changes++;
      looks();
    });
    deps.host.whenOwnPaseo((own) => {
      this.#paseo = own;
      looks();
    });
  }

  // ---- What the plugin tells it ----

  /** Something happened that may matter to the queue: a turn ended, a question came, a chat was archived. */
  soon(): void {
    // Turned off, or with settings that are not valid, it looks only at their next change, which is told.
    const { is } = this.#settings;
    const idle = is === "invalid" || (this.#settings.is === "read" && !this.#settings.values.on);
    if (this.#paseo !== null && !idle) this.#lookIn(SOON_MS);
  }

  /** Whether a queue can run on this host. The plugin adds its hooks for it only then. */
  get here(): boolean {
    return this.#here === "here";
  }

  // ---- What the owner asks for (the Queue tab) ----

  /** All there is to show, as known now: reads the settings and the file, and asks Paseo nothing. */
  async status(): Promise<QueueStatus> {
    if (this.#here === "here" && !this.#life.begun) {
      // Read once more where a change came meanwhile: that is no settings that can't be read.
      while (!(await this.#readSettings()));
      await this.#store.read();
    }
    return this.#status();
  }

  /** As `status`, once everything was looked at and measured anew, also while the queue is off. */
  async look(): Promise<QueueStatus> {
    if (this.#here !== "here" || this.#life.begun || this.#paseo === null) return this.status();
    const began = this.#now();
    await this.#lookNow();
    const settings = this.#settings;
    // Turned off or with settings that can't be used, no look of its own comes to the chats.
    if (settings.is !== "read" || !settings.values.on) {
      await this.#store.read();
      await this.#readProjects();
      await this.#watchAll();
    }
    if (settings.is === "read" && (this.#measured === null || this.#measured.at < began)) {
      // Without a start to measure for, as while nothing is chosen yet, the setup still says whether one could be.
      if ((await this.#measure(settings.values, null)) === null) await this.setupNow();
    }
    return this.#status();
  }

  // ---- What a change of the owner is checked by (`calls.ts`) ----

  /** What this host lacks for a queue, null for nothing. */
  get lacks(): "boxMode" | null {
    return this.#here === "here" ? null : this.#here;
  }

  /** Why this process doesn't have the queue, null while it has it: another one does, or it can't be found out. */
  get without(): "elsewhere" | "unreadable" | null {
    return this.#store.without;
  }

  /** Whether the setup closes all starts, asked now: `unknown` also before the plugin has its client. */
  async setupNow(): Promise<Answer> {
    const paseo = this.#paseo;
    if (paseo === null) return "unknown";
    const lines = await this.#asked(() => this.#deps.setup(paseo), "the setup");
    const answer = lines === null ? "unknown" : setupRoom(lines);
    this.#setup = { at: this.#now(), answer };
    return answer;
  }

  /** Whether Paseo has the project `id`, asked now; null while it doesn't say. */
  async hasProject(id: string): Promise<boolean | null> {
    await this.#readProjects();
    return this.#projects?.some((project) => project.id === id) ?? null;
  }

  /** The first of `holds` as a reader is told it, with the numbers measured last. */
  whyHeld(holds: readonly Hold[]): WaitReason | null {
    const facts = this.#facts();
    for (const hold of holds) {
      const reason = holdReason(facts, hold);
      if (reason !== null) return reason;
    }
    return null;
  }

  /** Changes the queue by `step`, decided on the queue of `revision`. A *Skip* of an entry not started tidies its chat. */
  press(revision: number, step: OwnerStep): Promise<Outcome | NotTried> {
    return this.#pressed(async () => {
      if (step.do !== "skip") return this.#store.change(revision, step);
      const { made, tidied } = await this.#starter.skip(revision, step.number, step.others);
      this.#life.background(async () => void (await tidied));
      return made;
    });
  }

  /**
   * *Try Again* of the entry `number`, not started or not known to be. The owner's own press: a pause and missing room
   * hold it, all asked for now, and neither another entry nor the rest after a start.
   */
  tryAgain(revision: number, number: number): Promise<Outcome | { is: "begun" } | NotTried> {
    return this.#pressed(async () => {
      await this.#readSettings();
      const held = await this.#store.read();
      if (held.is !== "read") return held;
      const { queue } = held;
      const found = entryIn(queue, revision, number, "notStarted");
      if (!found.ok) return found.refused;
      const refused = (holds: Hold[]): Outcome => ({ is: "refused", refusal: { why: "held", holds }, queue });
      const settings = this.#settings;
      if (settings.is !== "read") return refused([{ by: "on", answer: "unknown" }]);
      if (this.#paseo === null) return refused([{ by: "chats", answer: "unknown" }]);
      if (!settings.values.on) return refused([{ by: "on", answer: "none" }]);
      const order = await this.#order(settings.values);
      // Only a start with new IDs takes the settings of now: another one keeps its own.
      const { outcome, start } = found.entry;
      const used = "by" in order && outcome !== "spent" ? start : order;
      if ("by" in used) return refused([used]);
      const { projectId, folder, model, mode } = used;
      return this.#start(revision, { do: "again", number, order: { projectId, folder, model, mode } }, settings.values);
    });
  }

  /**
   * *Continue* of the entry `number`, interrupted by a restart: tells its chat to go on, once however often it is
   * pressed, as Paseo knows the message by its ID. Looks at the chat first; one that isn't interrupted any more is only
   * noted as it is. That it is told is in the file first (`continued`), so a restart that interrupts it before it works is
   * another interruption, with another ID. `unknown`: Paseo didn't say whether it took the message, and the next look tells.
   */
  goOn(revision: number, number: number): Promise<Outcome | NotTried> {
    return this.#pressed(async () => {
      const held = await this.#store.read();
      if (held.is !== "read") return held;
      const { queue } = held;
      const found = entryIn(queue, revision, number, "needsYou");
      if (!found.ok) return found.refused;
      const { entry } = found;
      if (entry.why !== "interrupted")
        return { is: "refused", refusal: { why: "wrongState", state: entry.state }, queue };
      const paseo = this.#paseo;
      const sight = await this.#watchOne(entry);
      if (paseo === null || !sight.known)
        return { is: "unknown", error: new Error("Paseo did not say how the chat is") };
      const { agentId } = entry.start;
      const noted = await this.#write({ do: "continues", agentId }, [entry]);
      if (noted === null) return { is: "refused", refusal: { why: "stale" }, queue: this.#queue ?? queue };
      if (noted.is !== "saved" && noted.is !== "same") return noted;
      try {
        await this.#life
          .deadline(CONTINUE_MS, this.#life.signal)
          .waitOnce(
            () =>
              paseo.agents
                .ref(agentId)
                .send(CONTINUE_PROMPT, { messageId: continueId(entry), activeTurnBehavior: "queue" }),
            { reject: () => new Error("Paseo didn't answer in time") },
          );
      } catch (error) {
        return { is: "unknown", error };
      }
      return this.#write({ do: "works", agentId });
    });
  }

  /** *Try Again* after the queue couldn't be saved: writes it once more as it is. */
  saveAgain(): Promise<Outcome | NotTried> {
    return this.#pressed(() => this.#store.saveAgain());
  }

  /** *Read Again* after the queue couldn't be read. */
  readAgain(): Promise<Outcome | NotTried> {
    return this.#pressed(async () => {
      const held = await this.#store.readAgain();
      return held.is === "read" ? { is: "same", queue: held.queue } : held;
    });
  }

  /** Nothing of the queue, whatever turns the planner into text. */
  toJSON(): Record<string, never> {
    return {};
  }

  // ---- The look ----

  get #here(): Here {
    return this.#deps.boxMode ? "here" : "boxMode";
  }

  get #queue(): Queue | null {
    const { held } = this.#store;
    return held?.is === "read" ? held.queue : null;
  }

  /** A press: tried unless there is no queue here or the stop has begun, and looked at right after. */
  async #pressed<T>(work: () => Promise<T>): Promise<T | NotTried> {
    if (this.#here !== "here") return { is: "notHere" };
    if (this.#life.begun) return { is: "stopped" };
    const made = work();
    this.#life.background(() => made.then(nothing, nothing));
    try {
      return await made;
    } finally {
      this.soon();
    }
  }

  /** The next look in `ms` at the latest. */
  #lookIn(ms: number): void {
    const at = this.#life.time.now() + ms;
    if (this.#timer !== null && this.#timer.at <= at) return;
    this.#timer?.cancel();
    const cancel = this.#life.later(ms, () => {
      this.#timer = null;
      this.#life.background(() => this.#lookNow());
    });
    this.#timer = this.#life.begun ? null : { at, cancel };
  }

  /** One look, or one more once the one under way has ended. Never rejects. */
  #lookNow(): Promise<void> {
    if (this.#looking !== null) {
      this.#again = true;
      return this.#looking;
    }
    this.#looking = (async () => {
      do {
        this.#again = false;
        try {
          await this.#round();
        } catch (error) {
          this.#deps.log(logLine`queue: a look failed: ${failure(error)}`);
          this.#lookIn(BEAT_MS);
        }
      } while (this.#again && !this.#life.begun);
    })().finally(() => (this.#looking = null));
    return this.#looking;
  }

  async #round(): Promise<void> {
    await this.#readSettings();
    const settings = this.#settings;
    if (settings.is === "unread") {
      this.#standsStill({ why: "settingsUnread" });
      return this.#lookIn(BEAT_MS);
    }
    if (settings.is === "invalid") {
      this.#standsStill({ why: "settingsInvalid" });
      // It changes only by a change, which is told: a look comes only until the owner was told, who may not know.
      const untold = this.#wasOn && this.#queue?.entries.length !== 0 && this.#stood?.told !== true;
      return untold ? this.#lookIn(BEAT_MS) : this.#noBeat();
    }
    if (!settings.values.on) {
      this.#wasOn = false;
      return this.#quiet();
    }

    let held = await this.#store.readAgain();
    if (held.is === "read" && held.unsaved) {
      await this.#store.saveAgain();
      held = await this.#store.read();
    }
    if (held.is !== "read") {
      this.#standsStill({ why: held.is });
      return this.#lookIn(BEAT_MS);
    }
    this.#restore(held.queue);
    this.#wasOn = true;
    if (held.queue.entries.length === 0 && !held.unsaved) {
      this.#forget(held.queue);
      return this.#quiet();
    }
    this.#lookIn(BEAT_MS);
    if (this.#life.begun) return;

    await this.#readProjects();
    await this.#watchAll();
    if (this.#queue !== null) await this.#push(this.#queue);
    await this.#next(settings.values);
    this.#standsStill(causeOf(this.#facts()));
  }

  /** Nothing is to be looked at until something happens, and nothing stands still. */
  #quiet(): void {
    this.#stood = null;
    // Nobody asks for them any more, so what Paseo said last may be long over: it gives a name, and decides nothing.
    this.#projectsBefore = this.#projects ?? this.#projectsBefore;
    this.#projects = null;
    this.#noBeat();
  }

  /** No look comes by itself. */
  #noBeat(): void {
    this.#timer?.cancel();
    this.#timer = null;
  }

  /**
   * After a restart the queue rests as after a start if one may have ended less than two minutes ago: nothing says when
   * one did, but none ended after the newest change of an entry that was started.
   */
  #restore(queue: Queue): void {
    if (this.#restored) return;
    this.#restored = true;
    const now = this.#now();
    const changes = [
      ...queue.entries.flatMap((e) => ("start" in e ? [e.since] : [])),
      ...queue.closed.map((c) => c.at),
    ];
    const last = Math.max(0, ...changes.filter((at) => at <= now));
    if (last + REST_MS > now) this.#restsUntil = last + REST_MS;
  }

  /** Lets go of what is known of chats that are no entry's any more. */
  #forget(queue: Queue): void {
    const ids = new Set(queue.entries.flatMap((e) => ("start" in e ? [e.start.agentId] : [])));
    for (const of of [this.#chats, this.#seen, this.#unread])
      for (const id of of.keys()) if (!ids.has(id)) of.delete(id);
    this.#watch.keep(ids);
  }

  /** Finds out what a start that was cut off came to, looks at the chats of all started entries, and writes it. */
  async #watchAll(): Promise<void> {
    if (this.#starting === null && this.#queue?.entries.some(isBetween)) await this.#starter.look();
    const queue = this.#queue;
    if (queue === null) return;
    this.#forget(queue);
    await Promise.all(queue.entries.map((e) => (isWatched(e) ? this.#watchOne(e) : null)));
  }

  /** Looks at the chat of `entry` and writes what was seen, unless the entry changed meanwhile. */
  async #watchOne(entry: StartedEntry): Promise<ChatFact> {
    const { agentId } = entry.start;
    const now = this.#now();
    const sight = await this.#watch.look(entry, !this.#seen.has(agentId), now);
    const before = this.#chats.get(agentId);
    let fact: ChatFact;
    if (sight.is === "seen") {
      this.#unread.delete(agentId);
      fact = { at: now, known: true, doing: sight.doing };
      const noted = await this.#write(sight.step, [entry]);
      // Seen for the first time counts once the queue has it: until then the next look is the first one still.
      if (sight.sure && (noted === null || noted.is === "saved" || noted.is === "same")) this.#seen.add(agentId);
    } else {
      fact = { at: before?.at ?? null, known: false, doing: before?.doing ?? null };
      // Paseo as a whole may be away: that passes, and says nothing of this chat.
      if (!sight.chat && this.#projects === null) this.#unread.delete(agentId);
      else if (now - (this.#unread.get(agentId) ?? now) >= UNREAD_MS) {
        // Paseo answers, but never about this chat: its owner looks himself, or the queue stood for good.
        fact = { at: now, known: true, doing: null };
        await this.#write({ do: "needsYou", agentId, why: "unclear", detail: null }, [entry]);
      } else if (!this.#unread.has(agentId)) this.#unread.set(agentId, now);
    }
    this.#chats.set(agentId, fact);
    return fact;
  }

  /**
   * Writes `step` on the queue of now; it is about chats alone. With `was` only while those entries are still as they
   * were looked at, else null: a newer state is never put back by an older sight.
   */
  async #write(step: Step, was: readonly StartedEntry[]): Promise<Outcome | null>;
  async #write(step: Step): Promise<Outcome>;
  async #write(step: Step, was: readonly StartedEntry[] = []): Promise<Outcome | null> {
    for (;;) {
      const held = await this.#store.read();
      if (held.is !== "read") return held;
      const { queue } = held;
      if (!was.every((entry) => queue.entries.some((e) => e.number === entry.number && sameData(e, entry))))
        return null;
      const made = await this.#store.change(queue.revision, step);
      if (made.is !== "refused" || made.refusal.why !== "stale") return made;
    }
  }

  // ---- The next start ----

  /** Starts the next entry of the queue, if all of it is known and says yes. */
  async #next(settings: QueueSettings): Promise<void> {
    const queue = this.#queue;
    if (queue === null || this.#life.begun || this.#starting !== null) return;
    const entry = nextUp(queue);
    if (entry === null || queue.paused || this.#store.held?.is !== "read" || this.#store.held.unsaved) return;
    if (missingChoices(settings).length > 0 || unseen(queue, this.#chats) !== null) return;
    // Whatever of the queue itself holds: nothing is asked for a start that can't be.
    if (whatHolds(queue, false, ALL_ROOM).length > 0) return;
    const rests = this.#rests();
    if (rests > 0) {
      this.#lookIn(rests);
      return;
    }
    const order = await this.#order(settings);
    if ("by" in order) return;
    const made = await this.#start(queue.revision, { do: "next", number: entry.number, order }, settings);
    // Changed while it was decided, by a press or a sight: decided anew.
    if (made.is === "refused" && (made.refusal.why === "stale" || changedMeanwhile(made.refusal))) this.soon();
  }

  /** How long the queue still rests after the start before, in ms. */
  #rests(): number {
    if (this.#restsUntil === null) return 0;
    const left = this.#restsUntil - this.#now();
    // A clock set back does not make it longer.
    if (left <= 0 || left > REST_MS) this.#restsUntil = null;
    return this.#restsUntil === null ? 0 : left;
  }

  /** What a chat is started with by the settings, or why nothing can be. */
  async #order({ projectId, model, mode }: QueueSettings): Promise<Order | NoOrder> {
    if (projectId === null || model === null || mode === null) return { by: "choices" };
    if (this.#projects === null) await this.#readProjects();
    if (this.#projects === null) return { by: "projectUnknown" };
    const folder = this.#projects.find((p) => p.id === projectId)?.folder;
    return folder === undefined ? { by: "project" } : { projectId, folder, model, mode };
  }

  /** Asks for all the room there is, then for the settings once more, and has the start begin. */
  async #start(revision: number, step: StartStep, used: QueueSettings): Promise<Outcome | { is: "begun" }> {
    const measured = await this.#measure(used, step);
    const changes = this.#changes;
    await this.#readSettings();
    const unchanged = () =>
      this.#changes === changes && this.#settings.is === "read" && sameData(this.#settings.values, used);
    const on = (): Answer => {
      if (this.#life.begun || (unchanged() && !used.on)) return "none";
      return unchanged() ? "room" : "unknown";
    };
    if (this.#starting !== null || measured === null) {
      const queue = this.#queue;
      if (queue === null) return { is: "elsewhere" };
      return { is: "refused", refusal: { why: "held", holds: [{ by: "changed" }] }, queue };
    }
    const made = await this.#starter.start(revision, step, () =>
      answersOf({ ...measured, hostMemory: this.#room.hostMemory(used) }, on()),
    );
    if (made.is !== "begun") return made;
    const starting = made.settled
      .then(({ step: seen }) => {
        this.#seen.add(seen.agentId);
        if (seen.do === "works") this.#chats.set(seen.agentId, { at: this.#now(), known: true, doing: "turn" });
      })
      .catch((error: unknown) => this.#deps.log(logLine`queue: a start failed: ${failure(error)}`))
      .finally(() => {
        this.#starting = null;
        this.#restsUntil = this.#now() + REST_MS;
        this.soon();
      });
    this.#starting = starting;
    this.#life.background(() => starting);
    return { is: "begun" };
  }

  /** Asks for the room there is for the start of `step`, or with null for any, and keeps the answers. */
  async #measure(settings: QueueSettings, step: StartStep | null): Promise<Measured | null> {
    const paseo = this.#paseo;
    const queue = this.#queue;
    const order = step?.order ?? (await this.#order(settings));
    if (paseo === null || queue === null || "by" in order) return null;
    const asked = step ?? { do: "next" as const, number: nextUp(queue)?.number ?? 0, order };
    const lines = this.#asked(() => this.#deps.setup(paseo), "the setup");
    const [setup, room] = await Promise.all([lines, this.#room.ask(asked, () => this.#queue ?? queue, settings)]);
    this.#measured = {
      at: this.#now(),
      setup: setup === null ? "unknown" : setupRoom(setup),
      room,
      hostMemory: this.#room.hostMemory(settings),
    };
    return this.#measured;
  }

  // ---- What is read ----

  /** Whether they were read as of the newest change; not, where one was told meanwhile. */
  async #readSettings(): Promise<boolean> {
    const changes = this.#changes;
    const state = await this.#asked(() => this.#deps.settings.read(), "the settings");
    if (this.#changes !== changes) {
      // The change brings a look of its own. What was read before it is not used, and what was read since then stays.
      if (this.#settingsOf !== this.#changes) this.#settings = { is: "unread" };
      return false;
    }
    this.#settingsOf = changes;
    if (state === null) this.#settings = { is: "unread" };
    else if (state.status !== "ready") this.#settings = { is: "invalid", revision: state.revision };
    else this.#settings = { is: "read", values: state.values, revision: state.revision };
    return true;
  }

  async #readProjects(): Promise<void> {
    const paseo = this.#paseo;
    if (paseo === null) return;
    const read = await this.#asked(() => paseo.projects.list(), "the projects");
    this.#projectsBefore = null;
    this.#projects =
      read?.projects.map((p) => ({ id: p.projectId, name: p.projectDisplayName, folder: p.projectRootPath })) ?? null;
  }

  /** What `ask` answers in time, else null with a line in the log. */
  async #asked<T>(ask: () => Promise<T>, what: string): Promise<T | null> {
    try {
      const time = this.#deps.lifetime.deadline(ASK_MS, this.#life.signal);
      return await time.waitOnce(ask, { reject: () => new Error("no answer in time") });
    } catch (error) {
      if (!this.#life.begun) this.#deps.log(logLine`queue: ${outside(what)} could not be read: ${failure(error)}`);
      return null;
    }
  }

  #facts(): Facts {
    return {
      here: this.#here,
      settings: this.#settings,
      held: this.#store.held,
      projects: this.#projects,
      projectsBefore: this.#projectsBefore,
      // Also told where box mode is still off, as both are to be done; it is held in memory, so nobody is asked.
      gateway: this.#deps.accounts.gatewaySet(),
      chats: this.#chats,
      measured: this.#measured,
      setup: this.#setup,
      restsUntil: this.#restsUntil,
      now: this.#now(),
    };
  }

  #status(): QueueStatus {
    return queueStatus(this.#facts(), (account) => this.#deps.accounts.label(account));
  }

  // ---- What the owner is told ----

  /** Tells the owner of the entries of `queue` that need him, each thing once. */
  async #push(queue: Queue): Promise<void> {
    const now = this.#now();
    const interrupted: StartedEntry[] = [];
    /** Whether the restart may have interrupted one more, or Paseo may still have one go on by itself. */
    let moreToCome = false;
    for (const entry of queue.entries) {
      if (isWatched(entry) && hadTurn(entry) && !this.#seen.has(entry.start.agentId)) moreToCome = true;
      if (!("told" in entry)) continue;
      const waits = now - entry.since;
      const settled = waits >= SETTLES_MS;
      const unclear = entry.state === "needsYou" && entry.why === "unclear" && settled;
      // A queue its owner paused starts nothing anyway: that something stops it is news once it goes on.
      const stops = !queue.paused && (entry.state === "notStarted" || unclear);
      if (entry.state === "needsYou" && entry.why === "interrupted" && !entry.told.includes("now")) {
        if (settled) interrupted.push(entry);
        else moreToCome = true;
      }
      if (stops) await this.#tell([entry], "now", { what: "stopped", number: entry.number });
      const long = waits >= WAITS_MS["24h"] ? "24h" : waits >= WAITS_MS["2h"] ? "2h" : null;
      // One seen late is told how long it waited, not both times at once.
      if (long !== null) await this.#tell([entry], long, { what: "waits", number: entry.number, long });
    }
    const count = interrupted.length;
    if (count > 0 && !moreToCome) await this.#tell(interrupted, "now", { what: "interrupted", count });
  }

  /**
   * Notes that the owner is told `what` of `entries`, of all in one write, then sends `push`, which names them all. If
   * one of them was told of already, or has changed since, nothing is sent: the next look decides anew.
   */
  async #tell(entries: readonly StartedEntry[], what: Told, push: QueuePush): Promise<void> {
    const now = entries.flatMap((entry) => {
      const same = this.#queue?.entries.find((e) => e.number === entry.number);
      if (same === undefined || !("told" in same) || same.told.includes(what)) return [];
      // It may have been told something else of the entry in this very look.
      return sameData({ ...same, told: [] }, { ...entry, told: [] }) ? [same] : [];
    });
    if (now.length !== entries.length) return;
    const made = await this.#write({ do: "told", numbers: now.map((e) => e.number), what }, now);
    if (made?.is === "saved") this.#send(push, now[0]!.start.projectId, now.length === 1 ? now[0]! : null);
  }

  /**
   * Tells the owner of what stops the queue without an entry of its own, once for as long as it lasts in this process,
   * and only once it has lasted (`SETTLES_MS`): what passes by itself is no news. It lasts until it is known to be over:
   * a look that can't say, or that finds something else in the way first, is no end of it.
   */
  #standsStill(cause: Cause | null): void {
    if (this.#stood !== null && stands(this.#stood.why, this.#facts()) === false) this.#stood = null;
    if (cause === null || "number" in cause || this.#life.begun) return;
    const { why } = cause;
    const now = this.#now();
    // Once he was told, another cause that comes before this one is over is no news: the queue stood all along.
    if (this.#stood === null || (!this.#stood.told && this.#stood.why !== why))
      this.#stood = { why, since: now, told: false };
    const { since, told } = this.#stood;
    // One its owner paused starts nothing anyway: told once it goes on.
    const waits = this.#queue === null || (nextUp(this.#queue) !== null && !this.#queue.paused);
    // Nobody knows whether the queue is on while the settings can't be read or are not valid, unless it was.
    const unsure = !this.#wasOn && (why === "settingsUnread" || why === "settingsInvalid");
    if (told || now - since < SETTLES_MS || !waits || unsure) return;
    this.#stood.told = true;
    this.#deps.log(logLine`queue: it stands still: ${outside(why)}`);
    const projectId = this.#settings.is === "read" ? this.#settings.values.projectId : null;
    this.#send({ what: "stopped", number: null }, projectId, null);
  }

  #send(push: QueuePush, projectId: string | null, entry: StartedEntry | null): void {
    const known = entry !== null && entry.state !== "notStarted" ? entry.start.agentId : null;
    this.#life.background(async () => {
      if (this.#projects === null) await this.#readProjects();
      const name = this.#projects?.find((p) => p.id === projectId)?.name ?? null;
      try {
        await this.#life.within(ASK_MS, this.#deps.host.notify(queuePush(push, name, known)), {
          reject: () => new Error("no answer in time"),
        });
      } catch (error) {
        this.#deps.log(logLine`queue: a push could not be sent: ${failure(error)}`);
      }
    });
  }
}

const nothing = () => undefined;

const ALL_ROOM = {
  on: "room",
  setup: "room",
  chats: "room",
  hostMemory: "room",
  boxMemory: "room",
  account: "room",
} as const;

/** Why nothing can be started by the settings. */
type NoOrder = Extract<Hold, { by: "choices" | "project" | "projectUnknown" }>;

/** The entry `number` of the `queue` a press was made on, if it is in `state`, else what the press gets. */
function entryIn<S extends StartedEntry["state"]>(
  queue: Queue,
  revision: number,
  number: number,
  state: S,
): { ok: true; entry: Extract<StartedEntry, { state: S }> } | { ok: false; refused: Outcome } {
  const refused = (refusal: Refusal) => ({ ok: false, refused: { is: "refused", refusal, queue } }) as const;
  if (queue.revision !== revision) return refused({ why: "stale" });
  const entry = queue.entries.find((e) => e.number === number);
  if (entry === undefined) return refused({ why: "unknownEntry" });
  if (entry.state !== state) return refused({ why: "wrongState", state: entry.state });
  return { ok: true, entry: entry as Extract<StartedEntry, { state: S }> };
}

/** An entry whose start is not known to have come to a chat with its task. */
const isBetween = ({ state }: Entry): boolean => state === "starting" || state === "notStarted";

/** An entry whose chat is looked at. */
const isWatched = (entry: Entry): entry is StartedEntry => entry.state !== "waiting" && !isBetween(entry);

const changedMeanwhile = (refusal: { why: string; holds?: readonly Hold[] }): boolean =>
  refusal.holds?.some((hold) => hold.by === "changed" || (hold.by === "on" && hold.answer === "unknown")) === true;

/** The ID of the message *Continue* sends: the same for every press on one interruption, another one for the next. */
function continueId({ start, since }: StartedEntry): string {
  const hex = createHash("sha256").update(`continue ${start.agentId} ${since}`).digest("hex");
  const variant = ((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(18, 20)}-${hex.slice(20, 32)}`;
}
