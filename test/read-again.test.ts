// What a tab's Check Again does and says (client/read-again.ts): it reads everything shown again, says so while it does,
// and says how old the oldest of it is; the service list is read anew from Infisical, and only the latest such read counts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { CATALOG_KEY, CLAUDE_STATUS_KEY, SB_TOKEN_KEY } from "../client/keys";
import { oldestRead, readAgain, readAgainView, readCatalogAnew } from "../client/read-again";
import type { CatalogResult } from "../shared/rpc";
import { until } from "./harness";

const NOW = Date.UTC(2026, 11, 23, 12, 0);
const list = (hostId: string): CatalogResult => ({
  services: [],
  fetchedAt: "2026-12-23T11:59:00.000Z",
  error: null,
  failure: null,
  configProblems: [],
  hostId,
});

/** A query a tab shows: its answers are handed out one by one by `answer`. */
function shown(client: QueryClient, queryKey: readonly string[]) {
  const waiting: ((ok: boolean) => void)[] = [];
  const observer = new QueryObserver(client, {
    queryKey,
    retry: false,
    queryFn: () =>
      new Promise<string>((resolve, reject) =>
        waiting.push((ok) =>
          ok ? resolve(`${queryKey.join(" ")} ${waiting.length}`) : reject(new Error("no answer")),
        ),
      ),
  });
  const close = observer.subscribe(() => undefined);
  return {
    close,
    asked: () => waiting.length,
    answer: (ok = true) => waiting.at(-1)!(ok),
    read: () => observer.getCurrentResult(),
  };
}

test("Check Again says it reads while it does and cannot be pressed meanwhile; then it says how old the oldest answer shown is", () => {
  assert.deepEqual(readAgainView(false, NOW, NOW), {
    label: "Check Again",
    disabled: false,
    hint: readAgainView(true, NOW, NOW).hint,
  });
  const reading = readAgainView(true, NOW, NOW);
  assert.deepEqual([reading.label, reading.disabled], ["Checking…", true]);
  assert.match(reading.hint ?? "", /^Updated \d/);
  // Something shown was never read: no time to say, its own row says why.
  assert.equal(readAgainView(false, null, NOW).hint, null);
});

test("Check Again is done once every answer is there, also one that failed, and the time said is the oldest answer's", async () => {
  const client = new QueryClient();
  const token = shown(client, SB_TOKEN_KEY);
  const status = shown(client, CLAUDE_STATUS_KEY);
  const keys = [SB_TOKEN_KEY, CLAUDE_STATUS_KEY];
  assert.equal(oldestRead(client, keys), null, "nothing read yet");
  token.answer();
  await until(() => token.read().isSuccess, "the token's first answer");
  assert.equal(oldestRead(client, keys), null, "one of the two not read yet");
  status.answer();
  await until(() => status.read().isSuccess, "the status's first answer");
  const first = oldestRead(client, keys);
  assert.equal(first, Math.min(token.read().dataUpdatedAt, status.read().dataUpdatedAt));

  let done = false;
  const again = readAgain(client, keys, async () => assert.fail("no list is shown here")).then(() => (done = true));
  await until(() => token.asked() === 2 && status.asked() === 2, "both asked again");
  token.answer();
  await until(() => token.read().fetchStatus === "idle", "the token's second answer");
  assert.equal(done, false, "the second answer is still out");
  status.answer(false);
  await again;
  // The one that failed keeps its answer from before, so the time said stays that one's.
  assert.equal(oldestRead(client, keys), status.read().dataUpdatedAt);
  token.close();
  status.close();
  client.clear();
});

test("Check Again reads the service list anew from Infisical, not the daemon's answer of the last minute; when that fails its row says so", async () => {
  const client = new QueryClient();
  let asked: string[] = [];
  const observer = new QueryObserver(client, {
    queryKey: CATALOG_KEY,
    retry: false,
    queryFn: async () => (asked.push("kept"), Promise.reject<CatalogResult>(new Error("no daemon"))),
  });
  client.setQueryData(CATALOG_KEY, list("before"));
  const close = observer.subscribe(() => undefined);
  await until(() => observer.getCurrentResult().fetchStatus === "idle", "the list's first read ended");
  asked = [];
  await readAgain(client, [CATALOG_KEY], async () => (asked.push("anew"), list("anew")));
  assert.deepEqual([asked, client.getQueryData<CatalogResult>(CATALOG_KEY)?.hostId], [["anew"], "anew"]);
  asked = [];
  await readAgain(client, [CATALOG_KEY], async () => (asked.push("anew"), Promise.reject(new Error("no daemon"))));
  assert.deepEqual(asked, ["anew", "kept"]);
  assert.equal(observer.getCurrentResult().isError, true);
  close();
  client.clear();
});

test("only the latest read of the service list is shown: one asked for before and answered after it is dropped, with its error", async () => {
  const client = new QueryClient();
  const answers: { resolve(value: CatalogResult): void; reject(error: Error): void }[] = [];
  const read = () => new Promise<CatalogResult>((resolve, reject) => answers.push({ resolve, reject }));
  const [older, newer, last] = [
    readCatalogAnew(client, read),
    readCatalogAnew(client, read),
    readCatalogAnew(client, read),
  ];
  answers[2]!.resolve(list("last"));
  assert.equal(await last, null);
  answers[0]!.resolve(list("older"));
  answers[1]!.reject(new Error("too late to say"));
  assert.deepEqual([await older, await newer], [null, null]);
  assert.equal(client.getQueryData<CatalogResult>(CATALOG_KEY)?.hostId, "last");
  // The latest one that fails is said, and what was shown stays.
  const failed = readCatalogAnew(client, read);
  answers[3]!.reject(new Error("Infisical did not answer"));
  assert.equal(((await failed) as Error).message, "Infisical did not answer");
  assert.equal(client.getQueryData<CatalogResult>(CATALOG_KEY)?.hostId, "last");
  client.clear();
});
