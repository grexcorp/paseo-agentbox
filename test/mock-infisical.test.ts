// The Infisical fake's behaviours that the plugin tests rely on, each against the line of
// docs/infisical-api.md it follows: the `projectId` check, the host conflict, the own session list and the
// limits of a new session.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { CLIENT_ID, CLIENT_SECRET, MockInfisical, PROJECT_ID } from "./mock-infisical";

async function fake(t: TestContext) {
  const mock = await new MockInfisical().start();
  t.after(() => mock.stop());
  const login = async () => {
    const res = await fetch(`${mock.url}/api/v1/auth/universal-auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET }),
    });
    return ((await res.json()) as { accessToken: string }).accessToken;
  };
  let token = await login();
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${mock.url}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const relogin = async () => {
    mock.expireAccessTokens();
    token = await login();
  };
  const createSession = (input: Record<string, unknown>) =>
    call("POST", "/api/v1/agent-vault/sessions", { projectId: PROJECT_ID, services: ["a"], ...input });
  return { mock, call, relogin, createSession };
}

test("an Agent Vault call without projectId gets 400, a wrong one 403, a revoke needs none", async (t) => {
  const { mock, call, createSession } = await fake(t);
  mock.services = [{ name: "a", hostPattern: "a.com" }];
  assert.equal((await call("GET", "/api/v1/agent-vault/services")).status, 400);
  assert.equal((await call("GET", "/api/v1/agent-vault/sessions?scope=mine")).status, 400);
  assert.equal((await call("POST", "/api/v1/agent-vault/sessions", { services: ["a"] })).status, 400);
  const wrong = await call("GET", "/api/v1/agent-vault/services?projectId=00000000-0000-4000-8000-000000000999");
  assert.equal(wrong.status, 403);
  assert.equal(wrong.body.error, "ProjectMembershipNotFound");

  const made = await createSession({});
  assert.equal(made.status, 200);
  const id = (made.body.session as { id: string }).id;
  const revoked = await call("POST", `/api/v1/agent-vault/sessions/${id}/revoke`);
  assert.equal(revoked.status, 200);
  assert.deepEqual(
    { id: (revoked.body.session as { id: string }).id, status: (revoked.body.session as { status: string }).status },
    { id, status: "revoked" },
  );
});

test("host entries conflict on the same host:port key after trim, case, trailing dot and port 443", async (t) => {
  const { mock, createSession } = await fake(t);
  mock.services = [
    { name: "a", hostPattern: "a.com" },
    { name: "a-full", hostPattern: "other.com, A.com.:443 " },
    { name: "a-8443", hostPattern: "a.com:8443" },
    { name: "wild", hostPattern: "*.a.com" },
    { name: "b", hostPattern: "b.a.com" },
  ];
  const conflict = await createSession({ services: ["a", "a-full"] });
  assert.equal(conflict.status, 400);
  assert.equal(conflict.body.error, "ServiceHostConflict");
  assert.match(String(conflict.body.message), /a\.com:443/);
  assert.equal((await createSession({ services: ["a", "a-8443"] })).status, 200);
  assert.equal((await createSession({ services: ["wild", "b"] })).status, 200);
});

test("the own session list holds the identity's sessions across a new login, not a foreign identity's", async (t) => {
  const { mock, call, relogin, createSession } = await fake(t);
  mock.services = [{ name: "a", hostPattern: "a.com" }];
  const own = ((await createSession({ label: "own" })).body.session as { id: string }).id;
  const foreign = mock.addForeignSession({ label: "foreign" }).id;
  await relogin();
  for (const scope of ["&scope=mine", ""]) {
    const listed = await call("GET", `/api/v1/agent-vault/sessions?projectId=${PROJECT_ID}${scope}`);
    assert.equal(listed.status, 200);
    const ids = (listed.body.sessions as Array<{ id: string }>).map((s) => s.id);
    assert.deepEqual(ids, [own], scope);
    assert.equal(listed.body.totalCount, 1);
  }
  assert.ok(mock.sessions.some((s) => s.id === foreign));
  assert.equal((await call("GET", `/api/v1/agent-vault/sessions?projectId=${PROJECT_ID}&scope=all`)).status, 403);
});

test("a new session over the limits of ttl, label or metadata gets 422 with a list of issues; the bounds pass", async (t) => {
  const { mock, createSession } = await fake(t);
  mock.services = [{ name: "a", hostPattern: "a.com" }];
  const pairs = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, `v${i}`]));
  for (const [what, input] of [
    ["ttl 0m", { ttl: "0m" }],
    ["label of 129", { label: "x".repeat(129) }],
    ["21 pairs", { metadata: pairs(21) }],
    ["key with =", { metadata: { "a=b": "c" } }],
  ] as const) {
    const res = await createSession(input);
    assert.equal(res.status, 422, what);
    assert.equal(res.body.error, "ValidationFailure", what);
    assert.ok(Array.isArray(res.body.message) && res.body.message.length > 0, what);
  }
  const before = mock.sessions.length;
  assert.equal(before, 0);
  for (const [what, input] of [
    ["ttl 1m", { ttl: "1m" }],
    ["label of 128", { label: "x".repeat(128) }],
    ["20 pairs", { metadata: pairs(20) }],
  ] as const) {
    assert.equal((await createSession(input)).status, 200, what);
  }
  assert.equal(mock.sessions.length, 3);
});
