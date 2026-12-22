// The copy of Paseo's terminal worker the daemon runs in box mode. Paseo itself copies its worker bundle, its shell
// integration and node-pty into `$PASEO_HOME/terminal-worker/<version>-<hash>/` and starts the worker from there, so a
// worker outlives an update of the install. In box mode PASEO_HOME is the boxes' user's, who could change those files
// or put a package into a node_modules folder above them; the patched Paseo (apply-patch.mjs) starts the worker only
// from the folder of copies named in BOX_MODE_TERMINAL_WORKER_COPIES, which only the host user can change, and makes
// no copy itself. docs/security.md, "Box mode: the daemon's module search".
//
// Usage:
//   node worker-copy.mjs copy <@getpaseo/server folder> <folder of copies> [--prune [<name> ...]]
//     As the host user, under flock on the folder of copies (box mode's starter, paseo-daemon-ns.sh, before each start
//     of the daemon; box mode's updater, paseo-updater.mjs, right after it swapped a new Paseo in, whose worker Paseo
//     starts without a new start of the daemon). Makes Paseo's own copy (prepareTerminalWorkerRuntime) of that install
//     in a stage, opens it to read for the boxes' uid and moves it into the folder under the name Paseo gives it,
//     unless a finished copy of that name is there. With --prune it removes every finished copy but this one and the
//     names given (the copies worker records name). Prints the worker's entry, the file the daemon runs.
//   node worker-copy.mjs records <@getpaseo/server folder> <PASEO_HOME>
//     As the boxes' uid (the starter, with setpriv and a time limit): prints the copy each worker record in PASEO_HOME
//     names, one per line and each once, read as Paseo reads them (listTerminalWorkerRecords). Exit 3 when a record
//     cannot be read, names a copy unlike the names Paseo gives (COPY_NAME), or the records name more than MAX_IN_USE
//     copies: it could name a copy a live worker runs from, so nothing may be pruned.
// The copy's name is Paseo's (`runtimeName`): of the server's version and the bundle and node-pty as they are on disk,
// as the patched Paseo names the copy it looks for. Exit 1 with one line on stderr on any other failure.
import { chmodSync, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

/** Written last into a finished copy by Paseo (`RUNTIME_MARKER` of terminal-worker-runtime.js, not exported). */
const MARKER = "paseo-terminal-worker-runtime.json";
/** The stages' names, left only by a run that stopped in between; removed at the next (runs hold flock, one by one). */
const STAGE = ".stage-";
/**
 * The names Paseo gives its copies (`runtimeName`: the version with every other character replaced, a dash, 12 hex
 * digits), and how many the starter hands on as arguments of `copy --prune`: the boxes' user writes the records, and a
 * name in them is a string of any length (B143). A record past either keeps every copy.
 */
const COPY_NAME = /^[A-Za-z0-9._-]{1,64}$/;
const MAX_IN_USE = 64;
const USAGE =
  "usage: node worker-copy.mjs copy <@getpaseo/server folder> <folder of copies> [--prune [<name> ...]] | " +
  "records <@getpaseo/server folder> <PASEO_HOME>";

const [mode, server, folder, ...rest] = process.argv.slice(2);
const absolute = [server, folder].every((arg) => arg?.startsWith("/"));
if (
  !absolute ||
  !((mode === "copy" && (rest.length === 0 || rest[0] === "--prune")) || (mode === "records" && rest.length === 0))
) {
  console.error(USAGE);
  process.exit(2);
}
const dist = join(server, "dist", "server");
const load = (file) => import(pathToFileURL(join(dist, file)).href);

/** `path` and all below it readable for everyone, closed to writes of group and others: the daemon's uid runs it. */
function openToRead(path) {
  const stat = lstatSync(path);
  if (stat.isDirectory()) {
    chmodSync(path, 0o755);
    for (const name of readdirSync(path)) openToRead(join(path, name));
  } else if (stat.isFile()) {
    chmodSync(path, stat.mode & 0o100 ? 0o755 : 0o644);
  } else {
    throw new Error(`${path} in the copy is no file or folder`);
  }
}

const complete = (copy) => existsSync(join(copy, MARKER));

async function records(home) {
  const { listTerminalWorkerRecords } = await load("terminal/terminal-worker-record.js");
  const files = await listTerminalWorkerRecords(home);
  if (files.some((file) => "error" in file)) process.exit(3);
  const names = new Set();
  // An empty name is none, as Paseo reads it (a worker run from source).
  for (const file of files) if (file.record.runtime) names.add(file.record.runtime);
  if (names.size > MAX_IN_USE || [...names].some((name) => !COPY_NAME.test(name) || name === "." || name === ".."))
    process.exit(3);
  for (const name of names) console.log(name);
}

async function copy(copies, prune) {
  const { prepareTerminalWorkerRuntime } = await load("terminal/terminal-worker-runtime.js");
  const paseoVersion = JSON.parse(readFileSync(join(server, "package.json"), "utf8")).version;
  const runtime = join(dist, "terminal", "terminal-worker-runtime.js");
  const nodePtyDirectory = dirname(createRequire(runtime).resolve("node-pty/package.json"));
  const bundleDirectory = join(dist, "terminal-worker");
  for (const name of readdirSync(copies)) {
    if (name.startsWith(STAGE)) rmSync(join(copies, name), { recursive: true, force: true });
  }
  const stage = mkdtempSync(join(copies, STAGE));
  let name;
  let file;
  try {
    const entry = prepareTerminalWorkerRuntime({ paseoHome: stage, paseoVersion, bundleDirectory, nodePtyDirectory });
    name = entry.runtime;
    file = basename(entry.scriptPath);
    const target = join(copies, name);
    if (!complete(target)) {
      openToRead(dirname(entry.scriptPath));
      // A folder of that name without the marker is a copy that stopped in between: no worker runs from it.
      rmSync(target, { recursive: true, force: true });
      renameSync(dirname(entry.scriptPath), target);
    }
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
  if (prune) {
    const keep = new Set([name, ...prune]);
    for (const other of readdirSync(copies)) {
      if (!keep.has(other) && !other.startsWith(STAGE) && complete(join(copies, other)))
        rmSync(join(copies, other), { recursive: true, force: true });
    }
  }
  console.log(join(copies, name, file));
}

try {
  if (mode === "records") await records(folder);
  else await copy(folder, rest[0] === "--prune" ? rest.slice(1) : undefined);
} catch (error) {
  console.error(
    `box mode: no copy of Paseo's terminal worker (${error instanceof Error ? error.message : String(error)})`,
  );
  process.exit(1);
}
