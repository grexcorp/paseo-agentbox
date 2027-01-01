// Invariants OS5 and LW7 with a real rootless Podman, outside box mode: Claude Code closes its folder of all chats at each
// start of its process, so the daemon user can't read a chat any more; the own starter's round opens it while a session
// runs, and the open of a chat that goes on opens it once more, also in a box that stands still, which it starts. The image
// is a stand-in for the plugin's. Fails, never skips, without Podman. Not part of `npm test`: `npm run test:box-mode`, and
// CI's job `box-mode-tests`.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { accessSync, constants, readFileSync } from "node:fs";
import { join } from "node:path";
import { ownImageName } from "../../server/box-image";
import { Boxes } from "../../server/boxes";
import { transcriptsInBox, transcriptsSlug } from "../../server/built-in-boxes";
import { Lifetime } from "../../server/lifetime";
import { OWN_STARTER_SOURCE, ownStarterWrap } from "../../server/own-starter";
import { containerName } from "../../server/podman-boxes";
import { NO_UNIT } from "../box-fixtures";
import { until } from "../harness";
import { tempDir } from "../temp-dir";
import { sh } from "./daemon";
import { buildStandIn, madeBox, removeAll } from "./made-box";

const NAME = `chats-${process.pid}`;
/** The stand-in's tag, one of this run's own in the form `podmanRunArgv` takes. */
const IMAGE = ownImageName(`chats ${process.pid}`);
let base = "";

before(() => {
  base = tempDir("chats-");
  buildStandIn(base, IMAGE);
});

after(() => removeAll(base, IMAGE, [NAME]));

test("OS5 LW7 with a real Podman: a chat whose folder Claude Code closed is readable for the daemon user again, by the round of a running session and by the open of a closed chat, in a running box and in a stopped one, and no other project's is", async () => {
  const { data, daemonEnv, profile, project, state, log, said, inBox } = await madeBox(base, NAME, IMAGE);
  const transcripts = transcriptsInBox(project)!;
  const chats = "/home/node/.claude/projects";
  // What Claude Code leaves: its folder of all chats closed, and a new chat's file closed too.
  const closes = `umask 077; mkdir -p ${chats}/-other; echo '{}' > ${chats}/-other/chat.jsonl; echo '{}' > ${transcripts}/chat.jsonl; chmod 700 ${chats}; chmod 600 ${transcripts}/chat.jsonl`;
  const top = join(state, "home", ".claude", "projects");
  const reads = (...path: string[]) => {
    try {
      accessSync(join(top, ...path), constants.R_OK);
      return true;
    } catch (error) {
      assert.equal((error as NodeJS.ErrnoException).code, "EACCES");
      return false;
    }
  };
  const chat = [transcriptsSlug(project), "chat.jsonl"];
  const opened = () => {
    assert.ok(reads(...chat), `the chat is readable\n${said()}`);
    assert.equal(readFileSync(join(top, ...chat), "utf8"), "{}\n");
    assert.ok(!reads("-other"), "another project's folder stays closed");
  };

  // The round of the own starter, in a session that closes the folder as it starts.
  const script = join(base, "own-starter.mjs");
  await data.write(script, OWN_STARTER_SOURCE, 0o600);
  const podman = sh("sh", ["-c", "command -v podman"]).trim();
  const wrap = ownStarterWrap({
    node: process.execPath,
    script,
    podman,
    startThrough: [],
    box: NAME,
    state,
    workdir: project,
    env: [],
    transcripts,
    containerHost: false,
  });
  const session = spawn(wrap[0]!, [...wrap.slice(1), "sh", "-c", `${closes}; echo closed; sleep 120`], {
    env: daemonEnv,
    stdio: ["ignore", "pipe", "inherit"],
  });
  const over = new Promise((resolve) => session.once("exit", resolve));
  let printed = "";
  session.stdout.setEncoding("utf8").on("data", (text: string) => (printed += text));
  try {
    await until(() => printed.includes("closed"), "the session has closed the folder", { timeoutMs: 60_000 });
    await until(() => reads(...chat), "the round opens the chat", { timeoutMs: 30_000 });
    opened();
  } finally {
    session.kill("SIGTERM");
    await over;
  }

  const boxes = new Boxes({
    data,
    daemonEnv,
    profile,
    lifetime: new Lifetime(),
    caFile: async () => null,
    log,
    cgroup: async () => NO_UNIT,
  });
  const open = (starts: boolean) => boxes.openChats("agent.open.before", NAME, transcripts, starts);
  inBox(closes);
  assert.ok(!reads(...chat), "closed again, with no session to open it");
  await open(false);
  opened();

  inBox(closes);
  sh("podman", ["stop", "--time=0", containerName(NAME)]);
  await open(false);
  assert.ok(!reads(...chat), "a chat only read starts no box");
  await open(true);
  opened();
  assert.equal(sh("podman", ["inspect", "--format", "{{.State.Status}}", containerName(NAME)]).trim(), "running");
  await boxes.settled();
});
