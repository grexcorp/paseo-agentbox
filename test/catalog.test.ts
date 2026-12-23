// The service list's cache (server/catalog.ts): a failed read keeps its raw text and the kind of the failure, so the
// app can say a plain sentence per kind (`unreadReason` in client/connection-state.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { Catalog } from "../server/catalog";
import { InfisicalError } from "../server/infisical";
import type { CatalogFailure } from "../shared/rpc";

async function failureAfter(error: unknown): Promise<CatalogFailure | null> {
  const catalog = new Catalog(() => Promise.reject(error));
  await catalog.refresh().catch(() => undefined);
  return catalog.snapshot().failure;
}

test("F19: a failed read of the service list keeps the kind of the failure beside its text, and a read that works clears both", async () => {
  assert.deepEqual(await failureAfter(new InfisicalError("Infisical refused GET /x (HTTP 503)", 503, null)), {
    kind: "unavailable",
    status: 503,
  });
  assert.deepEqual(await failureAfter(new InfisicalError("Infisical refused GET /x: no", 401, null)), {
    kind: "denied",
    status: 401,
  });
  assert.deepEqual(await failureAfter(new InfisicalError("Infisical refused GET /x: no", 403, null)), {
    kind: "denied",
    status: 403,
  });
  assert.deepEqual(await failureAfter(new InfisicalError("Infisical refused GET /x: no", 400, "ServiceNotGranted")), {
    kind: "not-granted",
    status: 400,
  });
  assert.deepEqual(await failureAfter(new InfisicalError("Infisical refused GET /x (HTTP 404)", 404, null)), {
    kind: "refused",
    status: 404,
  });
  assert.deepEqual(
    await failureAfter(new InfisicalError("Infisical is not reachable at http://192.0.2.10", null, null)),
    {
      kind: "unreachable",
      status: null,
    },
  );
  // An answer this host does not trust is no address that gives none.
  assert.deepEqual(
    await failureAfter(
      new InfisicalError("Infisical is not reachable at https://192.0.2.10 (SELF_SIGNED_CERT_IN_CHAIN)", null, null),
    ),
    { kind: "certificate", status: null },
  );
  assert.deepEqual(await failureAfter(new Error("boom")), { kind: "other", status: null });
  // An answer that is no refusal (200 without an access token) is no refusal of the service list.
  assert.deepEqual(await failureAfter(new InfisicalError("Infisical answered without an access token", 200, null)), {
    kind: "other",
    status: 200,
  });

  let fail = true;
  const catalog = new Catalog(() =>
    fail ? Promise.reject(new InfisicalError("Infisical refused GET /x (HTTP 503)", 503, null)) : Promise.resolve([]),
  );
  await catalog.refresh().catch(() => undefined);
  assert.equal(catalog.snapshot().error, "Infisical refused GET /x (HTTP 503)");
  fail = false;
  await catalog.refresh();
  assert.deepEqual([catalog.snapshot().error, catalog.snapshot().failure], [null, null]);
});
