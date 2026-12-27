import { test } from "node:test";
import assert from "node:assert/strict";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { openBoxesOf, resourcesOf, speakForHost } from "../client/hosts";
import { resourcesRpc } from "../shared/rpc";

/*
 * How a screen asks this plugin on another host (invariant B50): `client/hosts.ts` with the clients Paseo's app would give
 * the plugin of each host, all in one realm. What the screen makes of it: test/resources.view.test.ts.
 */

const NUMBERS = {
  start: 1,
  at: 2_000,
  host: { memory: { uses: 1, all: 2 }, cores: 4, ran: 10 },
  boxes: [{ name: "web", use: null }],
};

/** The plugin's client on the host `id`, what was asked of it, and what it answers. */
function host(id: string, answer: unknown = NUMBERS) {
  const seen: string[] = [];
  const state = { answer, names: async () => id };
  const client = {
    paseo: {
      hosts: {
        list: async () => {
          seen.push("id");
          return { self: { serverId: await state.names(), label: id }, hosts: [] };
        },
      },
    },
    rpc: async (contract: { name: string }, input: unknown) => {
      seen.push(`${contract.name} ${JSON.stringify(input)}`);
      if (state.answer instanceof Error) throw state.answer;
      return state.answer;
    },
  } as unknown as PluginClientContext;
  return { client, seen, state, speak: () => speakForHost(client, () => void seen.push("open boxes")) };
}
const ASKED = `${resourcesRpc.name} {}`;

test("B50: a host is asked through the plugin the app runs for it, and no other host hears of it", async (t) => {
  const [a, b] = [host("srv-a"), host("srv-b", { ...NUMBERS, at: 3_000 })];
  const ends = [a, b].map(({ speak }) => speak());
  t.after(() => ends.forEach((end) => end()));
  assert.deepEqual(
    [a.seen, b.seen],
    [["id"], ["id"]],
    "each says once who it is; nothing else is asked before somebody looks",
  );
  assert.deepEqual(await resourcesOf("srv-b"), { ...NUMBERS, at: 3_000 });
  assert.deepEqual(await resourcesOf("srv-b"), { ...NUMBERS, at: 3_000 });
  assert.deepEqual([a.seen, b.seen], [["id"], ["id", ASKED, ASKED]]);
  await openBoxesOf("srv-b");
  assert.deepEqual([a.seen, b.seen.slice(3)], [["id"], ["open boxes"]]);
});

test("B50: a host whose plugin is not there, was taken away or answers in another version's form says which; an error is one", async (t) => {
  assert.equal(await resourcesOf("srv-b"), "missing", "nobody speaks at all");
  const [a, b] = [host("srv-a"), host("srv-b")];
  t.after(a.speak());
  assert.equal(await resourcesOf("srv-b"), "missing");
  await openBoxesOf("srv-b");
  const end = b.speak();
  assert.deepEqual(await resourcesOf("srv-b"), NUMBERS);
  // A later version may say more; what this one needs has to be there.
  b.state.answer = { ...NUMBERS, disks: [] };
  assert.deepEqual(await resourcesOf("srv-b"), NUMBERS);
  for (const other of [{ ...NUMBERS, host: { load: 0.5 } }, null, "numbers"]) {
    b.state.answer = other;
    assert.equal(await resourcesOf("srv-b"), "version", JSON.stringify(other));
  }
  b.state.answer = new Error("no connection");
  await assert.rejects(resourcesOf("srv-b"), /no connection/);
  end();
  assert.equal(await resourcesOf("srv-b"), "missing");
});

test("B50: a host that does not say who it is keeps no other waiting, and is asked again after an error", async (t) => {
  const [slow, b] = [host("srv-slow"), host("srv-b")];
  let answers = (_: string) => {};
  slow.state.names = () => new Promise((resolve) => (answers = resolve));
  t.after(b.speak());
  t.after(slow.speak());
  assert.deepEqual(await resourcesOf("srv-b"), NUMBERS);
  answers("srv-slow");
  assert.deepEqual(await resourcesOf("srv-slow"), NUMBERS);

  const late = host("srv-late");
  late.state.names = () => Promise.reject(new Error("not connected yet"));
  t.after(late.speak());
  // It may be the one asked for, so nobody can say that the plugin isn't there.
  await assert.rejects(resourcesOf("srv-late"), /not connected yet/);
  await openBoxesOf("srv-late");
  late.state.names = async () => "srv-late";
  assert.deepEqual(await resourcesOf("srv-late"), NUMBERS);
});

test("B50: a host that says nothing, neither who it is nor its numbers, can't be read after 10 seconds, and is asked anew", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  /** Lets what waits for nothing go on. */
  const settled = () => new Promise(setImmediate);
  const [silent, b] = [host("srv-silent"), host("srv-b")];
  silent.state.names = () => new Promise(() => {});
  t.after(silent.speak());
  t.after(b.speak());
  // Also where the plugin asked for isn't there: the silent one may be it.
  const asked = assert.rejects(resourcesOf("srv-none"), /no answer in time/);
  assert.deepEqual(await resourcesOf("srv-b"), NUMBERS, "one that is there waits for nobody");
  t.mock.timers.tick(10_000);
  await asked;
  silent.state.names = async () => "srv-silent";
  assert.deepEqual(await resourcesOf("srv-silent"), NUMBERS);
  assert.equal(await resourcesOf("srv-none"), "missing");
  b.client.rpc = () => new Promise<never>(() => {});
  const numbers = assert.rejects(resourcesOf("srv-b"), /no answer in time/);
  await settled();
  t.mock.timers.tick(10_000);
  await numbers;
});

test("B50: a host whose connection dropped keeps no other from being told what it is, as it said who it is at its start", async (t) => {
  const [gone, thrown] = [host("srv-gone"), host("srv-thrown")];
  t.after(gone.speak());
  gone.state.names = () => Promise.reject(new Error("offline"));
  assert.equal(await resourcesOf("srv-without"), "missing");
  // Asking may throw at once, where the app holds nothing for the host.
  thrown.client.paseo.hosts.list = () => {
    throw new Error("no client");
  };
  t.after(thrown.speak());
  await assert.rejects(resourcesOf("srv-without"), /no client/);
});

test("B50: after the plugin was loaded anew for a host the one of before is asked no more, also when its end comes later", async (t) => {
  const [before, after] = [host("srv-a", { ...NUMBERS, start: 1 }), host("srv-a", { ...NUMBERS, start: 2 })];
  const end = before.speak();
  assert.deepEqual(await resourcesOf("srv-a"), { ...NUMBERS, start: 1 });
  t.after(after.speak());
  // The first question may still find the one that said long ago who it is.
  await resourcesOf("srv-a");
  assert.deepEqual(await resourcesOf("srv-a"), { ...NUMBERS, start: 2 });
  end();
  assert.deepEqual(await resourcesOf("srv-a"), { ...NUMBERS, start: 2 });
});
