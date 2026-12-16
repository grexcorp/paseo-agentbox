// The Switchboard part's keys (`server/switchboard/keys.ts`): the secret and the token hash on files written
// through `DataFolder`, and every signature made with the secret. The fixed vectors below were computed once
// with Switchboard's own code (`server/badge.ts`, `server/thread.ts`, `server/agent-schedules.ts`) and are the
// compatibility contract: agents that run during the switch keep their badges, thread records and marks.
// Never change a vector to match the code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fsp from "node:fs/promises";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import { DataFolder } from "../server/data-dir";
import { PluginStop } from "../server/stop";
import {
  BADGE_VARIABLE,
  MARK_IN_NAME,
  SwitchboardKeys,
  agentScheduleOf,
  badgeFor,
  badgeMatches,
  canMark,
  newMark,
  sealThread,
  sha256,
  signature,
  tokenMatches,
  verifyThread,
  type ThreadFields,
} from "../server/switchboard/keys";
import { KeyFolder } from "../server/switchboard/key-folder";
import { allowed } from "./switchboard/harness";

const STOPPED = "The plugin stopped";

const SECRET_A = Buffer.from("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f", "hex");
const SECRET_B = Buffer.from("7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7fa5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5", "hex");

// ---- Compatibility vectors (computed with Switchboard's code) ----

test("sha256 gives Switchboard's digests", () => {
  assert.equal(sha256("").toString("hex"), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.equal(sha256("service-token-1").toString("hex"), "118181d783653687d8aac069243c031c33b5bc63b3f19d6ebe15cd72a1608956");
  assert.equal(sha256("Grüße").toString("hex"), "f83e039796c6453a10f5519e39fd113901572316a1a8ea07cb525d2801dfd074");
});

test("a badge is the HMAC-SHA256 of the badge tag and the agent ID, as Switchboard made it, under SWITCHBOARD_BADGE", () => {
  assert.equal(BADGE_VARIABLE, "SWITCHBOARD_BADGE");
  const vectors: Array<[Buffer, string, string]> = [
    [SECRET_A, "agent-1", "4c550ee62c87e8176e340a16c7eac67f1962a69a5278545402e4a1a25a5f6c10"],
    [SECRET_A, "", "b2f45f2ed24cabad170c92b4057693a4d7d065defafc1e06be867b040d61c81a"],
    [SECRET_A, 'Grüße "x"', "3b8f33bc22082e535defe56a2884bc894dc78c87b8f2bced5b4bd97769bce02c"],
    [SECRET_B, "agent-1", "595383bd8fe0e0d2ef3f9492de0050aedaa9b369fa47eb53ce7ceb99a4785b67"],
    [SECRET_B, "0f9b2a64-7c1d-4e2a-9d3b-5a6c7e8f9a0b", "35e09e581332903d994567f03959cbdd4c6fbe9f4a351ec8cdd60f118a26e159"],
  ];
  for (const [secret, agentId, badge] of vectors) {
    assert.equal(badgeFor({ secret }, agentId), badge, `badge of ${JSON.stringify(agentId)}`);
    assert.equal(badgeMatches({ secret }, agentId, badge), true);
  }
});

const THREAD: ThreadFields = {
  v: 1,
  fromAgent: "agent-from",
  fromProject: "prj_0123456789abcdef",
  toProject: "prj_fedcba9876543210",
  created: "2026-12-13T10:00:00.000Z",
  replies: 2,
};
const SEALED_OPEN =
  '{"v":1,"fromAgent":"agent-from","fromProject":"prj_0123456789abcdef","toProject":"prj_fedcba9876543210",' +
  '"created":"2026-12-13T10:00:00.000Z","replies":2,"mac":"23887618425ed431eb3a4e866aad13876278af89628ad328c6f9e8010c98cd43"}';
const SEALED_DONE =
  '{"v":1,"fromAgent":"agent-from","fromProject":"prj_0123456789abcdef","toProject":"prj_fedcba9876543210",' +
  '"created":"2026-12-13T10:00:00.000Z","replies":2,"done":true,"mac":"b890330bc7f7bb6622994df83abb999613dd9feb9a1e27874aec8098177e9901"}';
const SEALED_ZERO =
  '{"v":1,"fromAgent":"agent-from","fromProject":"prj_0123456789abcdef","toProject":"prj_fedcba9876543210",' +
  '"created":"2026-12-13T10:00:00.000Z","replies":0,"mac":"8cb81496f4ddd76a99bf84ac07f7297958c3e9e01709760752a22e48d913aa9e"}';

test("a thread record is sealed as Switchboard sealed it: same keys in the same order, same MAC, done appended", () => {
  assert.equal(JSON.stringify(sealThread(SECRET_A, "agent-holder", THREAD)), SEALED_OPEN);
  assert.equal(JSON.stringify(sealThread(SECRET_A, "agent-holder", { ...THREAD, done: true })), SEALED_DONE);
  assert.equal(JSON.stringify(sealThread(SECRET_B, "agent-holder", { ...THREAD, replies: 0 })), SEALED_ZERO);
  // Fields beyond the record's, or in another order, change nothing.
  const reordered = { replies: 2, created: THREAD.created, toProject: THREAD.toProject, fromProject: THREAD.fromProject, fromAgent: "agent-from", v: 1, extra: "x" };
  assert.equal(JSON.stringify(sealThread(SECRET_A, "agent-holder", reordered as ThreadFields)), SEALED_OPEN);
});

test("a record Switchboard sealed verifies; edited, copied to another agent or signed with another secret it does not", () => {
  for (const sealed of [SEALED_OPEN, SEALED_DONE]) assert.deepEqual(verifyThread(SECRET_A, "agent-holder", JSON.parse(sealed)), JSON.parse(sealed));
  assert.deepEqual(verifyThread(SECRET_B, "agent-holder", JSON.parse(SEALED_ZERO)), JSON.parse(SEALED_ZERO));
  const open = JSON.parse(SEALED_OPEN) as Record<string, unknown>;
  const refused: Array<[string, unknown, Buffer, string]> = [
    ["another holder", open, SECRET_A, "agent-other"],
    ["another secret", open, SECRET_B, "agent-holder"],
    ["replies changed", { ...open, replies: 3 }, SECRET_A, "agent-holder"],
    ["done added", { ...open, done: true }, SECRET_A, "agent-holder"],
    ["done removed", { ...(JSON.parse(SEALED_DONE) as object), done: undefined }, SECRET_A, "agent-holder"],
    ["done false", { ...(JSON.parse(SEALED_DONE) as object), done: false }, SECRET_A, "agent-holder"],
    ["replies past the limit", { ...open, replies: 6 }, SECRET_A, "agent-holder"],
    ["replies not whole", { ...open, replies: 1.5 }, SECRET_A, "agent-holder"],
    ["MAC in upper case", { ...open, mac: String(open.mac).toUpperCase() }, SECRET_A, "agent-holder"],
    ["MAC too short", { ...open, mac: String(open.mac).slice(2) }, SECRET_A, "agent-holder"],
    ["MAC too long", { ...open, mac: `${String(open.mac)}00` }, SECRET_A, "agent-holder"],
    ["other version", { ...open, v: 2 }, SECRET_A, "agent-holder"],
    ["empty sender", { ...open, fromAgent: "" }, SECRET_A, "agent-holder"],
    ["an array", [open], SECRET_A, "agent-holder"],
    ["null", null, SECRET_A, "agent-holder"],
    ["a string", SEALED_OPEN, SECRET_A, "agent-holder"],
  ];
  for (const [what, value, secret, holder] of refused) assert.equal(verifyThread(secret, holder, value), null, what);
});

const MARKS = [
  { secret: SECRET_A, projectId: "prj_0123456789abcdef", random: "d89cb0c55847f8f9", expiry: "1797757200000", signature: "795e15ffdf8c7929" },
  { secret: SECRET_B, projectId: "web_shop", random: "55591a4c6e4370d4", expiry: "1", signature: "a441974f519f0685" },
];

const listed = (name: string | null) => ({ id: "sch-1", name, cron: "0 9 * * *", timezone: null, everyMs: null, status: "active", nextRunAt: null, lastRunAt: null });

test("a mark's signature is Switchboard's: HMAC-SHA256 over the mark tag, project, random value and expiry, 16 hex digits", () => {
  for (const m of MARKS) assert.equal(signature(m.secret, m.projectId, m.random, m.expiry), m.signature);
});

test("a schedule whose name ends in a mark Switchboard made is an agent schedule of the project it names", () => {
  const row = listed("Switchboard: daily #prj_0123456789abcdef.d89cb0c55847f8f9.1797757200000.795e15ffdf8c7929");
  assert.deepEqual(agentScheduleOf(SECRET_A, row), {
    listed: row,
    projectId: "prj_0123456789abcdef",
    random: "d89cb0c55847f8f9",
    expiresAt: "2026-12-20T09:00:00.000Z",
  });
  const other = listed("Switchboard: 0 9 * * * #web_shop.55591a4c6e4370d4.1.a441974f519f0685");
  assert.equal(agentScheduleOf(SECRET_B, other)?.expiresAt, "1970-01-01T00:00:00.001Z");
  assert.equal(agentScheduleOf(SECRET_A, other), null, "signed with another secret");
  for (const name of [
    null,
    "Switchboard: daily",
    "Switchboard: daily #prj_0123456789abcdef.d89cb0c55847f8f9.1797757200000.795e15ffdf8c7928",
    "Switchboard: daily #prj_0123456789abcdef.d89cb0c55847f8f9.1797757200001.795e15ffdf8c7929",
    "Switchboard: daily #prj_0123456789abcdef.d89cb0c55847f8f8.1797757200000.795e15ffdf8c7929",
    "Switchboard: daily #prj_0123456789abcdee.d89cb0c55847f8f9.1797757200000.795e15ffdf8c7929",
    "Switchboard: daily #prj_0123456789abcdef.d89cb0c55847f8f9.1797757200000.795E15FFDF8C7929",
    "Switchboard: daily #prj_0123456789abcdef.d89cb0c55847f8f9.1797757200000.795e15ffdf8c7929 ",
    "Switchboard: daily prj_0123456789abcdef.d89cb0c55847f8f9.1797757200000.795e15ffdf8c7929",
  ]) {
    assert.equal(agentScheduleOf(SECRET_A, listed(name)), null, String(name));
  }
});

test("a new mark has Switchboard's form and verifies for its project and expiry", () => {
  assert.equal(canMark("prj_0123456789abcdef"), true);
  assert.equal(canMark("web_shop"), true);
  for (const bad of ["", "Web", "web-shop", "a".repeat(65), "prj.1"]) assert.equal(canMark(bad), false, bad);
  const expires = new Date("2026-12-20T09:00:00.000Z");
  const { mark, random } = newMark(SECRET_A, "web_shop", expires);
  const found = MARK_IN_NAME.exec(` #${mark}`);
  assert.ok(found, mark);
  assert.deepEqual(found.slice(1, 4), ["web_shop", random, "1797757200000"]);
  assert.equal(found[4], signature(SECRET_A, "web_shop", random, "1797757200000"));
  assert.deepEqual(agentScheduleOf(SECRET_A, listed(`Switchboard: daily #${mark}`)), {
    listed: listed(`Switchboard: daily #${mark}`),
    projectId: "web_shop",
    random,
    expiresAt: expires.toISOString(),
  });
  assert.notEqual(newMark(SECRET_A, "web_shop", expires).random, random, "each mark gets its own random value");
});

test("a token matches only the stored SHA-256 of itself; no stored hash or one of the wrong length matches nothing", () => {
  const stored = sha256("service-token-1");
  assert.equal(stored.toString("hex"), "118181d783653687d8aac069243c031c33b5bc63b3f19d6ebe15cd72a1608956");
  assert.equal(tokenMatches(stored, "service-token-1"), true);
  assert.equal(tokenMatches(stored, "service-token-2"), false);
  assert.equal(tokenMatches(stored, ""), false);
  assert.equal(tokenMatches(null, "service-token-1"), false);
  assert.equal(tokenMatches(stored.subarray(0, 31), "service-token-1"), false);
  assert.equal(tokenMatches(Buffer.concat([stored, Buffer.from([0])]), "service-token-1"), false);
});

test("badges and tokens of any length compare in constant time, without an exception", () => {
  const original = crypto.timingSafeEqual;
  const compared: Array<[number, number]> = [];
  crypto.timingSafeEqual = ((a: NodeJS.ArrayBufferView, b: NodeJS.ArrayBufferView) => {
    compared.push([a.byteLength, b.byteLength]);
    return original(a, b);
  }) as typeof crypto.timingSafeEqual;
  syncBuiltinESMExports();
  try {
    const badge = badgeFor({ secret: SECRET_A }, "agent-1");
    const stored = sha256("service-token-1");
    for (const presented of ["", "x", badge.slice(1), `${badge}0`, badge.toUpperCase(), "é".repeat(100), "z".repeat(10_000)]) {
      compared.length = 0;
      assert.equal(badgeMatches({ secret: SECRET_A }, "agent-1", presented), false);
      assert.equal(tokenMatches(stored, presented), false);
      assert.deepEqual(compared, [[32, 32], [32, 32]], `compared through timingSafeEqual: ${presented.length} characters`);
    }
    compared.length = 0;
    assert.notEqual(verifyThread(SECRET_A, "agent-holder", JSON.parse(SEALED_OPEN)), null);
    assert.notEqual(agentScheduleOf(SECRET_A, listed("Switchboard: daily #prj_0123456789abcdef.d89cb0c55847f8f9.1797757200000.795e15ffdf8c7929")), null);
    assert.deepEqual(compared, [[32, 32], [16, 16]], "thread MAC and mark signature compared through timingSafeEqual");
  } finally {
    crypto.timingSafeEqual = original;
    syncBuiltinESMExports();
  }
});

// ---- Files ----

/** A data folder in a fresh temporary directory, with writes landing through `landing`. */
function folder(landing: { land<T>(write: () => Promise<T>): Promise<T> } = { land: (write) => write() }) {
  const root = mkdtempSync(join(tmpdir(), "sb-keys-"));
  const dir = join(root, "agent-vault");
  const data = new DataFolder(dir, landing);
  const sb = join(dir, "switchboard");
  return {
    root,
    dir,
    data,
    sb,
    file: (name: string) => join(sb, name),
    read: (name: string) => readFileSync(join(sb, name), "utf8"),
    names: () => (existsSync(sb) ? readdirSync(sb).sort() : []),
    snapshot: () => (existsSync(sb) ? Object.fromEntries(readdirSync(sb).sort().map((n) => [n, readFileSync(join(sb, n), "utf8")])) : {}),
    [Symbol.dispose]: () => rmSync(root, { recursive: true, force: true }),
  };
}

const HEX64 = /^[0-9a-f]{64}$/;
const HASH_1 = sha256("service-token-1");
const HASH_2 = sha256("service-token-2");

/** Rejects with a store error of `code`, whose message holds none of `secrets`. */
async function refused(opening: Promise<unknown>, code: string, secrets: readonly string[] = []) {
  await assert.rejects(opening, (error: Error & { code?: unknown }) => {
    assert.equal(error.code, code, error.message);
    for (const secret of secrets) assert.ok(!error.message.includes(secret), "the error holds no secret or hash");
    return true;
  });
}

test("the first open creates a secret of 32 random bytes and its fingerprint, folder 0700 and files 0600; no token hash", async () => {
  using f = folder();
  const keys = await SwitchboardKeys.open(KeyFolder.in(f.data));
  assert.deepEqual(f.names(), ["fingerprint", "secret"]);
  assert.match(f.read("secret"), HEX64);
  assert.match(f.read("fingerprint"), HEX64);
  assert.equal(keys.secret.toString("hex"), f.read("secret"));
  assert.equal(keys.tokenHash(), null);
  assert.equal(lstatSync(f.sb).mode & 0o777, 0o700);
  assert.equal(lstatSync(f.dir).mode & 0o777, 0o700);
  for (const name of f.names()) assert.equal(lstatSync(f.file(name)).mode & 0o777, 0o600, name);
  const again = await SwitchboardKeys.open(KeyFolder.in(f.data));
  assert.equal(again.secret.toString("hex"), keys.secret.toString("hex"), "the secret is kept");
  using g = folder();
  assert.notEqual((await SwitchboardKeys.open(KeyFolder.in(g.data))).secret.toString("hex"), keys.secret.toString("hex"), "each host its own");
});

test("a token hash set is kept with a new fingerprint and read back on the next open", async () => {
  using f = folder();
  const keys = await SwitchboardKeys.open(KeyFolder.in(f.data));
  const before = f.read("fingerprint");
  await keys.setTokenHash(HASH_1, allowed);
  assert.deepEqual(keys.tokenHash(), HASH_1);
  assert.equal(f.read("token-sha256"), HASH_1.toString("hex"));
  assert.equal(lstatSync(f.file("token-sha256")).mode & 0o777, 0o600);
  assert.notEqual(f.read("fingerprint"), before);
  const again = await SwitchboardKeys.open(KeyFolder.in(f.data));
  assert.deepEqual(again.tokenHash(), HASH_1);
  assert.equal(again.secret.toString("hex"), keys.secret.toString("hex"));
  await again.setTokenHash(HASH_2, allowed);
  assert.deepEqual((await SwitchboardKeys.open(KeyFolder.in(f.data))).tokenHash(), HASH_2);
});

test("a token hash that is not 32 bytes is refused and nothing changes", async () => {
  using f = folder();
  const keys = await SwitchboardKeys.open(KeyFolder.in(f.data));
  await keys.setTokenHash(HASH_1, allowed);
  const before = f.snapshot();
  for (const bad of [Buffer.alloc(0), HASH_1.subarray(1), Buffer.concat([HASH_1, Buffer.from([1])])]) {
    await refused(keys.setTokenHash(bad, allowed), "STORE_NOT_STORABLE");
  }
  assert.deepEqual(f.snapshot(), before);
  assert.deepEqual(keys.tokenHash(), HASH_1);
});

test("the values held cannot be changed through what the keys hand out", async () => {
  using f = folder();
  const keys = await SwitchboardKeys.open(KeyFolder.in(f.data));
  await keys.setTokenHash(HASH_1, allowed);
  const secret = keys.secret.toString("hex");
  keys.secret.fill(0);
  keys.tokenHash()?.fill(0);
  assert.equal(keys.secret.toString("hex"), secret);
  assert.deepEqual(keys.tokenHash(), HASH_1);
  const given = Buffer.from(HASH_2);
  await keys.setTokenHash(given, allowed);
  given.fill(0);
  assert.deepEqual(keys.tokenHash(), HASH_2);
});

test("a missing secret starts afresh: a leftover token hash is dropped, not taken for the new secret", async () => {
  using f = folder();
  const keys = await SwitchboardKeys.open(KeyFolder.in(f.data));
  await keys.setTokenHash(HASH_1, allowed);
  unlinkSync(f.file("secret"));
  const fresh = await SwitchboardKeys.open(KeyFolder.in(f.data));
  assert.notEqual(fresh.secret.toString("hex"), keys.secret.toString("hex"));
  assert.equal(fresh.tokenHash(), null);
  assert.deepEqual(f.names(), ["fingerprint", "secret"]);
  assert.equal((await SwitchboardKeys.open(KeyFolder.in(f.data))).secret.toString("hex"), fresh.secret.toString("hex"));
});

test("a first start cut off after the fingerprint landed starts afresh on the next open", async () => {
  using f = folder();
  mkdirSync(f.sb, { recursive: true, mode: 0o700 });
  writeFileSync(f.file("fingerprint"), "ab".repeat(32), { mode: 0o600 });
  const keys = await SwitchboardKeys.open(KeyFolder.in(f.data));
  assert.equal(keys.secret.toString("hex"), f.read("secret"));
  assert.equal((await SwitchboardKeys.open(KeyFolder.in(f.data))).secret.toString("hex"), f.read("secret"));
});

test("a missing or mismatching fingerprint next to a secret is refused, the error holding neither value", async () => {
  const cases: Array<[string, (f: ReturnType<typeof folder>, secret: string) => void]> = [
    ["fingerprint missing", (f) => unlinkSync(f.file("fingerprint"))],
    ["secret replaced", (f) => writeFileSync(f.file("secret"), "cd".repeat(32))],
    ["token hash replaced", (f) => writeFileSync(f.file("token-sha256"), HASH_2.toString("hex"))],
    ["token hash removed", (f) => unlinkSync(f.file("token-sha256"))],
    ["fingerprint of another set", (f) => writeFileSync(f.file("fingerprint"), "ef".repeat(32))],
    ["fingerprint without the token hash", (f, secret) => writeFileSync(f.file("fingerprint"), crypto.createHash("sha256").update(`${secret}\nnone`).digest("hex"))],
  ];
  for (const [what, damage] of cases) {
    using f = folder();
    const keys = await SwitchboardKeys.open(KeyFolder.in(f.data));
    await keys.setTokenHash(HASH_1, allowed);
    const secret = keys.secret.toString("hex");
    damage(f, secret);
    await refused(SwitchboardKeys.open(KeyFolder.in(f.data)), "STORE_MISMATCH", [secret, HASH_1.toString("hex"), HASH_2.toString("hex"), "cd".repeat(32)]);
  }
});

test("a setTokenHash cut off between its files leaves a set the next open refuses", async () => {
  using f = folder();
  const keys = await SwitchboardKeys.open(KeyFolder.in(f.data));
  await keys.setTokenHash(HASH_1, allowed);
  // Lands only the first file of each change, as a process ending between the renames would.
  const cut = new DataFolder(f.dir, { land: (write) => write() });
  const original = cut.writeTogether.bind(cut);
  cut.writeTogether = (files) => original(files.slice(0, 1));
  const cutKeys = await SwitchboardKeys.open(KeyFolder.in(cut));
  await cutKeys.setTokenHash(HASH_2, allowed);
  await refused(SwitchboardKeys.open(KeyFolder.in(f.data)), "STORE_MISMATCH");
});

test("symlinks are refused: the folder, the data folder, and each of the three files", async () => {
  for (const name of ["secret", "token-sha256", "fingerprint"]) {
    using f = folder();
    const keys = await SwitchboardKeys.open(KeyFolder.in(f.data));
    await keys.setTokenHash(HASH_1, allowed);
    const target = join(f.root, `elsewhere-${name}`);
    writeFileSync(target, f.read(name), { mode: 0o600 });
    unlinkSync(f.file(name));
    symlinkSync(target, f.file(name));
    await refused(SwitchboardKeys.open(KeyFolder.in(f.data)), "STORE_SYMLINK");
  }
  {
    using f = folder();
    await SwitchboardKeys.open(KeyFolder.in(f.data));
    const moved = join(f.root, "moved");
    mkdirSync(moved, { mode: 0o700 });
    for (const name of f.names()) writeFileSync(join(moved, name), f.read(name), { mode: 0o600 });
    rmSync(f.sb, { recursive: true });
    symlinkSync(moved, f.sb);
    await refused(SwitchboardKeys.open(KeyFolder.in(f.data)), "STORE_NOT_A_FOLDER");
    assert.deepEqual(readdirSync(moved).sort(), ["fingerprint", "secret"], "nothing written into the folder it points at");
  }
  {
    using f = folder();
    const real = join(f.root, "real");
    mkdirSync(real, { mode: 0o700 });
    symlinkSync(real, f.dir);
    await refused(SwitchboardKeys.open(KeyFolder.in(f.data)), "STORE_NOT_A_FOLDER");
    assert.deepEqual(readdirSync(real), [], "nothing created behind the link");
  }
});

test("folders of another user are refused (checked against the uid given), and nothing is created in them", async () => {
  using f = folder();
  const keys = await SwitchboardKeys.open(KeyFolder.in(f.data));
  const other = (process.getuid?.() ?? 1000) + 1;
  await refused(SwitchboardKeys.open(KeyFolder.in(f.data), { uid: other }), "STORE_OTHER_USER", [keys.secret.toString("hex")]);
  using g = folder();
  mkdirSync(g.dir, { mode: 0o700 });
  await refused(SwitchboardKeys.open(KeyFolder.in(g.data), { uid: other }), "STORE_OTHER_USER");
  assert.deepEqual(g.names(), [], "nothing created in a folder of another user");
});

test("a key file of another user is refused, also in folders of the right user", async () => {
  const other = (process.getuid?.() ?? 1000) + 1;
  const original = fsp.lstat;
  /** Opens with the folders reading as the other user's and the files (checked on the open file) as they are: ours. */
  const openAsOther = async (data: DataFolder) => {
    (fsp as { lstat: unknown }).lstat = async (...args: Parameters<typeof fsp.lstat>) => {
      const st = await original(...args);
      return st.isDirectory() ? Object.assign(st, { uid: other }) : st;
    };
    syncBuiltinESMExports();
    try {
      return await SwitchboardKeys.open(KeyFolder.in(data), { uid: other });
    } finally {
      (fsp as { lstat: unknown }).lstat = original;
      syncBuiltinESMExports();
    }
  };
  for (const name of ["secret", "token-sha256", "fingerprint"]) {
    using f = folder();
    const keys = await SwitchboardKeys.open(KeyFolder.in(f.data));
    await keys.setTokenHash(HASH_1, allowed);
    // Only this file is there to be read before the refusal.
    for (const rest of f.names()) if (rest !== name) unlinkSync(f.file(rest));
    await refused(openAsOther(f.data), "STORE_OTHER_USER", [keys.secret.toString("hex"), HASH_1.toString("hex")]);
  }
});

test("malformed files are refused: wrong length, upper case, a line break, a folder instead of a file, a file others can read", async () => {
  const cases: Array<[string, string, (f: ReturnType<typeof folder>) => void]> = [
    ["secret too short", "STORE_MALFORMED", (f) => writeFileSync(f.file("secret"), "ab".repeat(31))],
    ["secret in upper case", "STORE_MALFORMED", (f) => writeFileSync(f.file("secret"), "AB".repeat(32))],
    ["secret with a line break", "STORE_MALFORMED", (f) => writeFileSync(f.file("secret"), `${f.read("secret")}\n`)],
    ["secret empty", "STORE_MALFORMED", (f) => writeFileSync(f.file("secret"), "")],
    ["token hash too long", "STORE_MALFORMED", (f) => writeFileSync(f.file("token-sha256"), "ab".repeat(33))],
    ["token hash not hex", "STORE_MALFORMED", (f) => writeFileSync(f.file("token-sha256"), "zz".repeat(32))],
    ["fingerprint not hex", "STORE_MALFORMED", (f) => writeFileSync(f.file("fingerprint"), "not a fingerprint")],
    ["secret a folder", "STORE_NOT_A_FILE", (f) => (unlinkSync(f.file("secret")), mkdirSync(f.file("secret")))],
    ["token hash a folder", "STORE_NOT_A_FILE", (f) => (unlinkSync(f.file("token-sha256")), mkdirSync(f.file("token-sha256")))],
    ["switchboard a file", "STORE_NOT_A_FOLDER", (f) => (rmSync(f.sb, { recursive: true }), writeFileSync(f.sb, "x"))],
    ["secret readable by others", "STORE_OPEN_TO_OTHERS", (f) => chmodSync(f.file("secret"), 0o644)],
    ["fingerprint writable by the group", "STORE_OPEN_TO_OTHERS", (f) => chmodSync(f.file("fingerprint"), 0o620)],
    ["folder open to others", "STORE_OPEN_TO_OTHERS", (f) => chmodSync(f.sb, 0o755)],
  ];
  for (const [what, code, damage] of cases) {
    using f = folder();
    const keys = await SwitchboardKeys.open(KeyFolder.in(f.data));
    await keys.setTokenHash(HASH_1, allowed);
    damage(f);
    await refused(SwitchboardKeys.open(KeyFolder.in(f.data)), code, [keys.secret.toString("hex"), HASH_1.toString("hex")]).catch((error: unknown) => {
      throw new Error(`${what}: ${String(error)}`);
    });
  }
});

test("a secret file that is a FIFO is refused without hanging", async () => {
  using f = folder();
  await SwitchboardKeys.open(KeyFolder.in(f.data));
  unlinkSync(f.file("secret"));
  assert.equal(spawnSync("mkfifo", [f.file("secret")]).status, 0, "mkfifo made the FIFO");
  await refused(SwitchboardKeys.open(KeyFolder.in(f.data)), "STORE_NOT_A_FILE");
});

test("importFrom writes both values with their fingerprint; the next open returns them", async () => {
  using f = folder();
  const keys = await SwitchboardKeys.open(KeyFolder.in(f.data));
  await keys.importFrom(SECRET_A.toString("hex"), HASH_1.toString("hex"), allowed);
  assert.equal(keys.secret.toString("hex"), SECRET_A.toString("hex"));
  assert.deepEqual(keys.tokenHash(), HASH_1);
  assert.equal(badgeFor(keys, "agent-1"), "4c550ee62c87e8176e340a16c7eac67f1962a69a5278545402e4a1a25a5f6c10");
  const again = await SwitchboardKeys.open(KeyFolder.in(f.data));
  assert.equal(again.secret.toString("hex"), SECRET_A.toString("hex"));
  assert.deepEqual(again.tokenHash(), HASH_1);
  for (const name of f.names()) assert.equal(lstatSync(f.file(name)).mode & 0o777, 0o600, name);

  await again.importFrom(SECRET_B.toString("hex"), null, allowed);
  assert.equal(again.tokenHash(), null);
  assert.deepEqual(f.names(), ["fingerprint", "secret"], "no token hash left from before");
  const third = await SwitchboardKeys.open(KeyFolder.in(f.data));
  assert.equal(third.secret.toString("hex"), SECRET_B.toString("hex"));
  assert.equal(third.tokenHash(), null);
});

test("importFrom refuses malformed values and changes nothing", async () => {
  using f = folder();
  const keys = await SwitchboardKeys.open(KeyFolder.in(f.data));
  await keys.setTokenHash(HASH_1, allowed);
  const before = f.snapshot();
  const secret = keys.secret.toString("hex");
  for (const [s, h] of [
    ["ab".repeat(31), null],
    [SECRET_A.toString("hex").toUpperCase(), null],
    [`${SECRET_A.toString("hex")}\n`, null],
    [SECRET_A.toString("hex"), "ab".repeat(31)],
    [SECRET_A.toString("hex"), ""],
  ] as Array<[string, string | null]>) {
    await refused(keys.importFrom(s, h, allowed), "STORE_NOT_STORABLE", [SECRET_A.toString("hex")]);
  }
  assert.deepEqual(f.snapshot(), before);
  assert.equal(keys.secret.toString("hex"), secret);
  assert.deepEqual(keys.tokenHash(), HASH_1);
});

test("changes run one after another: after several at once the files and the values held agree", async () => {
  using f = folder();
  const keys = await SwitchboardKeys.open(KeyFolder.in(f.data));
  const hashes = Array.from({ length: 8 }, (_, i) => sha256(`token-${i}`));
  await Promise.all([
    ...hashes.slice(0, 4).map((h) => keys.setTokenHash(h, allowed)),
    keys.importFrom(SECRET_B.toString("hex"), null, allowed),
    ...hashes.slice(4).map((h) => keys.setTokenHash(h, allowed)),
  ]);
  const again = await SwitchboardKeys.open(KeyFolder.in(f.data));
  assert.equal(again.secret.toString("hex"), SECRET_B.toString("hex"));
  assert.deepEqual(again.tokenHash(), hashes[7]);
  assert.deepEqual(keys.tokenHash(), hashes[7]);
  assert.equal(keys.secret.toString("hex"), SECRET_B.toString("hex"));
});

test("a change that fails leaves the values held as they were, and the next change runs", async () => {
  using f = folder();
  const keys = await SwitchboardKeys.open(KeyFolder.in(f.data));
  let fail = true;
  const flaky = { land: <T>(write: () => Promise<T>) => (fail ? Promise.reject(new Error("disk full")) : write()) };
  const viaFlaky = await SwitchboardKeys.open(KeyFolder.in(new DataFolder(f.dir, flaky)));
  await assert.rejects(viaFlaky.setTokenHash(HASH_1, allowed));
  assert.equal(viaFlaky.tokenHash(), null);
  await assert.rejects(viaFlaky.importFrom(SECRET_A.toString("hex"), null, allowed));
  assert.equal(viaFlaky.secret.toString("hex"), keys.secret.toString("hex"));
  fail = false;
  await viaFlaky.setTokenHash(HASH_2, allowed);
  assert.deepEqual((await SwitchboardKeys.open(KeyFolder.in(f.data))).tokenHash(), HASH_2);
});

test("SK7: a change asks its check when its turn comes, once the changes before it landed, right before its files; a refused check writes nothing", async () => {
  const order: string[] = [];
  using f = folder({ land: (write) => (order.push("write"), write()) });
  const keys = await SwitchboardKeys.open(KeyFolder.in(f.data));
  const own = keys.secret.toString("hex");
  order.length = 0;
  const first = keys.setTokenHash(HASH_1, async () => void order.push("check 1"));
  const second = keys.importFrom(SECRET_A.toString("hex"), null, async () => {
    order.push(`check 2, ${keys.tokenHash()?.equals(HASH_1) ? "the first landed" : "the first not landed"}`);
    throw new Error("refused by the check");
  });
  const third = keys.setTokenHash(HASH_2, async () => void order.push("check 3"));
  await first;
  await assert.rejects(second, /refused by the check/);
  await third;
  assert.deepEqual(order, ["check 1", "write", "check 2, the first landed", "check 3", "write"]);
  assert.equal(keys.secret.toString("hex"), own);
  const again = await SwitchboardKeys.open(KeyFolder.in(f.data));
  assert.equal(again.secret.toString("hex"), own);
  assert.deepEqual(again.tokenHash(), HASH_2);
});

test("SK7: replacing refused keys asks its check right before its files; a refused check writes nothing", async () => {
  const order: string[] = [];
  using f = folder({ land: (write) => (order.push("write"), write()) });
  await assert.rejects(
    SwitchboardKeys.replace(KeyFolder.in(f.data), SECRET_A.toString("hex"), HASH_1.toString("hex"), async () => {
      order.push("check");
      throw new Error("refused by the check");
    }),
    /refused by the check/,
  );
  assert.deepEqual([order, f.names()], [["check"], []]);
  const replaced = await SwitchboardKeys.replace(KeyFolder.in(f.data), SECRET_A.toString("hex"), HASH_1.toString("hex"), async () => void order.push("check"));
  assert.deepEqual(order, ["check", "check", "write"]);
  assert.deepEqual(replaced.tokenHash(), HASH_1);
});

test("P3: once the stop is over, the keys create or change no file, and the values they hold stay", async () => {
  {
    using f = folder();
    const stop = new PluginStop();
    await stop.end();
    await assert.rejects(SwitchboardKeys.open(KeyFolder.in(new DataFolder(f.dir, stop))), (error: Error) => error.message === STOPPED);
    assert.equal(existsSync(f.dir), false, "no folder or secret created after the stop");
  }
  {
    using f = folder();
    const stop = new PluginStop();
    const keys = await SwitchboardKeys.open(KeyFolder.in(new DataFolder(f.dir, stop)));
    await keys.setTokenHash(HASH_1, allowed);
    const secret = keys.secret.toString("hex");
    const before = f.snapshot();
    await stop.end();
    await assert.rejects(keys.setTokenHash(HASH_2, allowed), (error: Error) => error.message === STOPPED);
    await assert.rejects(keys.importFrom(SECRET_A.toString("hex"), null, allowed), (error: Error) => error.message === STOPPED);
    await assert.rejects(keys.importFrom(SECRET_A.toString("hex"), HASH_2.toString("hex"), allowed), (error: Error) => error.message === STOPPED);
    assert.deepEqual(f.snapshot(), before, "no file written or deleted");
    assert.deepEqual(keys.tokenHash(), HASH_1);
    assert.equal(keys.secret.toString("hex"), secret);
    const reopened = await SwitchboardKeys.open(KeyFolder.in(new DataFolder(f.dir, stop)));
    assert.equal(reopened.secret.toString("hex"), secret, "an existing set is still read after the stop");
  }
});

test("the keys show neither the secret nor the token hash when logged, inspected or turned into JSON", async () => {
  using f = folder();
  const keys = await SwitchboardKeys.open(KeyFolder.in(f.data));
  await keys.setTokenHash(HASH_1, allowed);
  const secret = keys.secret.toString("hex");
  const hash = HASH_1.toString("hex");
  for (const shown of [inspect(keys, { showHidden: true, depth: 10 }), JSON.stringify(keys), String(keys), `${inspect({ keys })}`]) {
    assert.ok(!shown.includes(secret), shown);
    assert.ok(!shown.includes(hash), shown);
    assert.ok(!shown.includes(SECRET_A.toString("hex").slice(0, 16)), shown);
  }
});
