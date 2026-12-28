// What paired hosts send each other (`server/switchboard/host-letters.ts`): the fields allowed, the one byte form, and
// the signature that holds a request to one receiver and one purpose and an answer to one request. The fixed vectors
// were computed once with OpenSSL (`pkeyutl -sign -rawin`), not with the plugin's code, and are the contract between two
// hosts that run different versions of the plugin. Never change a vector to match the code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  ANSWER_CAP,
  HELLO_REFUSALS,
  LETTER_CAP,
  LETTER_RESULTS,
  helloAnswer,
  letterAnswer,
  readHello,
  readHelloAnswer,
  readLetter,
  readLetterAnswer,
  signedHello,
  signedLetter,
  type Received,
  type Signed,
} from "../server/switchboard/host-letters";
import { PAIRING, TestHost, pair, pairedHosts, startHost } from "./switchboard/hosts";

const RANDOM = "22".repeat(16);
const ONCE = "33".repeat(16);
const LETTER = "44".repeat(16);
const THREAD = "55".repeat(16);

const HELLO = { random: RANDOM };
const MESSAGE = {
  kind: "message",
  once: ONCE,
  letter: LETTER,
  thread: THREAD,
  fromProject: "prj_web",
  toProject: "prj_shop",
  subject: "Preisliste",
  text: 'Grüße "x"\n',
} as const;
const REPLY = {
  kind: "reply",
  once: ONCE,
  letter: "66".repeat(16),
  thread: THREAD,
  number: 2,
  done: true,
  text: "ok",
} as const;

/** Whether `received` was taken as sent by the paired host for this one: read, or refused for its content. */
const signedFor = (received: Received<unknown>): boolean => received.state !== "unsigned";
const linkOf = (host: TestHost) => (pairing: string) => host.keys.link(pairing);

// ---- Fixed vectors ----

const SEED_A = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";
const SEED_B = "202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f";
const PUBLIC_A = "03a107bff3ce10be1d70dd18e74bc09967e4d6309ba50d5f1ddc8664125531b8";
const PUBLIC_B = "29acbae141bccaf0b22e1a94d34d0bc7361e526d0bfe12c89794bc9322966dd7";

const VECTORS = {
  hello: {
    body: `{"v":1,"pairing":"${PAIRING}","random":"${RANDOM}"}`,
    signature:
      "2d40fb46781f409cc68c7e8c8680c63e611b53bf7ec9a04f40cefffd87e584d047fc6929674c851a10fd96ea9b020dfb4f5dea7bbf5626518a2735c0958e7d00",
  },
  letter: {
    body: `{"v":1,"kind":"message","pairing":"${PAIRING}","once":"${ONCE}","letter":"${LETTER}","thread":"${THREAD}","fromProject":"prj_web","toProject":"prj_shop","subject":"Preisliste","text":"Grüße \\"x\\"\\n"}`,
    signature:
      "a8c76426692c8a118ad21f9532939c1c1b5c76c43703263ebd2396a78bcb04ace5c36c716f5f3282126cd7b7bdd6f5bfdb734532f9ffad1313b644b4e65a5307",
  },
  reply: {
    body: `{"v":1,"kind":"reply","pairing":"${PAIRING}","once":"${ONCE}","letter":"${"66".repeat(16)}","thread":"${THREAD}","number":2,"done":true,"text":"ok"}`,
    signature:
      "1dee2f12b18e9ecf0fc740db67fea88dfb7293ccdf81b17d5ee0184f616cb4862d79c53428568dcd800ca1424a71e5e87aae55ab8fcb5b3c12378fcb4091cd0f",
  },
  accepted:
    "ed4664558daf761d6a8792ce28790c6c047bc701ea69c1cc9efad1d4502daf33b389b8683606a2255aa8d7e4e8def9a4ce677e22ee6695e376c76b016408c70f",
  once: "b3501a539021cb1eb9792ee273dd495802767c84b53348aec747ba5bd60168c684e19f556b5376037fd311301bfab0ab8ceb3f2418a4b4fc0ead18d555766104",
};

/** A host started on a `hosts.json` with the fixed keys, as a version of the plugin before wrote it. */
async function fixedHost(self: string, peer: string, privateKey: string, peerKey: string): Promise<TestHost> {
  const host = new TestHost(self);
  mkdirSync(dirname(host.file), { recursive: true, mode: 0o700 });
  const entry =
    `{"state":"paired","pairing":"${PAIRING}","made":"2026-12-28T10:00:00.000Z","privateKey":"${privateKey}",` +
    `"self":"${self}","peer":"${peer}","peerKey":"${peerKey}","name":"n","address":"http://192.0.2.10:1","service":"s"}`;
  writeFileSync(host.file, `{"v":1,"hosts":[${entry}]}`, { mode: 0o600 });
  return host.start();
}

test("the file, the bytes and the signatures of a hello, a message, a reply and their answers are the fixed vectors", async () => {
  const a = await fixedHost("srv_a", "srv_b", SEED_A, PUBLIC_B);
  const b = await fixedHost("srv_b", "srv_a", SEED_B, PUBLIC_A);
  assert.equal(a.keys.known()[0]!.publicKey, PUBLIC_A);
  const vector = ({ body, signature }: Signed) => ({ body: body.toString("utf8"), signature });
  const hello = signedHello(a.link(), HELLO);
  const letter = signedLetter(a.link(), MESSAGE);
  assert.deepEqual(vector(hello), VECTORS.hello);
  assert.deepEqual(vector(letter), VECTORS.letter);
  assert.deepEqual(vector(signedLetter(b.link(), REPLY)), VECTORS.reply);
  const gotHello = readHello(linkOf(b), hello.body, hello.signature);
  const gotLetter = readLetter(linkOf(b), letter.body, letter.signature);
  assert.ok(gotHello.state === "read" && gotLetter.state === "read");
  const once = helloAnswer(gotHello, { once: ONCE });
  const accepted = letterAnswer(gotLetter, { result: "accepted" });
  assert.equal(once.toString("utf8"), `{"once":"${ONCE}","signature":"${VECTORS.once}"}`);
  assert.equal(accepted.toString("utf8"), `{"result":"accepted","signature":"${VECTORS.accepted}"}`);
  assert.deepEqual(readHelloAnswer(hello, once), { once: ONCE });
  assert.deepEqual(readLetterAnswer(letter, accepted), { result: "accepted" });
});

// ---- What is read ----

test("a hello, a message and a reply arrive with the fields they were sent with", async () => {
  const [a, b] = await pairedHosts();
  const head = { v: 1, pairing: PAIRING };
  const hello = signedHello(a.link(), HELLO);
  const got = readHello(linkOf(b), hello.body, hello.signature);
  assert.ok(got.state === "read");
  assert.deepEqual([got.fields, got.digest], [{ ...head, ...HELLO }, hello.digest]);
  for (const given of [MESSAGE, { ...MESSAGE, subject: null }, REPLY]) {
    const sent = signedLetter(a.link(), given);
    const letter = readLetter(linkOf(b), sent.body, sent.signature);
    assert.ok(letter.state === "read");
    assert.deepEqual([letter.fields, letter.digest], [{ ...head, ...given }, sent.digest]);
  }
});

test("one bit changed anywhere in the body or the signature is not from the paired host", async () => {
  const [a, b] = await pairedHosts();
  const { body, signature } = signedLetter(a.link(), MESSAGE);
  for (let at = 0; at < body.length; at++) {
    const changed = Buffer.from(body);
    changed[at]! ^= 1 << (at % 8);
    assert.equal(signedFor(readLetter(linkOf(b), changed, signature)), false, `body, byte ${at}`);
  }
  const bytes = Buffer.from(signature, "hex");
  for (let at = 0; at < bytes.length; at++) {
    const changed = Buffer.from(bytes);
    changed[at]! ^= 1 << (at % 8);
    assert.equal(signedFor(readLetter(linkOf(b), body, changed.toString("hex"))), false, `signature, byte ${at}`);
  }
  for (const bad of [
    undefined,
    null,
    "",
    [signature],
    signature.toUpperCase(),
    `${signature}00`,
    signature.slice(2),
    "é",
  ])
    assert.deepEqual(readLetter(linkOf(b), body, bad), { state: "unsigned", reason: "signature" });
});

test("a letter is valid for its one receiver, sender, pairing and purpose only", async () => {
  const [a, b] = await pairedHosts();
  const c = await startHost("srv_c");
  const other = "77".repeat(16);
  await pair(a, c, other);
  const hello = signedHello(a.link(), HELLO);
  const letter = signedLetter(a.link(), MESSAGE);
  const no = (received: Received<unknown>, reason: string) => assert.deepEqual(received, { state: "unsigned", reason });
  no(readLetter(linkOf(c), letter.body, letter.signature), "no-pairing");
  no(
    readLetter(() => c.link(other), letter.body, letter.signature),
    "signature",
  );
  no(readLetter(linkOf(a), letter.body, letter.signature), "signature");
  no(readLetter(linkOf(b), hello.body, hello.signature), "signature");
  no(readHello(linkOf(b), letter.body, letter.signature), "signature");
  // The same key pairs, but the entry names another host as this one or as the other.
  const [keyA, keyB] = [a.privateKeys()[0]!, b.privateKeys()[0]!];
  const [ofA, ofB] = [a.keys.known()[0]!, b.keys.known()[0]!];
  for (const [self, peer, reads] of [
    ["srv_b", "srv_a", true],
    ["srv_x", "srv_a", false],
    ["srv_b", "srv_x", false],
  ] as const) {
    const host = await fixedHost(self, peer, keyB, ofA.publicKey);
    assert.equal(signedFor(readLetter(linkOf(host), letter.body, letter.signature)), reads, `${self}, ${peer}`);
  }
  // A host paired with this one that knows both public keys still cannot sign for it.
  const forged = await fixedHost("srv_a", "srv_b", c.privateKeys()[0]!, ofB.publicKey);
  const bySomeoneElse = signedLetter(forged.link(), MESSAGE);
  no(readLetter(linkOf(b), bySomeoneElse.body, bySomeoneElse.signature), "signature");
  assert.notEqual(keyA, keyB);
});

test("a body signed by the paired host is still refused when it has a field more, one less, one twice, another order or form", async () => {
  const [a, b] = await pairedHosts();
  const good = signedLetter(a.link(), MESSAGE).body.toString("utf8");
  const fields = JSON.parse(good) as Record<string, unknown>;
  const { text: _text, ...without } = fields;
  const bodies = [
    JSON.stringify({ ...fields, more: 1 }),
    JSON.stringify({ ...fields, number: 1 }),
    JSON.stringify(without),
    good.replace('{"v":1,', '{"v":1,"v":1,'),
    good.replace('{"v":1,', '{"v":1,"__proto__":{},'),
    JSON.stringify(Object.fromEntries(Object.entries(fields).reverse())),
    JSON.stringify(fields, null, 1),
    `${good}\n`,
    good.replace("web", "w\\u0065b"),
    good.replace('"v":1', '"v":1.0'),
    ...Object.entries({
      v: ["1", null],
      kind: ["reply", "other", 1],
      once: [ONCE.slice(1), ONCE.replace("3", "G"), 1],
      letter: [""],
      thread: [null],
      fromProject: ["", "p".repeat(201)],
      toProject: [undefined],
      subject: ["s".repeat(61), 1],
      text: ["x".repeat(4097), "é".repeat(2049), null],
    }).flatMap(([name, values]) => values.map((value) => JSON.stringify({ ...fields, [name]: value }))),
  ];
  for (const body of bodies) {
    const bytes = Buffer.from(body);
    const received = readLetter(linkOf(b), bytes, a.link().sign("letter", bytes).signature);
    assert.ok(received.state === "refused" && received.reason === "malformed", bytes.toString("utf8").slice(0, 300));
  }
  const reply = JSON.parse(signedLetter(a.link(), REPLY).body.toString("utf8")) as object;
  for (const change of [{ number: 0 }, { number: 6 }, { number: 1.5 }, { done: "true" }, { subject: "s" }]) {
    const bytes = Buffer.from(JSON.stringify({ ...reply, ...change }));
    const received = readLetter(linkOf(b), bytes, a.link().sign("letter", bytes).signature);
    assert.ok(received.state === "refused" && received.reason === "malformed", JSON.stringify(change));
  }
});

test("a signed request of another version says so, whatever else it holds", async () => {
  const [a, b] = await pairedHosts();
  const body = Buffer.from(JSON.stringify({ v: 2, pairing: PAIRING, new: true }));
  for (const [purpose, read] of [
    ["hello", readHello],
    ["letter", readLetter],
  ] as const) {
    const { signature, digest } = a.link().sign(purpose, body);
    const received = read(linkOf(b), body, signature);
    assert.ok(received.state === "refused");
    assert.deepEqual([received.reason, received.digest], ["version", digest]);
    assert.equal(signedFor(read(linkOf(b), body, "00".repeat(64))), false);
  }
});

test("a body that is too large, no JSON object or names no pairing known here is refused before any signature is checked", async () => {
  const [a, b] = await pairedHosts();
  const looked: string[] = [];
  const link = (pairing: string) => (looked.push(pairing), b.keys.link(pairing));
  const read = (body: string) => readLetter(link, Buffer.from(body), "00".repeat(64));
  const { body } = signedLetter(a.link(), MESSAGE);
  assert.deepEqual(read(body.toString("utf8").padEnd(LETTER_CAP + 1)), { state: "unsigned", reason: "too-large" });
  for (const text of ["", "null", "[]", "{", "{}", '{"pairing":1}', `\ufeff${body.toString("utf8")}`])
    assert.deepEqual(read(text), { state: "unsigned", reason: "no-pairing" }, text);
  assert.deepEqual(looked, []);
  assert.deepEqual(read(`{"pairing":"${ONCE}"}`), { state: "unsigned", reason: "no-pairing" });
  assert.deepEqual(looked, [ONCE]);
});

// ---- What is sent ----

test("SH5: a request and an answer hold exactly the fields allowed to leave for another host, and no more can be put in", async () => {
  const [a, b] = await pairedHosts();
  const names = (body: Buffer) => Object.keys(JSON.parse(body.toString("utf8")) as object);
  const link = a.link();
  const hello = signedHello(link, HELLO);
  const letter = signedLetter(link, MESSAGE);
  const head = ["v", "kind", "pairing", "once", "letter", "thread"];
  assert.deepEqual(names(hello.body), ["v", "pairing", "random"]);
  assert.deepEqual(names(letter.body), [...head, "fromProject", "toProject", "subject", "text"]);
  assert.deepEqual(names(signedLetter(link, REPLY).body), [...head, "number", "done", "text"]);
  const got = { link: b.link(), digest: letter.digest };
  assert.deepEqual(names(helloAnswer(got, { once: ONCE })), ["once", "signature"]);
  for (const result of HELLO_REFUSALS) assert.deepEqual(names(helloAnswer(got, { result })), ["result", "signature"]);
  for (const result of LETTER_RESULTS) assert.deepEqual(names(letterAnswer(got, { result })), ["result", "signature"]);
  assert.deepEqual([...LETTER_RESULTS].sort(), [
    "accepted",
    "failed",
    "not-allowed",
    "not-ready",
    "too-many",
    "unclear",
    "unknown-once",
    "version",
    "working",
  ]);
  const agent = { agentId: "agent-1" };
  const refused = { code: "LETTER_NOT_SENDABLE" };
  assert.throws(() => signedHello(link, { ...HELLO, ...agent }), refused);
  assert.throws(() => signedLetter(link, { ...MESSAGE, ...agent }), refused);
  assert.throws(() => signedLetter(link, { ...REPLY, number: 6 }), refused);
  assert.throws(() => helloAnswer(got, { once: ONCE, ...agent }), refused);
  assert.throws(() => letterAnswer(got, { result: "accepted", ...agent }), refused);
  assert.throws(() => letterAnswer(got, { result: "no such" as "accepted" }), refused);
});

test("the longest letter fits its limit, and the longest answer its own", async () => {
  const [a, b] = await pairedHosts();
  const long = { fromProject: "\u0001".repeat(200), toProject: "\u0001".repeat(200) };
  const sent = signedLetter(a.link(), {
    ...MESSAGE,
    ...long,
    subject: "\u0001".repeat(60),
    text: "\u0001".repeat(4096),
  });
  assert.equal(readLetter(linkOf(b), sent.body, sent.signature).state, "read");
  signedLetter(a.link(), { ...MESSAGE, subject: "😀".repeat(60), text: "é".repeat(2048) });
  assert.ok(helloAnswer({ link: b.link(), digest: sent.digest }, { once: ONCE }).length <= ANSWER_CAP);
});

// ---- Answers ----

test("an answer counts only when the paired host signed it for this very request; anything else is unknown, never a refusal", async () => {
  const [a, b] = await pairedHosts();
  const c = await startHost("srv_c");
  const other = "77".repeat(16);
  await pair(a, c, other);
  const letter = signedLetter(a.link(), MESSAGE);
  const got = readLetter(linkOf(b), letter.body, letter.signature);
  assert.ok(got.state === "read");
  const answer = letterAnswer(got, { result: "not-allowed" });
  assert.deepEqual(readLetterAnswer(letter, answer), { result: "not-allowed" });
  const text = answer.toString("utf8");
  const content = Buffer.from('{"result":"accepted","more":1}');
  const more = b.link().sign("answer", content, letter.digest).signature;
  const bare = Buffer.from('{"result":"accepted"}');
  const unknown: Array<string | Buffer> = [
    "",
    "<html>502 Bad Gateway</html>",
    "null",
    "{}",
    '{"result":"accepted"}',
    text.replace("not-allowed", "accepted"),
    text.replace('{"result"', '{"result":"accepted","result"'),
    `${text} `,
    text.padEnd(ANSWER_CAP + 1),
    // Signed by the right host, but with a field more, for no request, for another purpose, or for another letter.
    `{"result":"accepted","more":1,"signature":"${more}"}`,
    `{"result":"accepted","signature":"${b.link().sign("answer", bare).signature}"}`,
    `{"result":"accepted","signature":"${b.link().sign("letter", bare, letter.digest).signature}"}`,
    letterAnswer({ link: b.link(), digest: signedLetter(a.link(), REPLY).digest }, { result: "accepted" }),
    // Signed by this host itself and by another paired one.
    letterAnswer({ link: a.link(), digest: letter.digest }, { result: "accepted" }),
    letterAnswer({ link: c.link(other), digest: letter.digest }, { result: "accepted" }),
    // The answer to a hello is none to a letter.
    helloAnswer(got, { once: ONCE }),
  ];
  for (const body of unknown) assert.equal(readLetterAnswer(letter, Buffer.from(body as string)), null, String(body));
  const again = signedHello(a.link(), { random: LETTER });
  const hello = signedHello(a.link(), HELLO);
  const once = helloAnswer({ link: b.link(), digest: hello.digest }, { once: ONCE });
  assert.deepEqual(readHelloAnswer(hello, once), { once: ONCE });
  assert.equal(readHelloAnswer(again, once), null, "an answer sent again to a later hello");
});
