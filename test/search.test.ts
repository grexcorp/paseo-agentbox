// What Paseo's search finds of the plugin (client/search.ts): B302 and B304.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chosenTab, isPage, SETTINGS_PAGE, SETTINGS_TABS } from "../client/nav";
import { addToSearch, PLUGIN_WORD, THREADS_ASK_MS, threadsInSearch } from "../client/search";

type Client = Parameters<typeof threadsInSearch>[0];
interface Entry {
  id: string;
  title: string;
  keywords: readonly string[];
  onSelect(context: object): void;
}

/** Paseo's search with the entries it holds: a second one under an ID throws, as Paseo's does. */
function search() {
  const entries = new Map<string, Entry>();
  let answer: (there: boolean) => void = () => undefined;
  let fail: () => void = () => undefined;
  const client = {
    addCommandCenterItem: (entry: Entry) => {
      assert.ok(!entries.has(entry.id), `${entry.id} twice`);
      entries.set(entry.id, entry);
      return () => void entries.delete(entry.id);
    },
    rpc: () =>
      new Promise((resolve, reject) => {
        answer = (there) => resolve({ there });
        fail = () => reject(new Error("no answer"));
      }),
  } as unknown as Client;
  const settled = () => new Promise((resolve) => setImmediate(resolve));
  return {
    ...{ entries, client },
    ids: () => [...entries.keys()],
    answers: async (there: boolean) => (answer(there), settled()),
    fails: async () => (fail(), settled()),
  };
}

test("B302: every tab has an entry in Paseo's search that opens exactly that tab, also when the page is open already, and agentbox finds every entry of the plugin", async () => {
  const { client, entries, answers } = search();
  const chosen = chosenTab();
  const removes = addToSearch(client, chosen);
  const threads = threadsInSearch(client);
  await answers(true);
  for (const { keywords, id } of entries.values()) assert.ok(keywords.includes(PLUGIN_WORD), id);
  for (const { id, title } of SETTINGS_TABS) {
    const opened: string[] = [];
    const entry = entries.get(id);
    assert.equal(entry?.title, title);
    entry!.onSelect({
      openSettings: (page: string) => opened.push(page),
      openScreen: ({ screenId }: { screenId: string }) => opened.push(`screen ${screenId}`),
    });
    assert.deepEqual(opened, [isPage(id) ? `screen ${id}` : SETTINGS_PAGE]);
    if (!isPage(id)) assert.equal(chosen.get(), id);
  }
  const finds = (word: string) => [...entries.values()].filter((e) => e.keywords.includes(word)).map((e) => e.id);
  assert.ok(finds("box").includes("boxes"));
  assert.deepEqual(finds("container"), ["boxes"]);
  for (const remove of removes) void remove();
  assert.deepEqual([...entries.keys()], ["threads"]);
  void threads.stop();
});

test("B304: Threads is in the search only while there is something to show: asked by itself now and again and as the sidebar's row hears it; a failed read and an end change nothing", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const one = search();
  const entry = threadsInSearch(one.client);
  assert.deepEqual(one.ids(), [], "nothing is known yet");
  await one.answers(true);
  assert.deepEqual(one.ids(), ["threads"]);
  entry.set(true);
  entry.set(false);
  entry.set(true);
  assert.deepEqual(one.ids(), ["threads"]);
  void entry.stop();
  entry.set(true);
  assert.deepEqual(one.ids(), [], "ended with the plugin");
  // What the row heard meanwhile is newer than the first answer.
  const two = search();
  threadsInSearch(two.client).set(false);
  await two.answers(true);
  assert.deepEqual(two.ids(), []);
  const three = search();
  threadsInSearch(three.client).set(true);
  await three.fails();
  assert.deepEqual(three.ids(), ["threads"]);
  // An answer after the plugin was stopped adds nothing.
  const four = search();
  void threadsInSearch(four.client).stop();
  await four.answers(true);
  assert.deepEqual(four.ids(), []);
  // Where the row is hidden nobody tells it, so it asks again by itself; an answer older than what it was told is dropped.
  const five = search();
  const hidden = threadsInSearch(five.client);
  await five.answers(false);
  t.mock.timers.tick(THREADS_ASK_MS);
  await five.answers(true);
  assert.deepEqual(five.ids(), ["threads"]);
  t.mock.timers.tick(THREADS_ASK_MS);
  hidden.set(false);
  await five.answers(true);
  assert.deepEqual(five.ids(), []);
});
