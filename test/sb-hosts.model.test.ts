// Three hosts that offer, pair, unpair, restart and write to each other in any order, with writes cut off before and
// after the file is moved into place, refused checks, half files and offers that run out, against a model that knows
// for each host which pairings stand (`server/switchboard/host-keys.ts`, `host-letters.ts`).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import fc from "fast-check";
import { HostKeys, OFFER_LIFETIME_MS, type KnownHost } from "../server/switchboard/host-keys";
import { readLetter, readLetterAnswer, letterAnswer, signedLetter } from "../server/switchboard/host-letters";
import { propertyOptions } from "./property";
import { allowed } from "./switchboard/harness";
import { partner, startHost, type TestHost } from "./switchboard/hosts";

const params = propertyOptions({ seed: 20261228, numRuns: 60 });

const HOSTS = ["srv_a", "srv_b", "srv_c"];
const PAIRINGS = ["a1".repeat(16), "b2".repeat(16)];

const host = fc.nat({ max: HOSTS.length - 1 });
const pairing = fc.constantFrom(...PAIRINGS);
/** How a change ends: as it should, refused by its check, or with the process, which then starts again. */
const end = fc.oneof(
  { weight: 5, arbitrary: fc.constant("lands" as const) },
  { weight: 1, arbitrary: fc.constantFrom("refused" as const, "before" as const, "after" as const) },
);
const event = fc.oneof(
  { weight: 4, arbitrary: fc.record({ do: fc.constant("offer" as const), host, pairing, end }) },
  { weight: 6, arbitrary: fc.record({ do: fc.constant("accept" as const), host, other: host, pairing, end }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("unpair" as const), host, pairing, end }) },
  {
    weight: 1,
    arbitrary: fc.record({
      do: fc.constant("half" as const),
      host,
      part: fc.double({ min: 0, max: 0.99, noNaN: true }),
    }),
  },
  { weight: 3, arbitrary: fc.record({ do: fc.constant("wait" as const), minutes: fc.constantFrom(4, 10) }) },
);

type Event = typeof event extends fc.Arbitrary<infer E> ? E : never;

/** What the app does to pair `a` and `b`, step by step. */
const pairs = (a: number, b: number, id: string): Event[] => [
  { do: "offer", host: a, pairing: id, end: "lands" },
  { do: "offer", host: b, pairing: id, end: "lands" },
  { do: "accept", host: a, other: b, pairing: id, end: "lands" },
  { do: "accept", host: b, other: a, pairing: id, end: "lands" },
];
/** An offer that nobody answered in time, then unpaired. */
const unpairsLate = (a: number, id: string): Event[] => [
  { do: "offer", host: a, pairing: id, end: "lands" },
  { do: "wait", minutes: 10 },
  { do: "unpair", host: a, pairing: id, end: "lands" },
];
/** Random events, now and then a whole pairing among them, which single events seldom make. */
const events = fc
  .array(
    fc.oneof(
      { weight: 6, arbitrary: event.map((one) => [one]) },
      {
        weight: 1,
        arbitrary: fc
          .tuple(host, fc.integer({ min: 1, max: 2 }), pairing)
          .map(([a, on, id]) => pairs(a, (a + on) % HOSTS.length, id)),
      },
    ),
    { minLength: 1, maxLength: 20 },
  )
  .map((parts) => parts.flat());

/**
 * What the model knows of one pairing on one host; its own public key is learned from the host, as it is random. A
 * host's model holds what its file does: an offer that ran out stays until the next change is written.
 */
type Model = Map<string, { made: number; publicKey: string; peer: string | null; peerKey: string | null }>;

const living = (model: Model, now: number): Model =>
  new Map([...model].filter(([, e]) => e.peer !== null || now - e.made < OFFER_LIFETIME_MS));

const shown = (known: KnownHost[]) =>
  known.map((e) => [
    e.pairing,
    e.publicKey,
    e.state === "paired" ? e.peer : null,
    e.state === "paired" ? e.peerKey : null,
  ]);
const expected = (model: Model) => [...model].map(([id, e]) => [id, e.publicKey, e.peer, e.peerKey]);
/** The same rows as the file has them, without the public key, which the file does not hold. */
const inFile = (host: TestHost): unknown[][] => {
  if (!existsSync(host.file)) return [];
  const { hosts } = JSON.parse(host.text()) as { hosts: Array<{ pairing: string; peer?: string; peerKey?: string }> };
  return hosts.map((e) => [e.pairing, e.peer ?? null, e.peerKey ?? null]);
};
const sorted = (rows: unknown[][]) => rows.map((row) => JSON.stringify(row)).sort();

test("SH2, SH3, SH4: after any offers, pairings, unpairs, restarts, cut writes and half files, each host holds what its file holds, and a letter is read exactly where both hosts are paired with each other's keys", async () => {
  let letters = 0;
  await fc.assert(
    fc.asyncProperty(events, async (steps) => {
      const hosts = await Promise.all(HOSTS.map(startHost));
      const models: Model[] = hosts.map(() => new Map());
      let now = hosts[0]!.now.getTime();

      /** Makes a change that ends as `how` says; whether it landed. */
      const change = async (
        on: TestHost,
        how: "lands" | "refused" | "before" | "after",
        work: (check: () => Promise<void>) => Promise<unknown>,
      ) => {
        if (how === "lands") return work(allowed).then(() => true);
        if (how === "refused") {
          await assert.rejects(
            work(() => Promise.reject(new Error("refused by the check"))),
            /refused by the check/,
          );
          return false;
        }
        on.cut = how;
        await assert.rejects(work(allowed), /the process ended/);
        await on.start();
        return how === "after";
      };

      for (const e of steps) {
        if (e.do === "wait") {
          now += e.minutes * 60_000;
          for (const h of hosts) h.now = new Date(now);
        } else if (e.do === "half") {
          const on = hosts[e.host]!;
          if (models[e.host]!.size > 0) {
            const whole = on.text();
            const half = whole.slice(0, Math.floor(whole.length * e.part));
            writeFileSync(on.file, half);
            await assert.rejects(on.start(), { code: "STORE_MALFORMED" });
            assert.equal(on.text(), half, "a file that cannot be read is left as it is");
            writeFileSync(on.file, whole);
            await on.start();
          }
        } else {
          const on = hosts[e.host]!;
          const model = living(models[e.host]!, now);
          const entry = model.get(e.pairing);
          if (e.do === "offer") {
            if (entry !== undefined && entry.peer !== null) {
              await assert.rejects(on.keys.offer(e.pairing, allowed), { code: "HOST_ALREADY_PAIRED" });
            } else if (entry !== undefined) {
              assert.equal(await on.keys.offer(e.pairing, allowed), entry.publicKey);
            } else if (await change(on, e.end, (check) => on.keys.offer(e.pairing, check))) {
              const publicKey = on.keys.known().find((k) => k.pairing === e.pairing)!.publicKey;
              model.set(e.pairing, { made: now, publicKey, peer: null, peerKey: null });
              models[e.host] = model;
            }
          } else if (e.do === "accept") {
            const other = hosts[e.other]!;
            const key = living(models[e.other]!, now).get(e.pairing)?.publicKey;
            if (e.other !== e.host && key !== undefined) {
              const accept = (check: () => Promise<void>) => on.keys.accept(e.pairing, partner(on, other, key), check);
              const same = entry?.peer === other.id && entry.peerKey === key;
              const taken = [...model.values()].some((m) => m.peer === other.id);
              if (same) await accept(() => Promise.reject(new Error("nothing to write")));
              else if (taken || (entry !== undefined && entry.peer !== null))
                await assert.rejects(accept(allowed), { code: "HOST_ALREADY_PAIRED" });
              else if (entry === undefined) await assert.rejects(accept(allowed), { code: "HOST_OFFER_GONE" });
              else if (await change(on, e.end, accept)) {
                model.set(e.pairing, { ...entry, peer: other.id, peerKey: key });
                models[e.host] = model;
              }
            }
          } else if (!models[e.host]!.has(e.pairing))
            await on.keys.unpair(e.pairing, () => Promise.reject(new Error("nothing to write")));
          else if (await change(on, e.end, (check) => on.keys.unpair(e.pairing, check))) {
            model.delete(e.pairing);
            models[e.host] = model;
          }
        }

        for (const [i, h] of hosts.entries()) {
          const rows = sorted(expected(living(models[i]!, now)));
          assert.deepEqual(sorted(shown(h.keys.known())), rows, `${h.id} holds what the model says`);
          const opened = await HostKeys.open(h.folder, () => h.now);
          assert.deepEqual(sorted(shown(opened.known())), rows, `${h.id}'s file opens as the model says`);
          const kept = [...models[i]!].map(([id, m]) => [id, m.peer, m.peerKey]);
          assert.deepEqual(sorted(inFile(h)), sorted(kept), `${h.id}'s file holds no more and no less`);
        }
        for (const [i, from] of hosts.entries()) {
          for (const id of PAIRINGS) {
            const mine = models[i]!.get(id);
            const link = from.keys.link(id);
            assert.equal(link !== null, mine !== undefined && mine.peer !== null);
            if (link === null || mine === undefined) continue;
            const number = "0f".repeat(16);
            const letter = signedLetter(link, {
              kind: "message",
              once: number,
              letter: number,
              thread: number,
              fromProject: "p",
              toProject: "q",
              subject: null,
              text: "t",
            });
            for (const secret of hosts.flatMap((h, n) => (models[n]!.size > 0 ? h.privateKeys() : [])))
              assert.ok(!letter.body.includes(secret) && letter.signature !== secret);
            for (const [j, to] of hosts.entries()) {
              const theirs = models[j]!.get(id);
              const both: boolean =
                mine.peer === to.id && theirs?.peer === from.id && theirs.peerKey === mine.publicKey;
              const got = readLetter((p) => to.keys.link(p), letter.body, letter.signature);
              assert.equal(got.state, both ? "read" : "unsigned", `${from.id} to ${to.id}`);
              if (got.state !== "read") continue;
              letters++;
              const answer = readLetterAnswer(letter, letterAnswer(got, { result: "accepted" }));
              assert.deepEqual(answer, mine.peerKey === theirs!.publicKey ? { result: "accepted" } : null);
            }
          }
        }
      }
    }),
    // A pairing, and an unpair of an offer that ran out, for certain, whatever the seed and the number of runs.
    { ...params, examples: [[pairs(0, 1, PAIRINGS[0]!)], [unpairsLate(0, PAIRINGS[0]!)]] },
  );
  assert.ok(letters > 0, "the runs read letters");
});
