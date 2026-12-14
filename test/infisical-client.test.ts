// What the Infisical client says of a request Infisical refused, and where it sends it: the path without its query
// and without a session's ID, after the base address without its trailing slashes. Each is cut at a cost linear in
// the text (CONTRIBUTING.md, "Known classes"; `test/regex-source.test.ts`).
import { test } from "node:test";
import assert from "node:assert/strict";
import { InfisicalClient, InfisicalError } from "../server/infisical";

/** A client of a stand-in that logs in and refuses every other request, with the addresses it was sent to. */
function refusing(baseUrl: string) {
  const sent: string[] = [];
  const client = new InfisicalClient({
    baseUrl,
    projectId: "p",
    readCredentials: async () => ({ id: "id-0123", secret: "secret-0123" }),
    fetch: (async (url: string) => {
      sent.push(url);
      if (url.endsWith("/api/v1/auth/universal-auth/login")) return new Response(JSON.stringify({ accessToken: "t", expiresIn: 600 }), { status: 200 });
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
  assert.match(await refusal(client.revokeSession("session/../id?x=1")), /^Infisical refused POST \/api\/v1\/agent-vault\/sessions\/…\/revoke\b/);
  assert.match(await refusal(client.listOwnActiveSessions({ k: "v" })), /^Infisical refused GET \/api\/v1\/agent-vault\/sessions\b(?! ?\?)/);
  assert.match(await refusal(client.listServices()), /^Infisical refused GET \/api\/v1\/agent-vault\/services\b(?! ?\?)/);
  assert.ok(sent.some((url) => url.includes("?")), "the requests themselves keep their query");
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
    assert.deepEqual(sent, [`${root}/api/v1/auth/universal-auth/login`, `${root}/api/v1/agent-vault/sessions/abc/revoke`], base);
  }
});
