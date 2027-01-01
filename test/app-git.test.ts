import { after, before, beforeEach, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { createPlugin } from "../server/plugin";
import { APP_GIT_MS, APP_GIT_REFUSED, APP_LOOK_MS, FETCH_EVERY_MS, FETCH_PAUSE_MAX_MS } from "../server/app-git";
import { BoxCommand, type WrappedCommand, type WrappedRunner } from "../server/box-command";
import { JOB_FILE } from "../server/box-lock";
import { BoxActions } from "../server/box-actions";
import { Boxes } from "../server/boxes";
import { BOX_HOMES_VAR, DATA_ROOTS_VAR, GIT_SOCKET_VAR } from "../server/host-profile";
import { forgetRefusedLogins } from "../server/infisical";
import { holderOf } from "../server/lock-reader.mjs";
import { OWN_STARTER_SENTENCES } from "../server/own-starter";
import { BOX_LABEL, containerName } from "../server/podman-boxes";
import { SharedRead } from "../server/shared-read";
import { OWN_CLIENT_AFTER_MS } from "../server/stop";
import { UNTRUSTED_KEY } from "../shared/settings";
import { closedStart } from "../shared/setup-checklist";
import { sayConnected } from "../client/connected";
import { workspace } from "./fake-host";
import { boundChecked, builtInEnv, createHarness, netGuardFixture, until } from "./harness";
import { manualClock, stopOnManualClock } from "./manual-clock";
import { MockInfisical } from "./mock-infisical";
import { tempDir } from "./temp-dir";

/*
 * The app's fetch, pull and push in box mode (server/app-git.ts), through the plugin's own socket: the plugin in box
 * mode with the stand-in for Podman, the fake Paseo host and the fake Infisical. What starts git in the box is a stand-in
 * the test ends (`Runs`); test/box-mode/git.test.ts has the real box.
 */

let mock: MockInfisical;
before(async () => {
  mock = await new MockInfisical().start();
});
after(() => mock.stop());
beforeEach(() => {
  forgetRefusedLogins();
  mock.services = [{ name: "test-b", hostPattern: "git.example.com", bundles: ["bundle-b"] }];
  mock.sessions = [];
  mock.failAll = null;
  mock.delays = {};
  mock.calls = [];
});

const BACKGROUND = "fetch --dry-run --porcelain --prune --no-recurse-submodules origin".split(" ");
const PUSH = ["push", "-u", "origin", "refs/heads/main"];

type RunEnd = Awaited<ReturnType<WrappedRunner>>;

/** How a run ends: git's own exit, 0 without output but for what is given, or another end. */
type Ending = Partial<Extract<RunEnd, { kind: "exit" }>> | Exclude<RunEnd, { kind: "exit" }>;

/** One start of git in the box, as `BoxCommand.wrapped` would get it. */
interface Run {
  spec: WrappedCommand;
  end: (over?: Ending) => void;
  ended: boolean;
}

/** A stand-in for `BoxCommand.wrapped`: each run stays until the test or its deadline ends it. */
function runner(auto: { end: Ending | null }) {
  const runs: Run[] = [];
  const start: WrappedRunner = (spec) => {
    let settle: (end: RunEnd) => void = () => undefined;
    const result = new Promise<RunEnd>((resolve) => (settle = resolve));
    const run: Run = {
      spec,
      ended: false,
      end: (over = {}) => {
        run.ended = true;
        settle({ kind: "exit", code: 0, signal: null, stdout: "", stderr: "", ...over } as RunEnd);
      },
    };
    spec.deadline.run(Infinity, () => result).catch(() => run.end({ kind: "timeout" }));
    runs.push(run);
    if (auto.end) run.end(auto.end);
    return result;
  };
  return { runs, start };
}

/** Runs the starter for real, without the program check, which refuses a Node in a folder others may write (CI's). */
const realStart: WrappedRunner = ({ program, argv, env }) =>
  new Promise((resolve) => {
    const { PATH, XDG_RUNTIME_DIR } = realStartEnv;
    const child = spawn(program, argv, { env: { PATH, XDG_RUNTIME_DIR, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += String(chunk)));
    child.stderr.on("data", (chunk) => (stderr += String(chunk)));
    child.on("close", (code, signal) => resolve({ kind: "exit", code, signal, stdout, stderr }));
  });
/** The daemon's variables `realStart` hands on, those of the plugin the test last made. */
let realStartEnv: NodeJS.ProcessEnv = {};

const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync("git", ["-C", cwd, "-c", "user.name=T", "-c", "user.email=t@example.com", ...args], {
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
};

/** The plugin in box mode, project prj-a in `<root>/projects/a` with its box `a`, workspace ws-a there. */
async function boxMode(
  t: TestContext,
  {
    box = true as boolean,
    state = "running",
    settings = {} as Record<string, unknown>,
    seen = true,
    auto = { end: {} } as Parameters<typeof runner>[0],
    real = false,
    netGuard = true,
  } = {},
) {
  const root = realpathSync(tempDir("av-git-"));
  const at = (...names: string[]) => join(root, ...names);
  const project = at("projects", "a");
  const worktrees = at("worktrees", "a");
  for (const dir of [project, at("projects", "b"), worktrees, at("homes"), at("bin"), at("elsewhere")])
    mkdirSync(dir, { recursive: true });
  git(project, "init", "-q", "-b", "main");
  git(project, "remote", "add", "origin", "https://git.example.com/a.git");
  symlinkSync("/usr/bin/git", at("bin", "git"));
  const base = builtInEnv();
  const socket = at("git.sock");
  const daemonEnv: NodeJS.ProcessEnv = {
    ...base,
    PATH: `${at("bin")}:${base.PATH}`,
    [DATA_ROOTS_VAR]: `${at("projects")}\n${at("worktrees")}\n`,
    [BOX_HOMES_VAR]: at("homes"),
    [GIT_SOCKET_VAR]: socket,
  };
  realStartEnv = daemonEnv;
  const h = createHarness({ infisicalUrl: mock.url, defaultServices: ["test-b"], ...settings });
  h.projects.set("prj-a", { projectId: "prj-a", name: "Alpha", rootPath: project });
  h.projects.set("prj-b", { projectId: "prj-b", name: "Beta", rootPath: at("projects", "b") });
  h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha", { cwd: project }));
  const data = join(h.dir, "data");
  const setState = (now: string) =>
    writeFileSync(
      join(base.XDG_RUNTIME_DIR ?? "", "podman-ps.json"),
      JSON.stringify([{ Names: [containerName("a")], Labels: { [BOX_LABEL]: "a" }, State: now, Image: "i" }]),
    );
  if (box) {
    mkdirSync(join(data, "boxes", "a"), { recursive: true });
    writeFileSync(join(data, "boxes", "a", "box.json"), JSON.stringify({ port: 47100, project, worktrees }));
    setState(state);
  }
  const logs: string[] = [];
  const manual = manualClock();
  const { runs, start } = runner(auto);
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv,
    log: boundChecked((m) => logs.push(m)),
    pruneIntervalMs: 60_000_000,
    dataDir: data,
    time: manual.clock,
    claudeProbe: async () => ({ status: 200, headers: {} }),
    netGuardPaths: netGuardFixture(netGuard),
    appGitRunner: real ? realStart : start,
  });
  t.after(() => stopOnManualClock(stop, manual.advance));
  if (seen) await h.rpc("agentbox.boxes", {});
  await until(() => spawnSync("test", ["-S", socket]).status === 0, "the socket is there");
  /** Sends one line and gives the connection and its answer (null when it closed without one). */
  const open = (line: string) => {
    const client = connect({ path: socket, allowHalfOpen: true });
    let text = "";
    client.setEncoding("utf8");
    client.on("data", (chunk: string) => (text += chunk));
    client.on("error", () => undefined);
    const answer = new Promise<{ code: number; stdout: string; stderr: string } | null>((resolve) =>
      client.on("close", () => resolve(text === "" ? null : JSON.parse(text))),
    );
    client.on("end", () => client.end());
    client.write(`${line}\n`);
    return { client, answer };
  };
  const call = (args: string[], cwd = project) => open(JSON.stringify({ cwd, args }));
  const click = async (args: string[] = ["pull"], cwd = project) => {
    const answer = await call(args, cwd).answer;
    assert.ok(answer, "an answer");
    return answer;
  };
  return {
    stop: () => stopOnManualClock(stop, manual.advance),
    h,
    logs,
    manual,
    runs,
    auto,
    at,
    project,
    worktrees,
    socket,
    data,
    setState,
    call,
    click,
    open,
    daemonEnv,
  };
}

const said = (sentence: string) => ({ code: 128, stdout: "", stderr: `Agentbox: ${sentence}\n` });
const revoked = () => until(() => mock.sessions.length > 0 && mock.activeSessions().length === 0, "the session ends");

test("the app's pull and push run in the project's box, each with a session of its own that ends with it, also in a worktree", async (t) => {
  const m = await boxMode(t, { auto: { end: { stdout: "out\n", stderr: "err\n" } } });
  assert.deepEqual(await m.click(["-c", "core.quotepath=false", "pull"]), {
    code: 0,
    stdout: "out\n",
    stderr: "err\n",
  });
  m.h.workspaces.set("ws-w", workspace("ws-w", "prj-a", "Alpha", { cwd: m.worktrees }));
  await m.click(PUSH, m.worktrees);
  assert.equal(mock.sessions.length, 2);
  await revoked();
  const [pull, push] = m.runs.map((r) => r.spec);
  assert.ok(pull && push);
  assert.equal(pull.argv[pull.argv.indexOf("--container") + 1], containerName("a"));
  // In English whatever the box's language is, as the sentences are told from git's text, and still in UTF-8.
  assert.deepEqual(pull.argv.slice(-6), ["env", "GIT_TERMINAL_PROMPT=0", "LC_ALL=C.UTF-8", "LANGUAGE=", "git", "pull"]);
  assert.deepEqual(push.argv.slice(-5), ["git", ...PUSH]);
  assert.ok(pull.argv.includes(m.project) && push.argv.includes(m.worktrees), "each in its folder");
});

test("the app's git: the session's token is only in the starter's variables, never in an argument, the log or an answer", async (t) => {
  const m = await boxMode(t, { auto: { end: null } });
  const { answer } = m.call(PUSH);
  await until(() => m.runs.length === 1, "git starts");
  const token = mock.sessions[0]?.token ?? "";
  const [run] = m.runs;
  assert.ok(run && token);
  assert.ok(
    Object.values(run.spec.env).some((value) => value.includes(token)),
    "git has it",
  );
  assert.ok(!run.spec.argv.join("\n").includes(token));
  run.end({ code: 1, stdout: `a ${token}`, stderr: `fatal: http://x:${token}@proxy ${token}\n` });
  const got = await answer;
  assert.ok(got && !JSON.stringify(got).includes(token), JSON.stringify(got));
  assert.match(got.stderr, new RegExp(`^Agentbox: ${APP_GIT_REFUSED.failed}\nfatal: `));
  await revoked();
  assert.ok(!m.logs.join("\n").includes(token));
});

test("the app's git: a client that ends or goes away ends git and its session at once", async (t) => {
  const m = await boxMode(t, { auto: { end: null } });
  for (const [i, leave] of (["end", "destroy"] as const).entries()) {
    const { client, answer } = m.call(["pull"]);
    await until(() => m.runs.length === i + 1, "git starts");
    client[leave]();
    await until(() => m.runs[i]?.ended === true, `git ends: ${leave}`);
    await revoked();
    assert.equal(await answer, null);
  }
});

test("the app's git: a session that comes after its client has gone is revoked, and git never starts", async (t) => {
  const m = await boxMode(t);
  mock.delays = { "/api/v1/agent-vault/sessions": 300 };
  const { client } = m.call(["pull"]);
  await until(
    () => mock.calls.some((c) => c.method === "POST" && c.path === "/api/v1/agent-vault/sessions"),
    "a session is asked for",
  );
  client.destroy();
  await revoked();
  assert.equal(m.runs.length, 0);
});

test("the app's git: past its time limit, below Paseo's 120 s, git ends and a click gets a sentence", async (t) => {
  assert.ok(APP_GIT_MS < 120_000);
  const m = await boxMode(t, { auto: { end: null } });
  const { answer } = m.call(["pull"]);
  await until(() => m.runs.length === 1, "git starts");
  m.manual.advance(APP_GIT_MS);
  assert.deepEqual(await answer, said(APP_GIT_REFUSED.late));
  assert.equal(m.runs[0]?.ended, true);
  await revoked();
});

test("the app's git: a click that cannot run says why, and nothing starts", async (t) => {
  await t.test("another form", async (t) => {
    const m = await boxMode(t);
    for (const args of [
      ["clone", "x"],
      ["pull", "--rebase=merges"],
      ["ls-remote"],
      ["push", "--force", "origin", "main"],
    ])
      assert.deepEqual(await m.click(args), said(APP_GIT_REFUSED.form));
    for (const line of ["", "{}", "[]", "null", '{"cwd":"a","args":["pull"]}', '{"cwd":"/a","args":[1]}'])
      assert.deepEqual(await m.open(line).answer, said(APP_GIT_REFUSED.form), line);
    assert.equal(m.runs.length, 0);
  });
  await t.test("before the first hook or RPC", async (t) => {
    const m = await boxMode(t, { seen: false });
    assert.deepEqual(await m.click(), said(APP_GIT_REFUSED.starting));
    assert.deepEqual(await m.click(BACKGROUND), { code: 0, stdout: "", stderr: "" });
    assert.equal(m.runs.length, 0);
  });
  await t.test("no box", async (t) => {
    const m = await boxMode(t, { box: false });
    assert.deepEqual(await m.click(), said(APP_GIT_REFUSED.noBox));
    assert.equal(m.runs.length + mock.sessions.length, 0);
  });
  await t.test("the setup is not complete", async (t) => {
    const m = await boxMode(t, { netGuard: false });
    assert.equal((await m.click()).stderr, `${closedStart("Turn on box mode's network guard")}\n`);
    assert.equal(m.runs.length + mock.sessions.length, 0);
  });
  await t.test("Infisical does not answer", async (t) => {
    const m = await boxMode(t);
    mock.failAll = 503;
    const { code, stderr } = await m.click();
    assert.equal(code, 128);
    assert.match(stderr, /^Agentbox: .*Infisical /);
    assert.equal(m.runs.length, 0, "whatever 'block on failure' says");
  });
  await t.test("B296: the saved proxy is at localhost, which no box reaches", async (t) => {
    const m = await boxMode(t, { settings: { proxyUrl: "http://localhost:17323" } });
    const { code, stderr } = await m.click();
    assert.equal(code, 128);
    assert.match(stderr, /^Agentbox: .*No box reaches localhost/);
    assert.equal(m.runs.length, 0);
    await revoked();
  });
  await t.test("the box does not start", async (t) => {
    const m = await boxMode(t, { real: true });
    writeFileSync(join(m.daemonEnv.XDG_RUNTIME_DIR ?? "", "podman-fail"), "start\n");
    assert.deepEqual(await m.click(), { ...said(OWN_STARTER_SENTENCES.start), code: 1 });
    await revoked();
  });
  await t.test("the box's preview port is taken: the starter says it with the port, and no word of Git", async (t) => {
    const m = await boxMode(t, { real: true, state: "exited" });
    const dir = m.daemonEnv.XDG_RUNTIME_DIR ?? "";
    const box = { name: containerName("a"), state: "exited", ports: ["47100"] };
    writeFileSync(join(dir, "podman-containers"), `${JSON.stringify(box)}\n`);
    writeFileSync(join(dir, "podman-taken-ports"), "47100\n");
    assert.deepEqual(await m.click(), {
      ...said(OWN_STARTER_SENTENCES.portInUse.replace("<port>", "47100")),
      code: 1,
    });
    await revoked();
  });
  await t.test("git cannot start", async (t) => {
    const m = await boxMode(t, { auto: { end: { kind: "cannotStart", code: "ENOENT" } } });
    assert.deepEqual(await m.click(), said(APP_GIT_REFUSED.cannotRun));
    assert.ok(m.logs.some((l) => l.includes("did not start: cannotStart")));
    await revoked();
  });
});

test("the app's git: after a restart of the plugin, a click and the background fetch run once an app is connected, without the Boxes tab", async (t) => {
  const m = await boxMode(t, { seen: false });
  assert.deepEqual(await m.click(), said(APP_GIT_REFUSED.starting));
  // What the app runs by itself as it connects, and again once the plugin has restarted.
  sayConnected({
    subscribe: ({ name }, input) => {
      m.h.subscribe(name, input);
      return Object.assign(() => undefined, { ready: Promise.resolve(), release: () => Promise.resolve() });
    },
  });
  await m.click(BACKGROUND);
  assert.equal(m.runs.length, 1, "the background fetch runs");
  assert.equal((await m.click()).code, 0);
  assert.equal(m.runs.length, 2);
  await revoked();
});

test("the app's git: a click runs a minute after a restart with no app connected", async (t) => {
  const m = await boxMode(t, { seen: false });
  assert.deepEqual(await m.click(), said(APP_GIT_REFUSED.starting));
  m.manual.advance(OWN_CLIENT_AFTER_MS);
  assert.equal((await m.click()).code, 0);
  assert.equal(m.runs.length, 1);
  await revoked();
});

test("the app's word that it is connected ends with the plugin in the app, and a host that refuses it is no error there", async () => {
  let released = 0;
  const handle = (ready: Promise<void>) =>
    Object.assign(() => void released++, { ready, release: () => Promise.resolve() });
  sayConnected({ subscribe: () => handle(Promise.resolve()) })();
  assert.equal(released, 1);
  // An unhandled rejection would fail this file.
  sayConnected({ subscribe: () => handle(Promise.reject(new Error("no subscription"))) })();
  await new Promise((resolve) => setImmediate(resolve));
});

test("the app's git: git's failure without access starts with what kept it from it", async (t) => {
  const fails = (host: string) => ({
    end: {
      code: 1,
      stderr: `fatal: unable to access 'https://${host}/a.git/': The requested URL returned error: 403\n`,
    },
  });
  const sentence = async (m: Awaited<ReturnType<typeof boxMode>>) => (await m.click()).stderr.split("\n")[0];
  await t.test("no bundle", async (t) => {
    const m = await boxMode(t, { settings: { defaultServices: [] }, auto: fails("git.example.com") });
    assert.equal(await sentence(m), `Agentbox: ${APP_GIT_REFUSED.noBundle}`);
    assert.equal(mock.sessions.length, 0);
  });
  await t.test("Infisical is not set up", async (t) => {
    const m = await boxMode(t, { settings: { infisicalUrl: "" }, auto: fails("git.example.com") });
    assert.equal(await sentence(m), `Agentbox: ${APP_GIT_REFUSED.notSetUp}`);
  });
  await t.test("after the wait for the box, and whatever a hook in the box prints", async (t) => {
    const { code, stderr } = fails("other.example.com").end;
    for (const first of [OWN_STARTER_SENTENCES.creating, "from a hook"]) {
      const m = await boxMode(t, { auto: { end: { code, stderr: `Agentbox: ${first}\n${stderr}` } } });
      assert.match((await sentence(m)) ?? "", /^Agentbox: other\.example\.com is in none/);
    }
  });
  await t.test("the address is in no bundle", async (t) => {
    const m = await boxMode(t, { auto: fails("other.example.com") });
    assert.match((await sentence(m)) ?? "", /^Agentbox: other\.example\.com is in none of this project's bundles/);
  });
  await t.test("git's own error", async (t) => {
    const m = await boxMode(t, { auto: fails("git.example.com") });
    assert.equal(await sentence(m), `Agentbox: ${APP_GIT_REFUSED.failed}`);
  });
});

/** What git (2.47) and curl say when the remote or the proxy before it refuses the access, each seen with a real one. */
const NO_ACCESS = [
  "fatal: could not read Username for 'https://git.example.com': terminal prompts disabled",
  "fatal: could not read Password for 'https://u@git.example.com': terminal prompts disabled",
  "fatal: Authentication failed for 'https://git.example.com/a.git/'",
  "fatal: unable to access 'https://git.example.com/a.git/': The requested URL returned error: 403",
  "fatal: unable to access 'https://git.example.com/a.git/': CONNECT tunnel failed, response 407",
  "fatal: unable to access 'https://git.example.com/a.git/': Received HTTP code 403 from proxy after CONNECT",
  "error: RPC failed; HTTP 403 curl 22 The requested URL returned error: 403\nfatal: the remote end hung up unexpectedly",
];
/** Failures that have nothing to do with the access. */
const OTHER_FAILURES = [
  "error: Your local changes to the following files would be overwritten by merge:\n\ta.txt\nAborting",
  "fatal: Not possible to fast-forward, aborting.",
  " ! [rejected]        HEAD -> main (fetch first)\nerror: failed to push some refs to 'https://git.example.com/a.git'",
  "fatal: unable to access 'https://git.example.com/a.git/': Could not resolve host: git.example.com",
  "fatal: unable to access 'https://git.example.com/a.git/': The requested URL returned error: 500",
  "fatal: repository 'https://git.example.com/a.git/' not found",
  "ssh: connect to host git.example.com port 22: Connection timed out\nfatal: Could not read from remote repository.",
];

test("the app's git: a sentence on the missing access comes only when git fails at the access", async (t) => {
  const { noBundle, notSetUp, untrusted, noWorkspace, failed } = APP_GIT_REFUSED;
  const noAccess = NO_ACCESS[0] ?? "";
  for (const [name, sentence, messages, settings, change] of [
    ["no bundle", noBundle, NO_ACCESS, { defaultServices: [] }, null],
    ["Infisical is not set up", notSetUp, [noAccess], { infisicalUrl: "" }, null],
    ["untrusted", untrusted, [noAccess], {}, { metadata: { [UNTRUSTED_KEY]: true } }],
    ["no workspace", noWorkspace, [noAccess], {}, { cwd: "/elsewhere" }],
  ] as const) {
    await t.test(name, async (t) => {
      const m = await boxMode(t, { settings });
      if (change) m.h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha", { cwd: m.project, ...change }));
      const says = async (stderr: string, first: string) => {
        m.auto.end = { code: 1, stderr: `${stderr}\n` };
        assert.equal((await m.click()).stderr, `Agentbox: ${first}\n${stderr}\n`);
      };
      for (const message of messages) await says(message, sentence);
      for (const message of OTHER_FAILURES) await says(message, failed);
      assert.equal(mock.sessions.length, 0);
    });
  }
  await t.test("with a session, an address in no bundle", async (t) => {
    const m = await boxMode(t);
    const first = async (stderr: string) => {
      m.auto.end = { code: 1, stderr: `${stderr}\n` };
      return (await m.click()).stderr.split("\n")[0] ?? "";
    };
    for (const message of NO_ACCESS.slice(0, -1))
      assert.match(
        await first(message.replaceAll("git.example.com", "other.example.com")),
        /^Agentbox: other\.example\.com is in none of this project's bundles/,
      );
    for (const message of OTHER_FAILURES)
      assert.equal(await first(message.replaceAll("git.example.com", "other.example.com")), `Agentbox: ${failed}`);
  });
});

test("the app's git: a remote over SSH without access gets the sentence that the project's access does not apply there", async (t) => {
  for (const [name, settings] of [
    ["with a session", {}],
    ["without one", { defaultServices: [] }],
  ] as const) {
    await t.test(name, async (t) => {
      const m = await boxMode(t, { settings });
      for (const stderr of [
        // ssh ends its lines with \r\n.
        "git@git.example.com: Permission denied (publickey,password).\r\nfatal: Could not read from remote repository.\n",
        "Host key verification failed.\r\nfatal: Could not read from remote repository.\n",
        // The built-in box image has no ssh.
        "error: cannot run ssh: No such file or directory\nfatal: unable to fork\n",
        "ssh -i key: 1: ssh: not found\nfatal: Could not read from remote repository.\n",
      ]) {
        m.auto.end = { code: 128, stderr };
        assert.equal((await m.click()).stderr, `Agentbox: ${APP_GIT_REFUSED.ssh}\n${stderr}`);
      }
      // What a server prints comes behind "remote: ", and a path that is no repository is no SSH.
      for (const stderr of [
        "remote: git@git.example.com: Permission denied (publickey).\nfatal: the remote end hung up unexpectedly\n",
        "fatal: '/nope' does not appear to be a git repository\nfatal: Could not read from remote repository.\n",
        // A hook's own ssh, whatever the remote is.
        ".git/hooks/pre-push: 2: ssh: not found\nerror: failed to push some refs to 'https://git.example.com/a.git'\n",
        "git@h.example.com: Permission denied (publickey).\r\nerror: failed to push some refs to 'https://git.example.com/a.git'\n",
      ]) {
        m.auto.end = { code: 128, stderr };
        assert.equal((await m.click()).stderr, `Agentbox: ${APP_GIT_REFUSED.failed}\n${stderr}`);
      }
    });
  }
});

test("the app's git: an untrusted workspace, or a folder without one, gets no session", async (t) => {
  const failing = { end: { code: 1, stderr: `${NO_ACCESS[0]}\n` } };
  await t.test("untrusted, also when a trusted one has the same folder", async (t) => {
    const m = await boxMode(t, { auto: failing });
    const metadata = { [UNTRUSTED_KEY]: true };
    m.h.workspaces.set("ws-u", workspace("ws-u", "prj-a", "Alpha", { cwd: m.project, metadata }));
    assert.match((await m.click()).stderr, new RegExp(`^Agentbox: ${APP_GIT_REFUSED.untrusted}\n`));
    assert.equal(mock.sessions.length, 0);
    assert.equal(m.runs.length, 1, "git runs, without access");
  });
  await t.test("untrusted in the background, of another project or around the folder", async (t) => {
    const metadata = { [UNTRUSTED_KEY]: true };
    for (const [projectId, up, background] of [
      ["prj-a", false, true],
      ["prj-b", false, false],
      ["prj-b", true, false],
    ] as const) {
      const m = await boxMode(t, { auto: failing });
      const cwd = up ? m.at("projects") : m.project;
      m.h.workspaces.set("ws-u", workspace("ws-u", projectId, "Other", { cwd, metadata, background }));
      assert.match((await m.click()).stderr, new RegExp(`^Agentbox: ${APP_GIT_REFUSED.untrusted}\n`));
      assert.equal(mock.sessions.length, 0);
    }
  });
  await t.test("no workspace", async (t) => {
    const m = await boxMode(t, { auto: failing });
    m.h.workspaces.set("ws-a", workspace("ws-a", "prj-b", "Beta", { cwd: m.at("projects", "b") }));
    assert.match((await m.click()).stderr, new RegExp(`^Agentbox: ${APP_GIT_REFUSED.noWorkspace}\n`));
    assert.equal(mock.sessions.length, 0);
  });
});

test("the app's git: a workspace where something happens between two pages of Paseo's list is found all the same", async (t) => {
  /** Between the first page and the second, something happens in the workspace `id`. */
  const active = (m: Awaited<ReturnType<typeof boxMode>>, id: string) => {
    let pages = 0;
    m.h.paced.by = async ({ op }) => {
      if (op === "workspaces.list" && ++pages === 2) m.h.workspaces.get(id)!.activeAt = 3;
    };
    return () => assert.ok(pages >= 2, "the list came in pages");
  };
  await t.test("an untrusted one: no session", async (t) => {
    const m = await boxMode(t, { auto: { end: { code: 1, stderr: `${NO_ACCESS[0]}\n` } } });
    m.h.workspaces.get("ws-a")!.activeAt = 2;
    const metadata = { [UNTRUSTED_KEY]: true };
    m.h.workspaces.set("ws-u", workspace("ws-u", "prj-a", "Alpha", { cwd: m.project, metadata, activeAt: 1 }));
    const inPages = active(m, "ws-u");
    assert.match((await m.click()).stderr, new RegExp(`^Agentbox: ${APP_GIT_REFUSED.untrusted}\n`));
    assert.equal(mock.sessions.length, 0);
    inPages();
  });
  await t.test("the project's own: a session", async (t) => {
    const m = await boxMode(t);
    m.h.workspaces.get("ws-a")!.activeAt = 1;
    const cwd = m.at("projects", "b");
    // Before the project's own in either order.
    m.h.workspaces.set("ws-0", workspace("ws-0", "prj-0", "Other", { cwd, activeAt: 2 }));
    const inPages = active(m, "ws-a");
    assert.equal((await m.click()).code, 0);
    assert.equal(mock.sessions.length, 1);
    inPages();
  });
});

test("the app's git: a list of workspaces that doesn't end or can't be read gives no session, and the answer says so", async (t) => {
  type List = Awaited<ReturnType<typeof boxMode>>["h"]["paseo"]["workspaces"]["list"];
  for (const [name, broken] of [
    [
      "it says there is more without saying where",
      (list) => async (options) => {
        const answer = await list(options);
        return { ...answer, pageInfo: { ...answer.pageInfo, hasMore: true, nextCursor: null } };
      },
    ],
    ["Paseo's call fails", () => () => Promise.reject(new Error("no list"))],
  ] as const satisfies readonly (readonly [string, (list: List) => List])[]) {
    await t.test(name, async (t) => {
      const m = await boxMode(t, { auto: { end: { code: 1, stderr: `${NO_ACCESS[0]}\n` } } });
      const { workspaces } = m.h.paseo;
      workspaces.list = broken(workspaces.list.bind(workspaces));
      assert.match((await m.click()).stderr, new RegExp(`^Agentbox: ${APP_GIT_REFUSED.unknownWorkspace}\n`));
      assert.equal(mock.sessions.length, 0, "an untrusted workspace may be on the rest");
    });
  }
});

test("the app's git: a folder outside, a link out and a gitdir: into another project never reach that project's box", async (t) => {
  const m = await boxMode(t);
  // Of project b, without a box, and of no project: each names project a, by its .git, or is a link out of a.
  writeFileSync(m.at("projects", "b", ".git"), `gitdir: ${m.project}/.git\n`);
  writeFileSync(m.at("elsewhere", ".git"), `gitdir: ${m.project}/.git\n`);
  symlinkSync(m.at("elsewhere"), join(m.project, "out"));
  assert.deepEqual(await m.click(["pull"], m.at("projects", "b")), said(APP_GIT_REFUSED.noBox));
  for (const cwd of [m.at("elsewhere"), join(m.project, "out"), `${m.project}/../a2`, `${m.project}-x`, "/"])
    assert.deepEqual(await m.click(["pull"], cwd), said(APP_GIT_REFUSED.noProject), cwd);
  assert.equal(m.runs.length + mock.sessions.length, 0);
  // A link into the project is that folder.
  symlinkSync(m.project, m.at("elsewhere", "in"));
  assert.equal((await m.click(["pull"], m.at("elsewhere", "in"))).code, 0);
});

test("the background fetch runs for real at most every 15 minutes, in between empty; pull and push never wait for it", async (t) => {
  const m = await boxMode(t, { auto: { end: { stdout: "from the box" } } });
  const empty = { code: 0, stdout: "", stderr: "" };
  for (let i = 0; i < 5; i++) {
    assert.deepEqual(await m.click(BACKGROUND), empty);
    m.manual.advance(FETCH_EVERY_MS / 5 - 1);
  }
  assert.equal(mock.sessions.length, 1);
  assert.deepEqual(m.runs[0]?.spec.argv.slice(-5), [
    "fetch",
    "--no-write-fetch-head",
    "--prune",
    "--no-recurse-submodules",
    "origin",
  ]);
  await m.click();
  await m.click(PUSH);
  assert.equal(mock.sessions.length, 3);
  m.manual.advance(5);
  await m.click(BACKGROUND);
  assert.equal(mock.sessions.length, 4);
});

test("the background fetch of each remote has a pace of its own, and one the repository doesn't have is not fetched", async (t) => {
  const m = await boxMode(t);
  git(m.project, "remote", "add", "fork", "https://git.example.com/fork.git");
  const from = (remote: string) => m.click([...BACKGROUND.slice(0, -1), remote]);
  for (const remote of ["origin", "fork", "gone", "origin", "fork"])
    assert.deepEqual(await from(remote), { code: 0, stdout: "", stderr: "" });
  assert.deepEqual(
    m.runs.map(({ spec }) => spec.argv.at(-1)),
    ["origin", "fork"],
  );
});

test("B48: only the background fetch runs in the box as one of Paseo's own, which keeps no idle box from its stop; a pull or push is a use, and in a box that is being stopped nothing is fetched", async (t) => {
  const m = await boxMode(t);
  const { fetch } = Boxes.prototype;
  const own: string[] = [];
  t.mock.method(Boxes.prototype, "fetch", function (this: Boxes, name: string, work: () => Promise<unknown>) {
    const runs = m.runs.length;
    return fetch.call(this, name, work).finally(() => own.push(`${name} ${m.runs.length - runs}`));
  });
  const used = t.mock.method(Boxes.prototype, "used");
  await m.click(BACKGROUND);
  assert.deepEqual([own, used.mock.callCount()], [["a 1"], 0]);
  await m.click();
  await m.click(PUSH);
  assert.equal(m.runs.length, 3);
  assert.deepEqual([own, used.mock.calls.map((call) => call.arguments)], [["a 1"], [["a"], ["a"]]]);
  // Its start would wait for the stop, and then start the box again.
  const stops = t.mock.method(BoxActions.prototype, "stops", () => true);
  m.manual.advance(FETCH_EVERY_MS);
  assert.equal((await m.click(BACKGROUND)).code, 0);
  assert.equal(m.runs.length, 3);
  stops.mock.restore();
  await m.click(BACKGROUND);
  assert.equal(m.runs.length, 4, "at once after it");
});

test("the background fetch pauses twice as long after each failure, up to an hour, says it once, and answers empty", async (t) => {
  const m = await boxMode(t, { auto: { end: { code: 1, stderr: "fatal: no\n" } } });
  const failures = () => m.logs.filter((l) => l.includes("background fetch")).length;
  const real = async () => {
    const was = m.runs.length;
    assert.deepEqual(await m.click(BACKGROUND), { code: 0, stdout: "", stderr: "" });
    return m.runs.length > was;
  };
  assert.equal(await real(), true);
  for (const pause of [2 * FETCH_EVERY_MS, FETCH_PAUSE_MAX_MS, FETCH_PAUSE_MAX_MS]) {
    m.manual.advance(pause - 1);
    assert.equal(await real(), false, `before ${pause}`);
    m.manual.advance(1);
    assert.equal(await real(), true, `after ${pause}`);
  }
  assert.equal(failures(), 1);
  m.auto.end = {};
  m.manual.advance(FETCH_PAUSE_MAX_MS);
  assert.equal(await real(), true);
  m.manual.advance(FETCH_EVERY_MS);
  assert.equal(await real(), true, "a success ends the longer pause");
});

test("the background fetch that runs into its time limit counts as a failure", async (t) => {
  const m = await boxMode(t, { auto: { end: null } });
  const { answer } = m.call(BACKGROUND);
  await until(() => m.runs.length === 1, "git starts");
  m.manual.advance(APP_GIT_MS);
  assert.deepEqual(await answer, { code: 0, stdout: "", stderr: "" });
  await until(() => m.logs.some((l) => l.includes("background fetch")), "it is said");
  m.manual.advance(FETCH_EVERY_MS);
  await m.click(BACKGROUND);
  assert.equal(m.runs.length, 1, "its pause doubled");
});

test("a background fetch the busy box refuses is no failure of the repository: no line in the log, and the next round fetches", async (t) => {
  const m = await boxMode(t, { real: true });
  // The mark of a Set Up Again under way, held by this process: the real starter refuses.
  const job = join(m.data, "boxes", "a", JOB_FILE);
  writeFileSync(job, holderOf(process.pid) ?? assert.fail("no start time"));
  assert.equal((await m.click()).stderr, `Agentbox: ${OWN_STARTER_SENTENCES.busy}\n`);
  assert.deepEqual(await m.click(BACKGROUND), { code: 0, stdout: "", stderr: "" });
  assert.equal(mock.sessions.length, 2, "the fetch was tried");
  assert.deepEqual(
    m.logs.filter((l) => l.includes("background fetch")),
    [],
  );
  rmSync(job);
  m.manual.advance(3 * 60_000);
  await m.click(BACKGROUND);
  assert.equal(mock.sessions.length, 3, "Paseo's next round fetches");
  await revoked();
});

test("the background fetch starts nothing for a stopped or missing box or a repository without a remote", async (t) => {
  for (const how of ["stopped", "missing", "no remote"]) {
    await t.test(how, async (t) => {
      const m = await boxMode(t, { box: how !== "missing", state: how === "stopped" ? "exited" : "running" });
      if (how === "no remote") git(m.project, "remote", "remove", "origin");
      assert.deepEqual(await m.click(BACKGROUND), { code: 0, stdout: "", stderr: "" });
      assert.equal(m.runs.length + mock.sessions.length, 0);
      if (how !== "stopped") return;
      assert.equal((await m.click()).code, 0, "a click starts it");
      assert.equal(m.runs.length, 1);
      m.setState("running");
      m.manual.advance(60_000);
      await m.click(BACKGROUND);
      assert.equal(m.runs.length, 2, "a round without a fetch starts no pause");
    });
  }
});

test("a background fetch in a repository without a remote looks for no project and no box", async (t) => {
  const m = await boxMode(t);
  const looks = t.mock.method(Boxes.prototype, "mounted");
  await m.click(BACKGROUND);
  assert.equal(looks.mock.callCount(), 1, "with a remote it does");
  git(m.project, "remote", "remove", "origin");
  assert.deepEqual(await m.click(BACKGROUND), { code: 0, stdout: "", stderr: "" });
  assert.equal(looks.mock.callCount(), 1);
  await m.click();
  assert.equal(looks.mock.callCount(), 2, "a click always does");
});

test("git commands that come at the same time share the look through all projects' boxes; each sees one that began after it", async (t) => {
  const m = await boxMode(t);
  const { mounted } = Boxes.prototype;
  const looks = t.mock.method(Boxes.prototype, "mounted");
  // The first look goes on until all calls are there.
  const arrived = t.mock.method(BoxCommand.prototype, "repoWithRemote");
  let goOn = () => {};
  const first = new Promise<void>((resolve) => (goOn = resolve));
  looks.mock.mockImplementationOnce(async function (this: Boxes, projects) {
    await first;
    return mounted.call(this, projects);
  });
  const calls = Array.from({ length: 12 }, () => m.click(BACKGROUND));
  await until(() => arrived.mock.callCount() === 12 && looks.mock.callCount() === 1, "all calls are there");
  await Promise.all(arrived.mock.calls.map((call) => call.result));
  goOn();
  for (const answer of await Promise.all(calls)) assert.deepEqual(answer, { code: 0, stdout: "", stderr: "" });
  assert.equal(looks.mock.callCount(), 2, "one more for the eleven that came while the first went on");
  await m.click();
  assert.equal(looks.mock.callCount(), 3, "a call on its own looks once");
});

test("a look through the projects' boxes that never ends is given up soon: a click behind it still runs, its own click says why it did not", async (t) => {
  const m = await boxMode(t);
  const looks = t.mock.method(Boxes.prototype, "mounted");
  const listed = t.mock.method(SharedRead.prototype, "latest");
  looks.mock.mockImplementationOnce(() => new Promise<never>(() => undefined));
  const held = m.call(["pull"]);
  await until(() => looks.mock.callCount() === 1, "it looks");
  const before = listed.mock.callCount();
  const next = m.call(["pull"]);
  await until(() => listed.mock.callCount() > before, "the next one waits for it");
  m.manual.advance(APP_LOOK_MS);
  assert.deepEqual(await held.answer, said(APP_GIT_REFUSED.noLook));
  assert.equal((await next.answer)?.code, 0);
  assert.equal(m.runs.length, 1);
});

test("a git command of the app that waits for another's look begins none once the plugin stops", async (t) => {
  const m = await boxMode(t);
  const looks = t.mock.method(Boxes.prototype, "mounted");
  const listed = t.mock.method(SharedRead.prototype, "latest");
  let goOn = () => {};
  const first = new Promise<[]>((resolve) => (goOn = () => resolve([])));
  looks.mock.mockImplementationOnce(() => first);
  const calls = [m.call(["pull"])];
  await until(() => looks.mock.callCount() === 1, "it looks");
  const before = listed.mock.callCount();
  calls.push(m.call(["pull"]));
  await until(() => listed.mock.callCount() > before, "the next one waits for it");
  await m.stop();
  goOn();
  await Promise.all(calls.map(({ answer }) => answer));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(looks.mock.callCount(), 1);
});

test("one git command of the app at a time per project, a click before the background fetch", async (t) => {
  const m = await boxMode(t, { auto: { end: null } });
  const background = m.call(BACKGROUND);
  await until(() => m.runs.length === 1, "the background fetch starts");
  const pull = m.call(["pull"]);
  await until(() => m.runs.length === 2, "the click ends it and starts");
  assert.equal(m.runs[0]?.ended, true);
  assert.deepEqual(await background.answer, { code: 0, stdout: "", stderr: "" });
  assert.ok(!m.logs.some((l) => l.includes("background fetch")), "no failure of the repository");
  const push = m.call(PUSH);
  assert.deepEqual(await m.click(BACKGROUND), { code: 0, stdout: "", stderr: "" });
  assert.equal(m.runs.length, 2, "the second click waits, a background fetch is not made");
  m.runs[1]?.end();
  assert.equal((await pull.answer)?.code, 0);
  await until(() => m.runs.length === 3, "the second click starts");
  m.runs[2]?.end();
  assert.equal((await push.answer)?.code, 0);
  // The fetch that was cut comes with Paseo's next round.
  m.manual.advance(3 * 60_000);
  m.call(BACKGROUND);
  await until(() => m.runs.length === 4, "the next round fetches");
});

test("a box action ends the background fetch in its box first, which nobody could close", async (t) => {
  const m = await boxMode(t, { auto: { end: null } });
  const { answer } = m.call(BACKGROUND);
  await until(() => m.runs.length === 1, "the background fetch starts");
  await m.h.rpc("agentbox.boxes.action", { action: "stop", name: "b" });
  assert.equal(m.runs[0]?.ended, false, "another box's action leaves it");
  await m.h.rpc("agentbox.boxes.action", { action: "stop", name: "a" });
  assert.equal(m.runs[0]?.ended, true);
  assert.deepEqual(await answer, { code: 0, stdout: "", stderr: "" });
});

test("the git client of box mode's wrapper: its call runs the real starter, whose sentence comes back, and it gets no token", async (t) => {
  const m = await boxMode(t, { real: true });
  const client = spawn(process.execPath, [join(import.meta.dirname, "..", "box-mode", "git-client.mjs"), "pull"], {
    cwd: m.project,
    env: { [GIT_SOCKET_VAR]: m.socket },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  for (const stream of [client.stdout, client.stderr]) stream.on("data", (chunk) => (out += String(chunk)));
  const code = await new Promise((resolve) => client.on("close", resolve));
  // The stand-in for Podman has no network in the box to show, so the starter stops there.
  assert.equal(out, "Agentbox: the box has no network, so nothing starts. Restart it in the Boxes tab.\n");
  assert.equal(code, 1);
  await revoked();
});
