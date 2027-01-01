// The daemon's end after each step of *Create Box*, *Set Up Again*, *Update* and *Delete Box* (B30, B33, B40): the
// action runs once, and after each call of Podman and each change of a file the host is kept as it is then. On each of
// these hosts the plugin starts anew. No list of steps: what the action does is what is cut.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import defaultFs from "node:fs";
import fsPromises from "node:fs/promises";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
import { compileFunction } from "node:vm";
import { ATTACHMENT_FOLDERS } from "../server/attachment-folders";
import { ProgramAnswer, type RunResult } from "../server/box-command";
import { BOX_IMAGE } from "../server/box-image";
import { creationMark, JOB_FILE } from "../server/box-lock";
import { Boxes, boxStateFolder } from "../server/boxes";
import { RIGHTS_FILE, transcriptsSlug, type ProjectFolder } from "../server/built-in-boxes";
import { SWAP_FILE } from "../server/box-swap";
import { UPDATES_FILE } from "../server/box-updates";
import { DataFolder } from "../server/data-dir";
import { Lifetime } from "../server/lifetime";
import { holderOf, holds } from "../server/lock-reader.mjs";
import { outside } from "../server/log-text";
import { asideName, BOX_HOME, containerName } from "../server/podman-boxes";
import { NO_BOX, OTHER_PROJECTS_DATA, PODMAN_STEP_REFUSED, type BoxJob } from "../shared/box-actions";
import type { BoxUpdateInput } from "../shared/box-updates";
import { agreeToBuilds, NO_UNIT, nodeFolder, podmanFolder } from "./box-fixtures";
import { profileOf, until } from "./harness";
import { tempDir } from "./temp-dir";

const BOX = "web";
const OWN = "prj_own";
const OTHER = "prj_other";
/** A project of another name, for a box beside this one. */
const API = "prj_api";
/** What a lock file holds whose daemon is gone: no process has this pid. */
const GONE = "4194305 1";
/** What the stand-ins note of their starts: no part of the host. */
const NOTES = new Set(["podman-runs", "podman-upkeep"]);

type Entry = { path: string; mode: number; inode: string } & (
  { kind: "folder" } | { kind: "file"; content: Buffer } | { kind: "link"; target: string }
);

/** Runs `work` in the folder `path`, whose user gets the rights to list it for that long. */
function opened<T>(path: string, mode: number, work: () => T): T {
  if ((mode & 0o700) === 0o700) return work();
  fs.chmodSync(path, 0o700);
  try {
    return work();
  } finally {
    fs.chmodSync(path, mode);
  }
}

/** All that lies below `root`. */
function readHost(root: string, at = ""): Entry[] {
  const folder = join(root, at);
  return opened(folder, fs.lstatSync(folder).mode & 0o7777, () =>
    fs
      .readdirSync(folder)
      .sort()
      .flatMap((name): Entry[] => {
        const path = join(at, name);
        if (NOTES.has(name)) return [];
        const st = fs.lstatSync(join(root, path), { bigint: true });
        const entry = { path, mode: Number(st.mode & 0o7777n), inode: String(st.ino) };
        if (st.isSymbolicLink()) return [{ ...entry, kind: "link", target: fs.readlinkSync(join(root, path)) }];
        if (st.isDirectory()) return [{ ...entry, kind: "folder" }, ...readHost(root, path)];
        return [{ ...entry, kind: "file", content: fs.readFileSync(join(root, path)) }];
      }),
  );
}

function emptyFolder(folder: string): void {
  for (const name of fs.readdirSync(folder)) {
    const path = join(folder, name);
    if (fs.lstatSync(path).isDirectory()) {
      fs.chmodSync(path, 0o700);
      emptyFolder(path);
      fs.rmdirSync(path);
    } else fs.unlinkSync(path);
  }
}

/** A folder's inode in what the plugin notes of a box: by its key, as any other number can be some folder's inode too. */
const INODE = new RegExp(`(?<="(?:inode|${ATTACHMENT_FOLDERS.join("|")})":"?)\\d+`, "g");

/**
 * Puts the host `entries` back at `root`, its daemon gone: no lock file names a live process. What the plugin noted of a
 * folder by its inode names that folder's new one.
 */
function putBack(root: string, entries: readonly Entry[]): void {
  emptyFolder(root);
  const inodes = new Map<string, string>();
  for (const entry of entries) {
    const path = join(root, entry.path);
    if (entry.kind === "folder") fs.mkdirSync(path);
    else if (entry.kind === "link") fs.symlinkSync(entry.target, path);
    else fs.writeFileSync(path, entry.content);
    inodes.set(entry.inode, String(fs.lstatSync(path, { bigint: true }).ino));
  }
  const own = holderOf(process.pid)!;
  for (const entry of entries)
    if (entry.kind === "file" && entry.path.startsWith(join("data", "boxes"))) {
      const text = entry.content.toString("utf8");
      const now = text.replaceAll(own, GONE).replace(INODE, (inode) => inodes.get(inode) ?? inode);
      if (now !== text) fs.writeFileSync(join(root, entry.path), now);
    }
  // Last and from the deepest on, as a folder without its rights takes no entry.
  for (const entry of entries.toReversed()) if (entry.kind !== "link") fs.chmodSync(join(root, entry.path), entry.mode);
}

/** The host after a step. */
interface Cut {
  after: string;
  host: Entry[];
  /** Whether the step only began a file beside the one it is for: nothing reads that, it can only stand in the way. */
  beside: boolean;
  /** The call of Podman that came next, when it changed something. */
  under?: readonly string[];
}

/** Told of each change the plugin makes, once it is made; `half`: the file it had only begun to write. */
let changed: ((what: string, more?: { half?: string; podman?: readonly string[] }) => void) | null = null;

/** The calls that change files, by the module's own functions. */
const CHANGES = [
  "chmod",
  "mkdir",
  "open",
  "rename",
  "rm",
  "rmdir",
  "symlink",
  "unlink",
  "utimes",
  "writeFile",
] as const;
type Change = (...args: unknown[]) => Promise<unknown>;
let turn: Promise<unknown> = Promise.resolve();
const real = Object.fromEntries(CHANGES.map((name) => [name, fsPromises[name] as Change]));
for (const name of CHANGES)
  Object.assign(fsPromises, {
    [name]: (...args: unknown[]) => {
      if (changed === null) return real[name]!(...args);
      // One after the other, so nothing is halfway while the host is read.
      const done = turn.then(async () => {
        const what = `${name} ${String(args[0])}`;
        if (name === "writeFile") changed?.(`half of ${what}`, { half: String(args[0]) });
        const result = await real[name]!(...args);
        changed?.(what);
        return result;
      });
      turn = done.catch(() => undefined);
      return done;
    },
  });
const { rmSync: realRmSync } = defaultFs;
defaultFs.rmSync = (path, options) => {
  realRmSync(path, options);
  changed?.(`rmSync ${String(path)}`);
};
syncBuiltinESMExports();

/** The end of a program the stand-in runs as, by `process.exit`. */
class Exit {}

/**
 * The stand-in for Podman the other tests start (test/fixtures/podman.mjs), run in this process: here it is called some
 * thousand times, each a program's start otherwise.
 */
const standIn = compileFunction(
  fs
    .readFileSync(join(import.meta.dirname, "fixtures", "podman.mjs"), "utf8")
    .replace(/^#!.*/, "")
    .replaceAll(/^import (\{[^}]*\}) from ("[^"]+");$/gm, "const $1 = require($2);"),
  ["process", "require"],
) as (process: unknown, require: unknown) => void;
const require = createRequire(import.meta.url);

function podman(argv: readonly string[], env: NodeJS.ProcessEnv): Extract<RunResult, { ok: true }> {
  let [code, stdout, stderr] = [0, "", ""];
  const program = {
    argv: ["node", "podman", ...argv],
    env,
    pid: process.pid,
    execPath: process.execPath,
    cwd: () => "/",
    on: () => undefined,
    exit: (now: number) => {
      code = now;
      throw new Exit();
    },
    set exitCode(now: number) {
      code = now;
    },
    stdout: { write: (text: string) => (stdout += text) },
    stderr: { write: (text: string) => (stderr += text) },
  };
  try {
    standIn(program, require);
  } catch (error) {
    if (!(error instanceof Exit)) throw error;
  }
  return { ok: true, code, stdout, stderr };
}

interface Container {
  name: string;
  state: string;
  mounts: { Source: string; Destination: string }[];
  ports: string[];
}

/** A host with two projects whose folders are both named `web`, and what the plugin and the user do on it. */
function world() {
  // In memory where the host has it: the plugin waits for the disk at each file it writes.
  const root = tempDir("av-box-cut-", fs.existsSync("/dev/shm") ? "/dev/shm" : undefined);
  const run = join(root, "run");
  const paseoHome = join(root, "paseo");
  const homes = join(root, "box-homes");
  const projects: ProjectFolder[] = [
    { id: OWN, rootPath: join(root, "code", "own", BOX) },
    { id: OTHER, rootPath: join(root, "code", "other", BOX) },
    { id: API, rootPath: join(root, "code", "api") },
  ];
  const folder = (id: string) => projects.find((project) => project.id === id)!.rootPath;
  for (const dir of [
    run,
    homes,
    join(root, "home"),
    join(paseoHome, "uploads"),
    folder(OWN),
    folder(OTHER),
    folder(API),
  ])
    fs.mkdirSync(dir, { recursive: true });
  for (const project of projects) fs.writeFileSync(join(project.rootPath, "README.md"), project.id);
  fs.copyFileSync(join(import.meta.dirname, "fixtures/ca-a.pem"), join(root, "ca.pem"));
  fs.writeFileSync(join(run, "podman-images"), `${BOX_IMAGE}\n`);
  fs.writeFileSync(join(run, "podman-ps.json"), "live");
  fs.writeFileSync(join(run, "podman-strict"), "");
  const dataDir = join(root, "data");
  agreeToBuilds(dataDir);
  const state = boxStateFolder({ dir: dataDir }, BOX);

  /** The plugin started on the host as it is now. */
  const start = (boxMode: boolean) => {
    const home = boxMode ? paseoHome : join(root, "home");
    const daemonEnv: NodeJS.ProcessEnv = {
      PATH: `${podmanFolder()}:${nodeFolder()}`,
      XDG_RUNTIME_DIR: run,
      HOME: home,
      PASEO_HOME: paseoHome,
      ...(boxMode && {
        AGENTBOX_BOX_HOMES: homes,
        BOX_MODE_GIT_ROOTS: `${join(root, "code")}\n`,
        CONTAINER_HOST: `unix://${join(root, "podman.sock")}`,
      }),
    };
    const lifetime = new Lifetime();
    const logs: string[] = [];
    const boxes = new Boxes({
      data: new DataFolder(dataDir, { land: (write) => write() }),
      daemonEnv,
      profile: profileOf(daemonEnv),
      lifetime,
      caFile: async () => ({ path: join(root, "ca.pem"), fetched: false }),
      cgroup: async () => NO_UNIT,
      log: (line) => logs.push(line),
    });
    const verbs = new Set<string>();
    boxes.command.podman = async (argv) => {
      if (boxes.command.stopping) return { ok: false, kind: "stopped", reason: outside("stopped") };
      const told = changed;
      changed = null;
      const result = podman(argv, daemonEnv);
      changed = told;
      changed?.(`podman ${argv.join(" ")}`, { podman: argv });
      if (told !== null) verbs.add(argv[0]!);
      return result;
    };
    boxes.command.gitGlobal = async (key) =>
      new ProgramAnswer({ kind: "answer", answer: key === "user.name" ? "Ada Example" : "ada@example.com" });
    const list = async () => {
      await gate;
      return projects;
    };
    let gate = Promise.resolve();
    /** Resolves once nothing goes on any more, also no update the queue began by itself. */
    const quiet = () =>
      until(async () => {
        await boxes.settled();
        const { jobs, updates } = await boxes.answer();
        return jobs.every((job) => job.state !== "running") && updates?.waiting.length === 0;
      }, "the end of every job");
    /** Runs the action to its end: its job. */
    const act = async (request: Record<string, unknown>): Promise<BoxJob> => {
      assert.deepEqual(boxes.act({ name: BOX, ...request }, list), { ok: true });
      await quiet();
      const job = (await boxes.answer()).jobs.find(({ name }) => name === (request.name ?? BOX));
      assert.ok(job);
      return job;
    };
    const update = async (input: BoxUpdateInput) => {
      assert.deepEqual(await boxes.update(input), { ok: true });
      await quiet();
    };
    /** What *Create Box* asks for the project `id`: about a home no record gives to a project, when there is one. */
    const create = async (id: string, home: "takeOver" | "setAside" = "takeOver") => {
      const asks = (await boxes.answer()).homesWithoutRecord.some(({ name }) => name === BOX);
      return act({ action: "new", project: id, ...(asks ? { home } : {}) });
    };
    /**
     * A start in the project `id`: whether it may go into the box, whose container then runs. `meanwhile` happens once
     * the start has a creation begun, before that looks at anything.
     */
    const enters = async (id: string, meanwhile?: () => Promise<unknown>): Promise<boolean> => {
      const at = folder(id);
      const start = { box: BOX, folder: at, projectId: id, cwd: at, workdir: at, projects: list, forFile: false };
      let open = () => {};
      if (meanwhile !== undefined) gate = new Promise((resolve) => (open = resolve));
      const prepared = await boxes.prepareStart("test", start);
      await meanwhile?.();
      open();
      await quiet();
      const comes = prepared.ok && (await creationMark(state)) === "none";
      return comes && podman(["start", containerName(BOX)], daemonEnv).code === 0;
    };
    /** What the plugin does by itself at its start. */
    const begin = () => Promise.all([boxes.settleSwaps(), boxes.goOnUpdating()]);
    return {
      boxes,
      act,
      update,
      create,
      enters,
      begin,
      quiet,
      podman: (argv: readonly string[]) => podman(argv, daemonEnv),
      logs,
      verbs,
      home,
      end: () => lifetime.begin(),
    };
  };
  return {
    root,
    run,
    state,
    homes,
    start,
    folder,
    boxHome: (boxMode: boolean) => (boxMode ? join(homes, BOX) : join(state, "home")),
    containers: () =>
      fs.existsSync(join(run, "podman-containers"))
        ? fs
            .readFileSync(join(run, "podman-containers"), "utf8")
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line) as Container)
        : [],
  };
}
type World = ReturnType<typeof world>;
type Plugin = ReturnType<World["start"]>;

const chatIn = (home: string) => join(home, ".claude", "projects", "chats", "a.jsonl");
/** A chat in the home `home`. */
function chat(home: string): void {
  fs.mkdirSync(dirname(chatIn(home)), { recursive: true });
  fs.writeFileSync(chatIn(home), "the chat\n");
}

/** The Git identity the plugin gives a new home, and one a box's user set. */
const DAEMON_IDENTITY = '[user]\n\tname = "Ada Example"\n\temail = "ada@example.com"\n';
const OWN_IDENTITY = '[user]\n\tname = "Grace Example"\n';

/** The preview port in the box's record. */
const portIn = (w: World) => (JSON.parse(fs.readFileSync(join(w.state, "box.json"), "utf8")) as { port: number }).port;

/** What the box of the project `id` is once it is usable: one container, `state`; the home it mounts. */
function theBox(w: World, state: string, id = OWN): string {
  const containers = w.containers();
  assert.deepEqual(
    containers.map((c) => [c.name, c.state]),
    [[containerName(BOX), state]],
  );
  const mounts = new Map(containers[0]!.mounts.map(({ Source, Destination }) => [Destination, Source]));
  assert.equal(mounts.get(w.folder(id)), w.folder(id), "the project folder");
  const record = JSON.parse(fs.readFileSync(join(w.state, "box.json"), "utf8")) as { project: string };
  assert.equal(record.project, w.folder(id), "the box's record");
  assert.deepEqual([String(portIn(w))], containers[0]!.ports, "its preview port in the record");
  return mounts.get(BOX_HOME)!;
}

interface Scenario {
  name: string;
  boxMode: boolean;
  /** Makes the host the action begins on; without it an empty one. */
  before?: (w: World) => Promise<void>;
  /** The action, also the next try of it. */
  action: (p: Plugin) => Promise<BoxJob | undefined>;
  /** What becomes of the chats: they stay, there were none, or they go with the action. */
  chats: "stay" | "none" | "go";
  /** The box's state once the action is done; null: it is gone. */
  state: "running" | "exited" | null;
  /** Whether the action is *Create Box*, and what it then answers about a home without a record. */
  creates?: true;
  home?: "takeOver" | "setAside";
  /** The Git identity in the box's home, without it the daemon user's; null: none, as the home came without one. */
  identity?: string | null;
  /** The calls of Podman the action has to come to, or it is not the one meant. */
  podman: string[];
}

/** The box made, with a chat in it; `exited`: then stopped. */
const made =
  (boxMode: boolean, exited = false) =>
  async (w: World) => {
    const p = w.start(boxMode);
    assert.equal((await p.create(OWN)).state, "done", p.logs.join("\n"));
    chat(w.boxHome(boxMode));
    if (exited) assert.equal((await p.act({ action: "stop" })).state, "done");
    p.end();
  };

/** The box deleted, its home and record kept. */
const deleted = (boxMode: boolean) => async (w: World) => {
  await made(boxMode)(w);
  const p = w.start(boxMode);
  assert.equal((await p.act({ action: "rm" })).state, "done");
  p.end();
};

const newBox = (p: Plugin) => p.create(OWN);
const updateAll = async (p: Plugin) => {
  await p.update({ ask: "updateAll" });
  return undefined;
};

const SCENARIOS: Scenario[] = [false, true].flatMap((boxMode): Scenario[] => {
  const renewed = ["build", "stop", "rename", "run", "rm", "exec"];
  return [
    {
      boxMode,
      name: "Create Box, the image not built yet",
      before: async (w) => fs.rmSync(join(w.run, "podman-images")),
      action: newBox,
      creates: true,
      chats: "none",
      state: "running",
      podman: ["build", "run"],
    },
    {
      boxMode,
      name: "Create Box of a box deleted without its data",
      before: async (w) => {
        await deleted(boxMode)(w);
        fs.writeFileSync(join(w.boxHome(boxMode), ".gitconfig"), OWN_IDENTITY);
      },
      action: newBox,
      creates: true,
      chats: "stay",
      identity: OWN_IDENTITY,
      state: "running",
      podman: ["run"],
    },
    ...[false, true].map((exited): Scenario => ({
      boxMode,
      name: `Set Up Again of a box that ${exited ? "is stopped" : "runs"}`,
      before: made(boxMode, exited),
      action: (p) => p.act({ action: "renew" }),
      chats: "stay",
      state: exited ? "exited" : "running",
      podman: renewed,
    })),
    {
      boxMode,
      name: "Update All",
      before: made(boxMode),
      action: updateAll,
      chats: "stay",
      state: "running",
      podman: renewed,
    },
    {
      boxMode,
      name: "Delete Box",
      before: made(boxMode),
      action: (p) => p.act({ action: "rm" }),
      chats: "stay",
      state: null,
      podman: ["rm"],
    },
    {
      boxMode,
      name: "Delete Box with its data",
      before: made(boxMode),
      action: (p) => p.act({ action: "rm", data: true }),
      chats: "go",
      state: null,
      podman: ["rm", "volume"],
    },
  ];
});
/** The history links of the box's project folder and of a worktree in the daemon user's Claude projects folder in box mode. */
const historyNames = (w: World) => [transcriptsSlug(w.folder(OWN)), "-a-worktree"];
const historyOf = (w: World, name: string) => join(w.root, "paseo", ".claude", "projects", name);
/** Those links into the home the box had outside box mode, which is in its state folder. */
function linkOldHome(w: World): void {
  fs.mkdirSync(historyOf(w, ""), { recursive: true });
  for (const name of historyNames(w))
    fs.symlinkSync(join(w.boxHome(false), ".claude", "projects", name), historyOf(w, name));
}
/** The home the box had outside box mode is taken over: its container mounts it, or it was deleted. */
const TAKES_OVER: Scenario[] = [
  {
    name: "Set Up Again that takes over the home from outside box mode",
    boxMode: true,
    before: async (w) => {
      await made(false)(w);
      linkOldHome(w);
    },
    action: (p) => p.act({ action: "renew" }),
    chats: "stay",
    state: "running",
    podman: ["stop", "rename", "run", "rm"],
  },
  {
    name: "Create Box that takes over the home from outside box mode",
    boxMode: true,
    before: async (w) => {
      await deleted(false)(w);
      linkOldHome(w);
    },
    action: newBox,
    creates: true,
    chats: "stay",
    state: "running",
    podman: ["run"],
  },
];
SCENARIOS.push(...TAKES_OVER);
for (const home of ["takeOver", "setAside"] as const)
  SCENARIOS.push({
    name: `Create Box where a home without a record lies, ${home}`,
    boxMode: true,
    before: async (w) => chat(w.boxHome(true)),
    action: (p) => p.create(OWN, home),
    creates: true,
    home,
    chats: home === "takeOver" ? "stay" : "none",
    ...(home === "takeOver" ? { identity: null } : {}),
    state: "running",
    podman: ["run"],
  });

/** Runs `work` to its end: the host before it and after each step that changed something. */
async function stepsOf(w: World, work: () => Promise<void>): Promise<Cut[]> {
  const cuts: Cut[] = [];
  let [last, lastPlaced] = ["", ""];
  const keep: typeof changed = (after, { half, podman: call } = {}) => {
    let host = readHost(w.root);
    if (half !== undefined) {
      const path = half.slice(w.root.length + 1);
      const entry: Entry = { path, mode: 0o600, inode: "", kind: "file", content: Buffer.from("") };
      const at = host.findIndex((one) => one.path === path);
      host = at < 0 ? [...host, entry] : host.with(at, entry);
    }
    // A step that changed nothing leaves what the one before it left.
    const text = (entries: Entry[]) => JSON.stringify(entries.map((entry) => ({ ...entry, inode: "" })));
    const now = text(host);
    if (now === last) return;
    // The host as this call of Podman found it is the one of the step before.
    if (call !== undefined) cuts.at(-1)!.under = call;
    const placed = text(host.filter(({ path }) => !/\.[0-9a-f]{12}\.tmp$/.test(path)));
    cuts.push({ after: after.replaceAll(w.root, ""), beside: placed === lastPlaced, host });
    [last, lastPlaced] = [now, placed];
  };
  keep("nothing");
  changed = keep;
  try {
    await work();
  } finally {
    changed = null;
  }
  return cuts;
}

/** The cuts of the scenario's action. */
async function cutsOf(w: World, s: Scenario): Promise<Cut[]> {
  await s.before?.(w);
  const p = w.start(s.boxMode);
  await p.boxes.goOnUpdating();
  const cuts = await stepsOf(w, async () => {
    const job = await s.action(p);
    assert.ok(job === undefined || job.state === "done", p.logs.join("\n"));
  });
  p.end();
  for (const verb of s.podman)
    assert.ok(p.verbs.has(verb), `podman ${verb}, after: ${[...p.verbs].join(", ")}\n${p.logs.join("\n")}`);
  return cuts;
}

/** The chats and the Git identity in the home `home` the box mounts are what the scenario leaves of them. */
function homeAfter(s: Scenario, home: string): void {
  const git = join(home, ".gitconfig");
  const identity = fs.existsSync(git) ? fs.readFileSync(git, "utf8") : null;
  assert.equal(identity, s.identity === undefined ? DAEMON_IDENTITY : s.identity, "the Git identity");
  const there = fs.existsSync(chatIn(home));
  if (s.chats === "stay") assert.equal(fs.readFileSync(chatIn(home), "utf8"), "the chat\n", "the chats");
  if (s.chats === "none") assert.ok(!there, "no chats");
}

/** *Create Box*, with what the scenario answers about a home without a record. */
const createAgain = (s: Scenario, p: Plugin) => p.create(OWN, s.home);

/** One try: a start in the box or, where the tab shows none, *Create Box* and then the start. */
async function oneTry(w: World, s: Scenario, p: Plugin): Promise<void> {
  await p.begin();
  await p.quiet();
  if ((await p.boxes.answer()).homesWithoutRecord.length > 0) return;
  if (!(await p.enters(OWN))) {
    assert.deepEqual((await p.boxes.answer()).boxes, [], "the start is refused, and the tab shows a box");
    const job = await createAgain(s, p);
    assert.equal(job.state, "done", `ended ${job.reason}`);
    assert.ok(await p.enters(OWN), "the start is refused");
  }
  homeAfter(s, theBox(w, "running"));
}

/**
 * What ends an earlier cut and is itself cut off after each of its steps: the start that comes before the plugin has
 * ended it, and *Create Box* once Podman's call under way went on without the plugin.
 */
const ENDS: Record<string, (s: Scenario, p: Plugin, cut: Cut) => Promise<(() => Promise<void>) | null>> = {
  "a start that comes before the plugin has ended what was cut off": async (_s, p) => async () => {
    await p.enters(OWN, p.begin);
  },
  "Podman's call under way goes on, then Create Box": async (s, p, { under }) => {
    if (under === undefined) return null;
    await p.begin();
    await p.quiet();
    p.podman(under);
    if ((await p.boxes.answer()).boxes.length > 0) return null;
    return async () => {
      await createAgain(s, p);
    };
  },
};

/** Whether an *Update All* is under way by the queue's file. */
function updating(w: World): boolean {
  const file = join(w.root, "data", UPDATES_FILE);
  if (!fs.existsSync(file)) return false;
  const { run } = JSON.parse(fs.readFileSync(file, "utf8")) as { run: { phase: string } | null };
  return run !== null && run.phase !== "done";
}

const DELETES = "Delete Box with its data";
/** What is tried on the host after a cut, each on the host as the cut left it, with the plugin just started. */
const NEXT: Record<string, (w: World, s: Scenario, p: Plugin, cut: Cut) => Promise<void>> = {
  "a start in the box": async (w, s, p) => {
    await p.begin();
    await p.quiet();
    // The user is asked first what becomes of a home no record gives to a project.
    if ((await p.boxes.answer()).homesWithoutRecord.length > 0) await createAgain(s, p);
    assert.ok(await p.enters(OWN), "the start is refused");
    homeAfter(s, theBox(w, "running"));
  },
  // As Paseo starts its agents again right after its own start.
  "a start that comes before the plugin has ended what was cut off": async (w, s, p) => {
    if ((await p.boxes.answer()).homesWithoutRecord.length > 0) return;
    const asked = updating(w);
    assert.ok(await p.enters(OWN, p.begin), "the start is refused");
    homeAfter(s, theBox(w, "running"));
    if (!asked) return;
    const { boxes, updates } = await p.boxes.answer();
    const ended = [boxes[0]?.imageCurrent, updates?.run?.phase, updates?.run?.updated, updates?.failures];
    assert.deepEqual(ended, [true, "done", 1, []], "the update goes on after the start");
  },
  // Podman does not end with the daemon: what it had begun it ends all the same.
  "Podman's call under way goes on, then a start in the box": async (w, s, p, { under }) => {
    if (under === undefined) return;
    await p.begin();
    await p.quiet();
    if ((await p.boxes.answer()).homesWithoutRecord.length > 0) return;
    p.podman(under);
    if (!(await p.enters(OWN))) {
      // Podman put the old container aside only now: the tab shows no box, and *Create Box* has it back.
      assert.deepEqual((await p.boxes.answer()).boxes, []);
      const job = await createAgain(s, p);
      assert.equal(job.state, "done", `ended ${job.reason}`);
      assert.ok(await p.enters(OWN), "the start is refused");
    }
    homeAfter(s, theBox(w, "running"));
  },
  "the same again": async (w, s, p) => {
    await p.begin();
    await p.quiet();
    const listed = (await p.boxes.answer()).boxes.length > 0;
    // The tab offers *Create Box* only for a project without a box, everything else only for a box that is there.
    if (listed === (s.creates === true)) return;
    const job = await s.action(p);
    assert.ok(job === undefined || job.state === "done", `ended ${job?.state}, ${job?.reason}`);
    if (s.state === null) assert.deepEqual(w.containers(), []);
    else homeAfter(s, theBox(w, s.state));
  },
  "Set Up Again, or Create Box where there is none": async (w, s, p) => {
    await p.begin();
    await p.quiet();
    const listed = (await p.boxes.answer()).boxes[0];
    const job = await (listed === undefined ? createAgain(s, p) : p.act({ action: "renew" }));
    assert.equal(job.state, "done", `ended ${job.reason}`);
    const home = theBox(w, listed?.state === "exited" ? "exited" : "running");
    homeAfter(s, home);
    // What the cut left undone after the box ran.
    const history = transcriptsSlug(w.folder(OWN));
    const link = join(p.home, ".claude", "projects", history);
    assert.equal(fs.readlinkSync(link), join(home, ".claude", "projects", history), "Paseo finds the chats");
    assert.ok(!fs.existsSync(join(w.state, RIGHTS_FILE)), "the rights step ran");
  },
  [DELETES]: async (w, _s, p) => {
    await p.begin();
    await p.quiet();
    assert.equal((await p.act({ action: "rm", data: true })).state, "done");
    assert.deepEqual(w.containers(), []);
    assert.ok(!fs.existsSync(w.state), "the box's state folder");
    // What the user had put aside stays.
    const homes = fs.readdirSync(w.homes).filter((name) => !name.startsWith(`${BOX}.old-`));
    assert.deepEqual(homes, []);
    const links = join(p.home, ".claude", "projects");
    if (fs.existsSync(links)) assert.deepEqual(fs.readdirSync(links), []);
  },
  "the other project of its name": async (w, s, p) => {
    await p.begin();
    await p.quiet();
    if (fs.existsSync(join(w.state, "box.json"))) {
      assert.ok(!(await p.enters(OTHER)), "a start of another project gets the box");
      const job = await p.create(OTHER);
      assert.deepEqual([job.state, job.reason], ["failed", OTHER_PROJECTS_DATA]);
      assert.ok(await p.enters(OWN), "the own project's start is refused");
      homeAfter(s, theBox(w, "running"));
    } else if (!fs.existsSync(w.boxHome(s.boxMode))) {
      assert.equal((await p.create(OTHER)).state, "done");
      assert.ok(!fs.existsSync(chatIn(theBox(w, "running", OTHER))), "another project gets the chats");
    }
  },
};

for (const s of SCENARIOS)
  test(`B30 B33 B40${s.boxMode ? " box mode" : ""}: ${s.name}, cut off after any of its steps, leaves the project its home and a box that runs or comes back with one try`, async () => {
    const w = world();
    const cuts = await cutsOf(w, s);
    const failures: string[] = [];
    for (const cut of cuts)
      for (const [next, does] of Object.entries(NEXT)) {
        if (cut.beside && next !== DELETES) continue;
        putBack(w.root, cut.host);
        const p = w.start(s.boxMode);
        try {
          await does(w, s, p, cut);
          assert.equal(fs.readFileSync(join(w.folder(OWN), "README.md"), "utf8"), OWN);
          const job = join(w.state, JOB_FILE);
          assert.ok(!fs.existsSync(job) || !holds(fs.readFileSync(job, "utf8")), "a job holds the box");
        } catch (error) {
          failures.push(`cut after ${cut.after}, then ${next}: ${(error as Error).message}\n${p.logs.join("\n")}`);
        }
        p.end();
        await p.boxes.settled();
      }
    assert.deepEqual(failures, [], `${cuts.length} cuts`);
  });

for (const s of SCENARIOS.filter(({ state, creates }) => state !== null && creates !== true))
  test(`B30 B33 B40${s.boxMode ? " box mode" : ""}: ${s.name}, cut off after any of its steps, and what ends that cut off once more, leaves a box that comes back with one try`, async () => {
    const w = world();
    const failures: string[] = [];
    const seen = new Set<string>();
    const reached = new Set<string>();
    for (const cut of await cutsOf(w, s))
      for (const [by, ends] of Object.entries(ENDS)) {
        if (cut.beside) continue;
        putBack(w.root, cut.host);
        const p = w.start(s.boxMode);
        const work = await ends(s, p, cut);
        const again = work === null ? [] : await stepsOf(w, work);
        p.end();
        await p.boxes.settled();
        for (const second of again) {
          // Many first cuts lead to the same second one.
          const text = JSON.stringify(second.host.map((entry) => ({ ...entry, inode: "" })));
          if (second.beside || seen.has(text)) continue;
          seen.add(text);
          reached.add(by);
          putBack(w.root, second.host);
          const next = w.start(s.boxMode);
          try {
            await oneTry(w, s, next);
          } catch (error) {
            failures.push(
              `cut after ${cut.after}, then ${by}, cut after ${second.after}: ${(error as Error).message}\n${next.logs.join("\n")}`,
            );
          }
          next.end();
          await next.boxes.settled();
        }
      }
    assert.deepEqual(failures, [], `${seen.size} second cuts`);
    assert.deepEqual([...reached].sort(), Object.keys(ENDS).sort(), "what was cut a second time");
  });

/** The scenarios in which another program holds the box's preview port by now; the stopped box is the one that ran at it. */
const AT_A_TAKEN_PORT = SCENARIOS.filter(
  ({ state, chats, creates, name }) =>
    chats === "stay" && (state === "exited" || creates === true) && !name.includes("without a record"),
);
for (const s of AT_A_TAKEN_PORT)
  test(`B314 B30 B33${s.boxMode ? " box mode" : ""}: ${s.name} whose preview port is taken, cut off after any of its steps, leaves the record at the port the box has, and the next press says every new address`, async () => {
    const w = world();
    const taken = join(w.run, "podman-taken-ports");
    const cuts = await cutsOf(w, {
      ...s,
      before: async () => {
        await s.before?.(w);
        fs.writeFileSync(taken, "27500\n");
      },
    });
    const failures: string[] = [];
    let moves = 0;
    for (const cut of cuts)
      for (const goesOn of cut.under === undefined ? [false] : [false, true])
        for (const free of [false, true]) {
          if (cut.beside) continue;
          putBack(w.root, cut.host);
          if (free) fs.rmSync(taken);
          const p = w.start(s.boxMode);
          try {
            if (goesOn) p.podman(cut.under!);
            await p.begin();
            await p.quiet();
            const shown = (await p.boxes.answer()).boxes[0]?.preview ?? null;
            // Another box gets none of the ports this one has or may get back.
            const mine = w.containers().flatMap(({ ports }) => ports);
            assert.equal((await p.act({ action: "new", name: "api", project: API })).state, "done", "the other box");
            const others = w.containers().find(({ name }) => name === containerName("api"))!.ports;
            assert.ok(![...mine, String(portIn(w))].includes(others[0]!), `the other box gets ${others[0]}`);
            assert.equal((await p.act({ action: "rm", name: "api", data: true })).state, "done");
            const listed = (await p.boxes.answer()).boxes[0];
            const there = w.containers().find(({ name }) => name === containerName(BOX));
            if (listed !== undefined && !fs.existsSync(join(w.state, "creating"))) theBox(w, there!.state);
            const job = await (listed === undefined ? createAgain(s, p) : p.act({ action: "renew" }));
            assert.equal(job.state, "done", `ended ${job.reason}`);
            homeAfter(s, theBox(w, (listed?.state ?? "running") === "running" ? "running" : "exited"));
            const at = Number(w.containers()[0]!.ports[0]);
            if (!free) assert.notEqual(at, 27500);
            const row = /:(\d+)\/$/.exec(shown ?? "")?.[1];
            if (free) assert.equal(at, Number(row ?? 27500), "its free port");
            // Told by the job, but where the box's row showed it before.
            if (job.moved !== undefined) assert.deepEqual(job.moved, { from: 27500, to: at });
            else assert.ok([27500, Number(row)].includes(at), `${at}, shown ${shown}, and nobody is told`);
            if (job.moved !== undefined) moves++;
          } catch (error) {
            failures.push(
              `cut after ${cut.after}${goesOn ? ", which Podman ends" : ""}, the port ${free ? "free" : "taken"}: ${(error as Error).message}\n${p.logs.join("\n")}`,
            );
          }
          p.end();
          await p.boxes.settled();
        }
    assert.deepEqual(failures, [], `${cuts.length} cuts`);
    assert.ok(moves > 0);
  });

for (const s of TAKES_OVER)
  test(`B166 box mode: ${s.name}, cut off after any of its steps, leaves no moment without a history link, and the next start leads each to the home of the box`, async () => {
    const w = world();
    const failures: string[] = [];
    const history = (home: string) => historyNames(w).map((name) => join(home, ".claude", "projects", name));
    const links = () => historyNames(w).map((name) => fs.readlinkSync(historyOf(w, name)));
    for (const cut of await cutsOf(w, s)) {
      putBack(w.root, cut.host);
      const p = w.start(true);
      try {
        links();
        await p.begin();
        await p.quiet();
        assert.ok(await p.enters(OWN), "the start is refused");
        assert.deepEqual(links(), history(theBox(w, "running")));
      } catch (error) {
        failures.push(`cut after ${cut.after}: ${(error as Error).message}\n${p.logs.join("\n")}`);
      }
      p.end();
      await p.boxes.settled();
    }
    assert.deepEqual(failures, []);
  });

for (const s of TAKES_OVER)
  test(`B166 box mode: ${s.name}, cut off after any of its steps, and then several starts at once, lead each history link to the home of the box and never log that one stays`, async () => {
    const w = world();
    const failures: string[] = [];
    let old = 0;
    for (const cut of await cutsOf(w, s)) {
      putBack(w.root, cut.host);
      const p = w.start(true);
      const links = () => historyNames(w).map((name) => fs.readlinkSync(historyOf(w, name)));
      await p.begin();
      await p.quiet();
      if (links().some((link) => link.startsWith(w.boxHome(false)))) old++;
      try {
        const entered = await Promise.all([1, 2, 3, 4].map(() => p.enters(OWN)));
        assert.deepEqual(entered, [true, true, true, true], "a start is refused");
        const home = theBox(w, "running");
        assert.deepEqual(
          links(),
          historyNames(w).map((name) => join(home, ".claude", "projects", name)),
        );
        assert.deepEqual(
          p.logs.filter((line) => line.includes("its history links to its old home stay")),
          [],
        );
      } catch (error) {
        failures.push(`cut after ${cut.after}: ${(error as Error).message}`);
      }
      p.end();
      await p.boxes.settled();
    }
    assert.ok(old > 0, "a cut leaves a link to the old home");
    assert.deepEqual(failures, []);
  });

for (const boxMode of [false, true])
  test(`B29${boxMode ? " box mode" : ""}: Create Box of a box that ran puts no Git identity into a home its user emptied`, async () => {
    const w = world();
    await deleted(boxMode)(w);
    emptyFolder(w.boxHome(boxMode));
    const p = w.start(boxMode);
    assert.equal((await p.create(OWN)).state, "done", p.logs.join("\n"));
    assert.deepEqual(fs.readdirSync(theBox(w, "running")), []);
    p.end();
  });

for (const boxMode of [false, true])
  test(`B33${boxMode ? " box mode" : ""}: a shared box whose record and home are gone, but not its container, is set up again once a start without a project came, as setup.sh off says`, async () => {
    const w = world();
    const p = w.start(boxMode);
    const at = { folder: null, projectId: null, cwd: BOX_HOME, workdir: BOX_HOME };
    const begin = async () => {
      await p.boxes.prepareStart("test", { box: NO_BOX, ...at, projects: async () => [], forFile: false });
      await p.quiet();
      return (await p.boxes.answer()).jobs.find(({ name }) => name === NO_BOX)?.state;
    };
    assert.equal(await begin(), "done", p.logs.join("\n"));
    fs.rmSync(join(w.root, "data", "boxes", NO_BOX), { recursive: true });
    fs.rmSync(join(w.homes, NO_BOX), { recursive: true, force: true });
    assert.equal((await p.act({ action: "renew", name: NO_BOX })).state, "failed");
    assert.equal(await begin(), "failed");
    assert.equal((await p.act({ action: "renew", name: NO_BOX })).state, "done", p.logs.join("\n"));
    assert.deepEqual(
      w.containers().map(({ name, state }) => [name, state]),
      [[containerName(NO_BOX), "running"]],
    );
    p.end();
  });

/** The box of the project `OWN` stopped and put aside, as Podman leaves it when it ends a `rename` alone. */
async function putAside(w: World, boxMode: boolean): Promise<Plugin> {
  await made(boxMode, true)(w);
  const p = w.start(boxMode);
  assert.equal(p.podman(["rename", containerName(BOX), asideName(BOX)]).code, 0);
  return p;
}
/** The box of the project `OTHER`, with the container of `OWN`, whose box is gone, put aside under its name. */
async function besideAnother(w: World, boxMode: boolean): Promise<Plugin> {
  const p = await putAside(w, boxMode);
  fs.rmSync(w.state, { recursive: true });
  fs.rmSync(w.boxHome(boxMode), { recursive: true, force: true });
  assert.equal((await p.create(OTHER)).state, "done", p.logs.join("\n"));
  return p;
}
/** The box of the project `OWN` with a second container of its own put aside that no note tells of. */
async function besideItself(w: World, boxMode: boolean): Promise<void> {
  await made(boxMode)(w);
  const [box] = w.containers();
  const aside = { ...box, id: "b".repeat(64), name: asideName(BOX), state: "exited" };
  fs.appendFileSync(join(w.run, "podman-containers"), `${JSON.stringify(aside)}\n`);
}
/** Each container's name and the project folder it mounts. */
const whose = (w: World) =>
  w
    .containers()
    .map((c) => [c.name, [OWN, OTHER].find((id) => c.mounts.some(({ Source }) => Source === w.folder(id)))])
    .sort();

for (const boxMode of [false, true]) {
  const mode = boxMode ? " box mode" : "";
  for (const way of ["new", "renew"] as const)
    test(`B29 B30${mode}: another project's container put aside under the box's name never becomes the box (${way === "new" ? "Create Box" : "Set Up Again"})`, async () => {
      const w = world();
      const p = await besideAnother(w, boxMode);
      assert.equal(p.podman(["rm", "--force", containerName(BOX)]).code, 0);
      if (way === "renew") {
        // A run Podman refuses has *Set Up Again* look for a container to bring back.
        fs.writeFileSync(join(w.run, "podman-run-refuses"), "Error: refused");
        assert.equal((await p.act({ action: "renew" })).state, "refused");
        assert.deepEqual(whose(w), [[asideName(BOX), OWN]]);
        fs.rmSync(join(w.run, "podman-run-refuses"));
      }
      assert.equal((await p.create(OTHER)).state, "done", p.logs.join("\n"));
      assert.deepEqual(whose(w), [
        [containerName(BOX), OTHER],
        [asideName(BOX), OWN],
      ]);
      assert.match(p.logs.join("\n"), /put aside .* stays, as it mounts another project folder or home/);
      p.end();
    });

  test(`B30${mode}: a container put aside stays so while Podman does not say what it mounts, and Create Box ends with that`, async () => {
    const w = world();
    const p = await putAside(w, boxMode);
    fs.writeFileSync(join(w.run, "podman-fail"), "container\n");
    const job = await p.create(OWN);
    assert.deepEqual([job.state, job.reason], ["refused", PODMAN_STEP_REFUSED.look]);
    assert.deepEqual(whose(w), [[asideName(BOX), OWN]]);
    fs.rmSync(join(w.run, "podman-fail"));
    assert.equal((await p.create(OWN)).state, "done", p.logs.join("\n"));
    assert.deepEqual(whose(w), [[containerName(BOX), OWN]]);
    p.end();
  });

  test(`B29 B30 B33${mode}: Set Up Again and Delete Box leave another project's container put aside under the box's name, also cut off after any of their steps`, async () => {
    const another = [asideName(BOX), OWN];
    const box = [containerName(BOX), OTHER];
    for (const [what, request, there, ends, left] of [
      ["Set Up Again", { action: "renew" }, true, ["refused", PODMAN_STEP_REFUSED.setAside], [box, another]],
      ["Set Up Again without a container", { action: "renew" }, false, ["done", null], [box, another]],
      ["Delete Box", { action: "rm" }, true, ["done", null], [another]],
      ["Delete Box with data", { action: "rm", data: true }, true, ["done", null], [another]],
    ] as const) {
      const w = world();
      const p = await besideAnother(w, boxMode);
      if (!there) assert.equal(p.podman(["rm", "--force", containerName(BOX)]).code, 0);
      const cuts = await stepsOf(w, async () => {
        const job = await p.act(request);
        assert.deepEqual([job.state, job.reason], ends, `${what}\n${p.logs.join("\n")}`);
      });
      p.end();
      assert.deepEqual(whose(w), left, what);
      assert.equal(
        w.containers().find(({ name }) => name === containerName(BOX))?.state,
        left.length > 1 ? "running" : undefined,
        what,
      );
      if (there)
        assert.match(p.logs.join("\n"), /put aside .* stays, as it mounts another project folder or home/, what);
      for (const cut of cuts) {
        putBack(w.root, cut.host);
        const q = w.start(boxMode);
        await q.begin();
        await q.quiet();
        assert.deepEqual(whose(w).at(-1), another, `${what}, cut after ${cut.after}`);
        // Deleting it stays possible, also once its record is gone.
        assert.equal((await q.act({ action: "rm", data: true })).state, "done", q.logs.join("\n"));
        assert.deepEqual(whose(w), [another], `${what}, cut after ${cut.after}, then deleted`);
        q.end();
        await q.boxes.settled();
      }
    }
  });

  test(`B30${mode}: a swap whose note can't be read is ended without another project's container put aside under the box's name`, async () => {
    const w = world();
    const p = await besideAnother(w, boxMode);
    assert.equal((await p.act({ action: "stop" })).state, "done");
    p.end();
    const before = w.containers();
    fs.writeFileSync(join(w.state, SWAP_FILE), "{");
    const q = w.start(boxMode);
    await q.begin();
    assert.deepEqual(w.containers(), before);
    assert.ok(!fs.existsSync(join(w.state, SWAP_FILE)));
    assert.ok(await q.enters(OTHER), "the start is refused");
    q.end();
  });

  test(`B30 B33${mode}: the box's own container put aside goes with Set Up Again and Delete Box, with Delete Box also when its project folder, its record or the container beside it is gone`, async () => {
    const only = (w: World) => w.start(boxMode).podman(["rm", "--force", containerName(BOX)]);
    for (const [what, request, before] of [
      ["Set Up Again", { action: "renew" }, () => undefined],
      ["Delete Box", { action: "rm" }, () => undefined],
      ["no container beside it", { action: "rm" }, only],
      ["its project folder is gone", { action: "rm" }, (w: World) => fs.rmSync(w.folder(OWN), { recursive: true })],
      ["its record is gone", { action: "rm", data: true }, (w: World) => fs.rmSync(join(w.state, "box.json"))],
    ] as const)
      // In box mode also a box made before it was on.
      for (const madeIn of boxMode ? [true, false] : [false]) {
        const w = world();
        await besideItself(w, madeIn);
        before(w);
        const p = w.start(boxMode);
        assert.equal((await p.act(request)).state, "done", `${what}\n${p.logs.join("\n")}`);
        assert.deepEqual(whose(w), request.action === "rm" ? [] : [[containerName(BOX), OWN]], what);
        p.end();
      }
  });

  test(`B29 B30 B33${mode}: without a readable record, Delete Box leaves a container put aside unless it is of the project of the box's own container`, async () => {
    const record = (w: World) => join(w.state, "box.json");
    const another = async (w: World) => (await besideAnother(w, boxMode)).end();
    for (const [what, before, left, why] of [
      [
        "another project's, the record is gone",
        async (w: World) => {
          await another(w);
          fs.rmSync(record(w));
        },
        [[asideName(BOX), OWN]],
        /put aside .* stays, as it mounts another project folder or home/,
      ],
      [
        "another project's, the record is broken",
        async (w: World) => {
          await another(w);
          fs.writeFileSync(record(w), "{");
        },
        [[asideName(BOX), OWN]],
        /put aside .* stays, as it mounts another project folder or home/,
      ],
      [
        "another project's, the box is deleted already",
        async (w: World) => {
          await another(w);
          const p = w.start(boxMode);
          assert.equal((await p.act({ action: "rm", data: true })).state, "done", p.logs.join("\n"));
          p.end();
        },
        [[asideName(BOX), OWN]],
        /put aside .* stays, as neither a record nor a container of the box says which project it is of/,
      ],
      [
        "nothing says whose it is",
        async (w: World) => {
          (await putAside(w, boxMode)).end();
          fs.rmSync(record(w));
        },
        [[asideName(BOX), OWN]],
        /put aside .* stays, as neither a record nor a container of the box says which project it is of/,
      ],
    ] as const)
      for (const data of [false, true]) {
        const w = world();
        await before(w);
        const p = w.start(boxMode);
        assert.equal((await p.act({ action: "rm", data })).state, "done", `${what}\n${p.logs.join("\n")}`);
        assert.deepEqual(whose(w), left, what);
        assert.match(p.logs.join("\n"), why, what);
        p.end();
      }
  });

  test(`B33${mode}: a Delete Box cut off stays one to end while Podman does not say what lies put aside`, async () => {
    for (const race of [false, true]) {
      const w = world();
      await besideItself(w, boxMode);
      const p = w.start(boxMode);
      const cuts = await stepsOf(w, async () => {
        assert.equal((await p.act({ action: "rm" })).state, "done", p.logs.join("\n"));
      });
      p.end();
      const cut = cuts.find(({ under }) => under?.[0] === "rm");
      assert.ok(cut, "the note and the mark written, the containers not removed yet");
      putBack(w.root, cut.host);
      const q = w.start(boxMode);
      if (race) {
        // The rm the earlier plugin asked for is still at it: the one put aside goes between the two looks.
        const { podman } = q.boxes.command;
        q.boxes.command.podman = async (argv, limits) => {
          const result = await podman(argv, limits);
          if (argv[0] === "container" && argv[1] === "exists") q.podman(["rm", "--force", asideName(BOX)]);
          return result;
        };
      } else fs.writeFileSync(join(w.run, "podman-fail"), "container\n");
      await q.begin();
      assert.ok(whose(w).some(([name]) => name === containerName(BOX)));
      assert.ok(fs.existsSync(join(w.state, SWAP_FILE)), "the note");
      assert.notEqual(await creationMark(w.state), "none", "the mark");
      assert.match(q.logs.join("\n"), /its Set Up Again or Delete Box could not be ended yet/);
      q.end();
      fs.rmSync(join(w.run, "podman-fail"), { force: true });
      const r = w.start(boxMode);
      await r.begin();
      assert.deepEqual(w.containers(), []);
      r.end();
    }
  });

  test(`B30 B33${mode}: while Podman does not say what a container put aside mounts, Set Up Again and Delete Box remove nothing and end with that`, async () => {
    for (const request of [{ action: "renew" }, { action: "rm" }, { action: "rm", data: true }]) {
      const w = world();
      await besideItself(w, boxMode);
      const p = w.start(boxMode);
      const before = w.containers();
      fs.writeFileSync(join(w.run, "podman-fail"), "container\n");
      const job = await p.act(request);
      assert.deepEqual([job.state, job.reason], ["refused", PODMAN_STEP_REFUSED.look], p.logs.join("\n"));
      assert.deepEqual(w.containers(), before);
      assert.ok(fs.existsSync(chatIn(w.boxHome(boxMode))), "the chats");
      assert.ok(await p.enters(OWN), "the start is refused");
      fs.rmSync(join(w.run, "podman-fail"));
      assert.equal((await p.act({ action: "rm" })).state, "done", p.logs.join("\n"));
      assert.deepEqual(w.containers(), []);
      p.end();
    }
  });
}

test("a host put back keeps a number that is some folder's old inode but notes none", () => {
  const root = tempDir("av-box-cut-");
  const state = join("data", "boxes", BOX);
  const file = (name: string, text: string): Entry => ({
    path: join(state, name),
    mode: 0o600,
    inode: "1",
    kind: "file",
    content: Buffer.from(text),
  });
  const folderAt = (where: string, inode: string): Entry => ({ path: where, mode: 0o700, inode, kind: "folder" });
  putBack(root, [
    folderAt("data", "2"),
    folderAt(join("data", "boxes"), "3"),
    folderAt(state, "27500"),
    file("box.json", '{"port":27500,"project":null}'),
    file("swap.json", '{"home":{"path":"/h","inode":27500},"done":false}'),
    file("attachments.json", '{"uploads":"27500","paseo-attachments":null}'),
  ]);
  const now = String(fs.lstatSync(join(root, state)).ino);
  const read = (name: string) => fs.readFileSync(join(root, state, name), "utf8");
  assert.equal(read("box.json"), '{"port":27500,"project":null}');
  assert.equal(read("swap.json"), `{"home":{"path":"/h","inode":${now}},"done":false}`);
  assert.equal(read("attachments.json"), `{"uploads":"${now}","paseo-attachments":null}`);
});
