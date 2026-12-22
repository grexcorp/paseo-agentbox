// The step of box mode's setup (box-mode/setup.sh) that writes the plugin's own starter and its neutral start file
// into the plugin's data folder in PASEO_HOME, before the daemon's first start in box mode. Box mode's guard
// (no-host-start) runs every start Paseo makes without the plugin's hook (the model list, the version check, a draft's
// lists, an ACP probe) through that file, and ends with 78 while it is missing; the plugin writes it only at its own
// start, after Paseo's first model list. Called only by setup.sh, as the host user, while the daemon is stopped and
// PASEO_HOME is the host user's (`podman unshare chown -R` then hands both files to the boxes' user, as the plugin's).
//
//   check --home <PASEO_HOME> --node <the daemon's node> --podman <the daemon's podman> --server <@getpaseo/server>
//   on    (the same)
//
// The text is the plugin's own: server/own-starter.ts (`neutralStartFiles`), built with the esbuild of Paseo's server,
// which the daemon builds the plugin with too, so there is no second copy of it. Each path must be absolute; podman as
// the daemon's PATH finds it with links resolved, as the plugin's program check starts it.
// check: builds the text and writes nothing. on: writes both files (mode 0600) through a temporary file and a rename,
// over what lies there, in the data folder (mode 0700). The plugin writes both again at its start.
// Every refusal prints one sentence on stderr and exits 78, before anything changed.
import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

const PLUGIN = dirname(dirname(fileURLToPath(import.meta.url)));

function refuse(sentence) {
  process.stderr.write(`Box mode setup: ${sentence}; nothing was changed.\n`);
  process.exit(78);
}

function parse(argv) {
  const [how, ...rest] = argv;
  if (how !== "on" && how !== "check") refuse("neutral-start.mjs needs check or on");
  const given = { how };
  for (let i = 0; i < rest.length; i += 2) {
    const [flag, value] = [rest[i], rest[i + 1]];
    if (!["--home", "--node", "--podman", "--server"].includes(flag)) refuse(`neutral-start.mjs does not know ${flag}`);
    if (value === undefined || !isAbsolute(value)) refuse(`neutral-start.mjs needs an absolute path after ${flag}`);
    given[flag.slice(2)] = value;
  }
  for (const needed of ["home", "node", "podman", "server"])
    if (!given[needed]) refuse(`neutral-start.mjs needs --${needed}`);
  return given;
}

/** The files as server/own-starter.ts makes them, built with the esbuild of Paseo's server. */
async function files(given) {
  // Paseo's server finds esbuild and the modules it hands the plugin at run time (@getpaseo/plugin, zod), which the
  // plugin's folder need not hold: they are looked up in the server's node_modules folders, as Node looks them up there.
  const server = createRequire(join(given.server, "package.json"));
  let esbuild;
  try {
    esbuild = server("esbuild");
  } catch {
    refuse(`found no esbuild of Paseo's server in ${given.server} to build the plugin's neutral start file`);
  }
  let made;
  try {
    const built = await esbuild.build({
      entryPoints: [join(PLUGIN, "server", "own-starter.ts")],
      absWorkingDir: PLUGIN,
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node20",
      nodePaths: server.resolve.paths("esbuild") ?? [],
      write: false,
      logLevel: "silent",
    });
    const module = await import(
      `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString("base64")}`
    );
    made = module.neutralStartFiles({ home: given.home, node: given.node, podman: given.podman });
  } catch {
    refuse("the plugin's neutral start file could not be built from server/own-starter.ts");
  }
  return made;
}

const given = parse(process.argv.slice(2));
const made = await files(given);
if (given.how === "on") {
  for (const { path, content, mode } of made) {
    const folder = dirname(path);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    chmodSync(folder, 0o700);
    const next = `${path}.box-mode-setup`;
    writeFileSync(next, content, { mode });
    chmodSync(next, mode);
    renameSync(next, path);
  }
}
