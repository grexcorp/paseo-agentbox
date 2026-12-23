// What a tab's Check Again does and says (client/read-again.ts): it reads everything shown again, says so while it does,
// and says how old the oldest of it is; the service list is read anew from Infisical, and only the latest such read counts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { CATALOG_KEY, CLAUDE_STATUS_KEY, SB_TOKEN_KEY } from "../client/keys";
import { clock } from "../client/clock";
import {
  oldestRead,
  onReads,
  readAgain,
  readAgainHead,
  readAgainView,
  readCatalogAnew,
  readFailed,
} from "../client/read-again";
import { askAgainMs } from "../client/service-list";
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

/** A query a tab shows: its answers are handed out one by one by `answer`, each another one unless `value` says it. */
function shown(client: QueryClient, queryKey: readonly string[], value = (n: number) => `${queryKey.join(" ")} ${n}`) {
  const waiting: ((ok: boolean) => void)[] = [];
  const observer = new QueryObserver(client, {
    queryKey,
    retry: false,
    queryFn: () =>
      new Promise<string>((resolve, reject) =>
        waiting.push((ok) => (ok ? resolve(value(waiting.length)) : reject(new Error("no answer")))),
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
  assert.deepEqual(readAgainView(false, NOW, false, NOW), {
    label: "Check Again",
    disabled: false,
    hint: readAgainView(true, NOW, false, NOW).hint,
  });
  const reading = readAgainView(true, NOW, false, NOW);
  assert.deepEqual([reading.label, reading.disabled], ["Checking…", true]);
  assert.match(reading.hint ?? "", /^Updated \d/);
  // Something shown was never read: no time to say.
  assert.equal(readAgainView(false, null, false, NOW).hint, null);
  // Something could not be read again: said beside the time, which is then an older one, but not while it is asked again.
  assert.match(readAgainView(false, NOW, true, NOW).hint ?? "", /^Updated \d.*\. Not everything could be read\.$/);
  assert.equal(readAgainView(false, null, true, NOW).hint, "Not everything could be read");
  assert.equal(readAgainView(true, NOW, true, NOW).hint, reading.hint);
});

test("Check Again in a section's head: it shows how old what the section shows is, in the reader's own clock, and is read as the button it is; until the first answer and while it reads it says so and cannot be pressed", () => {
  let pressed = 0;
  const head = (reading: boolean, at: number | null, failed: boolean) =>
    readAgainHead({ ...readAgainView(reading, at, failed, NOW), press: () => pressed++ });
  const { onPress, ...shown } = head(false, NOW - 60_000, false);
  assert.deepEqual(shown, {
    label: "Check Again",
    said: `Updated ${clock(NOW - 60_000, NOW)}`,
    icon: "RotateCw",
    busy: false,
  });
  onPress();
  assert.equal(pressed, 1);
  const states = [head(true, NOW, false), head(false, null, false), head(false, null, true)];
  assert.deepEqual(
    states.map(({ label, said, busy }) => [label, said, busy]),
    [
      ["Check Again", "Checking…", true],
      // Never read, and nothing has failed: it is still being read.
      ["Check Again", "Checking…", true],
      ["Check Again", "Not everything could be read", false],
    ],
  );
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
  // The one that failed keeps its answer from before, so the time said stays that one's, and it is said that not
  // everything could be read, until it can.
  assert.equal(oldestRead(client, keys), status.read().dataUpdatedAt);
  assert.equal(readFailed(client, keys), true);
  void status.read().refetch();
  await until(() => status.asked() === 3, "the status asked once more");
  status.answer();
  await until(() => status.read().isSuccess, "the status's answer");
  assert.equal(readFailed(client, keys), false);
  token.close();
  status.close();
  client.clear();
});

test("the time said follows every answer, also the first one and one that brings the same as before", async () => {
  const client = new QueryClient();
  const token = shown(client, SB_TOKEN_KEY, () => "the same");
  const said: (number | null)[] = [];
  const stop = onReads(client, () => said.push(oldestRead(client, [SB_TOKEN_KEY])));
  token.answer();
  await until(() => said.at(-1) != null, "the first answer said");
  const first = said.at(-1)!;
  await until(() => Date.now() > first, "a later moment");
  void token.read().refetch();
  await until(() => token.asked() === 2, "asked again");
  token.answer();
  await until(() => said.at(-1)! > first, "the second answer said, the same as the first");
  stop();
  token.close();
  client.clear();
});

test("the service list is as old as Infisical's answer, not as the plugin's, which hands out the list it keeps; before the first there is no time, and one not set up was asked just now", () => {
  const client = new QueryClient();
  client.setQueryData(CATALOG_KEY, list("a"));
  const observer = new QueryObserver<CatalogResult>(client, { queryKey: CATALOG_KEY, staleTime: Infinity });
  const close = observer.subscribe(() => undefined);
  const at = (cat: Partial<CatalogResult>) => {
    client.setQueryData(CATALOG_KEY, { ...list("a"), ...cat }, { updatedAt: NOW });
    return oldestRead(client, [CATALOG_KEY]);
  };
  assert.equal(at({}), Date.parse("2026-12-23T11:59:00.000Z"));
  assert.equal(at({ error: "Infisical did not answer" }), Date.parse("2026-12-23T11:59:00.000Z"));
  assert.equal(at({ fetchedAt: null, error: "Infisical did not answer" }), null);
  assert.equal(at({ fetchedAt: null }), null);
  assert.equal(at({ fetchedAt: null, configProblems: ["Set the proxy URL"] }), NOW);
  assert.equal(readFailed(client, [CATALOG_KEY]), false);
  // The plugin answered, but Infisical did not.
  at({ error: "Infisical did not answer" });
  assert.equal(readFailed(client, [CATALOG_KEY]), true);
  close();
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

test("a tab's own read of the service list that began before Check Again does not take the place of what that read anew", async () => {
  const client = new QueryClient();
  const answers: ((value: CatalogResult) => void)[] = [];
  const observer = new QueryObserver(client, {
    queryKey: CATALOG_KEY,
    retry: false,
    queryFn: () => new Promise<CatalogResult>((resolve) => answers.push(resolve)),
  });
  /** Every list the tab showed, one after another. */
  const lists: string[] = [];
  const close = observer.subscribe(({ data }) => {
    if (data && data.hostId !== lists.at(-1)) lists.push(data.hostId);
  });
  const shownHost = () => observer.getCurrentResult().data?.hostId;
  // Once with nothing shown yet, once with a list shown that the tab reads again.
  for (const name of ["first", "second"]) {
    if (name === "second") void observer.refetch();
    await readAgain(client, [CATALOG_KEY], async () => list(name));
    assert.equal(shownHost(), name);
    answers.at(-1)!(list("older"));
    await until(() => observer.getCurrentResult().fetchStatus === "idle", "no read under way");
  }
  // The tab goes on reading by itself.
  void observer.refetch();
  answers.at(-1)!(list("later"));
  await until(() => shownHost() === "later", "the tab's next read");
  assert.deepEqual(lists, ["first", "second", "later"], "the older answers were never shown");
  close();
  client.clear();
});

test("the service list is asked for again while Infisical has not answered yet, as its first read can take longer than the plugin waits for it; not once it is there, failed or can't be read", () => {
  const listed = list("host-a");
  const waiting = askAgainMs({ ...listed, fetchedAt: null });
  assert.ok(typeof waiting === "number" && waiting >= 1_000 && waiting <= 10_000, `${waiting}`);
  assert.equal(askAgainMs(listed), false);
  assert.equal(askAgainMs({ ...listed, fetchedAt: null, error: "Infisical did not answer" }), false);
  assert.equal(askAgainMs({ ...listed, fetchedAt: null, configProblems: ["Set the proxy URL"] }), false);
  // No answer of the plugin yet: the first one is still out.
  assert.equal(askAgainMs(undefined), false);
});
