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

const PACKAGE = "paseo-agentbox";
const PLUGIN = "agentbox";
const NUMBER = "(?:0|[1-9]\\d{0,8})";
const WORD = `(?:${NUMBER}|\\d*[A-Za-z-][0-9A-Za-z-]*)`;
const VERSION = new RegExp(`^(${NUMBER})\\.(${NUMBER})\\.(${NUMBER})(?:-(${WORD}(?:\\.${WORD})*))?$`);

/** `value` when it is one exact version (semver, without build metadata), else undefined. */
export function exactVersion(value) {
  return typeof value === "string" && value.length <= 64 && VERSION.test(value) ? value : undefined;
}

/** Below 0 when the exact version `a` is older than `b`, 0 when equal, above 0 when newer (semver's precedence). */
export function compareExact(a, b) {
  const [x, y] = [a, b].map((version) => {
    const match = VERSION.exec(version);
    if (!match) throw new Error("not a version");
    return { numbers: match.slice(1, 4).map(Number), words: match[4]?.split(".") ?? [] };
  });
  for (let i = 0; i < 3; i++) if (x.numbers[i] !== y.numbers[i]) return x.numbers[i] - y.numbers[i];
  // A release is newer than its prereleases.
  if (x.words.length === 0 || y.words.length === 0) return y.words.length - x.words.length;
  for (let i = 0; i < Math.min(x.words.length, y.words.length); i++) {
    const [v, w] = [x.words[i], y.words[i]];
    if (v === w) continue;
    const [m, n] = [/^\d+$/.test(v), /^\d+$/.test(w)];
    if (m && n) return Number(v) - Number(w);
    if (m !== n) return m ? -1 : 1;
    return v < w ? -1 : 1;
  }
  return x.words.length - y.words.length;
}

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
    return floor && exactVersion(a) && compareExact(a, floor) < 0 ? `${floor} or later` : "";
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
