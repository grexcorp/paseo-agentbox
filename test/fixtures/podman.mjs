#!/usr/bin/env node
// A stand-in for Podman, started as `podman` from the PATH (test/box-fixtures.ts, `podmanFolder`). Every start is noted
// as one JSON line in $XDG_RUNTIME_DIR/podman-runs (arguments, folder, environment), except `info`, which only says how
// it runs: it prints $XDG_RUNTIME_DIR/podman-info.json, else a rootless Podman 5.4.2, as `info --format json` does, and
// except `images`, which prints JSON; 125 when `images` is a line of podman-fail, and with the text `hang` in
// podman-images-list it adds a line to podman-images-hangs and never ends.
// `ps` prints the file
// $XDG_RUNTIME_DIR/podman-ps.json as it is (`[]` without it; with the text `live` the boxes `run` made), unless $XDG_RUNTIME_DIR/podman-ps says otherwise:
// `fail` exit 125, `signal` ends by SIGTERM, `hang` never ends, `slow` answers after 300 ms, `big` prints 2 MiB and
// never ends, `grandchild` starts a program of its own that keeps the output open (its pid in grandchild-ps.pid) and
// ends, `background` starts one that holds no output (`<its pid> <this pid>` in background-ps.pid) and ends. `image exists TAG` ends 0 when TAG is a line of
// $XDG_RUNTIME_DIR/podman-images, else 1 (125 when `image`, or `image TAG`, is a line of podman-fail). `build` prints a marker on both outputs and behaves by the file
// $XDG_RUNTIME_DIR/podman-build: `fail` exit 125 (as Podman for a broken Containerfile), `fail-own` and
// `fail-languages` so only for the own image's or the languages' build, by its `--tag=`, `hang` never ends, `gate`
// waits for the file $XDG_RUNTIME_DIR/podman-build-go and then builds, else it copies the Containerfile its `--file=` names
// to $XDG_RUNTIME_DIR/podman-built and adds the `--tag=` to podman-images. One on a `--build-arg=BOX_IMAGE=` that is no
// line of podman-images ends 125. Any other start prints the marker on both
// outputs and behaves by how its container (the argument that begins `paseo-agentbox-`, the `--name=` of `run`, else the
// last argument) begins:
//   paseo-agentbox-refuse   exit 125, as Podman for a container it does not know
//   paseo-agentbox-hang     never ends
//   paseo-agentbox-slow     ends 0 after half a second
//   paseo-agentbox-signal   ends by SIGTERM
//   paseo-agentbox-grandchild  starts a program of its own that writes its pid to $XDG_RUNTIME_DIR/grandchild.pid,
//                           then both never end
//   anything else        exit 0
// except that a start whose first argument is a line of $XDG_RUNTIME_DIR/podman-fail ends 125 (a step that fails), and
// `unshare rm -rf -- PATH` removes PATH as the host user's namespace would (no link followed); `unshare chown` changes
// no owner, but notes the one each folder has then in podman-owners (`<uid in the namespace> <path>`, 1001 or 0), not one
// it only takes from another (`--from=`), the folders noted below it too, waiting for podman-chown-go first with
// podman-chown-gate. It ends 1: with podman-chown-partly, having taken only some back or given nothing; with
// podman-chown-others, over another user's files alone; with podman-chown-group, having given nothing before `unshare
// chgrp` ran; and 137 after that with podman-chown-killed. `unshare find -P PATHS -user UID` prints what is left of UID's, ending 1 over those of others. A helper container (`run --rm`, whose volumes all lie on their own paths) runs its `--entrypoint=` with
// the arguments after the image here, with the image's PATH, ending as it ends and printing only what it prints; 125
// when its image is no line of podman-images.
// `exec` of `find` runs it in the folder the container's `/home/node` is (its `mounts` in podman-containers), with the rights
// that are there; without one it only ends 0. With podman-find-hangs it never ends.
// `exec` of the program that reads /proc/net/tcp prints the file podman-ports, where there is one.
// `container inspect --format={{.Name}} {{.State.CgroupPath}}` prints each container's line of the file podman-cgroups
// (`<container> <path>`), and an `update` that ends 0 writes the limit of its `--memory` (in g) into `memory.max` of that
// group below $XDG_RUNTIME_DIR/cgroup.
// The container that is at a box's snapshots (`run --rm` with the volume `NAME.snapshots`) runs its program here, too: the
// volume is the folder $XDG_RUNTIME_DIR/podman-volumes/NAME.snapshots, and where the program names a place in the container
// it gets the folder that is mounted there. `volume rm` removes that folder, or ends 1 without one.
// With $XDG_RUNTIME_DIR/podman-pasta, a `run` of a box (not `--rm`) fails as Podman does on a pasta older than
// `--map-guest-addr none` (exit 126, pasta's error on stderr).
// With $XDG_RUNTIME_DIR/podman-run-gate, such a `run` waits for the file $XDG_RUNTIME_DIR/podman-run-go first.
// With $XDG_RUNTIME_DIR/podman-stop-gate, a `stop` waits for $XDG_RUNTIME_DIR/podman-stop-go in the same way, and an
// `exec` with podman-exec-gate for podman-exec-go; the list of the text `live` is read, then waits for podman-ps-go with
// podman-ps-gate.
// With $XDG_RUNTIME_DIR/podman-run-refuses, such a `run` fails with the file's text on stderr (exit 126), as one does with
// pasta's words that publishes a port of $XDG_RUNTIME_DIR/podman-taken-ports, one a line, and a `start` of a container
// with such a port that does not run (which has none to leave). All leave
// their container, as Podman does, in `podman-containers`; a `run` of a name there fails as taken (exit 125), with the
// words of `podman-name-words` when that is there. `container exists NAME` ends 0 for a name in `podman-containers`, else
// 1 (125 when `container` is a line of podman-fail); an `rm` of the name takes it out. A `run` of a box that ends 0 adds
// its container there too, running; `stop`, `start`, `pause` and `unpause` change its `state` (without one it runs) and `rename` its name
// (125 when there is none of the old name, or one of the new). `ps` with a filter on one box's label lists that box's
// containers, by their names (125 when `ps` is a line of podman-fail). `container inspect` with the format
// `{{json .Mounts}}` prints the volumes its `run` named, and with `{{json .Config.WorkingDir}}` its `--workdir=` (125 for no such container). `top` lists a running container's processes: those
// a box runs by itself, then those of the files podman-top and, at the first look only, podman-top-once (`topOf`); 125 for one that does not run. A `stop` that ends 0 writes the
// file $XDG_RUNTIME_DIR/podman-stop-writes names, as a box's last write, 200 ms after it began.
// With $XDG_RUNTIME_DIR/podman-strict, a `start`, `stop`, `pause`, `unpause` or `exec` also ends as Podman ends it for a
// container that is not there or not in the state it needs, and a `run` or `start` for a mount whose source is gone, a
// port another running box publishes, or (`run`) an image that is not there.
// With $XDG_RUNTIME_DIR/podman-session-ms, for the own starter (server/own-starter.ts): its look at the box's routes gets
// no answer (125), an `exec -i` is a session in the box for that long, and any other start but an `exec` takes a fifth of
// it longer. A session in a box that does not run, and a
// `stop`, `rename` or `rm` of a box while one runs, is a line of $XDG_RUNTIME_DIR/podman-broken.
// With $XDG_RUNTIME_DIR/podman-error, any start that ends with another exit code than 0 prints that file's text on its error
// output as it ends; with podman-build-prints, `build` prints that one first on its standard output.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const dir = process.env.XDG_RUNTIME_DIR;
const MARKER = "PODMAN-OUTPUT-MARKER-77a1";
const read = (name) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : null);
const option = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
process.on("exit", (code) => {
  if (code !== 0) writeSync(2, read("podman-error") ?? "");
});
if (args[0] === "info") {
  process.stdout.write(
    read("podman-info.json") ??
      JSON.stringify({ host: { security: { rootless: true } }, version: { Version: "5.4.2" } }),
  );
  process.exit(0);
}
// The images as Podman keeps them: each line of podman-images is one built then, and only the last line of a name still
// has it. `ps` with `--format=json` lists `podman-containers`, with a filter `label=` those whose `labels` have that one.
// Each has the labels of its last stage, by its Containerfile (`labelsBuilt`), and `null` without any; with
// podman-no-labels the list leaves the field out. `podman-foreign` holds further ones, a JSON array of
// `{ Id, Names, Created }`; `rmi` notes what it removed in podman-removed. `images` with `--format=json`, such a `ps`,
// `rmi` and the first container of an image (`--entrypoint=/bin/true`) are noted in podman-upkeep, not in podman-runs:
// `after` is how many of those came before.
const imageId = (line) => createHash("sha256").update(line).digest("hex");
/** The labels each built image has, by its id. */
const labelsKept = () => JSON.parse(read("podman-labels") ?? "{}");
/**
 * The labels of the image the Containerfile `text` makes on `base`: its last stage's, which are those of the stage or
 * the image it is built on and its own. A COPY from another stage brings none.
 */
const labelsBuilt = (text, base) => {
  const ofImage = (name) => labelsKept()[hostImages().find(({ Names }) => Names?.includes(name))?.Id];
  const stages = new Map();
  let last = {};
  for (const line of text.replaceAll("\\n", " ").split("\n")) {
    const from = /^\s*FROM\s+(\S+)(?:\s+AS\s+(\S+))?/i.exec(line);
    const label = /^\s*LABEL\s+([^\s=]+)=(\S*)/i.exec(line);
    if (from !== null) {
      const image = from[1].replace("${BOX_IMAGE}", base ?? "");
      last = { ...(stages.get(image) ?? ofImage(image)) };
      if (from[2] !== undefined) stages.set(from[2], last);
    } else if (label !== null) last[label[1]] = label[2];
  }
  return last;
};
const hostImages = () => {
  const lines = (read("podman-images") ?? "").split("\n").filter(Boolean);
  const removed = (read("podman-removed") ?? "").split("\n");
  const created = Number(read("podman-image-created") ?? Math.floor(Date.now() / 1000));
  const labels = labelsKept();
  return [
    ...lines.map((tag, i) => ({
      Id: imageId(`${i} ${tag}`),
      Names: lines.lastIndexOf(tag) === i ? [tag] : null,
      Created: created - lines.length + i,
      ...(read("podman-no-labels") === null ? { Labels: labels[imageId(`${i} ${tag}`)] ?? null } : {}),
    })),
    ...JSON.parse(read("podman-foreign") ?? "[]"),
  ].filter(({ Id }) => !removed.includes(Id));
};
const imageNamed = (name) => hostImages().find(({ Names }) => Names?.includes(name))?.Id;
const upkeep = () => {
  const after = (read("podman-runs") ?? "").split("\n").filter(Boolean).length;
  appendFileSync(join(dir, "podman-upkeep"), `${JSON.stringify({ argv: args, after })}\n`);
};
if (args[0] === "images" && args.includes("--format=json")) {
  if (read("podman-images-list") === "hang") {
    appendFileSync(join(dir, "podman-images-hangs"), "1\n");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  }
  if ((read("podman-fail") ?? "").split("\n").includes("images")) process.exit(125);
  const all = args.includes("--all");
  process.stdout.write(JSON.stringify(hostImages().filter(({ Names }) => all || Names !== null)));
  process.exit(0);
}
if (args[0] === "ps" && args.includes("--format=json")) {
  upkeep();
  const label = args.find((a) => a.startsWith("label="))?.slice("label=".length);
  const listed = (read("podman-containers") ?? "")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter(({ labels }) => label === undefined || Object.hasOwn(labels ?? {}, label));
  process.stdout.write(
    JSON.stringify(
      listed.map(({ id, image, state, created }) => ({ Id: id, ImageID: image ?? "", State: state, Created: created })),
    ),
  );
  process.exit(0);
}
if (args[0] === "rmi") {
  upkeep();
  if ((read("podman-containers") ?? "").includes(args[1])) process.exit(2);
  appendFileSync(join(dir, "podman-removed"), `${args[1]}\n`);
  process.exit(0);
}
if (args[0] === "run" && args.includes("--entrypoint=/bin/true")) {
  upkeep();
  const behavior = (read("podman-ready") ?? "").trim();
  if (behavior === "fail") process.exit(126);
  while (behavior === "gate" && !existsSync(join(dir, "podman-ready-go")))
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  process.exit(0);
}
appendFileSync(join(dir, "podman-runs"), JSON.stringify({ argv: args, cwd: process.cwd(), env: process.env }) + "\n");
// The containers refused runs left (`podman-containers`, one JSON object per line), and those a test put there.
const containers = () =>
  (read("podman-containers") ?? "")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
/** The control groups of the file podman-cgroups, by container. */
const cgroupLines = () => new Map((read("podman-cgroups") ?? "").split("\n").map((line) => line.split(" ")));
/** Waits `ms`, with nothing else going on in this program. */
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// Changes the containers to what `change` makes of them now, one start of this program after another: two boxes are
// swapped at once, and neither may write back what it read before the other's change.
const keep = (change) => {
  const lock = join(dir, "podman-containers.lock");
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      // One that was killed while it held the lock leaves it: what it does under it takes a moment only.
      const held = statSync(lock, { throwIfNoEntry: false });
      if (held !== undefined && Date.now() - held.mtimeMs > 5_000) rmSync(lock, { recursive: true, force: true });
      else sleep(2);
    }
  }
  try {
    const list = change(containers());
    // In one step, as other starts of this program may read it now.
    const own = join(dir, `podman-containers.${process.pid}`);
    writeFileSync(own, list.map((c) => `${JSON.stringify(c)}\n`).join(""));
    renameSync(own, join(dir, "podman-containers"));
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
};
/**
 * What `top` prints of the running programs, in `columns`: those a box runs by itself, then those of podman-top and
 * podman-top-once, one a line there (`<pid> <words>`), named and timed by podman-top-names (`<pid> <elapsed> <name>`), else
 * by their first word and as just begun. As Podman does, it lines the columns up and prints a line break in words or a name
 * (`\\n` in those files) as it is.
 */
const topOf = (columns) => {
  const lines = (name) => (read(name) ?? "").split("\n").filter(Boolean);
  const raw = (text) => text.replaceAll("\\n", "\n");
  const names = new Map(
    lines("podman-top-names").map((line) => [line.split(/\s+/)[0], /^\d+\s+(\S+)\s+(.*)$/.exec(line)]),
  );
  const programs = [...lines("podman-top"), ...lines("podman-top-once")].map((line) => {
    const [, pid, words] = /^(\d+)\s+(.*)$/.exec(line);
    const [, etime = "967.991654ms", comm = words.split(" ")[0]] = names.get(pid) ?? [];
    return { pid, args: raw(words), etime, comm: raw(comm) };
  });
  const rows = [
    { pid: "PID", args: "COMMAND", etime: "ELAPSED", comm: "COMMAND" },
    { pid: "1", args: "/run/podman-init -- sleep infinity", etime: "1h0m0.5s", comm: "podman-init" },
    { pid: "2", args: "sleep infinity", etime: "1h0m0.4s", comm: "sleep" },
    ...programs,
  ];
  const width = (column) => Math.max(10, ...rows.map((row) => row[column].length)) + 2;
  return rows
    .map((row) => `${columns.map((c, i) => (i < columns.length - 1 ? row[c].padEnd(width(c)) : row[c])).join("")}\n`)
    .join("");
};
/** The labels of the container `c` of the box `box` that say whose it is and its first preview port. */
const labelsOf = (box, c) => ({
  "paseo-agentbox.box": box,
  ...(c.ports?.length > 0 && { "paseo-agentbox.preview-port": c.ports[0] }),
});
const runLabel = args.find((a) => a.startsWith("--label=paseo-agentbox.run="))?.split("=")[2];
// Each `--volume=SOURCE:DESTINATION:options` of a `run`, as `container inspect` names it.
const mounts = () =>
  args
    .filter((a) => a.startsWith("--volume="))
    .map((a) => a.slice("--volume=".length).split(":"))
    .map(([Source, Destination]) => ({ Type: "bind", Source, Destination }));
const published = () => args.filter((a) => a.startsWith("--publish=")).map((a) => a.split(":")[1]);
const made = (state = "created") => {
  const image = imageNamed(args.at(-1));
  keep((list) => [
    ...list,
    {
      id: String(list.length + 1).padStart(64, "a"),
      name: option("name"),
      run: runLabel,
      state,
      image,
      mounts: mounts(),
      workdir: option("workdir"),
      ports: published(),
    },
  ]);
};
const setState = (name, state) => {
  if (containers().some((c) => c.name === name))
    keep((list) => list.map((c) => (c.name === name ? { ...c, state } : c)));
};
const sessionMs = read("podman-session-ms");
if (sessionMs !== null) {
  if (args[0] === "exec" && args.some((a) => a.includes("/proc/net/route"))) process.exit(125);
  const broken = (why) => appendFileSync(join(dir, "podman-broken"), `${why}\n`);
  if (args[0] === "exec" && args[1] === "-i") {
    const session = `podman-session.${process.pid}`;
    writeFileSync(join(dir, session), "");
    const box = args.find((a) => a.startsWith("paseo-agentbox-"));
    if (!containers().some((c) => c.name === box && c.state === "running")) broken("a session in no running box");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(sessionMs));
    rmSync(join(dir, session));
    process.exit(0);
  }
  if (["stop", "rename", "rm"].includes(args[0]) && readdirSync(dir).some((f) => f.startsWith("podman-session.")))
    broken(`${args[0]} while a session runs`);
  if (args[0] !== "exec") Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(sessionMs) / 5);
}
const failing = (what) => (read("podman-fail") ?? "").split("\n").includes(what);
const takenPort = (read("podman-taken-ports") ?? "")
  .split("\n")
  .find((port) => port !== "" && args.includes(`--publish=127.0.0.1:${port}:${port}`));
const portInUse = (port) =>
  `Error: pasta failed with exit code 1:\nFailed to bind port ${port} (Address already in use) for option (-t 127.0.0.1/${port}-${port}:${port}-${port})`;
const refuses = read("podman-run-refuses") ?? (takenPort === undefined ? null : portInUse(takenPort));
/** The port of a container that does not run which another program holds. */
const held = (name) => {
  const there = containers().find((c) => c.name === name && c.state !== "running");
  const taken = (read("podman-taken-ports") ?? "").split("\n").filter(Boolean).map(Number);
  return there?.ports?.map(Number).find((port) => taken.includes(port));
};
/**
 * Why Podman refuses this start on the containers there are, with podman-strict: its exit code; null when it does not.
 * A `run` whose port another box holds leaves its container, as one refused by pasta does.
 */
const strictly = () => {
  const missing = (list) => list.some(({ Source }) => Source.startsWith("/") && !existsSync(Source));
  const held = (ports) =>
    containers().some((c) => c.state === "running" && c.ports?.some((port) => (ports ?? []).includes(port)));
  if (args[0] === "run" && !args.includes("--rm") && !containers().some((c) => c.name === option("name"))) {
    if (missing(mounts()) || imageNamed(args.at(-1)) === undefined) return 125;
    if (!held(published())) return null;
    made();
    return 126;
  }
  if (!["start", "stop", "pause", "unpause", "exec"].includes(args[0])) return null;
  const there = containers().find((c) => args.includes(c.name));
  if (there === undefined) return 125;
  if (args[0] === "start" && there.state !== "running" && (missing(there.mounts ?? []) || held(there.ports)))
    return 126;
  if (args[0] === "exec" && there.state !== "running") return 255;
  if (args[0] === "stop" && there.state === "paused") return 125;
  if (args[0] === "pause" && there.state !== "running") return 125;
  if (args[0] === "unpause" && there.state !== "paused") return 125;
  return null;
};
if (read("podman-strict") !== null) {
  const code = strictly();
  if (code !== null) process.exit(code);
}
const gated = args[0] === "stop" || args[0] === "exec" || (args[0] === "run" && !args.includes("--rm"));
if (gated && read(`podman-${args[0]}-gate`) !== null)
  while (!existsSync(join(dir, `podman-${args[0]}-go`)))
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
if (args[0] === "ps" && args.some((a) => a.startsWith("label=paseo-agentbox.run="))) {
  const run = args.find((a) => a.startsWith("label=paseo-agentbox.run=")).split("=")[2];
  if (failing("made")) process.exitCode = 125;
  else for (const c of containers()) if (c.run === run) process.stdout.write(`${c.id}\n`);
} else if (args[0] === "ps" && args.some((a) => a.startsWith("label=paseo-agentbox.box="))) {
  const box = args.find((a) => a.startsWith("label=paseo-agentbox.box=")).split("=")[2];
  const names = [`paseo-agentbox-${box}`, `paseo-agentbox-${box}.old`];
  const listed = containers().filter((c) => names.includes(c.name));
  if (failing("ps")) process.exitCode = 125;
  else
    process.stdout.write(
      JSON.stringify(
        listed.map((c) => ({
          Names: [c.name],
          Labels: labelsOf(box, c),
          State: c.state ?? "running",
          ImageID: c.image,
        })),
      ),
    );
} else if (args[0] === "exec" && args.includes("/proc/net/tcp") && read("podman-ports") !== null) {
  // Ends 2 as `grep` does without the second list, on a host without IPv6.
  process.stdout.write(read("podman-ports"));
  process.exitCode = 2;
} else if (args[0] === "exec" && args.includes("find")) {
  const box = args.find((a) => a.startsWith("paseo-agentbox-"));
  const home = containers()
    .find((c) => c.name === box)
    ?.mounts?.find(({ Destination }) => Destination === "/home/node")?.Source;
  if (read("podman-find-hangs") !== null) setInterval(() => undefined, 60_000);
  else if (failing("exec")) process.exitCode = 125;
  else if (home !== undefined) {
    const words = args.slice(args.indexOf("find") + 1).map((a) => a.replace(/^\/home\/node(?=\/|$)/, home));
    process.exitCode =
      spawnSync("/usr/bin/find", words, { stdio: "ignore", env: { PATH: "/usr/bin:/bin" } }).status ?? 1;
  }
} else if (args[0] === "top") {
  if (failing("top") || !containers().some((c) => c.name === args[1] && (c.state ?? "running") === "running"))
    process.exitCode = 125;
  else process.stdout.write(topOf(args.slice(2)));
  rmSync(join(dir, "podman-top-once"), { force: true });
} else if (args[0] === "container" && option("format") === "{{.Name}} {{.State.CgroupPath}}") {
  const groups = cgroupLines();
  if (failing("container")) process.exitCode = 125;
  else for (const name of args.slice(3)) process.stdout.write(`${name} ${groups.get(name) ?? ""}\n`);
} else if (args[0] === "update") {
  const group = cgroupLines().get(args.at(-1));
  if (failing("update")) {
    process.stderr.write(`Error: unknown flag: --pids-limit ${MARKER}\n`);
    process.exitCode = 125;
  } else if (group !== undefined)
    writeFileSync(
      join(dir, "cgroup", group, "memory.max"),
      `${parseInt(args[args.indexOf("--memory") + 1], 10) * 1024 ** 3}\n`,
    );
} else if (args[0] === "rename") {
  const [, from, to] = args;
  if (failing("rename") || !containers().some((c) => c.name === from) || containers().some((c) => c.name === to))
    process.exitCode = 125;
  else keep((list) => list.map((c) => (c.name === from ? { ...c, name: to } : c)));
} else if (args[0] === "run" && !args.includes("--rm") && containers().some((c) => c.name === option("name"))) {
  process.stderr.write(
    read("podman-name-words") ??
      `Error: creating container storage: the container name "${option("name")}" is already in use by ${"b".repeat(64)}. You have to remove that container to be able to reuse that name: that name is already in use, or use --replace to instruct Podman to do so. ${MARKER}\n`,
  );
  process.exitCode = 125;
} else if (args[0] === "run" && !args.includes("--rm") && refuses !== null) {
  made();
  process.stderr.write(`${refuses} ${MARKER}\n`);
  process.exitCode = 126;
} else if (args[0] === "rm" && containers().some((c) => c.id === args.at(-1))) {
  // Without `--force` Podman removes none that runs (exit 2).
  if (failing("rm")) process.exitCode = 125;
  else if (!args.includes("--force") && containers().find((c) => c.id === args.at(-1)).state === "running")
    process.exitCode = 2;
  else keep((list) => list.filter((c) => c.id !== args.at(-1)));
} else if (args[0] === "ps") {
  const behavior = (read("podman-ps") ?? "").trim();
  if (behavior === "fail") process.exitCode = 125;
  else if (behavior === "signal") process.kill(process.pid, "SIGTERM");
  else if (behavior === "hang") setInterval(() => undefined, 60_000);
  else if (behavior === "slow") setTimeout(() => process.stdout.write("[]"), 300);
  else if (behavior === "big") {
    process.stdout.write(MARKER.repeat(Math.ceil((2 << 20) / MARKER.length)));
    setInterval(() => undefined, 60_000);
  } else if (behavior === "grandchild") {
    const child = spawn(process.execPath, ["-e", "setTimeout(() => undefined, 120_000)"], {
      stdio: ["ignore", "inherit", "ignore"],
    });
    writeFileSync(join(dir, "grandchild-ps.pid"), String(child.pid));
    child.unref();
    process.exit(0);
  } else if (behavior === "background") {
    const child = spawn(process.execPath, ["-e", "setTimeout(() => undefined, 120_000)"], { stdio: "ignore" });
    writeFileSync(join(dir, "background-ps.pid"), `${child.pid} ${process.pid}`);
    child.unref();
    process.stdout.write("[]");
  } else if (read("podman-ps.json") === "live") {
    // The boxes `run` made, from the images they were made from.
    const box = (name) => /^paseo-agentbox-(.*?)(\.old)?$/.exec(name)?.[1];
    const list = containers().map((c) => ({
      Names: [c.name],
      Labels: labelsOf(box(c.name), c),
      State: c.state,
      ImageID: c.image,
    }));
    while (read("podman-ps-gate") !== null && !existsSync(join(dir, "podman-ps-go"))) sleep(10);
    process.stdout.write(JSON.stringify(list));
  } else process.stdout.write(read("podman-ps.json") ?? "[]");
} else if (args[0] === "image" && args[1] === "exists") {
  const asked = (read("podman-fail") ?? "").split("\n");
  const fails = asked.includes("image") || asked.includes(`image ${args[2]}`);
  process.exitCode = fails ? 125 : (read("podman-images") ?? "").split("\n").includes(args[2]) ? 0 : 1;
} else if (args[0] === "container" && args[1] === "exists") {
  const fails = (read("podman-fail") ?? "").split("\n").includes("container");
  process.exitCode = fails ? 125 : containers().some((c) => c.name === args[2]) ? 0 : 1;
} else if (args[0] === "container" && args[1] === "inspect" && option("format") === "{{json .Mounts}}") {
  const there = containers().find((c) => c.name === args.at(-1));
  if (failing("container") || there === undefined) process.exitCode = 125;
  else process.stdout.write(`${JSON.stringify(there.mounts ?? [])}\n`);
} else if (args[0] === "container" && args[1] === "inspect" && option("format") === "{{json .Config.WorkingDir}}") {
  const there = containers().find((c) => c.name === args.at(-1));
  if (failing("container") || there === undefined) process.exitCode = 125;
  else process.stdout.write(`${JSON.stringify(there.workdir ?? "/")}\n`);
} else if (args[0] === "build") {
  process.stdout.write(`${read("podman-build-prints") ?? ""}${MARKER}`);
  process.stderr.write(`${MARKER}\n`);
  const behavior = (read("podman-build") ?? "").trim();
  const base = option("build-arg")?.replace(/^BOX_IMAGE=/, "");
  const noBase = base !== undefined && !(read("podman-images") ?? "").split("\n").includes(base);
  const failsOnly = /^fail-(own|languages)$/.exec(behavior)?.[1];
  const failsThis = failsOnly !== undefined && option("tag").startsWith(`localhost/paseo-agentbox-box-${failsOnly}:`);
  if (behavior === "fail" || failsThis || noBase) {
    process.exitCode = 125;
  } else if (behavior === "hang") setInterval(() => undefined, 60_000);
  else {
    const build = () => {
      copyFileSync(option("file"), join(dir, "podman-built"));
      const labels = labelsBuilt(readFileSync(option("file"), "utf8"), base);
      appendFileSync(join(dir, "podman-images"), `${option("tag")}\n`);
      if (Object.keys(labels).length > 0)
        writeFileSync(
          join(dir, "podman-labels"),
          JSON.stringify({ ...labelsKept(), [imageNamed(option("tag"))]: labels }),
        );
    };
    if (behavior !== "gate") build();
    else {
      const wait = setInterval(() => {
        if (!existsSync(join(dir, "podman-build-go"))) return;
        clearInterval(wait);
        build();
      }, 10);
    }
  }
} else if (args[0] === "run" && !args.includes("--rm") && read("podman-pasta") !== null) {
  made();
  process.stderr.write("Error: pasta failed with exit code 1:\nInvalid address to remap to host: none\n");
  process.exitCode = 126;
} else if (args[0] === "run" && args.includes("--rm") && args.some((a) => /^--volume=[^/:]+[.]snapshots:/.test(a))) {
  const image = args.findIndex((a, i) => i > 0 && !a.startsWith("--"));
  if (failing("snapshots") || !hostImages().some(({ Id }) => Id === args[image])) process.exitCode = 125;
  else {
    const placed = mounts().map(({ Source, Destination }) => {
      const at = Source.startsWith("/") ? Source : join(dir, "podman-volumes", Source);
      if (at !== Source) mkdirSync(at, { recursive: true });
      return [JSON.stringify(Destination), JSON.stringify(at)];
    });
    const inside = args
      .slice(image + 1)
      .map((arg) => placed.reduce((text, [from, to]) => text.replaceAll(from, to), arg));
    const ran = spawnSync(process.execPath, inside, { stdio: ["ignore", "inherit", "inherit"] });
    process.exitCode = ran.status ?? 1;
  }
} else if (args[0] === "volume" && args[1] === "rm") {
  const at = join(dir, "podman-volumes", args.at(-1));
  if (failing("volume")) process.exitCode = 125;
  else if (!existsSync(at)) process.exitCode = 1;
  else rmSync(at, { recursive: true });
} else if (args[0] === "run" && args.includes("--rm") && !(read("podman-fail") ?? "").split("\n").includes("run")) {
  const image = args.findIndex((a, i) => i > 0 && !a.startsWith("--"));
  const env = { PATH: "/usr/local/bin:/usr/bin:/bin" };
  // `--pull=never`: without its image Podman runs nothing.
  if (!(read("podman-images") ?? "").split("\n").includes(args[image])) process.exitCode = 125;
  else {
    const ran = spawnSync(option("entrypoint"), args.slice(image + 1), { stdio: ["ignore", "inherit", "ignore"], env });
    process.exitCode = ran.status ?? 1;
  }
} else if (args[0] === "unshare" && args[1] === "find") {
  const owners = new Map(
    (read("podman-owners") ?? "").split("\n").map((line) => [line.slice(line.indexOf(" ") + 1), line.split(" ")[0]]),
  );
  const user = args[args.indexOf("-user") + 1];
  const tops = args.slice(args.indexOf("-P") + 1, args.indexOf("-user"));
  const paths = tops.flatMap((top) => [top, ...[...owners.keys()].filter((known) => known.startsWith(`${top}/`))]);
  const left = paths.find((path) => (owners.get(path) ?? "0") === user);
  if (read("podman-chown-partly") !== null) process.stdout.write(`${tops.at(-1)}/left\n`);
  else if (left !== undefined) process.stdout.write(`${left}\n`);
  if (read("podman-chown-others") !== null) process.exitCode = 1;
} else {
  process.stdout.write(MARKER);
  process.stderr.write(MARKER);
  // The container: the argument naming one (`exec`, `rm`, `stop`, `start`), the name `run` gives it, else the last.
  const container = args.find((a) => a.startsWith("paseo-agentbox-")) ?? option("name") ?? args.at(-1) ?? "";
  const inTheWay = args[0] === "start" ? held(container) : undefined;
  if (inTheWay !== undefined) {
    process.stderr.write(portInUse(inTheWay));
    process.exit(126);
  }
  const fails = failing(args[0]) || container.startsWith("paseo-agentbox-refuse");
  if (!fails && args[0] === "run") made("running");
  if (!fails && args[0] === "stop") setState(container, "exited");
  if (!fails && args[0] === "pause") setState(container, "paused");
  if (!fails && (args[0] === "start" || args[0] === "unpause")) setState(container, "running");
  if (!fails && args[0] === "rm" && containers().some((c) => args.includes(c.name)))
    keep((list) => list.filter((c) => !args.includes(c.name)));
  if (failing(args[0])) process.exitCode = 125;
  else if (args[0] === "stop" && read("podman-stop-writes") !== null)
    setTimeout(() => writeFileSync(read("podman-stop-writes"), "written before it stopped\n"), 200);
  else if (args[0] === "unshare" && args[1] === "chown") {
    while (read("podman-chown-gate") !== null && !existsSync(join(dir, "podman-chown-go")))
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    const owners = new Map(
      (read("podman-owners") ?? "").split("\n").map((line) => [line.slice(line.indexOf(" ") + 1), line.split(" ")[0]]),
    );
    const from = args.find((a) => a.startsWith("--from="))?.slice("--from=".length);
    const to = args[args.indexOf("--") - 1].split(":")[0];
    // Refused at the folder itself: as Podman does before it changes anything, or at a group it doesn't know.
    const unknownGroup = read("podman-chown-group") !== null && read("podman-chgrp") === null;
    const refused = from === undefined && (read("podman-chown-partly") !== null || unknownGroup);
    for (const top of refused ? [] : args.slice(args.indexOf("--") + 1))
      for (const path of [top, ...[...owners.keys()].filter((known) => known.startsWith(`${top}/`))])
        if (from === undefined || owners.get(path) === from)
          appendFileSync(join(dir, "podman-owners"), `${to} ${path}\n`);
    if (refused || read("podman-chown-partly") !== null || read("podman-chown-others") !== null) process.exitCode = 1;
    // Killed once it ran again after the `chgrp`.
    if (read("podman-chown-killed") !== null && read("podman-chgrp") !== null) process.exitCode = 137;
  } else if (args[0] === "unshare" && args[1] === "chgrp") {
    writeFileSync(join(dir, "podman-chgrp"), "");
    if (read("podman-chown-others") !== null) process.exitCode = 1;
  } else if (args[0] === "unshare" && args[1] === "rm") rmSync(args.at(-1), { recursive: true, force: true });
  else if (container.startsWith("paseo-agentbox-refuse")) process.exitCode = 125;
  else if (container.startsWith("paseo-agentbox-hang")) setInterval(() => undefined, 60_000);
  else if (container.startsWith("paseo-agentbox-slow")) setTimeout(() => undefined, 500);
  else if (container.startsWith("paseo-agentbox-signal")) process.kill(process.pid, "SIGTERM");
  else if (container.startsWith("paseo-agentbox-grandchild")) {
    const script = `require("fs").writeFileSync(${JSON.stringify(join(dir, "grandchild.pid"))}, String(process.pid)); setInterval(() => {}, 60000);`;
    spawn(process.execPath, ["-e", script], { stdio: "ignore" });
    setInterval(() => undefined, 60_000);
  }
}
