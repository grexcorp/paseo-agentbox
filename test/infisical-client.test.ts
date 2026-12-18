// What the Infisical client says of a request Infisical refused, and where it sends it: the path without its query
// and without a session's ID, after the base address without its trailing slashes. Each is cut at a cost linear in
// the text (docs/classes/more-than-linear-work.md; `test/regex-source.test.ts`).
import { test } from "node:test";
import assert from "node:assert/strict";
import { InfisicalClient, InfisicalError } from "../server/infisical";
import { MAX_CATALOG } from "../shared/rpc";

/** A client of a stand-in that logs in and refuses every other request, with the addresses it was sent to. */
function refusing(baseUrl: string) {
  const sent: string[] = [];
  const client = new InfisicalClient({
    baseUrl,
    projectId: "p",
    readCredentials: async () => ({ id: "id-0123", secret: "secret-0123" }),
    fetch: (async (url: string) => {
      sent.push(url);
      if (url.endsWith("/api/v1/auth/universal-auth/login"))
        return new Response(JSON.stringify({ accessToken: "t", expiresIn: 600 }), { status: 200 });
      return new Response("{}", { status: 403 });
    }) as unknown as typeof fetch,
  });
  return { client, sent };
}

const refusal = async (run: Promise<unknown>) => {
  const error = await run.then(
    () => assert.fail("not refused"),
    (e: unknown) => e,
  );
  assert.ok(error instanceof InfisicalError);
  return error.message;
};

test("a refused request is named by its method and path, without its query or a session's ID", async () => {
  const { client, sent } = refusing("https://vault.test");
  assert.match(
    await refusal(client.revokeSession("session/../id?x=1")),
    /^Infisical refused POST \/api\/v1\/agent-vault\/sessions\/…\/revoke\b/,
  );
  assert.match(
    await refusal(client.listOwnActiveSessions({ k: "v" })),
    /^Infisical refused GET \/api\/v1\/agent-vault\/sessions\b(?! ?\?)/,
  );
  assert.match(
    await refusal(client.listServices()),
    /^Infisical refused GET \/api\/v1\/agent-vault\/services\b(?! ?\?)/,
  );
  assert.ok(
    sent.some((url) => url.includes("?")),
    "the requests themselves keep their query",
  );
});

test("the base address is used without its trailing slashes", async () => {
  for (const [base, root] of [
    ["https://vault.test", "https://vault.test"],
    ["https://vault.test/", "https://vault.test"],
    ["https://vault.test///", "https://vault.test"],
    ["https://vault.test/infisical//", "https://vault.test/infisical"],
  ]) {
    const { client, sent } = refusing(base!);
    await refusal(client.revokeSession("abc"));
    assert.deepEqual(
      sent,
      [`${root}/api/v1/auth/universal-auth/login`, `${root}/api/v1/agent-vault/sessions/abc/revoke`],
      base,
    );
  }
});

/** A client of a stand-in whose catalog says `total` services and serves `page(offset, limit)` as each page's list. */
function catalogOf(total: number, page: (offset: number, limit: number) => unknown[]) {
  const asked: number[] = [];
  const client = new InfisicalClient({
    baseUrl: "https://vault.test",
    projectId: "p",
    readCredentials: async () => ({ id: "id-0123", secret: "secret-0123" }),
    fetch: (async (url: string) => {
      if (url.endsWith("/api/v1/auth/universal-auth/login"))
        return new Response(JSON.stringify({ accessToken: "t", expiresIn: 600 }), { status: 200 });
      const query = new URL(url).searchParams;
      const offset = Number(query.get("offset"));
      asked.push(offset);
      return new Response(JSON.stringify({ services: page(offset, Number(query.get("limit"))), totalCount: total }), {
        status: 200,
      });
    }) as unknown as typeof fetch,
  });
  return { client, asked };
}

const listed = (i: number) => ({
  name: `svc-${String(i).padStart(5, "0")}`,
  type: "http",
  hostPattern: `h${i}.example`,
});
const pages = (total: number) => (offset: number, limit: number) =>
  Array.from({ length: Math.max(0, Math.min(limit, total - offset)) }, (_, k) => listed(offset + k));

test("A10: the catalog is read whole up to MAX_CATALOG services, and a longer one fails the read after its first page, naming its size", async () => {
  const whole = catalogOf(MAX_CATALOG, pages(MAX_CATALOG));
  const services = await whole.client.listServices();
  assert.equal(services.length, MAX_CATALOG);
  assert.equal(new Set(services.map((s) => s.name)).size, MAX_CATALOG);

  for (const total of [MAX_CATALOG + 1, 50 * MAX_CATALOG]) {
    const over = catalogOf(total, pages(total));
    const message = await refusal(over.client.listServices());
    assert.equal(
      message,
      `Infisical lists ${total} services for this host's identity, more than the ${MAX_CATALOG} the plugin reads; grant it fewer for the plugin to read its services again.`,
    );
    assert.deepEqual(over.asked, [0], "no page is read after the one that says the size");
  }

  // A catalog whose pages hold more than its count says: the services read count, not the count.
  const lying = catalogOf(5, (offset) =>
    offset === 0 ? Array.from({ length: MAX_CATALOG + 1 }, (_, i) => listed(i)) : [],
  );
  assert.match(await refusal(lying.client.listServices()), new RegExp(`^Infisical lists ${MAX_CATALOG + 1} services`));
});
