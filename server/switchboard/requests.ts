// The listener's requests, ported from Switchboard's `server/requests.ts`: first authenticate (the service token, the
// agent ID and its badge, and the agent as Paseo has it), then, in the sending project's queue, the rate count and the
// route. `/message` and `/reply` sequence their writes (`writes.ts`), every write decides the request again, the token
// and the badge included (`RequestContext.credentials`), and a route that gives out Paseo's data answers from a
// decision made after its last read of that data (`request-decision.ts`). Every request is answered from `RESPONSES` or
// `refusalFor` (`texts.ts`) and logged in one line from `requestText`; a route sets the fields of the line's subject.
// An exception anywhere is a 404. The schedules' routes (stage 3) create, list and delete agent schedules in the
// sender's own project through Paseo's CLI.
import type { IncomingMessage, ServerResponse } from "node:http";
import { SCHEDULE_ID } from "../paseo-cli";
import type { LogText } from "../log-text";
import type { PluginHost, PaseoCalls } from "../stop";
import { createUnclearCreates, scheduleRow, type CliRunner } from "./agent-schedules";
import { bodyFields, parseObject, readBody } from "./body";
import { badgeMatches, tokenMatches, type SwitchboardKeys } from "./keys";
import { createRateWindow, type Counted } from "./rate";
import {
  admitStage3,
  decideList,
  isRefusal,
  refuse,
  requestContext,
  senderOf,
  settingsRead,
  type Refusal,
  type RequestContext,
  type RequestLimits,
  type RequestReads,
  type Sender,
} from "./request-decision";
import { createSerialQueue } from "./serial";
import type { ThreadState } from "./thread-state";
import type { PartTime } from "./within";
import type { Settings } from "../../shared/switchboard/settings";
import {
  RESPONSES,
  detailText,
  refusalFor,
  requestText,
  type RefusalReason,
  type RequestSubject,
  type Response,
} from "./texts";
import {
  countReply,
  createMessageAgent,
  createSchedule,
  deleteOwnSchedule,
  discardMessageAgent,
  sendMessage,
  sendReply,
  tellOwnerOfSchedule,
  writeThreadRecord,
} from "./writes";

interface RequestDeps {
  /** The part's keys, or null while they are not open (then nothing is identified). */
  keys(): SwitchboardKeys | null;
  /** The part's count of thread replies; open whenever `keys` gives keys. */
  threads(): ThreadState | null;
  limits: RequestLimits;
  /** A request's reads with a Paseo API, which only its decisions open (`request-decision.ts`). */
  reads(paseo: PaseoCalls): RequestReads;
  /** The part's one runner of Paseo's CLI, for the schedules' creates and deletes. */
  cli: CliRunner;
  /** The plugin's way to Paseo, for the owner's push about a new agent schedule. */
  host: Pick<PluginHost, "notify">;
  /** The Paseo API a hook or RPC of the part handed over, or null while there is none. */
  paseo(): PaseoCalls | null;
  /** Whether the plugin's stop has begun: then no request still under way makes a write. */
  stopped(): boolean;
  /** Whether the part does the job under `settings`. */
  active(settings: Settings): boolean;
  now(): Date;
  /** The plugin's lifetime, for each write's own time limit. */
  time: PartTime;
  /** The part's log; the lines are built in `texts.ts`. */
  log(line: LogText): void;
}

type Route = RequestSubject["route"];

/** What a route answers: a refusal, or its response with more for the log line. */
export type Answered = Refusal | { ok: true; response: Response; detail: LogText | null };

/** A route: decides a request of an identified sender, counted in its project's rate window, in its project's queue. */
export type RouteHandler = (ctx: RequestContext, subject: RequestSubject, bytes: Buffer) => Promise<Answered>;

const answered = (response: Response, detail: LogText | null = null): Answered => ({ ok: true, response, detail });

/**
 * Checks 6 to 8 of `/message` and `/reply`: the body and the text, then the settings and the sending project's rate
 * limit, before the target or the thread is looked up; then the route.
 */
const messageRoute =
  (route: "message" | "reply"): RouteHandler =>
  async (ctx, subject, bytes) => {
    const body = bodyFields(route, bytes);
    subject.textBytes = body.textBytes;
    if (!body.ok) return refuse(body.reason);
    const settings = await settingsRead(ctx);
    if (isRefusal(settings)) return settings;
    if (ctx.counted.over(settings.rateLimitPerHour)) return refuse("rate-limited");
    return route === "reply"
      ? reply(ctx, subject, body.text, body.done)
      : message(ctx, subject, body.to, body.text, body.subject);
  };

/**
 * The stage-3 routes. With stage 2 or the sending project's stage-3 switch off, every stage-3 path is a 404 whatever
 * the body; then the rate limit, then the route. Listing and deleting read no body.
 */
const scheduleRoute =
  (route: "schedule" | "list" | "delete"): RouteHandler =>
  async (ctx, subject, bytes) => {
    const settings = await settingsRead(ctx);
    if (isRefusal(settings)) return settings;
    const admitted = admitStage3(settings, ctx.sender.projectId, ctx.counted);
    if (isRefusal(admitted)) return admitted;
    if (route === "list") return listSchedules(ctx, subject);
    if (route === "delete") return deleteSchedule(ctx, subject);
    const fields = parseObject(bytes);
    if (fields === null) return refuse("bad-body");
    return newSchedule(ctx, subject, fields);
  };

/** Every route. */
const ROUTES: { readonly [R in Route]: RouteHandler } = {
  message: messageRoute("message"),
  reply: messageRoute("reply"),
  schedule: scheduleRoute("schedule"),
  list: scheduleRoute("list"),
  delete: scheduleRoute("delete"),
};

/**
 * POST /message: start a fresh, idle agent in the target project's root with the pair rule's provider, model and
 * mode, write the thread record sealed for that agent once Paseo placed it in the target project, and only then send
 * it the framed text. An agent the request created and must not keep is archived. Nothing in the request affects the
 * agent's configuration.
 */
async function message(
  ctx: RequestContext,
  subject: RequestSubject,
  to: unknown,
  text: string,
  messageSubject: string | null,
): Promise<Answered> {
  const created = await createMessageAgent(ctx, to, messageSubject);
  subject.targetProject = created.targetProject;
  if (!created.ok) return created;
  const { made } = created;
  const discarded = async (refusal: Refusal, recorded: boolean): Promise<Refusal> => {
    const discard = await discardMessageAgent(ctx, made.agentId, recorded);
    return { ...refusal, detail: detailText.joined([refusal.detail, discard]) };
  };
  // Without its record the agent could never reply; an agent Paseo placed elsewhere never gets one. A record write
  // that failed or ran over its limit counts as written. Premise of removing it then: Paseo runs one agent's
  // changes in order, so the removal is applied after a late write.
  const unrecorded = await writeThreadRecord(ctx, to, made);
  if (unrecorded !== null) return discarded(unrecorded, unrecorded.reason === "record-failed");
  // Only now does the text leave the part: into the agent that is placed in the target project, holds its record
  // and is still open, while the pair rule it was created under is still the one saved.
  const unsent = await sendMessage(ctx, to, made, text);
  if (unsent !== null) return discarded(unsent, true);
  return answered(RESPONSES.accepted(made.agentId));
}

/**
 * POST /reply: the thread comes from the replying agent's own metadata, never from the body, so only the agent a
 * message started can reply on its thread. The reply is counted before anything is sent, then goes into the thread's
 * origin agent. Runs inside the sending project's queue: the record is read there, and only a holder placed in the
 * record's target project gets past its decision, so every reply on one thread runs in that one project's queue, one
 * after another. `done` marks the holder's work done once the reply was sent, dropped, or not confirmed (the agent is told
 * not to send it again): an answer Paseo refused reached nobody, and its agent has to stay open, to give it again or, with
 * no reply left, for the user to read.
 */
async function reply(ctx: RequestContext, subject: RequestSubject, text: string, done: boolean): Promise<Answered> {
  const counted = await countReply(ctx);
  subject.thread = counted.thread;
  if (!counted.ok) return counted;
  const record = counted.counted;
  // The origin agent was archived or is gone: the reply is counted and dropped.
  const sent =
    counted.origin.state === "open"
      ? await sendReply(ctx, record, text)
      : { ok: true as const, dropped: counted.origin.state };
  // Refused here, the reply stays counted, as after a failed send.
  if (!sent.ok && sent.reason !== "send-unclear") return sent;
  const unmarked = done
    ? await ctx.threads.markDone(counted.thread, record, () => ctx.clock()).then(() => null, detailText.notMarkedDone)
    : null;
  if (!sent.ok) return { ...sent, detail: detailText.joined([sent.detail, unmarked]) };
  const discarded = sent.dropped === null ? null : detailText.discarded(record.fromAgent, sent.dropped);
  return answered(RESPONSES.replied, detailText.joined([discarded, unmarked]));
}

/**
 * POST /schedules: the create in the sender's own project, then the owner's push. Nothing is recorded: Paseo's list,
 * read for every decision, shows the schedule by its signed mark. A create with an unclear outcome counts toward the
 * cap in memory for two CLI time limits; nothing is looked for or deleted after it.
 */
async function newSchedule(
  ctx: RequestContext,
  subject: RequestSubject,
  fields: Record<string, unknown>,
): Promise<Answered> {
  const created = await createSchedule(ctx, fields);
  subject.textBytes = created.promptBytes;
  if (!created.ok) return created;
  if (created.outcome === "not-started") return refuse("cli-failed", created.failure);
  if (created.outcome === "unclear") {
    // Paseo may have made the schedule even though the call failed, also later: until its list can show it, the
    // create counts toward the cap in memory, for the create's own time limit and one more.
    const window = 2 * ctx.limits.cliMs;
    ctx.unclear.add(ctx.sender.projectId, created.random, ctx.clock().getTime() + window);
    return refuse("cli-unclear", detailText.joined([created.failure, detailText.unclear(window)]));
  }
  subject.schedule = created.id;
  const push = await tellOwnerOfSchedule(ctx, created.id);
  return answered(RESPONSES.scheduled(created.id), detailText.push(push));
}

/**
 * GET /schedules: the sender project's agent schedules, as one `ls` shows them, decided after that list on the sender
 * and the settings read again (`decideList`). Fail closed: without Paseo's list the part cannot tell which schedules
 * are the project's.
 */
async function listSchedules(ctx: RequestContext, subject: RequestSubject): Promise<Answered> {
  const decided = await decideList(ctx);
  if (!decided.ok) return decided;
  subject.listed = decided.schedules.length;
  return answered(RESPONSES.listed(decided.schedules.map(scheduleRow)));
}

/** DELETE /schedules/<id>: only an agent schedule of the sender's project reaches the CLI. */
async function deleteSchedule(ctx: RequestContext, subject: RequestSubject): Promise<Answered> {
  const outcome = await deleteOwnSchedule(ctx, subject.schedule ?? "");
  if (!outcome.ok) return outcome;
  if (!outcome.deleted.ok) return refuse("cli-failed", detailText.cli("delete", outcome.deleted.why));
  return answered(RESPONSES.deleted);
}

/** `DELETE /schedules/<id>`: one path segment, a schedule ID as Paseo makes them. */
const DELETE_PATH = /^\/schedules\/([^/?#]+)$/;

/**
 * The routes: exactly these method and path pairs, nothing else. Agents cannot update schedules, so no other method
 * reaches a schedule; a path ID that is not a plain schedule ID (encoded, empty, with a slash or a query) is no route
 * at all.
 */
function routeOf(
  method: string | undefined,
  url: string | undefined,
): { route: Route; schedule: string | null } | null {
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

type Identified = { sender: Sender; keys: SwitchboardKeys; threads: ThreadState } | { refused: RefusalReason };

/** What a request presents to be identified: the service token, and the agent ID with its badge; null for one missing. */
interface Presented {
  token: string | null;
  agentId: string | null;
  badge: string | null;
}

interface Decision {
  response: Response;
  line: LogText;
}

export function createRequestHandler(deps: RequestDeps): (req: IncomingMessage, res: ServerResponse) => void {
  const rate = createRateWindow();
  const queue = createSerialQueue();
  /** Stage 3's creates with an unclear outcome, in memory only. */
  const unclear = createUnclearCreates();

  /**
   * The service token and the badge `presented`, against the part's keys as held now: the keys and the agent ID while
   * both match. From memory, nothing awaited: asked before Paseo is, and again by every decision after its last read
   * (`RequestContext.credentials`), so a token set or keys changed while the request waited count.
   */
  function credentialsOf({
    token,
    agentId,
    badge,
  }: Presented): { keys: SwitchboardKeys; agentId: string } | { refused: "service-token" | "badge" } {
    const keys = deps.threads() === null ? null : deps.keys();
    if (keys === null || token === null || !tokenMatches(keys.tokenHash(), token)) return { refused: "service-token" };
    if (agentId === null || badge === null || !badgeMatches(keys, agentId, badge)) return { refused: "badge" };
    return { keys, agentId };
  }

  /** The service token, the badge, and an agent that exists, is not archived and has a project (`senderOf`). */
  async function identify(presented: Presented, reads: RequestReads): Promise<Identified> {
    const matched = credentialsOf(presented);
    if ("refused" in matched) return matched;
    const { keys, agentId } = matched;
    const found = await senderOf(reads, agentId);
    if ("refused" in found) return found;
    const threads = deps.threads();
    if (threads === null) return { refused: "service-token" };
    return { sender: found.sender, keys, threads };
  }

  /** Decides one request: the response and its log line. */
  async function decide(req: IncomingMessage): Promise<Decision> {
    const time = deps.now().toISOString();
    const refuseEarly = (reason: RefusalReason): Decision => {
      const response = refusalFor(reason);
      return { response, line: requestText.refused(time, response.status, reason) };
    };
    // Without a Paseo API nothing can be decided.
    const paseo = deps.paseo();
    if (paseo === null) return refuseEarly("no-paseo-api");
    const routed = routeOf(req.method, req.url);
    if (routed === null) return refuseEarly("no-route");
    // The body cap, before anything else is looked at.
    const body = await readBody(req);
    if (body.kind === "too-large") return refuseEarly("body-too-large");
    const reads = deps.reads(paseo);
    const presented: Presented = {
      token: bearer(req),
      agentId: header(req, "x-switchboard-agent"),
      badge: header(req, "x-switchboard-badge"),
    };
    const identified = await identify(presented, reads);
    if ("refused" in identified) return refuseEarly(identified.refused);
    const { sender, keys, threads } = identified;
    // The rest, one request at a time per sending project: the rate limit depends on it.
    return queue.run(sender.projectId, async () => {
      // Every request that passed the checks above counts, refused or not.
      const counted = rate.count(sender.projectId, deps.now().getTime());
      const subject: RequestSubject = {
        route: routed.route,
        targetProject: null,
        thread: null,
        schedule: routed.schedule,
        textBytes: null,
        listed: null,
      };
      const ctx = contextFor(paseo, reads, sender, counted, keys.secret, threads, () => {
        const now = credentialsOf(presented);
        return "refused" in now ? now.refused : null;
      });
      const answer = await ROUTES[routed.route](ctx, subject, body.bytes);
      return {
        response: answer.response,
        line: requestText.identified(
          time,
          sender,
          subject,
          answer.response.status,
          answer.ok ? null : answer.reason,
          answer.detail,
        ),
      };
    });
  }

  /** What every decision and write of the request needs. */
  function contextFor(
    paseo: PaseoCalls,
    reads: RequestReads,
    sender: Sender,
    counted: Counted,
    secret: Buffer,
    threads: ThreadState,
    credentials: RequestContext["credentials"],
  ): RequestContext {
    return requestContext(reads, {
      sender,
      credentials,
      paseo,
      stopped: deps.stopped,
      active: deps.active,
      counted,
      clock: deps.now,
      time: deps.time,
      secret,
      threads,
      limits: deps.limits,
      cli: deps.cli,
      unclear,
      host: deps.host,
      log: deps.log,
    });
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
          answer(res, refusalFor("failed"));
        },
      )
      .catch(() => res.destroy());
  };
}
