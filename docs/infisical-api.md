# Infisical behavior the plugin relies on

Checked against Infisical Cloud (EU region) with a machine identity holding the project role Member, and
against Infisical's backend source, in December 2026. Agent Vault is a preview feature; recheck after
Infisical updates.

## Access

- The identity must be a member of the Agent Vault project. An organization role alone gives
  `403 ProjectMembershipNotFound` on every Agent Vault call.
- Access bundles and single services are granted to project members only. A member sees only the services granted to it,
  through a bundle or directly (read in release v0.167.32). One granted directly may be in no bundle the member has; the
  plugin then offers it as a single service.
- Every Agent Vault call but the revoke needs `projectId` (query string for GET, body for POST); without it: `400`.
  The revoke works without it (live checked 2026-12-02).

## Client ID and secret

A client ID is a UUID (`randomUUID()`), a client secret 32 random bytes in hex, so 64 hex digits. Infisical makes both;
no caller chooses either. Read in Infisical's source on 2026-12-23 (`models/universal-auth.ts` and
`models/client-secret.ts` of its machine identities) and the same in release v0.100.0 (`identity-ua-service.ts`). The
login itself takes any string and trims it. The plugin refuses other content in credential files the user manages
(`server/credentials.ts`).

## Calls

| Purpose | Call | Notes |
|---|---|---|
| Log in | `POST /api/v1/auth/universal-auth/login` `{clientId, clientSecret}` | `{accessToken, expiresIn, accessTokenMaxTTL, tokenType}`; wrong secret: `401 Invalid credentials`; while the lockout after failed logins lasts ([its defaults](setup.md#when-the-test-fails)), `401` with a message holding `temporarily locked` |
| Catalog | `GET /api/v1/agent-vault/services?projectId&limit&offset` | `limit` 1 to 100 (default 20), `{services, totalCount}`; a service has `name`, `type` (`http`, `mcp`, `postgres`, `mysql`, `ssh`), `hostPattern`, `allowedMethods`, `allowedPathPrefixes`, `accessBundles[{id,name}]`; no secret values |
| Session | `POST /api/v1/agent-vault/sessions` `{projectId, services, ttl, label, metadata}` | `{session:{id, token, expiresAt, createdAt, services[{name,…}]}}`; the token (`agv_…`) is returned only here. `ttl` like `24h`, at least 1 minute, or `never` for a session without an end (v0.167.32), which the plugin never asks for. `label` up to 128 characters. `metadata` up to 20 string pairs, keys without `=`. No proxy URL in the answer. |
| Own sessions | `GET /api/v1/agent-vault/sessions?projectId&scope=mine&status=active&metadata=key=value` | `scope=mine` lists the calling identity's sessions; the answer is `{sessions, totalCount}` (live checked 2026-12-02). `metadata` repeats for more pairs, all must match. `scope=all` needs more than Member. |
| Revoke | `POST /api/v1/agent-vault/sessions/{id}/revoke` | `{session:{id, status:"revoked", …}}` (live checked 2026-12-02). Idempotent; a member may revoke its own sessions. Infisical documents no other call on a session, so none adds a service to one or takes one out |

## Web app

A page of an Agent Vault project has the address
`https://<infisical>/organizations/<organization id>/projects/agent-vault/<project id>/<page>`, both IDs UUIDs (read from
the route tree in Infisical's source, December 2026; not tried in a running Infisical). The connect form reads the
Infisical URL and the project ID from such an address, also without the organization (`client/infisical-address.ts`).
Nothing in the API tells the plugin the organization's ID, so it opens only Infisical itself, never a page of the
project.

## Errors when fetching a session

The session request is all or nothing. Error bodies are `{reqId, statusCode, message, error}`.

- `400 ServiceNotGranted`: a named service is unknown or not granted to the caller.
- `400 ServiceHostConflict`: two services share a host pattern entry. Patterns are comma lists; each entry is
  trimmed, lowercased, a trailing dot dropped, and gets port 443 when it has none. Only identical `host:port`
  keys conflict; a wildcard covering a host does not.
- `422 ValidationFailure`: invalid input; `message` is a list of issues.
- `429 RateLimitExceeded`: reads are limited to 60 and writes to 200 per minute by default.

## Proxy

- `GET <proxy>/_agent-vault/ca` needs no credentials and answers JSON whose `certificate` holds the proxy's CA as
  PEM; Infisical itself answers `404` there ([setup](setup.md#when-the-test-fails)).
- Clients authenticate with `x-agent-vault:<token>@` as proxy credentials (basic).
- Responses carry `X-Agent-Vault-Decision: brokered | passthrough | blocked | error`. A host no service in the
  session covers gets `403` with `X-Agent-Vault-Error: host_not_allowed`.
- A revoked session was refused about 36 seconds after the revocation in our test: the `CONNECT` itself gets
  `403` with `X-Agent-Vault-Error: session_invalid`. The proxy rechecks sessions once per poll interval,
  60 seconds by default. It remembers a refusal for 5 seconds.
- `session_invalid` also means expired, or of another Agent Vault project than the proxy's. `host_not_allowed` comes only
  for a session it accepts.
- A `CONNECT` to Infisical's own host asks about a session without calling a service (`server/proxy-session.ts`), as
  Infisical's CLI does. For that host a refused session gets `200` with `X-Agent-Vault-Decision: blocked` and
  `X-Agent-Vault-Error: session_invalid`, and no error header when it is accepted. So the header decides, not the status
  (read in the proxy's code).
- SSH and database services are not reached as an HTTP proxy but through `infisical agent-vault connect` ([since which
  CLI](setup.md#ssh-services)). It fetches the CA over plain HTTP, then speaks TLS with the proxy itself on the same
  port, checked against that CA; asked any other way the proxy answers `403` with `X-Agent-Vault-Error: tls_required`.
  So it fails where something in front of the proxy ends TLS, such as a reverse proxy (tried on 2026-12-30 with CLI
  0.46.4).
- Its log names a session it refuses by `sessionKey`, the first 16 hex digits of the token's SHA-256, not by its ID. The
  plugin's log has both ([Sessions in the log](reference.md#sessions-in-the-log)).
