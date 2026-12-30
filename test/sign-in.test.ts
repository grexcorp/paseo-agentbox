// B294: whether the agents of a project's box are signed in (server/box-sign-in.ts, `agentbox.logins`) and what the
// project's sheet makes of it (client/sign-in-view.ts).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BOX_TEXTS } from "../client/boxes-texts";
import { deviceValue } from "../client/nav";
import { isPutAway, MAX_SIGN_IN_PUT_AWAY, withPutAway } from "../client/sign-in-away";
import { signInStep } from "../client/sign-in-view";
import { signedIn } from "../server/box-sign-in";
import { createPlugin } from "../server/plugin";
import type { SignIn } from "../shared/sign-in";
import { workspace } from "./fake-host";
import { boundChecked, builtInEnv, createHarness } from "./harness";
import { MockInfisical } from "./mock-infisical";
import { tempDir } from "./temp-dir";

const mock = new MockInfisical();
before(() => mock.start());
after(() => mock.stop());

async function homeWith(files: Record<string, string>): Promise<string> {
  const home = join(tempDir("sign-in-"), "home");
  await mkdir(home);
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(home, path, ".."), { recursive: true });
    await writeFile(join(home, path), text);
  }
  return home;
}
const CLAUDE = ".claude/.credentials.json";
const CODEX = ".codex/auth.json";
const both = ({ claude, codex }: { claude: string; codex: string }) => [claude, codex];

test("B294: a login counts as there by its file's being there alone, never read: also one nobody may read, below folders others may only pass through", async () => {
  const home = await homeWith({ [CLAUDE]: "x", [CODEX]: "x" });
  await chmod(join(home, CLAUDE), 0);
  await chmod(join(home, CODEX), 0);
  await chmod(join(home, ".claude"), 0o111);
  await chmod(home, 0o111);
  const said = await signedIn(home);
  await chmod(home, 0o755);
  await chmod(join(home, ".claude"), 0o755);
  assert.deepEqual(both(said), ["there", "there"]);
  // Nothing of the file but that: the answer names the home alone.
  assert.deepEqual(Object.keys(said).sort(), ["claude", "codex", "home"]);
  assert.match(said.home!, /^\d+-\d+$/);
});

test("B294: no folder, no file or an empty one is no login; a link, a folder or anything that can't be looked at in its place is unknown, and nothing at a link's other end counts", async () => {
  assert.deepEqual(both(await signedIn(await homeWith({}))), ["missing", "missing"]);
  assert.deepEqual(both(await signedIn(await homeWith({ [CLAUDE]: "", ".codex/config.toml": "x" }))), [
    "missing",
    "missing",
  ]);
  const real = await homeWith({ [CLAUDE]: "x", [CODEX]: "x" });
  const linked = await homeWith({ ".codex/other": "x" });
  await symlink(join(real, ".claude"), join(linked, ".claude"));
  await symlink(join(real, CODEX), join(linked, CODEX));
  assert.deepEqual(both(await signedIn(linked)), ["unknown", "unknown"]);
  const odd = await homeWith({ ".claude": "a file" });
  await mkdir(join(odd, CODEX), { recursive: true });
  assert.deepEqual(both(await signedIn(odd)), ["unknown", "unknown"]);
  const home = join(real, "..", "link");
  await symlink(real, home);
  assert.deepEqual(await signedIn(home), { home: null, claude: "unknown", codex: "unknown" });
  assert.deepEqual(await signedIn(join(real, "gone")), { home: null, claude: "missing", codex: "missing" });
  // A home made anew is another one.
  const before = (await signedIn(real)).home;
  await rm(real, { recursive: true });
  await mkdir(real);
  assert.notEqual((await signedIn(real)).home, before);
});

test("B294: the daemon says it of the project's own box alone, leaves out an agent Paseo doesn't start here, and what it can't tell is unknown", async () => {
  const h = createHarness({ infisicalUrl: mock.url, defaultServices: [] });
  const data = join(h.dir, "data");
  const folder = join(h.dir, "code", "shop");
  await mkdir(folder, { recursive: true });
  h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Shop", { cwd: folder }));
  createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv: builtInEnv(),
    log: boundChecked(() => undefined),
    pruneIntervalMs: 24 * 3_600_000,
    dataDir: data,
  });
  h.providers.push({ provider: "claude" }, { provider: "codex" });
  const said = (projectId = "prj-a") => h.rpc("agentbox.logins", { projectId }) as Promise<SignIn | null>;
  assert.equal(await said(), null, "no box yet");
  const box = join(data, "boxes", "shop");
  await mkdir(join(box, "home", ".claude"), { recursive: true });
  await writeFile(join(box, "home", CLAUDE), "x");
  const record = (project: string) =>
    writeFile(join(box, "box.json"), JSON.stringify({ port: 27500, project, worktrees: null }));
  await record(folder);
  assert.deepEqual(both((await said())!), ["there", "missing"]);
  Object.assign(h.providers[1]!, { status: "unavailable" });
  assert.deepEqual(both((await said())!), ["there", "off"]);
  h.fail["providers.snapshot"] = true;
  assert.deepEqual(both((await said())!), ["there", "missing"], "unread providers leave none out");
  await record(join(h.dir, "elsewhere", "shop"));
  assert.equal(await said(), null, "the box of another project of this name");
  await writeFile(join(box, "box.json"), "{");
  assert.deepEqual(both((await said())!), ["unknown", "unknown"], "a record that can't be read");
  await record(folder);
  assert.deepEqual(both((await said("prj-gone"))!), ["unknown", "unknown"]);
  h.fail["projects.list"] = true;
  assert.deepEqual(await said(), { home: null, claude: "unknown", codex: "unknown" });
});

const SAID = (claude: SignIn["claude"], codex: SignIn["codex"], home: string | null = "1-1"): SignIn => ({
  ...{ home, claude, codex },
});
const never = () => false;

test("B294: the sheet says how to sign in until each agent Paseo starts has a login; what isn't known never counts as one", () => {
  const says = (...said: Parameters<typeof SAID>) => {
    const step = signInStep(SAID(...said), false, never);
    return step === null ? null : [step.text, ...step.commands.map(({ command, then }) => [command, then])];
  };
  const claude = ["claude", "/login"];
  const codex = ["codex login --device-auth", null];
  assert.deepEqual(says("missing", "missing"), [
    "Claude Code and Codex have no login in this box yet",
    ...[claude, codex],
  ]);
  assert.deepEqual(says("there", "missing"), ["Codex has no login in this box yet", codex]);
  assert.deepEqual(says("missing", "off"), ["Claude Code has no login in this box yet", claude]);
  // The one that lacks it is named; both can be put right.
  assert.deepEqual(says("missing", "unknown"), ["Claude Code has no login in this box yet", claude, codex]);
  assert.deepEqual(says("there", "unknown"), ["It isn't known whether Codex is signed in", codex]);
  assert.equal(says("unknown", "unknown")?.[0], "It isn't known whether Claude Code and Codex are signed in");
  for (const done of [says("there", "there"), says("there", "off"), says("off", "off")]) assert.equal(done, null);
  assert.equal(signInStep(null, false, never), null, "no box");
  assert.equal(signInStep(undefined, false, never), null, "not read yet");
});

test("B294: with a Claude account over the gateway, and while the accounts load, Claude is not named", () => {
  for (const gateway of [true, null]) {
    assert.equal(signInStep(SAID("missing", "there"), gateway, never), null);
    const step = signInStep(SAID("missing", "missing"), gateway, never);
    assert.deepEqual(
      [step?.text, step?.commands.map(({ label }) => label)],
      ["Codex has no login in this box yet", [BOX_TEXTS.signIn.codex]],
    );
  }
});

test("B294: put away, the step stays away for this home on this device and comes back for a new one; the device keeps the newest", () => {
  let list = withPutAway(deviceValue({}, "signInPutAway"), "h", "1-1");
  const step = (home: string | null, host = "h") =>
    signInStep(SAID("missing", "missing", home), false, (one) => isPutAway(list, host, one));
  assert.equal(step("1-1"), null);
  for (const [home, host] of [
    ["1-2", "h"],
    ["1-1", "other"],
    [null, "h"],
  ] as const)
    assert.notEqual(step(home, host), null);
  assert.equal(withPutAway(list, "h", "1-1"), list, "once is enough");
  for (let i = 0; i < MAX_SIGN_IN_PUT_AWAY; i++) list = withPutAway(list, "h", `2-${i}`);
  assert.deepEqual([list.length, isPutAway(list, "h", "1-1")], [MAX_SIGN_IN_PUT_AWAY, false]);
  assert.deepEqual(deviceValue({ signInPutAway: [...list.slice(1), { host: 1 }] }, "signInPutAway"), list.slice(1));
  assert.deepEqual(deviceValue({ signInPutAway: "x" }, "signInPutAway"), []);
});
