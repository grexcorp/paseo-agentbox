// Invariant B46 with a real rootless Podman: a snapshot of a box's folders is taken and brought back by the throwaway
// container `podmanSnapshotsArgv` starts, also while the box stands still; it has no more than the box, and nothing of it
// is left but the box's own volume, which goes with the box's data. The image is a stand-in for the plugin's. Fails, never
// skips, without Podman. Not part of `npm test`: `npm run test:box-mode`, and CI's job `box-mode-tests`.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ownImageName } from "../../server/box-image";
import { Lifetime } from "../../server/lifetime";
import { containerName } from "../../server/podman-boxes";
import { BoxSnapshots } from "../../server/snapshots";
import { tempDir } from "../temp-dir";
import { sh } from "./daemon";
import { buildStandIn, LIMIT_MS, madeBox, removeAll } from "./made-box";

const NAME = `b46-${process.pid}`;
/** The stand-in's tag, one of this run's own in the form `podmanRunArgv` takes. */
const IMAGE = ownImageName(`b46 ${process.pid}`);
const VOLUME = `${containerName(NAME)}.snapshots`;
let base = "";

before(() => {
  base = tempDir("b46-");
  buildStandIn(base, IMAGE);
});

after(() => {
  removeAll(base, IMAGE, [NAME]);
  spawnSync("podman", ["volume", "rm", "--force", VOLUME]);
});

test("B46 with a real Podman: what the box deleted and changed comes back as the box's user had it, from a running box and a stopped one; a link leads to no file of the host's; they go with the box's data", async () => {
  const { boxes, command, project, log, said, inBox } = await madeBox(base, NAME, IMAGE);
  // The host's own file, beside the project folder: no box mounts it.
  writeFileSync(join(dirname(project), "secret"), "the host's");
  const snapshots = new BoxSnapshots({
    command,
    folders: (name) => boxes.snapshotFolders(name),
    inUse: async () => [],
    settings: async () => ({ on: false, gb: 1 }),
    lifetime: new Lifetime(),
    log,
  });
  /** Asks for a job and answers what there is once it ended well. */
  const does = async (ask: Record<string, unknown>) => {
    assert.deepEqual(await snapshots.ask({ box: NAME, ...ask }), { ok: true });
    await snapshots.settled();
    const answer = await snapshots.answer({ box: NAME });
    assert.ok(answer.ok && answer.last?.outcome.ok, `${JSON.stringify(answer)}\n${said()}`);
    return { ...answer, outcome: answer.last.outcome };
  };
  /** The project folder as the box has it: each entry with its rights and owner, and what the files hold. */
  const state = () =>
    inBox(
      `cd '${project}' && find . -mindepth 1 -printf '%p %y %m %u %l\\n' | sort && find . -type f -print0 | sort -z | xargs -0 cat | sha256sum`,
    );
  inBox(
    `cd '${project}' && mkdir -p src closed && head -c 3000000 /dev/urandom > src/big && echo one > src/a && chmod 600 src/a && ln -s ../secret out && echo x > closed/in && chmod 500 closed`,
  );
  const first = state();
  const chat = "/home/node/.claude/projects/p/chat.jsonl";
  inBox(`mkdir -p "$(dirname ${chat})" && echo '{}' > ${chat}`);
  const [shot] = (await does({ does: "take" })).shots!;
  assert.equal(shot!.unread, 0);
  assert.ok(shot!.files >= 4, String(shot!.files));

  inBox(
    `cd '${project}' && chmod 700 closed && rm -rf closed src/big out && echo two > src/a && echo new > made && rm ${chat}`,
  );
  const groups = ["project", "chats"];
  const { compared } = await does({ does: "compare", id: shot!.id });
  assert.deepEqual(compared?.groups, [
    { name: "project", back: 1, gone: 1, again: 3, folders: 1, stays: 0 },
    { name: "chats", back: 0, gone: 0, again: 1, folders: 0, stays: 0 },
  ]);
  const { outcome, shots } = await does({ does: "restore", id: shot!.id, groups });
  assert.deepEqual(outcome, { ok: true, done: { back: 1, gone: 1, again: 4, folders: 1, stays: 0 } });
  assert.equal(state(), first);
  assert.equal(inBox(`cat ${chat}`), "{}");
  // One of right before stays, with which that is undone; the host's own file is in none.
  assert.deepEqual(
    shots?.map(({ why }) => why),
    ["restore", "own"],
  );
  const kept = sh("podman", [
    "unshare",
    "sh",
    "-c",
    `cd "$(podman volume inspect --format '{{.Mountpoint}}' ${VOLUME})" && for f in $(find parts -type f); do gzip -dc $f; done | grep -c "the host's" || true`,
  ]);
  assert.equal(kept.trim(), "0");

  // The box stands still, and is no more started by it than anything of the container is left.
  assert.equal((await boxes.setState("stop", NAME, LIMIT_MS)).kind, "done");
  await does({ does: "restore", id: shots![0]!.id, groups: ["project"] });
  const listed = sh("podman", [
    "ps",
    "--all",
    "--format={{.Names}} {{.State}}",
    `--filter=name=${containerName(NAME)}`,
  ]);
  assert.equal(listed.trim(), `${containerName(NAME)} exited`);
  assert.equal((await boxes.setState("start", NAME, LIMIT_MS)).kind, "done");
  assert.equal(inBox(`cat '${project}/src/a' '${project}/made'`), "two\nnew");
  assert.ok(!said().includes("chat.jsonl") && !said().includes("src/"), said());

  const removed = await boxes.remove(NAME, true, LIMIT_MS);
  assert.equal(removed.kind, "done", said());
  assert.equal(spawnSync("podman", ["volume", "exists", VOLUME]).status, 1);
});
