import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { namedLocal } from "./local-host";

/**
 * An offline stand-in for the Infisical endpoints the plugin uses, following the shapes and
 * errors observed against Infisical Cloud (EU) for an Agent Vault project member.
 *
 * Each behaviour names its source: "api" stands for docs/infisical-api.md, followed by the heading of its
 * section; "source unknown" marks what no doc holds. `npm run smoke:live` checks part of it against a real
 * Infisical.
 */

export interface MockService {
  name: string;
  type?: string;
  hostPattern: string;
  bundles?: string[];
}

export interface MockSession {
  id: string;
  token: string;
  services: string[];
  label: string | null;
  metadata: Record<string, string>;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  /** The identity (`clientId`) that made the session, not its access token: a new login keeps its sessions. */
  owner: string;
}

export const CLIENT_ID = "11111111-2222-3333-4444-555555555555";
export const CLIENT_SECRET = "5ec2e7".padEnd(64, "0123456789abcdef");
export const PROJECT_ID = "00000000-0000-4000-8000-000000000001";
/** Another machine identity in the same project, which tests never log in as. */
export const FOREIGN_CLIENT_ID = "99999999-8888-7777-6666-555555555555";

/** The `host:port` keys of a host pattern. Source: api, "Errors when fetching a session" (ServiceHostConflict). */
function hostKeys(pattern: string): string[] {
  return pattern
    .split(",")
    .map((h) => /^(.*?)(:\d+)?$/.exec(h.trim().toLowerCase())!)
    .filter(([, host]) => host)
    .map(([, host, port]) => `${host!.replace(/\.$/, "")}${port ?? ":443"}`);
}

export class MockInfisical {
  services: MockService[] = [];
  sessions: MockSession[] = [];
  calls: Array<{ method: string; path: string }> = [];
  accessTokens = new Set<string>();
  /** Milliseconds to wait before answering, per path prefix. */
  delays: Record<string, number> = {};
  /** Answer every request with this status, for outage tests. Not copied from Infisical: any outage. */
  failAll: number | null = null;
  /** The next request with this method whose path matches gets this status; then it is null again. */
  failNext: { method: string; path: RegExp; status: number } | null = null;
  /** Refuse every session request (400) with this message. Source: api, "Errors when fetching a session". */
  sessionError: string | null = null;
  /** Awaited at each request of a session before it is answered, for tests in which something changes meanwhile. */
  atSession: (() => Promise<void>) | null = null;
  loginCount = 0;
  /** Login attempts, successful or not. */
  loginAttempts = 0;
  /** Answer logins the way Infisical does after too many failures. Source: api, "Calls" (Log in). */
  lockedOut = false;
  /** Answer logins with this status, such as 429 for a rate limit. Source: api, "Errors when fetching a session". */
  loginStatus: number | null = null;
  /**
   * Answer logins like a gateway that repeats the request body in its error. Source unknown: no gateway doing
   * this was observed; it tests that the plugin takes secrets out of an error.
   */
  loginEcho = false;
  /**
   * The CA this server hands out as an Agent Vault proxy at /_agent-vault/ca; null answers 404, as Infisical
   * itself does. Source: api, "Proxy".
   */
  caPem: string | null = null;
  /** The mock's clock, replaceable for tests that move time forward. */
  now: () => number = Date.now;
  private server: Server | null = null;
  url = "";

  /** The mock as the Agent Vault proxy: the plugin takes none at 127.0.0.1 (B296). */
  get proxyUrl(): string {
    return namedLocal(this.url);
  }

  async start(): Promise<this> {
    this.server = createServer((req, res) => void this.handle(req, res).catch(() => res.destroy()));
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve));
    const { port } = this.server.address() as AddressInfo;
    this.url = `http://127.0.0.1:${port}`;
    return this;
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise<void>((resolve) => this.server?.close(() => resolve()));
  }

  /** Simulates an expired access token (the login's `expiresIn` ran out). Source: api, "Calls" (Log in). */
  expireAccessTokens(): void {
    this.accessTokens.clear();
  }

  /** Puts in a session of another identity of the project, as test state: no login of the fake can make one. */
  addForeignSession(fields: Partial<MockSession> = {}): MockSession {
    const session: MockSession = {
      id: randomUUID(),
      token: "agv_" + randomBytes(32).toString("base64url"),
      services: [],
      label: null,
      metadata: {},
      createdAt: new Date(this.now()).toISOString(),
      expiresAt: null,
      revokedAt: null,
      ...fields,
      owner: FOREIGN_CLIENT_ID,
    };
    this.sessions.push(session);
    return session;
  }

  activeSessions(): MockSession[] {
    const now = this.now();
    return this.sessions.filter((s) => !s.revokedAt && (!s.expiresAt || Date.parse(s.expiresAt) > now));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://x");
    this.calls.push({ method: req.method ?? "", path: url.pathname });
    const delay = Object.entries(this.delays).find(([prefix]) => url.pathname.startsWith(prefix))?.[1];
    if (delay) await new Promise((r) => setTimeout(r, delay));
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    const body = raw ? JSON.parse(raw) : {};
    const send = (status: number, payload: unknown) => {
      if (res.destroyed) return;
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
    };
    // Source: api, "Errors when fetching a session" (the error body).
    const fail = (status: number, error: string, message: string) =>
      send(status, { reqId: "req-mock", statusCode: status, message, error });

    if (this.failAll) return fail(this.failAll, "Internal", "mock outage");
    if (this.failNext && req.method === this.failNext.method && this.failNext.path.test(url.pathname)) {
      const { status } = this.failNext;
      this.failNext = null;
      return fail(status, "Refused", "mock refusal");
    }

    // Source: api, "Proxy". The fields next to `certificate`: source unknown (the plugin reads only `certificate`).
    if (req.method === "GET" && url.pathname === "/_agent-vault/ca") {
      if (!this.caPem) return fail(404, "NotFound", "Not found");
      return send(200, { certificate: this.caPem, fingerprint: "SHA256:00", name: "mock", proxyId: "p1" });
    }

    // Source: api, "Calls" (Log in): the answer, `401 Invalid credentials`, the lockout's `401`.
    if (req.method === "POST" && url.pathname === "/api/v1/auth/universal-auth/login") {
      this.loginAttempts++;
      if (this.loginStatus) return fail(this.loginStatus, "RateLimitExceeded", "Rate limit exceeded");
      if (this.loginEcho) return fail(400, "BadRequest", `Rejected body ${JSON.stringify(body)}`);
      if (this.lockedOut) {
        return fail(
          401,
          "UnauthorizedError",
          "This identity auth method is temporarily locked, please try again later",
        );
      }
      if (body.clientId !== CLIENT_ID || body.clientSecret !== CLIENT_SECRET) {
        return fail(401, "UnauthorizedError", "Invalid credentials");
      }
      this.loginCount++;
      const token = "at_" + randomBytes(12).toString("hex");
      this.accessTokens.add(token);
      return send(200, { accessToken: token, expiresIn: 2592000, accessTokenMaxTTL: 2592000, tokenType: "Bearer" });
    }

    // Source unknown: the status and message for a missing or expired access token.
    const auth = req.headers.authorization?.replace(/^Bearer /, "");
    if (!auth || !this.accessTokens.has(auth)) {
      return fail(401, "UnauthorizedError", "Token missing or expired");
    }
    // Only one identity can log in (see the login above), so every access token is its.
    const identity = CLIENT_ID;
    const projectId = req.method === "GET" ? url.searchParams.get("projectId") : body.projectId;

    // Source: api, "Access": `400` without `projectId`, `403 ProjectMembershipNotFound` for a project the identity
    // is not a member of, and no `projectId` for a revoke. Source unknown: the `error` code and message of the 400.
    if (url.pathname.startsWith("/api/v1/agent-vault/") && !url.pathname.endsWith("/revoke")) {
      if (!projectId) return fail(400, "BadRequest", "projectId is required");
      if (projectId !== PROJECT_ID) {
        return fail(403, "ProjectMembershipNotFound", `You are not a member of this project with ID ${projectId}.`);
      }
    }

    // Source: api, "Calls" (Catalog), and "Errors when fetching a session" (422 ValidationFailure).
    // Source unknown: `description` and `credential`, which the plugin does not read.
    if (req.method === "GET" && url.pathname === "/api/v1/agent-vault/services") {
      const limit = Number(url.searchParams.get("limit") ?? 20);
      const offset = Number(url.searchParams.get("offset") ?? 0);
      if (limit > 100) return fail(422, "ValidationFailure", "limit too large");
      const all = this.services.map((s) => ({
        id: randomUUID(),
        name: s.name,
        description: null,
        type: s.type ?? "http",
        hostPattern: s.hostPattern,
        allowedMethods: null,
        allowedPathPrefixes: null,
        accessBundles: (s.bundles ?? ["bundle"]).map((b) => ({ id: randomUUID(), name: b })),
        credential: { type: "bearer", headerName: "Authorization", headerPrefix: "Bearer", memberProvidedFields: [] },
      }));
      return send(200, { services: all.slice(offset, offset + limit), totalCount: all.length });
    }

    // Source: api, "Calls" (Session), and "Errors when fetching a session" (ServiceNotGranted,
    // ServiceHostConflict).
    if (req.method === "POST" && url.pathname === "/api/v1/agent-vault/sessions") {
      await this.atSession?.();
      if (this.sessionError) return fail(400, "BadRequest", this.sessionError);
      const names: string[] = body.services ?? [];
      for (const name of names) {
        if (!this.services.some((s) => s.name === name)) {
          return fail(
            400,
            "ServiceNotGranted",
            `You can't use a service called '${name}'. Check the name, or ask an Agent Vault admin to grant you an access bundle that holds it.`,
          );
        }
      }
      const chosen = names.map((n) => this.services.find((s) => s.name === n)!);
      for (const [i, one] of chosen.entries()) {
        for (const other of chosen.slice(i + 1)) {
          const b = hostKeys(other.hostPattern);
          const shared = [...new Set(hostKeys(one.hostPattern).filter((k) => b.includes(k)))];
          if (shared.length) {
            return fail(
              400,
              "ServiceHostConflict",
              `The services '${one.name}' and '${other.name}' both cover ${shared.join(", ")}, so one session can't carry both. Leave one of them out.`,
            );
          }
        }
      }
      // Source unknown: the default of 7 days without `ttl`, and no expiry for a `ttl` it cannot read.
      const ttl = String(body.ttl ?? "7d");
      const m = /^(\d+)([mhd])$/.exec(ttl);
      const ms = m ? Number(m[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2] as "m" | "h" | "d"] : 0;
      // Source: api, "Calls" (Session) for the limits, and "Errors when fetching a session" (422 ValidationFailure,
      // `message` a list). Source unknown: the fields and texts of each issue (the plugin reads only `message`).
      const issues: Array<{ path: string[]; message: string }> = [];
      if (m && ms < 60_000) issues.push({ path: ["ttl"], message: "ttl must be at least 1 minute" });
      if (typeof body.label === "string" && body.label.length > 128) {
        issues.push({ path: ["label"], message: "label must be at most 128 characters" });
      }
      const pairs = Object.entries((body.metadata ?? {}) as Record<string, unknown>);
      if (pairs.length > 20) issues.push({ path: ["metadata"], message: "metadata holds at most 20 pairs" });
      for (const [key, value] of pairs) {
        if (key.includes("=")) issues.push({ path: ["metadata", key], message: "metadata keys must not contain '='" });
        if (typeof value !== "string") issues.push({ path: ["metadata", key], message: "metadata values are strings" });
      }
      if (issues.length)
        return send(422, { reqId: "req-mock", statusCode: 422, message: issues, error: "ValidationFailure" });
      const now = new Date(this.now());
      const session: MockSession = {
        id: randomUUID(),
        token: "agv_" + randomBytes(32).toString("base64url"),
        services: names,
        label: body.label ?? null,
        metadata: body.metadata ?? {},
        createdAt: now.toISOString(),
        expiresAt: ms ? new Date(now.getTime() + ms).toISOString() : null,
        revokedAt: null,
        owner: identity,
      };
      this.sessions.push(session);
      // Source unknown: `projectId`, `label`, `metadata`, `accessBundle`, `skills` and the services' fields
      // other than `name`, which the plugin does not read.
      return send(200, {
        session: {
          id: session.id,
          projectId,
          label: session.label,
          metadata: session.metadata,
          token: session.token,
          expiresAt: session.expiresAt,
          createdAt: session.createdAt,
          accessBundle: null,
          services: chosen.map((s) => ({
            id: randomUUID(),
            name: s.name,
            type: "http",
            description: null,
            hostPattern: s.hostPattern,
            isInline: false,
          })),
          skills: [],
        },
      });
    }

    // Source: api, "Calls" (Own sessions: the caller's sessions only, the answer's shape), and "Errors when fetching
    // a session" (422 ValidationFailure). Source unknown: the message texts.
    if (req.method === "GET" && url.pathname === "/api/v1/agent-vault/sessions") {
      if (url.searchParams.get("scope") === "all") {
        return fail(403, "PermissionDenied", "You are not allowed to read-any on agent-vault-sessions");
      }
      const filters: Array<[string, string]> = [];
      for (const raw of url.searchParams.getAll("metadata")) {
        const i = raw.indexOf("=");
        if (i <= 0) return fail(422, "ValidationFailure", "Filter metadata as key=value, such as metadata=runId=8812");
        filters.push([raw.slice(0, i), raw.slice(i + 1)]);
      }
      const status = url.searchParams.get("status");
      const limit = Number(url.searchParams.get("limit") ?? 20);
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const list = (status === "active" ? this.activeSessions() : this.sessions).filter(
        (s) => s.owner === identity && filters.every(([k, v]) => s.metadata[k] === v),
      );
      return send(200, {
        sessions: list.slice(offset, offset + limit).map((s) => ({
          id: s.id,
          label: s.label,
          metadata: s.metadata,
          status: s.revokedAt ? "revoked" : "active",
          expiresAt: s.expiresAt,
          revokedAt: s.revokedAt,
          createdAt: s.createdAt,
        })),
        totalCount: list.length,
      });
    }

    // Source: api, "Calls" (Revoke, the answer's shape). Source unknown: `404` for an unknown ID.
    const revoke = /^\/api\/v1\/agent-vault\/sessions\/([^/]+)\/revoke$/.exec(url.pathname);
    if (req.method === "POST" && revoke) {
      const session = this.sessions.find((s) => s.id === revoke[1]);
      if (!session) return fail(404, "NotFound", `Session with ID '${revoke[1]}' not found`);
      session.revokedAt ??= new Date().toISOString();
      return send(200, { session: { id: session.id, status: "revoked", revokedAt: session.revokedAt } });
    }

    // Source unknown: the answer for a route Infisical does not have.
    return fail(404, "NotFound", `Route ${req.method}:${url.pathname} not found`);
  }
}
