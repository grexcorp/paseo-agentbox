// The host user's side of Paseo's update button in box mode. The daemon runs as the boxes' uid and cannot change
// Paseo's install, which is the host user's (docs/setup.md, "Box mode: a Paseo patched for it"); its `npm` is the shim
// box-mode/bin/npm, which hands Paseo's two update calls to this updater as one line each. It runs as the host user,
// as the user unit paseo-box-updater.service, started by paseo-box-updater.socket on the first request. The starter
// hands that socket to the boxes' uid alone (`--update-socket`). One line per connection, one JSON answer
// ({ code, stdout, stderr }, as npm's exit code and output):
//   "ls"              -> what `npm -g ls @getpaseo/cli --json --long` prints for the install
//   "install <spec>"  -> <spec> is "latest" or a release x.y.z (a nightly x.y.z-nightly.<date>.<n> only with
//                        --allow-nightly), nothing else
// An install resolves the exact version on the registry and refuses one below FLOOR, below the installed one, or a
// nightly unless allowed. It installs into a stage next to the install (npm checks each download's integrity against
// the registry), applies the box-mode patch (apply-patch.mjs beside this file), checks the patched allocator's sha256
// against allocator-sha256.txt beside this file, and only then swaps the stage in with one rename (renameat2
// RENAME_EXCHANGE, `mv --exchange`). Anything else changes nothing and says so in one sentence. Right after the swap it
// makes the copy of the new terminal worker the patched Paseo starts the worker from (worker-copy.mjs beside this file,
// under flock, into the folder of copies the unit names with --copies, the starter's): Paseo starts the new worker
// without a new start of the daemon. Made after the swap, so a start of the daemon in between keeps it.
// Limits (LIMITS): one request at a time, one line of at most `lineBytes`, a deadline per request, a number of
// requests per minute, a number of open connections; the unit adds memory and task limits. docs/security.md, "Box
// mode: Paseo's update button", says what this gives the daemon and what not.
//
// Usage (from the unit): node paseo-updater.mjs --prefix <npm prefix of Paseo's install> [--registry <url>]
//          [--allow-nightly]
// It listens only on the socket systemd hands it (LISTEN_FDS); it refuses to start when its own files, the install
// or a folder above them can be changed by anyone but root and the user it runs as.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, relative } from "node:path";

const CLI = "@getpaseo/cli";
const HERE = import.meta.dirname;
/**
 * The oldest Paseo the box-mode patch fits: the first that runs the port script through `command.run.before` with
 * purpose `port` (getpaseo/paseo#14382, first in this nightly). Older ones are refused here at once; for newer ones the
 * patch itself decides.
 */
export const FLOOR = "0.22.4-nightly.20261222.4";
/** The registry an install comes from unless the unit names another one. */
export const REGISTRY = "https://registry.npmjs.org/";
/** What one request may take, and how many may come. */
export const LIMITS = Object.freeze({
  /** The longest request line, its newline included. */
  lineBytes: 64,
  /** How long a connection may take to send its line. */
  readMs: 5_000,
  /** How long one request may take in all; Paseo waits 300 s for npm. */
  requestMs: 240_000,
  /** How many requests are taken in any 60 s (Paseo's button sends three). */
  perMinute: 30,
  /** How many connections may be open at once. */
  connections: 4,
});
/** The name of a stage below the prefix; one left from a stop in between is removed at the next start. */
const STAGE = ".paseo-update-";
/** The most output kept of one command. */
const OUTPUT_BYTES = 1 << 20;

const NUMBER = "(0|[1-9]\\d{0,3})";
const RELEASE = new RegExp(`^${NUMBER}\\.${NUMBER}\\.${NUMBER}$`);
const NIGHTLY = new RegExp(`^${NUMBER}\\.${NUMBER}\\.${NUMBER}-nightly\\.(\\d{8})\\.([1-9]\\d{0,3})$`);

/** The parts of a release or nightly version, compared in order; a release sorts after the nightlies before it. */
function parts(version) {
  const release = RELEASE.exec(version);
  if (release) return [...release.slice(1, 4).map(Number), 1, 0, 0];
  const nightly = NIGHTLY.exec(version);
  if (nightly) return [...nightly.slice(1, 4).map(Number), 0, Number(nightly[4]), Number(nightly[5])];
  return null;
}

/** Below 0 when `a` is older than `b`, 0 when equal, above 0 when newer; both are releases or nightlies. */
export function compareVersions(a, b) {
  const x = parts(a);
  const y = parts(b);
  if (!x || !y) throw new Error(`not a version: ${x ? b : a}`);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

const isRelease = (version) => RELEASE.test(version);
const isNightly = (version) => NIGHTLY.test(version);
const fail = (text) => ({ code: 1, stdout: "", stderr: `Box mode: ${text}; nothing was changed.\n` });
const firstLine = (text) => String(text).trim().split("\n")[0] ?? "";
const lastLine = (text) => String(text).trim().split("\n").pop() ?? "";
const cliDir = (prefix) => join(prefix, "lib", "node_modules", "@getpaseo", "cli");
const versionOf = (dir) => JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version;

/**
 * Whether only root and the user this runs as can change `path`: it is root's or this user's, and group and others
 * cannot write it unless it is a sticky folder (as /tmp), and the same holds for every folder above it.
 */
export function aloneToChange(path) {
  const me = process.getuid?.();
  let at = path;
  for (;;) {
    const stat = lstatSync(at);
    const sticky = stat.isDirectory() && (stat.mode & 0o1000) !== 0;
    if ((stat.uid !== 0 && stat.uid !== me) || ((stat.mode & 0o022) !== 0 && !sticky)) return false;
    if (at === "/") return true;
    at = dirname(at);
  }
}

/**
 * Runs `file` in its own process group, killed as a whole once `signal` aborts; resolves with code and output, and at
 * the abort at once: a program that left the group (an install script calling setsid) may still hold the output open.
 */
function run(file, args, env, signal) {
  return new Promise((resolve) => {
    const child = spawn(file, args, { env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const out = { stdout: "", stderr: "" };
    for (const name of ["stdout", "stderr"]) {
      child[name].setEncoding("utf8");
      child[name].on("data", (chunk) => {
        if (out[name].length < OUTPUT_BYTES) out[name] += chunk;
      });
    }
    const kill = () => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // gone already
      }
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ code: 1, ...out });
    };
    signal.addEventListener("abort", kill, { once: true });
    child.on("error", (error) => {
      signal.removeEventListener("abort", kill);
      resolve({ code: 1, stdout: "", stderr: error.message });
    });
    child.on("close", (code) => {
      signal.removeEventListener("abort", kill);
      resolve({ code: code ?? 1, ...out });
    });
  });
}

/**
 * Installs Paseo `version` from `registry` into the empty folder `stage` and patches it for box mode there, for the
 * updater below and for `setup.sh update`: { staged, server, sum } (the CLI's folder, the server in it, the patched
 * allocator's sha256), or { failed } with the answer that says why. `backup`: a folder for the files as they were
 * before the patch.
 */
async function stagePaseo({ version, stage, registry, npm, patch, allowlist, backup, env, signal, late }) {
  const npmInstall = await run(
    npm,
    ["install", "-g", "--prefix", stage, `--registry=${registry}`, "--no-audit", "--no-fund", `${CLI}@${version}`],
    env,
    signal,
  );
  if (signal.aborted) return { failed: late() };
  if (npmInstall.code !== 0) {
    return { failed: fail(`npm could not install Paseo ${version} (${lastLine(npmInstall.stderr)})`) };
  }
  const staged = cliDir(stage);
  const server = join(staged, "node_modules", "@getpaseo", "server");
  if (
    !existsSync(join(staged, "package.json")) ||
    !existsSync(join(server, "package.json")) ||
    versionOf(staged) !== version ||
    versionOf(server) !== version
  ) {
    return { failed: fail(`the download of Paseo ${version} is not laid out as box mode expects`) };
  }
  const patched = await run(process.execPath, [patch, ...(backup ? ["--backup", backup] : []), server], env, signal);
  if (signal.aborted) return { failed: late() };
  if (patched.code !== 0) {
    const misfit = patched.stdout
      .split("\n")
      .filter((line) => line.startsWith("MISFIT"))
      .join("; ");
    return {
      failed: fail(
        `the box-mode patch does not fit Paseo ${version} (${misfit || firstLine(patched.stderr) || "apply-patch failed"})`,
      ),
    };
  }
  const allocator = join(server, "dist", "server", "server", "workspace-service-port-allocator.js");
  const sum = createHash("sha256").update(readFileSync(allocator)).digest("hex");
  const allowed = readFileSync(allowlist, "utf8")
    .split("\n")
    .map((line) => line.trim());
  if (!allowed.includes(sum)) {
    return {
      failed: fail(
        `the patched port allocator of Paseo ${version} (${sum.slice(0, 12)}) is not on box mode's allowlist`,
      ),
    };
  }
  const closed = await run("chmod", ["-R", "go-w", staged], env, signal);
  if (signal.aborted) return { failed: late() };
  if (closed.code !== 0)
    return {
      failed: fail(`the files of Paseo ${version} could not be closed to others (${firstLine(closed.stderr)})`),
    };
  return { staged, server, sum };
}

/**
 * Starts the updater on `server`-to-be: returns a net.Server not yet listening. `options`:
 *   prefix        npm prefix of Paseo's install (lib/node_modules/@getpaseo/cli below it)
 *   registry      the registry (REGISTRY)
 *   allowNightly  takes nightlies too (false)
 *   copies        the folder of the terminal worker's copies, as the starter (paseo-daemon.sh) has it
 *   npm, patch, allowlist, workerCopy  npm, apply-patch.mjs, allocator-sha256.txt and worker-copy.mjs (default: npm
 *                 beside node, the files beside this one)
 *   limits        LIMITS, or some of them changed
 *   log           where each request's outcome goes (stderr, the unit's journal)
 */
export function createUpdater(options) {
  const prefix = options.prefix;
  const registry = options.registry ?? REGISTRY;
  const allowNightly = options.allowNightly ?? false;
  const npm = options.npm ?? join(dirname(process.execPath), "npm");
  const patch = options.patch ?? join(HERE, "apply-patch.mjs");
  const allowlist = options.allowlist ?? join(HERE, "allocator-sha256.txt");
  const workerCopy = options.workerCopy ?? join(HERE, "worker-copy.mjs");
  const copies = options.copies;
  const limits = { ...LIMITS, ...options.limits };
  const log = options.log ?? ((text) => process.stderr.write(`${text}\n`));
  const env = { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: process.env.HOME ?? "/nonexistent" };

  for (const name of readdirSync(prefix)) {
    if (name.startsWith(STAGE)) rmSync(join(prefix, name), { recursive: true, force: true });
  }

  function ls() {
    const dir = cliDir(prefix);
    const list = { path: join(prefix, "lib"), dependencies: { [CLI]: { version: versionOf(dir), path: dir } } };
    return { code: 0, stdout: `${JSON.stringify(list)}\n`, stderr: "" };
  }

  async function install(spec, signal) {
    const late = () => fail(`the update took longer than ${Math.round(limits.requestMs / 1000)} s`);
    const current = versionOf(cliDir(prefix));
    const view = await run(npm, ["view", `${CLI}@${spec}`, "version", "--json", `--registry=${registry}`], env, signal);
    if (signal.aborted) return late();
    if (view.code !== 0) return fail(`the registry names no Paseo ${spec} (${firstLine(view.stderr)})`);
    let version;
    try {
      version = JSON.parse(view.stdout);
    } catch {
      return fail(`the registry names no single Paseo for ${spec}`);
    }
    if (typeof version !== "string" || !(isRelease(version) || isNightly(version))) {
      return fail(`the registry names no single Paseo for ${spec}`);
    }
    if (isNightly(version) && !allowNightly)
      return fail(`Paseo ${version} is a nightly, which this updater does not take`);
    if (compareVersions(version, FLOOR) < 0)
      return fail(`Paseo ${version} is older than ${FLOOR}, the oldest box mode fits`);
    if (compareVersions(version, current) < 0)
      return fail(`Paseo ${version} is older than the installed ${current}, no downgrade`);
    if (compareVersions(version, current) === 0)
      return { code: 0, stdout: `up to date: ${CLI}@${current}\n`, stderr: "" };

    const stage = mkdtempSync(join(prefix, STAGE));
    try {
      const made = await stagePaseo({ version, stage, registry, npm, patch, allowlist, env, signal, late });
      if (made.failed) return made.failed;
      const { staged, server, sum } = made;
      const swapped = await run("mv", ["-T", "--exchange", staged, cliDir(prefix)], env, new AbortController().signal);
      if (swapped.code !== 0) return fail(`Paseo ${version} could not be swapped in (${firstLine(swapped.stderr)})`);
      log(`installed ${version} (was ${current}), allocator ${sum.slice(0, 12)}`);
      const installed = join(cliDir(prefix), relative(staged, server));
      const copied = await run(
        "flock",
        [copies, process.execPath, workerCopy, "copy", installed, copies],
        env,
        new AbortController().signal,
      );
      if (copied.code !== 0) {
        log(`no copy of the terminal worker of ${version}: ${lastLine(copied.stderr)}`);
        return {
          code: 1,
          stdout: "",
          stderr: `Box mode: Paseo ${version} is installed, but its terminal worker could not be copied (${lastLine(copied.stderr)}); terminals start again after a restart of the daemon.\n`,
        };
      }
      return {
        code: 0,
        stdout: `changed 1 package: ${CLI} ${current} -> ${version} (patched for box mode)\n`,
        stderr: "",
      };
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  }

  const SPEC = (spec) => spec === "latest" || isRelease(spec) || (allowNightly && isNightly(spec));
  let busy = false;
  let open = 0;
  const taken = [];

  async function handle(line) {
    const now = Date.now();
    while (taken.length > 0 && (taken[0] ?? 0) <= now - 60_000) taken.shift();
    if (taken.length >= limits.perMinute)
      return fail(`the updater takes at most ${limits.perMinute} requests a minute`);
    if (busy) return fail("the updater is busy with another request");
    taken.push(now);
    if (line === "ls") return ls();
    const asked = /^install (\S+)$/.exec(line);
    if (!asked?.[1]) return fail('the updater takes only "ls" or "install <version>"');
    const spec = asked[1];
    if (isNightly(spec) && !allowNightly) return fail(`Paseo ${spec} is a nightly, which this updater does not take`);
    if (!SPEC(spec)) return fail('the updater installs only "latest" or a release x.y.z');
    busy = true;
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), limits.requestMs);
    try {
      return await install(spec, deadline.signal);
    } finally {
      clearTimeout(timer);
      busy = false;
    }
  }

  return createServer({ allowHalfOpen: true }, (conn) => {
    if (open >= limits.connections) {
      conn.destroy();
      return;
    }
    open++;
    let buffer = Buffer.alloc(0);
    let answered = false;
    const answer = (line, reply) => {
      if (answered) return;
      answered = true;
      clearTimeout(reading);
      conn.removeAllListeners("data");
      void Promise.resolve(reply)
        .catch((error) => fail(`the updater failed (${error instanceof Error ? error.message : String(error)})`))
        .then((result) => {
          log(`request ${JSON.stringify(line.slice(0, limits.lineBytes))} -> ${result.code}`);
          // Closed from this side once sent: a client that never closes its own keeps no connection slot.
          conn.end(JSON.stringify(result), () => conn.destroy());
        });
    };
    const reading = setTimeout(() => answer("(none)", fail("no request came in time")), limits.readMs);
    conn.on("close", () => {
      clearTimeout(reading);
      open--;
    });
    conn.on("error", () => {});
    conn.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      const end = buffer.indexOf(0x0a);
      if (end !== -1 && end < limits.lineBytes) {
        const line = buffer.subarray(0, end).toString("utf8");
        answer(line, handle(line));
      } else if (buffer.length >= limits.lineBytes) {
        answer(
          buffer.subarray(0, limits.lineBytes).toString("utf8"),
          fail(`a request is longer than ${limits.lineBytes} bytes`),
        );
      }
    });
    conn.on("end", () => answer(buffer.toString("utf8"), fail("a request must end with a line break")));
  });
}

/**
 * `--stage <empty folder> --version <version> --backup <folder> --npm <npm>`: the update of box mode (setup.sh) has a
 * fresh, patched Paseo made in a folder of its own, with no socket and no swap. Exit 78 with one sentence when it fails.
 */
async function stageMain(argv) {
  const options = { stage: "", version: "", backup: "", npm: "" };
  for (let i = 0; i < argv.length; i += 2) options[argv[i].slice(2)] = argv[i + 1] ?? "";
  const { version } = options;
  const late = () => fail(`the download of Paseo ${version} was stopped or took longer than 10 minutes`);
  // npm runs in a process group of its own: a signal to this one ends it too, so it writes nothing after setup is gone.
  const stopped = new AbortController();
  for (const signal of ["SIGHUP", "SIGINT", "SIGTERM", "SIGQUIT"]) process.once(signal, () => stopped.abort());
  const made =
    isRelease(version) || isNightly(version)
      ? await stagePaseo({
          ...options,
          registry: REGISTRY,
          patch: join(HERE, "apply-patch.mjs"),
          allowlist: join(HERE, "allocator-sha256.txt"),
          env: { PATH: `${dirname(options.npm)}:/usr/bin:/bin`, HOME: process.env.HOME ?? "/nonexistent" },
          signal: AbortSignal.any([AbortSignal.timeout(600_000), stopped.signal]),
          late,
        })
      : { failed: fail(`the installed Paseo names no version box mode knows (${firstLine(version)})`) };
  if (!made.failed) return;
  process.stderr.write(made.failed.stderr);
  process.exitCode = 78;
}

function main(argv) {
  const usage =
    "usage: node paseo-updater.mjs --prefix <npm prefix> --copies <folder> [--registry <url>] [--allow-nightly]";
  const options = { prefix: "", copies: "", registry: REGISTRY, allowNightly: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--allow-nightly") options.allowNightly = true;
    else if ((arg === "--prefix" || arg === "--copies" || arg === "--registry") && argv[i + 1] !== undefined) {
      options[arg.slice(2)] = argv[++i];
    } else {
      process.stderr.write(`${usage}\n`);
      process.exit(2);
    }
  }
  const refuse = (text) => {
    process.stderr.write(`Box mode: ${text}; the updater did not start.\n`);
    process.exit(78);
  };
  if (!options.prefix.startsWith("/")) refuse(`--prefix ${options.prefix || "(none)"} is not an absolute path`);
  if (!options.copies.startsWith("/")) refuse(`--copies ${options.copies || "(none)"} is not an absolute path`);
  for (const path of [
    import.meta.filename,
    join(HERE, "apply-patch.mjs"),
    join(HERE, "allocator-sha256.txt"),
    join(HERE, "worker-copy.mjs"),
    cliDir(options.prefix),
  ]) {
    if (!existsSync(path)) refuse(`${path} is missing`);
    if (!aloneToChange(path)) refuse(`${path} or a folder above it is not root's or this user's alone to change`);
  }
  // The folder of copies as the starter checks it: a folder of this user's, no link, closed to group and others.
  const copies = existsSync(options.copies) ? lstatSync(options.copies) : undefined;
  if (
    !copies?.isDirectory() ||
    copies.uid !== process.getuid?.() ||
    (copies.mode & 0o022) !== 0 ||
    !aloneToChange(options.copies)
  )
    refuse(`--copies ${options.copies} is no folder of this user's alone to change (box mode's setup makes it)`);
  if (process.env.LISTEN_FDS !== "1" || process.env.LISTEN_PID !== String(process.pid)) {
    refuse("it runs only from its socket unit (paseo-box-updater.socket), which hands it the socket");
  }
  const server = createUpdater(options);
  server.listen({ fd: 3 }, () =>
    process.stderr.write(`listening on the socket of the unit, install ${options.prefix}\n`),
  );
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(import.meta.filename)) {
  if (process.argv[2] === "--stage") await stageMain(process.argv.slice(2));
  else main(process.argv.slice(2));
}
