// The versions `setup.sh update` works with. What it reads on stdin may come from the daemon, whose user the boxes
// share: a version leaves here only as an exact semver, a text only as one short line of printable characters.
// Prints its answer; exit 1, printing nothing, when the input is not what it should be.
//   package          stdin: the plugin's package.json          -> its version
//   exact            stdin: `npm view ... version --json`      -> the one version it names
//   installed        stdin: `paseo plugin ls agentbox --json`  -> `npm|registry|other <version, or ->`
//   offer            stdin: `paseo plugin update agentbox --check --json` -> `<outcome> <version, or ->`
//   requires <paseo>  stdin: the plugin's paseo-plugin.json    -> what it needs when <paseo> is older, else nothing
//   line             stdin: any text                           -> its last line that is not empty
//   error            stdin: errors and answer of the CLI       -> the reason in them, as such a line
//   compare <a> <b>                                            -> older, same or newer: what <a> is to <b>
import { readFileSync, realpathSync } from "node:fs";
import { compareExact, exactVersion } from "../shared/exact-version.mjs";

const PACKAGE = "paseo-agentbox";
const PLUGIN = "agentbox";

/** The last line of `text` that is not empty, without control characters and cut to 300 characters. */
export function plainLine(text) {
  const lines = text
    .split(/[\r\n]+/)
    .map((line) =>
      line

        .replace(/\u001b\[[0-9;]*[A-Za-z]/g, "")
        .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, " ")
        .trim(),
    )
    .filter((line) => line !== "");
  return (lines.at(-1) ?? "").slice(0, 300);
}

const own = (list) => (Array.isArray(list) ? list : [list]).find((entry) => entry?.id === PLUGIN);

/** What `command` answers to `input`, or undefined. */
export function answer(command, input, a, b) {
  if (command === "line") return plainLine(input);
  if (command === "error") {
    const named = /"error":\s*("(?:[^"\\]|\\.)*")/.exec(input)?.[1];
    return plainLine(named ? JSON.parse(named) : input);
  }
  if (command === "compare") {
    if (!exactVersion(a) || !exactVersion(b)) return undefined;
    const order = compareExact(a, b);
    return order < 0 ? "older" : order > 0 ? "newer" : "same";
  }
  const read = JSON.parse(input);
  if (command === "exact") return exactVersion(read);
  if (command === "requires") {
    // The plugin names one oldest Paseo; Paseo itself reads any other range when it takes the plugin.
    const range = read?.requirements?.paseo;
    const floor = typeof range === "string" ? exactVersion(/^>=\s*(\S+)$/.exec(range)?.[1]) : undefined;
    // A nightly counts as its release, as in Paseo's own check (`assertPluginCompatibility`).
    return floor && exactVersion(a) && compareExact(a.split("-")[0], floor) < 0 ? `${floor} or later` : "";
  }
  if (command === "package") return read?.name === PACKAGE ? exactVersion(read.version) : undefined;
  const entry = own(read);
  if (!entry) return undefined;
  if (command === "installed") {
    const { identity, currentRevision } = entry.installation ?? {};
    const ours = identity?.kind === "npm" && identity.packageName === PACKAGE;
    return `${!ours ? "other" : identity.registry ? "registry" : "npm"} ${exactVersion(currentRevision) ?? "-"}`;
  }
  if (command === "offer") {
    const outcome = ["update", "current", "installed-newer"].find((known) => known === entry.outcome) ?? "error";
    const version = entry.target?.kind === "npm" ? exactVersion(entry.target.version) : undefined;
    return `${version ? outcome : "error"} ${version ?? "-"}`;
  }
  return undefined;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(import.meta.filename)) {
  const [command = "", a = "", b = ""] = process.argv.slice(2);
  let said;
  try {
    said = answer(command, command === "compare" ? "" : readFileSync(0, "utf8"), a, b);
  } catch {
    said = undefined;
  }
  if (said === undefined) process.exitCode = 1;
  else process.stdout.write(`${said}\n`);
}
