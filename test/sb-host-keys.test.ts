// The keys of the paired hosts (`server/switchboard/host-keys.ts`): made per pairing, kept in `hosts.json` alone, and
// shown nowhere. What is signed with them: `sb-host-letters.test.ts`; both over random events: `sb-hosts.model.test.ts`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { inspect } from "node:util";
import { DataFolder } from "../server/data-dir";
import { failure } from "../server/log-text";
import { PluginStop } from "../server/stop";
import { HostKeys, MAX_HOSTS, OFFER_LIFETIME_MS, type Partner } from "../server/switchboard/host-keys";
import { KeyFolder } from "../server/switchboard/key-folder";
import { SwitchboardKeys } from "../server/switchboard/keys";
import { allowed } from "./switchboard/harness";
import { PAIRING, pairedHosts, partner, startHost, type TestHost } from "./switchboard/hosts";

const HEX64 = /^[0-9a-f]{64}$/;
const OTHER_KEY = "29acbae141bccaf0b22e1a94d34d0bc7361e526d0bfe12c89794bc9322966dd7";
const id = (n: number): string => n.toString(16).padStart(32, "0");

/** Rejects with an error of the part with `code`, whose text and log line hold none of the host's private keys. */
async function refused(work: Promise<unknown>, code: string, host?: TestHost): Promise<void> {
  await assert.rejects(work, (error: Error & { code?: unknown }) => {
    assert.equal(error.code, code, error.message);
    const shown = `${inspect(error, { showHidden: true, depth: 10 })}\n${failure(error)}`;
    if (host !== undefined && existsSync(host.file))
      for (const key of host.privateKeys()) assert.ok(!shown.includes(key), "an error shows no private key");
    return true;
  });
}

test("opening makes no file; the first offer makes hosts.json, 0600 in a folder of 0700, with a key of its own per pairing and host", async () => {
  const [a, b] = [await startHost("srv_a"), await startHost("srv_b")];
  assert.equal(existsSync(a.dir), false);
  assert.deepEqual(a.keys.known(), []);
  const keys = [
    await a.keys.offer(id(1), allowed),
    await a.keys.offer(id(2), allowed),
    await b.keys.offer(id(1), allowed),
  ];
  for (const key of keys) assert.match(key, HEX64);
  assert.equal(new Set([...keys, ...a.privateKeys(), ...b.privateKeys()]).size, 6);
  assert.equal(lstatSync(a.file).mode & 0o777, 0o600);
  assert.equal(lstatSync(dirname(a.file)).mode & 0o777, 0o700);
});

test("a private key shows in nothing the keys hand out, log, turn into text or refuse with; only hosts.json holds it", async () => {
  const [a, b] = await pairedHosts();
  await a.keys.offer(id(2), allowed);
  const privates = a.privateKeys();
  assert.equal(privates.length, 2);
  const link = a.link();
  const shown = [a.keys, link, a.keys.known(), link.sign("letter", Buffer.from("{}"))].flatMap((value) => [
    inspect(value, { showHidden: true, depth: 10 }),
    JSON.stringify(value),
    String(value),
  ]);
  for (const key of privates) {
    const forms = [key, Buffer.from(key, "hex").toString("base64"), Buffer.from(key, "hex").toString("base64url")];
    for (const form of forms) assert.ok(!shown.join("\n").includes(form), "a private key shows");
  }
  await refused(a.keys.accept(PAIRING, partner(a, b, OTHER_KEY), allowed), "HOST_ALREADY_PAIRED", a);
  writeFileSync(a.file, a.text().slice(0, -10));
  await refused(
    HostKeys.open(a.folder, () => a.now),
    "STORE_MALFORMED",
    a,
  );
});

test("an offer answers the same key while it lives, also after a restart, and is gone after 10 minutes", async () => {
  const [a, b] = [await startHost("srv_a"), await startHost("srv_b")];
  const key = await a.keys.offer(PAIRING, allowed);
  const text = a.text();
  await a.start();
  assert.equal(await a.keys.offer(PAIRING, allowed), key);
  assert.equal(a.text(), text);
  a.now = new Date(a.now.getTime() + OFFER_LIFETIME_MS);
  assert.deepEqual(a.keys.known(), []);
  await refused(a.keys.accept(PAIRING, partner(a, b, OTHER_KEY), allowed), "HOST_OFFER_GONE", a);
  await refused(a.keys.accept(id(9), partner(a, b, OTHER_KEY), allowed), "HOST_OFFER_GONE", a);
  assert.notEqual(await a.keys.offer(PAIRING, allowed), key, "a new offer has a new key");
  a.now = new Date(a.now.getTime() + OFFER_LIFETIME_MS - 1);
  await a.keys.accept(PAIRING, partner(a, b, OTHER_KEY), allowed);
});

test("the same key a second time changes nothing; another key, or the same host under another number, is already paired", async () => {
  const [a, b] = await pairedHosts();
  const text = a.text();
  const known = a.keys.known()[0]!;
  assert.ok(known.state === "paired");
  await a.keys.accept(PAIRING, partner(a, b, known.peerKey), allowed);
  await refused(a.keys.accept(PAIRING, partner(a, b, OTHER_KEY), allowed), "HOST_ALREADY_PAIRED", a);
  await refused(a.keys.offer(PAIRING, allowed), "HOST_ALREADY_PAIRED", a);
  assert.equal(a.text(), text);
  await a.keys.offer(id(2), allowed);
  await refused(a.keys.accept(id(2), partner(a, b, OTHER_KEY), allowed), "HOST_ALREADY_PAIRED", a);
});

test("what the app shows of a pairing is its state, both public keys, both host IDs, name, address, service and time", async () => {
  const [a, b] = await pairedHosts();
  const [ofA, ofB] = [a.keys.known()[0]!, b.keys.known()[0]!];
  assert.ok(ofA.state === "paired" && ofB.state === "paired");
  assert.deepEqual(ofA, {
    state: "paired",
    pairing: PAIRING,
    made: "2026-12-28T10:00:00.000Z",
    ...partner(a, b, ofB.publicKey),
    publicKey: ofB.peerKey,
  });
});

test("an unpair deletes the keys from the file at once, and a paired host taken before signs and checks nothing any more", async () => {
  const [a, b] = await pairedHosts();
  const body = Buffer.from("{}");
  const [link, sent] = [a.link(), b.link().sign("letter", body)];
  assert.equal(link.check("letter", body, sent.signature), sent.digest);
  await a.keys.unpair(PAIRING, allowed);
  assert.equal(a.text(), '{"v":1,"hosts":[]}');
  assert.equal(a.keys.link(PAIRING), null);
  assert.equal(link.check("letter", body, sent.signature), null);
  assert.throws(() => link.sign("letter", body), { code: "HOST_NOT_PAIRED" });
  await a.keys.unpair(PAIRING, () => Promise.reject(new Error("not asked: nothing to write")));
  await a.start();
  assert.deepEqual(a.keys.known(), []);
});

test("an unpair deletes the key of an offer that ran out from the file too, after its check, and a clock set back does not bring it back", async () => {
  const a = await startHost("srv_a");
  await a.keys.offer(PAIRING, allowed);
  a.now = new Date(a.now.getTime() + OFFER_LIFETIME_MS);
  await assert.rejects(
    a.keys.unpair(PAIRING, () => Promise.reject(new Error("refused by the check"))),
    /refused by the check/,
  );
  assert.equal(a.privateKeys().length, 1);
  await a.keys.unpair(PAIRING, allowed);
  assert.equal(a.text(), '{"v":1,"hosts":[]}');
  a.now = new Date(a.now.getTime() - 1000);
  assert.deepEqual(a.keys.known(), []);
  await a.start();
  assert.deepEqual(a.keys.known(), []);
});

test(`at most ${MAX_HOSTS} hosts are paired and offered together; offers that ran out make room`, async () => {
  const [a, b] = await pairedHosts();
  for (let n = 2; n <= MAX_HOSTS; n++) await a.keys.offer(id(n), allowed);
  const text = a.text();
  await refused(a.keys.offer(id(99), allowed), "HOSTS_FULL", a);
  assert.equal(a.text(), text);
  a.now = new Date(a.now.getTime() + OFFER_LIFETIME_MS);
  await a.keys.offer(id(99), allowed);
  assert.deepEqual(
    a.keys.known().map((host) => host.pairing),
    [PAIRING, id(99)],
  );
  assert.equal(a.link().peer, b.id);
});

test("the longest entries the part takes can be read back: the file's limit holds them all", async () => {
  const a = await startHost("srv_a");
  const longest = "\u0001";
  for (let n = 0; n < MAX_HOSTS; n++) {
    await a.keys.offer(id(n), allowed);
    const peer = longest.repeat(196) + String(n).padStart(4, "0");
    const long = { peer, name: longest.repeat(200), address: longest.repeat(500), service: longest.repeat(200) };
    await a.keys.accept(id(n), { ...long, self: longest.repeat(200), peerKey: OTHER_KEY }, allowed);
  }
  const known = a.keys.known();
  await a.start();
  assert.deepEqual(a.keys.known(), known);
});

test("a host that cannot be stored is refused and nothing changes: a value malformed, too long or missing, a field more, the host itself", async () => {
  const [a, b] = [await startHost("srv_a"), await startHost("srv_b")];
  await a.keys.offer(PAIRING, allowed);
  const text = a.text();
  const good = partner(a, b, OTHER_KEY);
  const bad: unknown[] = [
    { ...good, peerKey: OTHER_KEY.toUpperCase() },
    { ...good, peerKey: OTHER_KEY.slice(2) },
    { ...good, peer: "" },
    { ...good, peer: good.self },
    { ...good, name: "n".repeat(201) },
    { ...good, address: undefined },
    { ...good, more: 1 },
    null,
  ];
  for (const value of bad) await refused(a.keys.accept(PAIRING, value as Partner, allowed), "STORE_NOT_STORABLE", a);
  for (const pairing of ["", "11", "G1".repeat(16)])
    await refused(a.keys.offer(pairing, allowed), "STORE_NOT_STORABLE", a);
  assert.equal(a.text(), text);
});

test("a hosts.json cut short anywhere, or not as the part writes it, is refused and left as it is", async () => {
  const [a] = await pairedHosts();
  await a.keys.offer(id(2), allowed);
  const whole = a.text();
  const file = JSON.parse(whole) as { v: number; hosts: Array<Record<string, unknown>> };
  const [paired, offered] = file.hosts as [Record<string, unknown>, Record<string, unknown>];
  const written = (hosts: unknown[], more: object = {}) => JSON.stringify({ v: 1, hosts, ...more });
  const texts = [
    ...Array.from({ length: whole.length }, (_, length) => whole.slice(0, length)),
    written([paired], { more: 1 }),
    written([paired], { v: 2 }),
    written([{ ...paired, more: 1 }]),
    written([{ ...paired, state: "offered" }]),
    written([{ ...offered, state: "paired" }]),
    written([{ ...paired, privateKey: String(paired.privateKey).slice(1) }]),
    written([paired, paired]),
    written([paired, { ...paired, pairing: id(3) }]),
    written(Array.from({ length: MAX_HOSTS + 1 }, (_, n) => ({ ...offered, pairing: id(n) }))),
    " ".repeat(256 * 1024) + whole,
    "null",
    "[]",
  ];
  for (const text of texts) {
    writeFileSync(a.file, text);
    await refused(
      HostKeys.open(a.folder, () => a.now),
      "STORE_MALFORMED",
    );
    assert.equal(a.text(), text, "left as it is");
  }
  writeFileSync(a.file, whole);
  await a.start();
  assert.equal(a.keys.known().length, 2);
});

test("a hosts.json that is a link, open to others or another user's is refused; the messages' own keys stay usable", async () => {
  const [a] = await pairedHosts();
  const keys = await SwitchboardKeys.open(a.folder);
  await refused(
    HostKeys.open(a.folder, () => a.now, { uid: process.getuid!() + 1 }),
    "STORE_OTHER_USER",
    a,
  );
  chmodSync(a.file, 0o644);
  await refused(
    HostKeys.open(a.folder, () => a.now),
    "STORE_OPEN_TO_OTHERS",
    a,
  );
  chmodSync(a.file, 0o600);
  const elsewhere = join(a.dir, "elsewhere.json");
  renameSync(a.file, elsewhere);
  symlinkSync(elsewhere, a.file);
  await refused(
    HostKeys.open(a.folder, () => a.now),
    "STORE_SYMLINK",
  );
  assert.equal((await SwitchboardKeys.open(a.folder)).secret.toString("hex"), keys.secret.toString("hex"));
});

test("changes run one after another, each asking its check at its turn; a refused check or a failed write changes nothing", async () => {
  const a = await startHost("srv_a");
  const order: string[] = [];
  const first = a.keys.offer(id(1), async () => void order.push(`first, ${a.keys.known().length} held`));
  const second = a.keys.offer(id(2), async () => {
    order.push(`second, ${a.keys.known().length} held`);
    throw new Error("refused by the check");
  });
  const third = a.keys.offer(id(3), async () => void order.push(`third, ${a.keys.known().length} held`));
  await first;
  await assert.rejects(second, /refused by the check/);
  await third;
  assert.deepEqual(order, ["first, 0 held", "second, 1 held", "third, 1 held"]);
  const [text, known] = [a.text(), a.keys.known()];
  a.cut = "before";
  await assert.rejects(a.keys.unpair(id(1), allowed), /the process ended/);
  assert.equal(a.text(), text);
  assert.deepEqual(a.keys.known(), known);
});

test("the copy a write cut off left beside hosts.json, which holds private keys, is gone after the next start", async () => {
  const a = await startHost("srv_a");
  a.cut = "before";
  await assert.rejects(a.keys.offer(PAIRING, allowed));
  assert.equal(existsSync(a.leftover), true);
  await a.start();
  assert.equal(existsSync(a.leftover), false);
  assert.deepEqual(a.keys.known(), []);
});

test("P3: once the stop is over, the hosts' keys create or change no file, and the ones held stay", async () => {
  const [a, b] = await pairedHosts();
  const stop = new PluginStop();
  const keys = await HostKeys.open(KeyFolder.in(new DataFolder(a.dir, stop)), () => a.now);
  const text = a.text();
  await stop.end();
  await assert.rejects(keys.unpair(PAIRING, allowed), { message: "The plugin stopped" });
  await assert.rejects(keys.offer(id(2), allowed), { message: "The plugin stopped" });
  assert.equal(a.text(), text);
  assert.equal(keys.link(PAIRING)?.peer, b.id);
});
