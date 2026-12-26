// Asks the Agent Vault proxy whether it still accepts a session (S10), the way Infisical's own CLI does
// (`AskProxyAPIURL`): one CONNECT with the session to Infisical's host, whose answer is read and whose connection is
// closed again, nothing sent through it. It is the gate every request of an agent passes too, also one for the
// session's own list of services. What the answers mean stands in docs/infisical-api.md ("Proxy").

import { request as overHttp, type IncomingMessage } from "node:http";
import { request as overHttps } from "node:https";
import type { Socket } from "node:net";
import { PROXY_USER } from "./env";

/** What the proxy says about a session; `unknown` when it does not answer or says nothing about the session itself. */
export type SessionAnswer = "accepted" | "refused" | "unknown";

/** The proxy's code for a session that is revoked, expired or of another Agent Vault project than the proxy's. */
const REFUSED = "session_invalid";
/** Its code for a host no service of the session covers: said only once the session was accepted. */
const NOT_COVERED = "host_not_allowed";

/** `infisicalUrl` as a CONNECT names it: host and port. */
function target(infisicalUrl: string): string {
  const { hostname, port, protocol } = new URL(infisicalUrl);
  return `${hostname}:${port || (protocol === "http:" ? "80" : "443")}`;
}

function meaning(answer: IncomingMessage): SessionAnswer {
  const code = answer.headers["x-agent-vault-error"];
  // Checked first: for Infisical's own host the proxy opens the tunnel also for a session it refuses, and says so here.
  if (code === REFUSED) return "refused";
  if (code === NOT_COVERED) return "accepted";
  return code === undefined && answer.statusCode === 200 ? "accepted" : "unknown";
}

/** Never throws: an error of the connection, `signal` included, answers `unknown`. */
export function askProxy(
  { proxyUrl, infisicalUrl, token }: { proxyUrl: string; infisicalUrl: string; token: string },
  signal: AbortSignal,
): Promise<SessionAnswer> {
  return new Promise((resolve) => {
    try {
      const { protocol, hostname, port } = new URL(proxyUrl);
      const path = target(infisicalUrl);
      const asked = (protocol === "https:" ? overHttps : overHttp)({
        // Node wants an IPv6 address without its brackets.
        hostname: hostname.replace(/^\[|\]$/g, ""),
        ...(port ? { port } : {}),
        method: "CONNECT",
        path,
        headers: {
          Host: path,
          "Proxy-Authorization": `Basic ${Buffer.from(`${PROXY_USER}:${token}`).toString("base64")}`,
        },
        agent: false,
        signal,
      });
      asked.on("connect", (answer: IncomingMessage, socket: Socket) => {
        socket.on("error", () => undefined).destroy();
        resolve(meaning(answer));
      });
      asked.on("response", (answer: IncomingMessage) => {
        answer.destroy();
        resolve("unknown");
      });
      asked.on("error", () => resolve("unknown"));
      asked.end();
    } catch {
      resolve("unknown");
    }
  });
}
