import { createHmac, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import type { DataFolder } from "./data-dir";
import type { Deadline } from "./deadline";
import type { Registrar, Registration } from "./lifetime";
import { failure, logLine, outside, type LogText } from "./log-text";
import { BUILT_IN_REFUSED } from "./own-starter";
import { errorText, RpcError } from "./stop";
import { serveAt } from "./unix-socket";

/*
 * The starts of an agent's process (invariant S13). Paseo asks the plugin when it opens a chat (`agent.open.before`)
 * and starts the chat's process again later, with the wrap and the variables of that open and without asking: once it
 * ended (its box was restarted, it crashed), or for a changed option. A session that ended meanwhile would so come
 * back with each of them. So the own starter asks here every time, over a socket in the plugin's data folder, and
 * takes the answer's variables in place of the open's. It names its agent by the ticket the open put into its
 * environment, which the starter passes to nothing. It keeps the connection while the process runs, which tells who
 * has one, and lets the plugin end a process at rest (`end`): Paseo's next message to the chat starts another.
 *
 * A ticket is made of the agent's ID with a key kept in the data folder, so it stays the same when the plugin is loaded
 * again. Paseo then runs the open once more before the chat's next message, and that alone makes the ticket known. With
 * another ticket each chat's variables would differ, and Paseo would reload every one; a chat whose Claude process has
 * ended it never reloads, so that one's starts would be refused for good.
 *
 * Each side sends lines of JSON: the starter `{ ticket, took }`, with `gaveUp` when it starts nothing, the plugin `{ env }` or `{ refused }`, and later `{ end }`.
 */

/** The socket's name in the plugin's data folder, which no box mounts. */
export const STARTS_SOCKET = "starts.sock";
/** The key of the tickets, beside it. */
export const STARTS_KEY = "starts.key";
/** The longest an answer takes. The starter waits a little longer (`ASK_MS` in server/own-starter.ts). */
export const ANSWER_MS = 30_000;
/** How long a connection may stay without its ticket, and the most it may send. */
const TICKET_MS = 10_000;
const LINE_MAX = 1024;
const KEY = /^[0-9a-f]{64}$/;
/** A start that took longer up to its answer gets a log line with what took how long: Paseo's own errors name no part. */
export const SLOW_START_MS = 10_000;
/** The starter's steps before it asks, in the order it takes them (`took` in its text). */
const STEPS = ["box", "start", "network"] as const;
type Took = Record<(typeof STEPS)[number], number>;

/** What the starter hears for a ticket no open chat has: Paseo names the chat before its next message (`refresh`). */
export const UNKNOWN_START: LogText = logLine`Agentbox: the plugin was started again and does not know this chat yet. Send the message again; if that does not help, reload the chat.`;

/** A process of an agent, for as long as its starter's connection lasts: `gone` aborts with it. */
export interface AgentProcess {
  readonly gone: AbortSignal;
}

/** An open agent, as the starts of its process need it. */
export interface AgentStart {
  agentId: string;
  /** Paseo starts its process again by itself also after one that ended at rest: Claude Code, no other provider. */
  startsAgain: boolean;
  /** The variables for this process now; an `RpcError` it throws refuses the start with its sentence. */
  variables: (limit: Deadline, by: AgentProcess) => Promise<Readonly<Record<string, string>>>;
}

/** What the own starter needs to ask (`--ask` and `TICKET_ENV`, server/own-starter.ts). */
export interface AskAt {
  socket: string;
  ticket: string;
}

interface Held {
  start: AgentStart;
  ticket: string;
  /** The connections of the agent's processes that run: one, or more where its provider starts others beside it. */
  running: Set<Socket>;
  /** A process has asked since the agent's last open: so one from before it is gone. */
  asked: boolean;
}

export interface AgentStartsOptions {
  lifetime: Registrar;
  /** The plugin's data folder. */
  data: Pick<DataFolder, "dir" | "write">;
  /** A process of an agent ended: it uses its session no more. */
  ended: (agentId: string, by: AgentProcess) => void;
  log: (line: LogText) => void;
}

export class AgentStarts {
  private readonly lifetime: Registration;
  private readonly agents = new Map<string, Held>();
  private readonly tickets = new Map<string, Held>();
  private readonly clients = new Set<Socket>();
  private server: Server | null = null;
  private listening: Promise<void> | null = null;
  /** The socket and the key of the tickets, once it is served. */
  private at: { socket: string; key: string } | null = null;

  constructor(private readonly options: AgentStartsOptions) {
    this.lifetime = options.lifetime.own("begin", () => {
      this.server?.close();
      for (const client of this.clients) client.destroy();
    });
  }

  /**
   * Begins to serve the socket, unless it is served or about to be, and resolves once it is or could not be. An open
   * begins with it, so the socket is there by the open's end, however long the open takes.
   */
  serve(): Promise<void> {
    return (this.listening ??= this.listen());
  }

  /**
   * Takes on an agent that opens, in place of its last open, and answers what its starter asks with; null while the
   * socket is not served: its processes then keep the variables of the open, and only a reload changes them. It waits
   * for nothing, so no time limit of an open can come between the agent taken on and the ticket its starter needs.
   */
  hold(start: AgentStart): AskAt | null {
    const { at } = this;
    if (at === null) return null;
    let held = this.agents.get(start.agentId);
    if (held) Object.assign(held, { start, asked: false });
    else {
      const ticket = createHmac("sha256", at.key).update(start.agentId).digest("hex");
      held = { start, ticket, running: new Set(), asked: false };
      this.agents.set(start.agentId, held);
      this.tickets.set(ticket, held);
    }
    return { socket: at.socket, ticket: held.ticket };
  }

  /** The agent was closed or archived: Paseo asks the plugin before it starts a process of it again. */
  forget(agentId: string): void {
    const held = this.agents.get(agentId);
    if (!held) return;
    this.agents.delete(agentId);
    this.tickets.delete(held.ticket);
  }

  /**
   * How an agent gets another session: `asks`, it has no process now, and the next asks by itself; `end`, its process
   * can be ended at rest, and Paseo starts the next; `reload`, only Paseo's reload of the chat changes its variables.
   */
  way(agentId: string): "asks" | "end" | "reload" {
    const held = this.agents.get(agentId);
    if (!held) return "reload";
    if (held.running.size === 0) return "asks";
    return held.start.startsAgain ? "end" : "reload";
  }

  /** The open agent whose ticket is `ticket`; null when there is none. */
  agentOf(ticket: string | undefined): string | null {
    return this.tickets.get(ticket ?? "")?.start.agentId ?? null;
  }

  /** Whether Paseo starts the agent's process again by itself, so its next one asks. */
  startsAgain(agentId: string): boolean {
    return this.agents.get(agentId)?.start.startsAgain === true;
  }

  /** Whether no process of the agent is known, nor any has asked since its last open: one may run that never will. */
  silent(agentId: string): boolean {
    const held = this.agents.get(agentId);
    return held !== undefined && !held.asked && held.running.size === 0;
  }

  /** Ends the agent's process in its box and resolves once it and its starter are gone. */
  async end(agentId: string): Promise<void> {
    const running = [...(this.agents.get(agentId)?.running ?? [])];
    await Promise.all(
      running.map(
        (client) =>
          new Promise<void>((resolve) => {
            client.once("close", () => resolve());
            client.write(`${JSON.stringify({ end: true })}\n`);
          }),
      ),
    );
  }

  private async listen(): Promise<void> {
    const { data, log } = this.options;
    const socket = join(data.dir, STARTS_SOCKET);
    const server = createServer((client) => this.accept(client));
    this.server = server;
    try {
      const key = await this.key();
      // The stop closed the server before it listened: the place is the next plugin's.
      if (this.lifetime.begun) return;
      await serveAt(server, socket);
      if (this.lifetime.begun) return void server.close();
      server.on("error", (error) => log(logLine`the socket of the agents' starts failed: ${failure(error)}`));
      this.at = { socket, key };
    } catch (error) {
      log(logLine`agents keep the session they are opened with, as their starts cannot ask: ${failure(error)}`);
      // The next open tries again.
      this.listening = null;
    }
  }

  /** The kept key, or a new one the first time; one that cannot be kept lasts until the plugin is loaded again. */
  private async key(): Promise<string> {
    const { data, log } = this.options;
    const file = join(data.dir, STARTS_KEY);
    const kept = await readFile(file, "utf8").catch(() => "");
    if (KEY.test(kept)) return kept;
    const key = randomBytes(32).toString("hex");
    await data.write(file, key, 0o600).catch((error: unknown) => {
      log(
        logLine`the key of the agents' starts could not be kept, so chats are opened anew after a restart of the plugin: ${failure(error)}`,
      );
    });
    return key;
  }

  private accept(client: Socket): void {
    this.clients.add(client);
    client.unref();
    client.setEncoding("utf8");
    const gone = new AbortController();
    const by: AgentProcess = { gone: gone.signal };
    const late = this.lifetime.later(TICKET_MS, () => client.destroy());
    let line = "";
    let asked = false;
    let held: Held | undefined;
    client.on("error", () => client.destroy());
    client.on("close", () => {
      late();
      gone.abort();
      this.clients.delete(client);
      if (held?.running.delete(client)) this.options.ended(held.start.agentId, by);
    });
    client.on("data", (chunk: string) => {
      // What comes after the ticket says nothing.
      if (asked) return;
      line += chunk;
      const end = line.indexOf("\n");
      if (end < 0) {
        if (line.length > LINE_MAX) client.destroy();
        return;
      }
      asked = true;
      late();
      const { ticket, took, gaveUp } = questionIn(line.slice(0, end));
      if (gaveUp) {
        const of = this.tickets.get(ticket);
        if (of && took) this.sayWhenSlow(of.start.agentId, took, null);
        client.destroy();
        return;
      }
      held = this.tickets.get(ticket);
      const of = held;
      if (of) of.asked = true;
      const since = this.lifetime.time.now();
      this.lifetime.background(async () => {
        const answer = of ? await this.answer(of.start, by) : { refused: UNKNOWN_START };
        if (of && took) this.sayWhenSlow(of.start.agentId, took, this.lifetime.time.now() - since);
        if (!of || !("env" in answer)) client.end(`${JSON.stringify(answer)}\n`);
        else if (client.destroyed) this.options.ended(of.start.agentId, by);
        else {
          of.running.add(client);
          client.write(`${JSON.stringify(answer)}\n`);
        }
      });
    });
  }

  /** `answer` is how long the plugin took for its answer, null for a starter that gave up before it asked. */
  private sayWhenSlow(agentId: string, { box, start, network }: Took, answer: number | null): void {
    const all = box + start + network + (answer ?? 0);
    if (all < SLOW_START_MS) return;
    const s = (ms: number) => outside(Math.round(ms / 1000));
    const end = answer === null ? logLine`then it gave up` : logLine`${s(answer)} s for the plugin's answer`;
    this.options.log(
      logLine`agent ${outside(agentId)}: its start took ${s(all)} s: ${s(box)} s until the box was free, ${s(start)} s for podman start, ${s(network)} s for the look at its network, ${end}`,
    );
  }

  private async answer(start: AgentStart, by: AgentProcess): Promise<{ env: object } | { refused: string }> {
    const limit = this.lifetime.deadline(ANSWER_MS, by.gone);
    try {
      return { env: await start.variables(limit, by) };
    } catch (error) {
      // Its process is gone: there is nobody to answer, and nothing went wrong.
      if (by.gone.aborted) return { refused: BUILT_IN_REFUSED.failed };
      if (error instanceof RpcError) return { refused: errorText(error) };
      this.options.log(logLine`a start of agent ${outside(start.agentId)} could not be prepared: ${failure(error)}`);
      return { refused: BUILT_IN_REFUSED.failed };
    } finally {
      limit.release();
    }
  }
}

function questionIn(line: string): { ticket: string; took: Took | null; gaveUp: boolean } {
  try {
    const { ticket, took, gaveUp } = JSON.parse(line) as Partial<Record<string, unknown>> & {
      took?: Record<string, unknown>;
    };
    const known = STEPS.every((step) => Number.isSafeInteger(took?.[step]) && Number(took?.[step]) >= 0);
    return {
      ticket: typeof ticket === "string" ? ticket : "",
      took: known ? (took as Took) : null,
      gaveUp: gaveUp === true,
    };
  } catch {
    return { ticket: "", took: null, gaveUp: false };
  }
}
