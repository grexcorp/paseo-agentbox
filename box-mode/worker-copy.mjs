// The copy of Paseo's terminal worker the daemon runs in box mode, made by box mode's starter (paseo-daemon-ns.sh) as
// the host user before each start of the daemon, and by box mode's updater (paseo-updater.mjs) for the Paseo it is
// about to swap in, whose worker Paseo starts without a new start of the daemon. Paseo itself copies its worker bundle, its shell integration and
// node-pty into `$PASEO_HOME/terminal-worker/<version>-<hash>/` and starts the worker from there, so a worker outlives
// an update of the install. In box mode PASEO_HOME is the boxes' user's, who could change those files or put a package
// into a node_modules folder above them; the patched Paseo (apply-patch.mjs) starts the worker only from the folder of
// copies named in BOX_MODE_TERMINAL_WORKER_COPIES, which only the host user can change, and makes no copy itself.
// Here Paseo's own copy (prepareTerminalWorkerRuntime, of the install the daemon runs) is made in a stage, opened to
// read for the boxes' uid and moved into that folder under the name Paseo gives it, unless a finished copy of that name
// is there. With PASEO_HOME given (the starter), copies no worker record there names are removed, the new one kept; with
// a record that cannot be read none is (it could name a copy a live worker runs from). Prints the worker's entry, the file the daemon runs.
// docs/security.md, "Box mode: the daemon's module search".
//
// Usage: node worker-copy.mjs <@getpaseo/server folder> <folder of copies> [<PASEO_HOME>]
// Exit 1 with one line on stderr on any failure.
import { chmodSync, existsSync, lstatSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

/** Written last into a finished copy by Paseo (`RUNTIME_MARKER` of terminal-worker-runtime.js). */
const MARKER = "paseo-terminal-worker-runtime.json";
/** The stages' names, left only by a start that stopped in between; removed at the next. */
const STAGE = ".stage-";

const args = process.argv.slice(2);
if (args.length < 2 || args.length > 3 || !args.every((arg) => arg.startsWith("/"))) {
  console.error("usage: node worker-copy.mjs <@getpaseo/server folder> <folder of copies> [<PASEO_HOME>]");
  process.exit(2);
}
const [server, copies, home] = args;
const dist = join(server, "dist", "server");
const load = (file) => import(pathToFileURL(join(dist, file)).href);

/** `path` and everything below it readable for everyone, closed to writes of group and others: the daemon's uid runs it. */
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

const complete = (folder) => existsSync(join(folder, MARKER));

try {
  const { prepareTerminalWorkerRuntime } = await load("terminal/terminal-worker-runtime.js");
  const { listTerminalWorkerRecords } = await load("terminal/terminal-worker-record.js");
  const { resolveDaemonVersion } = await load("server/daemon-version.js");
  // As Paseo's daemon resolves each (bootstrap.js, resolveTerminalWorkerEntry), so the copy gets the name it looks for.
  const paseoVersion = resolveDaemonVersion(pathToFileURL(join(dist, "server", "bootstrap.js")).href);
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
    const made = dirname(entry.scriptPath);
    const target = join(copies, name);
    if (!complete(target)) {
      openToRead(made);
      // A folder of that name without the marker is a copy that stopped in between: no worker runs from it.
      rmSync(target, { recursive: true, force: true });
      try {
        renameSync(made, target);
      } catch (error) {
        // Another start moved its copy in first.
        if (!complete(target)) throw error;
      }
    }
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }

  const records = home === undefined ? undefined : await listTerminalWorkerRecords(home);
  if (records && !records.some((file) => "error" in file)) {
    const inUse = new Set([name, ...records.map((file) => file.record.runtime).filter(Boolean)]);
    for (const other of readdirSync(copies)) {
      if (!inUse.has(other) && !other.startsWith(STAGE) && complete(join(copies, other)))
        rmSync(join(copies, other), { recursive: true, force: true });
    }
  }
  console.log(join(copies, name, file));
} catch (error) {
  console.error(
    `box mode: no copy of Paseo's terminal worker (${error instanceof Error ? error.message : String(error)})`,
  );
  process.exit(1);
}
