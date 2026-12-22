// Writes the plugin's own starter and its neutral start file into the plugin's data folder in PASEO_HOME, for box
// mode's setup before the daemon's first start in box mode. Box mode's guard (no-host-start) runs every start Paseo
// makes without the plugin's hook (the model list, the version check, a draft's lists, an ACP probe) through that file,
// and ends with 78 while it is missing; the plugin writes it only at its own start, after Paseo's first model list.
// Not run as it is: it imports server/own-starter.ts, and neutral-start.sh builds it with the esbuild of Paseo's server
// (the daemon builds the plugin with it too) and runs the build, so the text is the plugin's own (`neutralStartFiles`)
// and there is no second copy of it.
//
//   check|on --home <PASEO_HOME> --node <the daemon's node> --podman <the podman the daemon's PATH finds>
//
// Each path must be absolute; the podman's links resolved, as the plugin's program check starts it. check: makes the
// text and writes nothing. on: writes both files (mode 0600) through a temporary file and a rename, over what lies
// there, in the data folder (mode 0700). The plugin writes both again at its start.
// Every refusal prints one sentence on stderr and exits 78, before anything changed.
import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import { neutralStartFiles } from "../server/own-starter.ts";

const FLAGS = ["--home", "--node", "--podman"];

function refuse(sentence) {
  process.stderr.write(`Box mode setup: ${sentence}; nothing was changed.\n`);
  process.exit(78);
}

function parse(argv) {
  const [how, ...rest] = argv;
  if (how !== "on" && how !== "check") refuse("neutral-start needs check or on");
  const given = { how };
  for (let i = 0; i < rest.length; i += 2) {
    const [flag, value] = [rest[i], rest[i + 1]];
    if (!FLAGS.includes(flag)) refuse(`neutral-start does not know ${flag}`);
    if (value === undefined || !isAbsolute(value)) refuse(`neutral-start needs an absolute path after ${flag}`);
    given[flag.slice(2)] = value;
  }
  for (const flag of FLAGS) if (given[flag.slice(2)] === undefined) refuse(`neutral-start needs ${flag}`);
  return given;
}

const given = parse(process.argv.slice(2));
const files = neutralStartFiles({ home: given.home, node: given.node, podman: given.podman });
if (given.how === "on") {
  for (const { path, content, mode } of files) {
    const folder = dirname(path);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    chmodSync(folder, 0o700);
    const next = `${path}.box-mode-setup`;
    writeFileSync(next, content, { mode });
    chmodSync(next, mode);
    renameSync(next, path);
  }
}
