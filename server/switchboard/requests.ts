// The listener's requests, ported from Switchboard's `server/requests.ts`: first authenticate (the service token, the
// agent ID and its badge, and the agent as Paseo has it), then, in the sending project's queue, the rate count and the
// route. Every request is answered from `RESPONSES` and logged in one line from `requestText`; an exception anywhere
// is a 404. The route table is empty: tasks 08b (`/message`, `/reply`) and 09a (the schedules) add their routes, and
// until then an identified request is refused like any other, after its project's rate limit.
import type { IncomingMessage, ServerResponse } from "node:http";
import { SCHEDULE_ID } from "../paseo-cli";
import type { PaseoCalls } from "../stop";
import { readBody } from "./body";
import { badgeMatches, tokenMatches, type SwitchboardKeys } from "./keys";
import { createRateWindow, type Counted } from "./rate";
import type { Reads, ReadsModule } from "./reads";
import { isRefusal, refuse, settingsNow, type Refusal, type RequestContext, type Sender } from "./request-decision";
import { createSerialQueue } from "./serial";
import type { Settings } from "../../shared/switchboard/settings";
import { RESPONSES, requestText, type RefusalReason, type RequestSubject, type Response } from "./texts";

interface RequestDeps {
  /** The part's keys, or null while they are not open (then nothing is identified). */
  keys(): SwitchboardKeys | null;
  reads: ReadsModule;
  /** The Paseo API a hook or RPC of the part handed over, or null while there is none. */
  paseo(): PaseoCalls | null;
  /** Whether the plugin's stop has begun: then no request still under way makes a write. */
  stopped(): boolean;
  /** Whether the part does the job under `settings`. */
  active(settings: Settings): boolean;
  now(): Date;
  /** The part's log; the lines are built in `texts.ts`. */
  log(line: string): void;
}

type Route = RequestSubject["route"];

/** What a route answers: a refusal, or its response with more for the log line. */
export type Answered = Refusal | { ok: true; response: Response; detail: string | null };

/** A route: decides a request of an identified sender, counted in its project's rate window, in its project's queue. */
export type RouteHandler = (ctx: RequestContext, subject: RequestSubject, bytes: Buffer) => Promise<Answered>;

/** The routes built so far. A route not in it is refused by `notBuilt`. */
const ROUTES: { readonly [R in Route]?: RouteHandler } = {};

/** `DELETE /schedules/<id>`: one path segment, a schedule ID as Paseo makes them. */
const DELETE_PATH = /^\/schedules\/([^/?#]+)$/;

/**
 * The routes: exactly these method and path pairs, nothing else. Agents cannot update schedules, so no other method
 * reaches a schedule; a path ID that is not a plain schedule ID (encoded, empty, with a slash or a query) is no route
 * at all.
 */
function routeOf(method: string | undefined, url: string | undefined): { route: Route; schedule: string | null } | null {
  if (method === "POST") {
    if (url === "/message") return { route: "message", schedule: null };
    if (url === "/reply") return { route: "reply", schedule: null };
    if (url === "/schedules") return { route: "schedule", schedule: null };
    return null;
  }
  if (method === "GET") return url === "/schedules" ? { route: "list", schedule: null } : null;
  if (method === "DELETE") {
    const id = DELETE_PATH.exec(url ?? "")?.[1];
    return id !== undefined && SCHEDULE_ID.test(id) ? { route: "delete", schedule: id } : null;
  }
  return null;
}

/** A single header value; absent, repeated or empty headers count as missing. */
function header(req: IncomingMessage, name: string): string | null {
  const value = req.headers[name];
  return typeof value === "string" && value !== "" ? value : null;
}

/** The token of an `Authorization: Bearer <token>` header. */
function bearer(req: IncomingMessage): string | null {
  const match = /^Bearer +(\S+) *$/i.exec(header(req, "authorization") ?? "");
  return match?.[1] ?? null;
}

type Identified = { sender: Sender; keys: SwitchboardKeys } | { refused: RefusalReason };

interface Decision {
  response: Response;
  line: string;
}

/** A route not built yet: the stage-2 settings read with its rate limit, then the same 404 as every refusal. */
async function notBuilt(ctx: RequestContext): Promise<Answered> {
  const settings = await settingsNow(ctx);
  if (isRefusal(settings)) return settings;
  return refuse("not-built");
}

export function createRequestHandler(deps: RequestDeps): (req: IncomingMessage, res: ServerResponse) => void {
  const rate = createRateWindow();
  const queue = createSerialQueue();

  /** The service token, the badge, and an agent that exists, is not archived and has a project. */
  async function identify(req: IncomingMessage, reads: Reads): Promise<Identified> {
    const keys = deps.keys();
    const token = bearer(req);
    if (keys === null || token === null || !tokenMatches(keys.tokenHash(), token)) return { refused: "service-token" };
    const agentId = header(req, "x-switchboard-agent");
    const badge = header(req, "x-switchboard-badge");
    if (agentId === null || badge === null || !badgeMatches(keys, agentId, badge)) return { refused: "badge" };
    // Only the exact agent the badge was made for counts.
    const now = await reads.agent(agentId);
    if (now.state === "unread") return { refused: "lookup-failed" };
    if (now.state === "unknown") return { refused: "unknown-agent" };
    if (now.state === "archived") return { refused: "archived-agent" };
    if (now.project === null) return { refused: "no-project" };
    return { sender: { agentId, projectId: now.project.id, projectName: now.project.name }, keys };
  }

  /** Decides one request: the response and its log line. */
  async function decide(req: IncomingMessage): Promise<Decision> {
    const time = deps.now().toISOString();
    const refuseEarly = (response: Response, reason: RefusalReason): Decision => ({ response, line: requestText.refused(time, response.status, reason) });
    // Without a Paseo API nothing can be decided.
    const paseo = deps.paseo();
    if (paseo === null) return refuseEarly(RESPONSES.unavailable, "no-paseo-api");
    const routed = routeOf(req.method, req.url);
    if (routed === null) return refuseEarly(RESPONSES.notFound, "no-route");
    // The body cap, before anything else is looked at.
    const body = await readBody(req);
    if (body.kind === "too-large") return refuseEarly(RESPONSES.tooLarge, "body-too-large");
    const reads = deps.reads.on(paseo);
    const identified = await identify(req, reads);
    if ("refused" in identified) return refuseEarly(RESPONSES.notFound, identified.refused);
    const { sender, keys } = identified;
    // The rest, one request at a time per sending project: the rate limit depends on it.
    return queue.run(sender.projectId, async () => {
      // Every request that passed the checks above counts, refused or not.
      const counted = rate.count(sender.projectId, deps.now().getTime());
      const subject: RequestSubject = { route: routed.route, targetProject: null, thread: null, schedule: routed.schedule, textBytes: null, listed: null };
      const ctx = contextFor(paseo, reads, sender, counted, keys.secret);
      const answer = await (ROUTES[routed.route] ?? notBuilt)(ctx, subject, body.bytes);
      return {
        response: answer.response,
        line: requestText.identified(time, sender, subject, answer.response.status, answer.ok ? null : answer.reason, answer.detail),
      };
    });
  }

  /** What every decision and write of the request needs. */
  function contextFor(paseo: PaseoCalls, reads: Reads, sender: Sender, counted: Counted, secret: Buffer): RequestContext {
    return { sender, paseo, reads, stopped: deps.stopped, active: deps.active, counted, clock: deps.now, secret };
  }

  function answer(res: ServerResponse, response: Response): void {
    if (res.headersSent || res.destroyed) return;
    res.writeHead(response.status, {
      "content-type": "application/json",
      "cache-control": "no-store",
      connection: "close",
    });
    res.end(response.body);
  }

  return (req: IncomingMessage, res: ServerResponse): void => {
    void decide(req)
      .then(
        ({ response, line }) => {
          deps.log(line);
          answer(res, response);
        },
        (error: unknown) => {
          deps.log(requestText.failed(deps.now().toISOString(), error));
          answer(res, RESPONSES.notFound);
        },
      )
      .catch(() => res.destroy());
  };
}
