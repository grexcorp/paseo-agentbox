// The stage-2 HTTP listener, ported from Switchboard: plain `node:http`, bound to the one address and port the owner
// set, with request and header timeouts. It knows nothing about requests beyond handing them on; a handler that
// throws is answered by the handler's own catch (see `requests.ts`). It refuses the addresses that bind every
// interface, and once the plugin's stop has begun it opens nothing.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { BlockList, isIP } from "node:net";
import { LISTEN_PORT_MAX } from "../../shared/switchboard/settings";
import type { LogText } from "../log-text";
import type { Limits } from "./limits";
import type { ListenerStatus } from "./stage2";
import { errorCode, listenerError, listenerText } from "./texts";

export type ListenerLimits = Pick<
  Limits,
  "headersTimeoutMs" | "requestTimeoutMs" | "checkIntervalMs" | "keepAliveTimeoutMs"
>;

export interface ListenTarget {
  address: string;
  port: number;
}

/** Addresses that bind every interface; refused, so the listener is reachable only where the owner chose. */
const UNSPECIFIED = new BlockList();
UNSPECIFIED.addAddress("0.0.0.0", "ipv4");
UNSPECIFIED.addAddress("::", "ipv6");

/** Why an address or port from the settings is not used. */
export type TargetProblem = "missing" | "address" | "port";

/** The target the settings name, or why there is none. Only IP literals of one interface are accepted. */
export function listenTarget(address: string | null, port: number | null): ListenTarget | TargetProblem {
  if (address === null || address === "" || port === null) return "missing";
  const family = isIP(address);
  if (family === 0 || UNSPECIFIED.check(address, family === 4 ? "ipv4" : "ipv6")) return "address";
  if (!Number.isInteger(port) || port < 1 || port > LISTEN_PORT_MAX) return "port";
  return { address, port };
}

export const sameTarget = (a: ListenTarget | null, b: ListenTarget | null) =>
  a === b || (a !== null && b !== null && a.address === b.address && a.port === b.port);

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

export interface ListenerDeps {
  limits: ListenerLimits;
  handler: Handler;
  /** Whether the plugin's stop has begun: once it has, no move opens a listener. */
  stopped(): boolean;
  /** The part's log; the lines are built in `texts.ts`. */
  log(line: LogText): void;
}

export function createListener(deps: ListenerDeps) {
  const { limits, handler, stopped, log } = deps;
  let current: { target: ListenTarget; server: Server } | null = null;
  /**
   * The last failed bind, logged; the same failure again (a retry while another program holds the port) is not logged
   * again. Cleared by a bind that succeeds and by a move to nowhere.
   */
  let lastFailure: string | null = null;

  function close(server: Server): Promise<void> {
    return new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }

  /** A listening server, or the error code of a failed bind. */
  function open(target: ListenTarget): Promise<{ server: Server } | { code: string | null }> {
    const server = createServer(
      {
        headersTimeout: limits.headersTimeoutMs,
        requestTimeout: limits.requestTimeoutMs,
        connectionsCheckingInterval: limits.checkIntervalMs,
        keepAliveTimeout: limits.keepAliveTimeoutMs,
      },
      handler,
    );
    return new Promise((resolve) => {
      // Attached before `listen`: an unhandled 'error' event would end the daemon's plugin process.
      const failed = (error: Error) => {
        const code = errorCode(error);
        const failure = JSON.stringify([target.address, target.port, code]);
        if (failure !== lastFailure) log(listenerText.notListening(target, error));
        lastFailure = failure;
        server.close();
        resolve({ code });
      };
      server.once("error", failed);
      try {
        server.listen({ host: target.address, port: target.port, exclusive: true }, () => {
          server.off("error", failed);
          lastFailure = null;
          server.on("error", (error) => log(listenerText.serverFailed(target, error)));
          log(listenerText.listening(target));
          resolve({ server });
        });
      } catch (error) {
        failed(error instanceof Error ? error : listenerError.notBound());
      }
    });
  }

  async function closeCurrent(): Promise<void> {
    if (!current) return;
    const { server, target } = current;
    current = null;
    await close(server);
    log(listenerText.closed(target));
  }

  const OFF: ListenerStatus = { state: "off" };
  const listening = (target: ListenTarget): ListenerStatus => ({
    state: "listening",
    address: target.address,
    port: target.port,
  });

  /** The last move begun; a shutdown waits for it. */
  let moving: Promise<ListenerStatus> = Promise.resolve(OFF);

  async function move(target: ListenTarget | null): Promise<ListenerStatus> {
    if (stopped()) return OFF;
    if (sameTarget(current?.target ?? null, target)) return current ? listening(current.target) : OFF;
    await closeCurrent();
    if (target === null) {
      lastFailure = null;
      return OFF;
    }
    const opened = await open(target);
    if (!("server" in opened)) return { state: "not-listening", reason: "bind-failed", code: opened.code };
    current = { target, server: opened.server };
    // A stop that began while this one was opening closes it right away.
    if (stopped()) {
      await closeCurrent();
      return OFF;
    }
    return listening(target);
  }

  return {
    /**
     * Listens on `target`, or nowhere for null. The same target keeps the running listener; any other closes it
     * first. Resolves to the status the messages screen shows for where the listener is then (off once it is
     * closed); never rejects. Callers run one move at a time.
     */
    moveTo(target: ListenTarget | null): Promise<ListenerStatus> {
      moving = move(target);
      return moving;
    },
    /**
     * Closes the listener for good, once the stop has begun (later moves do nothing). Resolves once no listener is
     * bound: it waits for a move under way, which waits on nothing outside the process (a close that ends every
     * connection, a bind to an IP literal).
     */
    async shutdown(): Promise<void> {
      await moving;
      await closeCurrent();
    },
  };
}
