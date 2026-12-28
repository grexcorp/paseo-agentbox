// The calls of the Queue tab (`shared/queue-rpc.ts`), the plugin's only way into the queue. The queue starts chats with a text and
// a mode by itself, so every change, of an entry or of the settings, passes five checks on the daemon first, in this
// order, and what one of them can't find out is a no:
//
// 1. This host can have a queue: box mode is on.
// 2. The setup closes no starts, asked for this very call. Paseo's agent tools and the network guard are among its lines.
// 3. Paseo puts the call down to an app of a person (`refusedCaller`): to no agent, no schedule and no program.
// 4. The account may manage the daemon.
// 5. The change was decided on the queue, or the settings, there are now: it names the revision seen. The store of each
//    checks that at the change's turn.
//
// What this does not show: Paseo names no agent for a call over a connection an agent opened itself, and it puts a call
// another plugin makes while it handles an app's down to that app. What keeps an agent out is that no box reaches the
// daemon (docs/security.md, "Queue of tasks", which also says that Paseo's own file requests let the daemon's owner past
// all of this). A read passes 3 and 4, as the tasks are in it.
//
// No title and no text of an entry gets into an error, a log line or an answer but those that are asked for them.
import type { QueueStatus, SettingsNow } from "../../shared/queue-status";
import { boundText } from "../../shared/outside-text";
import {
  QUEUE_RIGHT,
  TASK_SHOWN,
  type QueueAnswer,
  type QueueRead,
  type QueueRefusal,
  type QueueSetting,
  type QueueStep,
} from "../../shared/queue-rpc";
import { queueSettingsSchema, type QueueSettings } from "../../shared/queue-settings";
import type { ClaudeAccounts } from "../claude-accounts";
import type { Caller } from "../caller";
import type { Lifetime, Registration } from "../lifetime";
import { failure, logLine, type LogText } from "../log-text";
import { RpcError } from "../stop";
import type { NotTried, QueuePlanner } from "./planner";
import type { QueueSettingsStore, SettingsOutcome } from "./settings";
import type { Outcome } from "./store";
import { missingChoices } from "./status";

/**
 * The ways an app of a person reaches the daemon, in Paseo's words. Any other, also one not known here, is none; so is
 * `plugin`, by which also a person comes who signed in through a plugin (docs/limits.md).
 */
const APP_WAYS: readonly string[] = ["direct", "local_ipc", "relay"];

/** Why Paseo's word on who calls (`callerOf`) shows no person at an app with the right to change the queue, or null. */
export function refusedCaller({ account, origin }: Caller): "caller" | "right" | null {
  if (account === "unknown" || origin === "unknown") return "caller";
  if (origin.agentId !== undefined || origin.scheduleId !== undefined) return "caller";
  if (origin.sessionId === undefined || origin.transport === undefined) return "caller";
  if (!APP_WAYS.includes(origin.transport) || account.service) return "caller";
  return account.permissions.includes(QUEUE_RIGHT) ? null : "right";
}

export interface CallsDeps {
  planner: QueuePlanner;
  settings: QueueSettingsStore;
  accounts: Pick<ClaudeAccounts, "gatewaySet">;
  lifetime: Lifetime;
  log: (line: LogText) => void;
}

const refused = (why: QueueRefusal): QueueAnswer => ({ is: "refused", why });

/** `status` as the list carries it: each task cut to what a row shows. */
function listed(status: QueueStatus): QueueStatus {
  const cut = (text: string) => (text.length <= TASK_SHOWN ? text : `${boundText(text, TASK_SHOWN).trimEnd()}…`);
  return {
    ...status,
    entries: status.entries?.map((entry) => ({ ...entry, text: cut(entry.text) })) ?? null,
    closed: status.closed?.map((entry) => ({ ...entry, text: entry.text === null ? null : cut(entry.text) })) ?? null,
  };
}

export class QueueCalls {
  readonly #deps: CallsDeps;
  readonly #life: Registration;
  #looking = false;

  constructor(deps: CallsDeps) {
    this.#deps = deps;
    this.#life = deps.lifetime.own("begin", () => undefined);
  }

  /** All there is to show. Without a queue on this host that is only what it lacks, and says so to every caller. */
  async read({ look, again }: { look: boolean; again: boolean }, caller: Caller): Promise<QueueRead> {
    const { planner } = this.#deps;
    if (planner.lacks === null) {
      this.#mayRead(caller);
      if (again) await planner.readAgain();
      if (look && !this.#looking) this.#look();
    }
    return { ...listed(await planner.status()), looking: this.#looking };
  }

  async text(number: number, caller: Caller): Promise<string | null> {
    this.#mayRead(caller);
    const { entries, closed } = await this.#deps.planner.status();
    return [...(entries ?? []), ...(closed ?? [])].find((entry) => entry.number === number)?.text ?? null;
  }

  async change(revision: number, step: QueueStep, caller: Caller): Promise<QueueAnswer> {
    const why = await this.#refuses(caller);
    if (why !== null) return refused(why);
    const { planner } = this.#deps;
    switch (step.do) {
      case "tryAgain":
        return this.#answer(await planner.tryAgain(revision, step.number));
      case "goOn":
        return this.#answer(await planner.goOn(revision, step.number));
      case "saveAgain":
        // It writes the queue as it is, so there is nothing in it to decide at its turn.
        if ((await planner.status()).revision !== revision) return refused("stale");
        return this.#answer(await planner.saveAgain());
      default:
        return this.#answer(await planner.press(revision, step));
    }
  }

  async set(revision: string, change: QueueSetting, caller: Caller): Promise<QueueAnswer> {
    const why = await this.#refuses(caller);
    if (why !== null) return refused(why);
    const { planner } = this.#deps;
    const { settings } = await planner.status();
    // Two processes of the plugin run while Paseo loads it again: only the one that has the queue changes anything.
    // Where it couldn't be found out it is asked once more, as this press may be the only way on that is offered.
    if (planner.without === "unreadable") await planner.readAgain();
    const { without } = planner;
    if (without !== null) return { is: without };
    if (settings.is === "unread") return { is: "unreadable" };
    if (settings.revision !== revision) return refused("stale");
    const next = await this.#changed(settings, change);
    return typeof next === "string" ? refused(next) : saved(await this.#deps.settings.change(revision, next));
  }

  /** The settings after `change`, or why there are none. */
  async #changed(
    now: Exclude<SettingsNow, { is: "unread" }>,
    change: QueueSetting,
  ): Promise<QueueSettings | QueueRefusal> {
    if (change.do === "defaults") return queueSettingsSchema.parse({});
    if (now.is === "invalid") return "settingsInvalid";
    const { values } = now;
    switch (change.do) {
      case "project":
        return (await this.#noProject(change.projectId)) ?? { ...values, projectId: change.projectId };
      case "model":
        return { ...values, model: change.model };
      case "mode":
        return { ...values, mode: change.mode };
      case "chats":
        return { ...values, chats: change.chats };
      case "memoryGb":
        return { ...values, memoryGb: change.memoryGb };
      case "on": {
        if (!change.on) return { ...values, on: false };
        const next = { ...values, model: values.model ?? change.model ?? null, on: true };
        if (next.projectId === null || missingChoices(next).length > 0) return "choices";
        if (this.#deps.accounts.gatewaySet() !== true) return "gateway";
        return (await this.#noProject(next.projectId)) ?? next;
      }
    }
  }

  async #noProject(id: string): Promise<QueueRefusal | null> {
    const has = await this.#deps.planner.hasProject(id);
    return has === true ? null : has === null ? "projectUnknown" : "project";
  }

  /** The first of the checks 1 to 4 that fails, or null. */
  async #refuses(caller: Caller): Promise<QueueRefusal | null> {
    const { planner } = this.#deps;
    if (planner.lacks !== null) return planner.lacks;
    const setup = await planner.setupNow();
    if (setup !== "room") return setup === "none" ? "setup" : "setupUnknown";
    return refusedCaller(caller);
  }

  #mayRead(caller: Caller): void {
    if (refusedCaller(caller) !== null)
      throw new RpcError(logLine`The queue can be read only in Paseo's app, by an account that may manage the daemon`);
  }

  #answer(made: Outcome | { is: "begun" } | NotTried): QueueAnswer {
    switch (made.is) {
      case "saved":
      case "same":
      case "begun":
        return { is: "done" };
      case "refused": {
        const { refusal } = made;
        if (refusal.why !== "held") return refused(refusal.why);
        const reason = this.#deps.planner.whyHeld(refusal.holds);
        return reason === null ? refused("changed") : { is: "held", reason };
      }
      case "notHere":
        return refused(this.#deps.planner.lacks ?? "boxMode");
      default:
        return { is: made.is };
    }
  }

  #look(): void {
    this.#looking = true;
    this.#life.background(async () => {
      try {
        await this.#deps.planner.look();
      } catch (error) {
        this.#deps.log(logLine`queue: a look for the tab failed: ${failure(error)}`);
      } finally {
        this.#looking = false;
      }
    });
  }
}

const saved = ({ is }: SettingsOutcome): QueueAnswer =>
  is === "saved" ? { is: "done" } : is === "stale" ? refused("stale") : { is };
