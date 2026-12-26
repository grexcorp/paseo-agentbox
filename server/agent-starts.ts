import { randomBytes } from "node:crypto";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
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
 * Each side sends lines of JSON: the starter `{ ticket }`, the plugin `{ env }` or `{ refused }`, and later `{ end }`.
 */

/** The socket's name in the plugin's data folder, which no box mounts. */
export const STARTS_SOCKET = "starts.sock";
/** The longest an answer takes. The starter waits a little longer (`ASK_MS` in server/own-starter.ts). */
export const ANSWER_MS = 30_000;
/** How long a connection may stay without its ticket, and the most it may send. */
const TICKET_MS = 10_000;
const LINE_MAX = 1024;

/** What the starter hears for a ticket no open chat has: Paseo opens the chat anew before its next message. */
export const UNKNOWN_START: LogText = logLine`Agentbox: the plugin was started again, so this chat has to be opened anew. Send the message again.`;

/** An open agent, as the starts of its process need it. */
export interface AgentStart {
  agentId: string;
  /** Paseo starts its process again by itself also after one that ended at rest: Claude Code, no other provider. */
  startsAgain: boolean;
  /** The variables of a start now; an `RpcError` it throws refuses the start with its sentence. */
  variables: (limit: Deadline) => Promise<Readonly<Record<string, string>>>;
}

/** What the own starter needs to ask (`--ask` and `TICKET_ENV`, server/own-starter.ts). */
export interface AskAt {
  socket: string;
  ticket: string;
}

interface Held {
  start: AgentStart;
  ticket: string;
  /** The connections of the agent's processes that run: one, and for a moment a second. */
  running: Set<Socket>;
}

export interface AgentStartsOptions {
  lifetime: Registrar;
  /** The plugin's data folder. */
  folder: string;
  /** The last process of an agent ended: nothing uses its session any more. */
  ended: (agentId: string) => void;
  log: (line: LogText) => void;
}

export class AgentStarts {
  private readonly lifetime: Registration;
  private readonly agents = new Map<string, Held>();
  private readonly tickets = new Map<string, Held>();
  private readonly clients = new Set<Socket>();
  private server: Server | null = null;
  private listening: Promise<string | null> | null = null;

  constructor(private readonly options: AgentStartsOptions) {
    this.lifetime = options.lifetime.own("begin", () => {
      this.server?.close();
      for (const client of this.clients) client.destroy();
    });
  }

  /**
   * Takes on an agent that opens, in place of its last open, and answers what its starter asks with; null when the
   * socket cannot be served: its processes then keep the variables of the open, and only a reload changes them.
   */
  async hold(start: AgentStart): Promise<AskAt | null> {
    const socket = await (this.listening ??= this.listen());
    if (socket === null) return null;
    let held = this.agents.get(start.agentId);
    if (held) held.start = start;
    else {
      held = { start, ticket: randomBytes(32).toString("hex"), running: new Set() };
      this.agents.set(start.agentId, held);
      this.tickets.set(held.ticket, held);
    }
    return { socket, ticket: held.ticket };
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

  private async listen(): Promise<string | null> {
    const { folder, log } = this.options;
    const socket = join(folder, STARTS_SOCKET);
    const server = createServer((client) => this.accept(client));
    this.server = server;
    try {
      await serveAt(server, socket);
      server.on("error", (error) => log(logLine`the socket of the agents' starts failed: ${failure(error)}`));
      return socket;
    } catch (error) {
      log(logLine`agents keep the session they are opened with, as their starts cannot ask: ${failure(error)}`);
      // The next open tries again.
      this.listening = null;
      return null;
    }
  }

  private accept(client: Socket): void {
    this.clients.add(client);
    client.unref();
    client.setEncoding("utf8");
    const gone = new AbortController();
    const late = this.lifetime.later(TICKET_MS, () => client.destroy());
    let line = "";
    let asked = false;
    let held: Held | undefined;
    client.on("error", () => client.destroy());
    client.on("close", () => {
      late();
      gone.abort();
      this.clients.delete(client);
      if (held?.running.delete(client)) this.rested(held);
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
      held = this.tickets.get(ticketIn(line.slice(0, end)));
      const of = held;
      this.lifetime.background(async () => {
        const answer = of ? await this.answer(of.start, gone.signal) : { refused: UNKNOWN_START };
        if (!of || !("env" in answer)) client.end(`${JSON.stringify(answer)}\n`);
        else if (client.destroyed) this.rested(of);
        else {
          of.running.add(client);
          client.write(`${JSON.stringify(answer)}\n`);
        }
      });
    });
  }

  private rested({ running, start }: Held): void {
    if (running.size === 0) this.options.ended(start.agentId);
  }

  private async answer(start: AgentStart, gone: AbortSignal): Promise<{ env: object } | { refused: string }> {
    const limit = this.lifetime.deadline(ANSWER_MS, gone);
    try {
      return { env: await start.variables(limit) };
    } catch (error) {
      if (error instanceof RpcError) return { refused: errorText(error) };
      this.options.log(logLine`a start of agent ${outside(start.agentId)} could not be prepared: ${failure(error)}`);
      return { refused: BUILT_IN_REFUSED.failed };
    } finally {
      limit.release();
    }
  }
}

function ticketIn(line: string): string {
  try {
    const { ticket } = JSON.parse(line) as { ticket?: unknown };
    return typeof ticket === "string" ? ticket : "";
  } catch {
    return "";
  }
}
