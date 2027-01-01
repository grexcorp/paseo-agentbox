import { spawn } from "node:child_process";
import { profileOf } from "./harness";
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BoxActions } from "../server/box-actions";
import { BoxCommand } from "../server/box-command";
import { BoxSource } from "../server/box-source";
import { CREATING_FILE } from "../server/box-lock";
import { BOX_IMAGE, BoxImage } from "../server/box-image";
import { boxStateFolder, BuiltInBoxes, transcriptsSlug, type ProjectFolder } from "../server/built-in-boxes";
import { BOX_CA_FILE } from "../server/ca-file";
import { DataFolder } from "../server/data-dir";
import { Lifetime } from "../server/lifetime";
import { containerName, GIT_IDENTITY_SCRIPT } from "../server/podman-boxes";
import { SWAP_FILE } from "../server/box-swap";
import { OWN_STARTER_SOURCE, ownStarterWrap } from "../server/own-starter";
import type { ChosenGit } from "../shared/git-identity";
import { agreeToBuilds, NO_UNIT, nodeFolder, notes, ownerIn, podmanFolder, systemdRunFolder } from "./box-fixtures";
import { until } from "./harness";
import { manualClock } from "./manual-clock";
import { type Clock } from "../server/time";
import { tempDir } from "./temp-dir";

/*
 * Invariant B29: creating and deleting a box in built-in mode (`server/built-in-boxes.ts`), at seam 1 with
 * test/fixtures/podman.mjs as `podman` and test/fixtures/git.mjs as `git` on the PATH. The Podman stand-in notes every
 * start in $XDG_RUNTIME_DIR/podman-runs and removes the folder `unshare rm -rf` names, as Podman in the host user's
 * namespace would; it changes no owner, but notes the one each folder would have (`ownerIn`). Every folder lies in a fresh temp folder of the test.
 */

export const PATH = `${podmanFolder()}:${nodeFolder()}`;
/** The CA file's text in every world. */
export const CA_PEM = readFileSync(join(import.meta.dirname, "fixtures/ca-a.pem"), "utf8");
/** What the Podman stand-in prints on both outputs of every step but the list. */
export const MARKER = "PODMAN-OUTPUT-MARKER-77a1";

/**
 * A host with one project folder `code/web`, Paseo's uploads, a CA file, and the daemon user's Git identity. In box
 * mode (`boxMode`) as box mode's starter sets the daemon up: `code` and `box-homes` are data roots, `box-homes` is
 * named as the box homes' folder, the daemon's `HOME` is Paseo's home, and `CONTAINER_HOST` names the Podman socket.
 */
export function world(
  identity: { name?: string; email?: string } = { name: "Ada Example", email: "ada@example.com" },
  timeoutMs?: number,
  boxMode = false,
  more: {
    buildMs?: number;
    clock?: Clock;
    cgroup?: string;
    systemdRun?: boolean;
    dataUid?: number;
    env?: NodeJS.ProcessEnv;
    /** How many previews a box gets, asked at each `podman run`; not given to the boxes when unset. */
    previews?: () => number | Promise<number>;
    /** The Git name and e-mail chosen in the settings, null while they can't be read; not given to the boxes when unset. */
    git?: () => ChosenGit | null;
    /** Ends the app's background fetch in a box. */
    endBackground?: (name: string) => Promise<void>;
    /** How long the look for programs without a session is made again; once when unset. */
    lookAgainMs?: number;
    /** How long a forced Stop looks for a start that starts the box again; once when unset. */
    sessionsGoneMs?: number;
    /** The root of an earlier world: the plugin started anew on the same host. */
    root?: string;
  } = {},
) {
  const { buildMs, clock, cgroup = NO_UNIT, systemdRun = false, dataUid, previews, git } = more;
  const root = more.root ?? tempDir("av-built-in-");
  const run = join(root, "run");
  const paseoHome = join(root, "paseo");
  const home = boxMode ? paseoHome : join(root, "home");
  const boxHomes = join(root, "box-homes");
  if (boxMode) mkdirSync(boxHomes, { recursive: true });
  const dataDir = join(root, "data");
  const ca = join(root, "ca.pem");
  for (const dir of [run, home, join(paseoHome, "uploads")]) mkdirSync(dir, { recursive: true });
  writeFileSync(ca, CA_PEM);
  // The image of this plugin version is built.
  writeFileSync(join(run, "podman-images"), `${BOX_IMAGE}\n`);
  if (identity.name !== undefined) writeFileSync(join(home, "git-user.name"), `${identity.name}\n`);
  if (identity.email !== undefined) writeFileSync(join(home, "git-user.email"), `${identity.email}\n`);
  const projects: ProjectFolder[] = [];
  const project = (name: string, id = `prj_${name}`): string => {
    const folder = join(root, "code", name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "README.md"), "work not pushed\n");
    projects.push({ id, rootPath: folder });
    return folder;
  };
  const daemonEnv: NodeJS.ProcessEnv = {
    PATH: systemdRun ? `${systemdRunFolder()}:${PATH}` : PATH,
    XDG_RUNTIME_DIR: run,
    LANG: "C.UTF-8",
    HOME: home,
    PASEO_HOME: paseoHome,
    ...(boxMode
      ? {
          AGENTBOX_BOX_HOMES: boxHomes,
          // The data roots box mode's starter names: without the box homes' folder, which Paseo's git may not write.
          BOX_MODE_GIT_ROOTS: `${join(root, "code")}\n`,
          CONTAINER_HOST: `unix://${join(root, "podman.sock")}`,
        }
      : {}),
    ...more.env,
  };
  const logs: string[] = [];
  const command = new BoxCommand({
    daemonEnv,
    profile: profileOf(daemonEnv),
    lifetime: new Lifetime(clock === undefined ? {} : { clock }),
    cgroup: async () => cgroup,
  });
  const data = new DataFolder(dataDir, { land: (write) => write() }, dataUid);
  agreeToBuilds(dataDir);
  const image = new BoxImage({
    command,
    data,
    log: (m) => logs.push(m),
    ...(buildMs === undefined ? {} : { timeoutMs: buildMs }),
  });
  const builtIn = new BuiltInBoxes({
    command,
    data,
    image,
    daemonEnv,
    profile: profileOf(daemonEnv),
    caFile: async () => ({ path: ca, fetched: false }),
    ownerOf: ownerIn(run),
    ...(previews === undefined ? {} : { previews: async () => previews() }),
    ...(git === undefined ? {} : { git: async () => git() }),
    endBackground: more.endBackground,
    lookAgainMs: more.lookAgainMs ?? 0,
    sessionsGoneMs: more.sessionsGoneMs ?? 0,
    log: (m) => logs.push(m),
  });
  const actions = new BoxActions({
    command,
    source: new BoxSource({ command, log: (m) => logs.push(m) }),
    builtIn,
    stateFolder: (name) => boxStateFolder(data, name),
    log: (m) => logs.push(m),
    ...(timeoutMs === undefined ? {} : { timeoutMs: { new: timeoutMs, rm: timeoutMs, renew: timeoutMs } }),
  });
  const list = async (): Promise<readonly ProjectFolder[]> => projects;
  /** Runs the action to its end; the job as it ended. */
  const act = async (request: Record<string, unknown>) => {
    assert.deepEqual(actions.start(request, list), { ok: true }, JSON.stringify(request));
    await actions.settled();
    const job = actions.list().find((j) => j.name === request.name);
    assert.ok(job);
    return job;
  };
  /** What Podman was started with since the last call, one argv per start. */
  let seen = 0;
  const podmanRuns = (): string[][] => {
    const all = notes<{ argv: string[] }>(join(run, "podman-runs"));
    const fresh = all.slice(seen).map(({ argv }) => argv);
    seen = all.length;
    return fresh;
  };
  /** The variable `name` every Podman start got so far, null where it got none. */
  const podmanVariable = (name: string): Array<string | null> =>
    notes<{ env: Record<string, string> }>(join(run, "podman-runs")).map(({ env }) => env[name] ?? null);
  /** The `CONTAINER_HOST` every Podman start got so far, null where it got none. */
  const podmanHosts = () => podmanVariable("CONTAINER_HOST");
  const boxHome = (name: string) => (boxMode ? join(boxHomes, name) : join(dataDir, "boxes", name, "home"));
  const record = (name: string) => join(dataDir, "boxes", name, "box.json");
  const historyLink = (folder: string) => join(home, ".claude", "projects", transcriptsSlug(folder));
  /** The kept state of the box `name` as its project `project` gets it. */
  const ownBox = async (name: string, project: string) => {
    const own = await builtIn.ofProject(name, project);
    assert.ok(!("notThis" in own), `${name} is ${project}'s`);
    return own;
  };
  return {
    ownBox,
    data,
    command,
    root,
    run,
    home,
    boxHomes,
    paseoHome,
    dataDir,
    ca,
    /** The copy of its certificates a box outside box mode mounts. */
    caCopy: join(dataDir, BOX_CA_FILE),
    project,
    projects,
    image,
    builtIn,
    actions,
    act,
    podmanRuns,
    podmanHosts,
    podmanVariable,
    logs,
    boxHome,
    record,
    historyLink,
    daemonEnv,
  };
}

export const RUN_LABEL_ARG = /^--label=paseo-agentbox\.run=[0-9a-f-]{36}$/;
/** `argv` without the label of its one run, which differs with every run; fails when a box's run has not exactly one. */
export function withoutRunLabel(argv: string[]): string[] {
  if (argv[0] !== "run" || argv.includes("--rm")) return argv;
  assert.equal(argv.filter((arg) => RUN_LABEL_ARG.test(arg)).length, 1, argv.join(" "));
  return argv.filter((arg) => !RUN_LABEL_ARG.test(arg));
}

/** The sources of the `--volume` options of `run`, in order. */
export function volumesOf(run: readonly string[]): string[] {
  return run.filter((a) => a.startsWith("--volume=")).map((a) => a.slice("--volume=".length).split(":")[0]!);
}

/** Where *Delete Box* with data puts the box's home before it removes it. */
export const removedHome = (w: ReturnType<typeof world>, name: string) =>
  w.boxHome(name).startsWith(w.boxHomes) ? join(w.boxHomes, `.removed-${name}`) : `${w.boxHome(name)}-removed`;

/** An own starter for the box `name` of `w`, as Paseo starts it, against the same stand-in for Podman. */
export function starterIn(
  w: ReturnType<typeof world>,
  name: string,
): { stderr: () => string; code: Promise<number | null> } {
  const script = join(w.root, "own-starter.mjs");
  writeFileSync(script, OWN_STARTER_SOURCE);
  const [program, ...args] = ownStarterWrap({
    node: process.execPath,
    script,
    podman: join(podmanFolder(), "podman"),
    startThrough: [],
    box: name,
    state: join(w.dataDir, "boxes", name),
    workdir: w.root,
    env: [],
    transcripts: null,
    containerHost: false,
  });
  const child = spawn(program!, [...args, "true"], { env: w.daemonEnv, stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
  return { stderr: () => stderr, code: new Promise((resolve) => child.on("close", resolve)) };
}

export const PORT_IN_USE =
  "Error: pasta failed with exit code 1:\nFailed to bind port 27500 (Address already in use) for option (-t 127.0.0.1/27500-27500:27500-27500)";

/** The limit of a job or a build that `pastLimit` lets pass. */
export const LIMIT_MS = 1_500;

/**
 * Runs the action `request` and lets `LIMIT_MS` pass on `time`, the world's clock, once Podman's `step` runs, so the
 * steps before it have all the time they take on this machine. How the job ended, and every step of Podman's.
 */
export async function pastLimit(
  w: ReturnType<typeof world>,
  time: ReturnType<typeof manualClock>,
  step: string,
  request: Record<string, unknown>,
) {
  const podman: Array<string | undefined> = [];
  const reached = () => {
    podman.push(...w.podmanRuns().map(([word]) => word));
    return podman.includes(step);
  };
  const acted = w.act(request);
  try {
    await until(reached, `Podman's ${step}`);
  } finally {
    // Also when the wait fails, so a stand-in that never ends does not outlive the test.
    time.advance(LIMIT_MS);
  }
  const { state, reason } = await acted;
  reached();
  return { ended: [state, reason], podman };
}

/** The folder `rel` under the world's `code`, made, as Paseo's project `prj_<id>`. */
export function nestedProject(w: ReturnType<typeof world>, rel: string, id: string): string {
  const folder = join(w.root, "code", rel);
  mkdirSync(folder, { recursive: true });
  w.projects.push({ id: `prj_${id}`, rootPath: folder });
  return folder;
}

/** Whether a folder of one box is one of another box's, or lies in or above one. */
export function nested(boxes: readonly string[][]): boolean {
  return boxes.some((own, i) =>
    boxes.some(
      (other, j) =>
        i !== j && own.some((a) => other.some((b) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`))),
    ),
  );
}

/** The sources of the `--volume` options of a `run`. */
export function volumeSources(run: readonly string[]): string[] {
  return run.filter((a) => a.startsWith("--volume=")).map((a) => a.slice("--volume=".length).split(":")[0]!);
}

/**
 * In the box mode world `w`, the box `name` as made outside box mode: its record (port 47150), its container, and its home
 * in its state folder with a login, a chat and links, one of them absolute into a folder outside it. Returns the home.
 */
export function oldBox(w: ReturnType<typeof world>, name: string, project: string | null): string {
  const home = join(w.dataDir, "boxes", name, "home");
  mkdirSync(join(home, ".claude", "projects", "chats"), { recursive: true, mode: 0o700 });
  writeFileSync(join(home, ".claude", ".credentials.json"), "the login\n", { mode: 0o600 });
  writeFileSync(join(home, ".claude", "projects", "chats", "a.jsonl"), "the chat\n");
  const victim = join(w.root, "victim");
  mkdirSync(victim, { recursive: true });
  writeFileSync(join(victim, "secret"), "the daemon's own\n");
  symlinkSync(join(victim, "secret"), join(home, "absolute"));
  symlinkSync("../../../../victim/secret", join(home, "relative"));
  symlinkSync(victim, join(home, "folder"));
  writeFileSync(w.record(name), JSON.stringify({ port: 47150, project, worktrees: null }));
  const container = { id: "c".repeat(64), name: containerName(name), run: "none" };
  writeFileSync(join(w.run, "podman-containers"), `${JSON.stringify(container)}\n`);
  return home;
}

/** The names and states of Podman's containers in `w`. */
export const containersOf = (w: ReturnType<typeof world>) =>
  readFileSync(join(w.run, "podman-containers"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { name: string; state?: string })
    .map(({ name, state = "running" }) => [name, state]);

/** The steps of Podman since the last look, each by its first word. */
export const steps = (w: ReturnType<typeof world>) => w.podmanRuns().map((argv) => argv[0]);

/** Podman's build argv for the plugin's image, from `box-image/` of the data folder `dataDir`. */
export const buildArgv = (dataDir: string) => [
  "build",
  "--no-cache",
  "--pull=newer",
  `--file=${join(dataDir, "box-image", "Containerfile")}`,
  `--tag=${BOX_IMAGE}`,
  join(dataDir, "box-image"),
];

/** The one `exec` of Set Up Again that writes the Git identity inside the box: key and value pairs as arguments. */
export const gitIdentityExec = (name: string, ...pairs: string[]) => [
  "exec",
  "--user=1000:1000",
  containerName(name),
  "sh",
  "-c",
  GIT_IDENTITY_SCRIPT,
  "sh",
  ...pairs,
];

/** The box `name` is as before: its one container `state`, no mark, no note of a swap. */
export function assertOneBox(w: ReturnType<typeof world>, name: string, state: string, why: string): void {
  assert.deepEqual(containersOf(w), [[containerName(name), state]], why);
  for (const file of [CREATING_FILE, SWAP_FILE])
    assert.ok(!existsSync(join(w.dataDir, "boxes", name, file)), `${why}: ${file}`);
}

/** Whether `path` is a link, also one that leads nowhere. */
export function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/** The box's mark names a daemon that is gone, as after its end; without a mark nothing changes. */
export function daemonGone(w: ReturnType<typeof world>, name: string): void {
  const mark = join(w.dataDir, "boxes", name, CREATING_FILE);
  if (existsSync(mark)) writeFileSync(mark, "4194305 1");
}
