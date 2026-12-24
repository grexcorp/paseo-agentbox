// How a Podman run that did not end with 0 reads in the daemon's log: its exit code and why, from what it printed. That
// text is foreign, so it is made here alone: short, on one line (server/log-text.ts), and with what looks like a secret
// taken out before it is cut. An image build's output holds whatever the Containerfile's commands print, so of its
// step only the number and the instruction are named, never the text. Nothing of it goes into an answer.

import { logLine, outside, type LogText } from "./log-text";

/** What of a run its reason is read from. */
export interface PodmanExit {
  code: number;
  stderr: string;
}

/** The most characters of Podman's own reason, kept from its start. */
const REASON_MAX = 300;
/** The most characters of a build's last lines, kept from their end. */
const OUTPUT_MAX = 400;
/** The most lines of an error output without an `Error:` line, and of each output of a build. */
const LAST_LINES = 3;

/**
 * `exit <code>: <Podman's reason>`, or `exit <code>` when it gave none. `names` for a run whose error output is a host
 * program's that names files of a box (`podman unshare rm`): what stands in quotes is then left out.
 */
export function podmanExit({ code, stderr }: PodmanExit, names: "kept" | "hidden" = "kept"): LogText {
  const { error, before } = readError(stderr, "");
  const lasting = error.length > 0 ? error : before.slice(-LAST_LINES);
  return withReason(code, names === "kept" ? lasting : lasting.map((line) => line.replace(/'.*'/, HIDDEN)));
}

/**
 * The same for an image build, with the step it failed at (`step 3/7 RUN`) and the last lines printed since it began, of
 * the standard output first and then of the error output: over the socket Podman puts what a step prints on the first,
 * else on both.
 */
export function buildExit({ code, stdout, stderr }: PodmanExit & { stdout: string }): LogText {
  const out = lines(stdout);
  const at = out.findLastIndex((line) => STEP.test(line));
  const step = STEP.exec(out[at] ?? "");
  const { error, instruction, before } = readError(stderr, step?.[2] ?? "");
  const last = [withoutSecrets(out.slice(at + 1)), before]
    .flatMap((printed) => printed.filter((line) => !line.startsWith("+")).slice(-LAST_LINES))
    .join(" | ");
  const named = step ? `step ${step[1] ?? ""} ${step[3]}` : instruction === "" ? "" : `step ${instruction}`;
  const end = withReason(code, error);
  const where = named === "" ? end : logLine`${outside(named)}, ${end}`;
  if (last === "") return where;
  const kept = last.length <= OUTPUT_MAX ? last : `...${last.slice(-OUTPUT_MAX)}`;
  return logLine`${where}; last output: ${outside(kept)}`;
}

const withReason = (code: number, reason: readonly string[]): LogText => {
  const text = outside(reason.join(" "), REASON_MAX);
  return text === "" ? logLine`exit ${outside(code)}` : logLine`exit ${outside(code)}: ${text}`;
};

/** A build's line for a step, also one of several stages: its number, its text and of that the instruction. */
const STEP = /^(?:\[\d{1,4}\/\d{1,4}\] )?STEP (\d{1,4}(?:\/\d{1,4})?): (([A-Za-z]{1,20})\b.*)$/;

/** The lines of `text` that hold something, without the time and level Podman's log puts before its message. */
const lines = (text: string): string[] =>
  text
    .split(/[\r\n]+/)
    .map((line) => line.trim().replace(/^time="[^"]{0,64}" level=[a-z]{1,16} msg=/, ""))
    .filter((line) => line !== "");

/** Podman's last `Error:` with the lines after it, and the lines before it, all without a step's text (`step`, where known) and without secrets. */
function readError(stderr: string, step: string): { error: string[]; instruction: string; before: string[] } {
  const all = lines(stderr);
  const at = all.findLastIndex((line) => line.startsWith(ERROR));
  const instruction = /building at STEP "([A-Za-z]{1,20})/.exec(all[at] ?? "")?.[1] ?? "";
  const bare = withoutSecrets(all.map((line) => withoutStep(line, step)));
  if (at < 0) return { error: [], instruction, before: bare };
  return { error: [bare[at]!.slice(ERROR.length), ...bare.slice(at + 1)], instruction, before: bare.slice(0, at) };
}

const ERROR = "Error: ";
/** Where Podman's errors repeat a step: its text, or all of it with the image's variables. */
const STEP_TEXTS: ReadonlyArray<readonly [begin: string, end: string]> = [
  ['building at STEP "', '": '],
  ["for step {", "}: "],
];

/** `line` without a step's text: `step` where it is known, else up to the last end one can have, as it may hold ends. */
function withoutStep(line: string, step: string): string {
  const known = step === "" ? line : line.replaceAll(`building at STEP "${step}": `, "");
  const bare = STEP_TEXTS.reduce(withoutPart, known);
  return step === "" ? bare : bare.replaceAll(step, HIDDEN);
}

/** `text` without what lies from `begin` to the last `end`, or to its own end. */
function withoutPart(text: string, [begin, end]: readonly [string, string]): string {
  const from = text.indexOf(begin);
  if (from < 0) return text;
  const to = text.lastIndexOf(end);
  return `${text.slice(0, from)}${to < from + begin.length ? "" : text.slice(to + end.length)}`;
}

const HIDDEN = "***";
/**
 * A name of a secret with what stands between it and its value: a `=` or `:`, the space after an option, or the line's
 * end. Not the words of Podman's own registry errors, which are followed by the reason.
 */
const NAMED =
  /(?:(?<!retrieve auth )token|secret|(?<!username\/)passwo?r?d|passphrase|pwd|credential|authorization|cookie|session|api[-_]?key|access[-_]?key|private[-_]?key|(?<![a-z])(?:pass|auth)(?![a-z]))[\w-]{0,64}["')\]]{0,3}\s{0,8}(?:[=:]|$)|(?<![\w-])--?[\w-]{0,64}(?:token|secret|passw|key)[\w-]{0,64}\s|(?<![\w-])(?:bearer|basic)(?:\s|$)/i;
/** The forms tokens have: known prefixes, and long runs that hold a digit and a letter (checked where used). */
const KNOWN_TOKEN = /(?<![A-Za-z0-9])(?:gh[a-z]_|github_pat_|glpat-|sk-|xox[a-z]-|eyJ)[A-Za-z0-9_.-]{8,}/g;
const LONG_RUN = /[A-Za-z0-9_]{20,}[=-]*/g;
const BASE64_WORD = /^[A-Za-z0-9+/=]{40,}$/;
const mixed = (text: string) => /\d/.test(text) && /[A-Za-z]/.test(text);

/**
 * `all` with what looks like a secret as `***`: a URL's user, password and query, the forms tokens have, and what
 * follows a word that names a secret (`token=`, `Password:`, `Bearer`) up to the end of its line, or the whole next line
 * when nothing follows there. In linear time: each pattern's repeats are bounded or can only match once.
 */
export function withoutSecrets(all: readonly string[]): string[] {
  let next = false;
  return all.map((line) => {
    if (next) {
      next = /^["']?(?:bearer|basic)$/i.test(line.trim());
      return HIDDEN;
    }
    const bare = line
      .split(/\s+/)
      .map((word) => (BASE64_WORD.test(word) && mixed(word) ? HIDDEN : withoutUrlSecrets(word)))
      .join(" ")
      .trim();
    const name = NAMED.exec(bare);
    const end = name === null ? bare.length : name.index + name[0].length;
    const value = bare.slice(end).trim();
    next = name !== null && value === "";
    const kept = bare
      .slice(0, end)
      .replace(KNOWN_TOKEN, HIDDEN)
      .replace(LONG_RUN, (run) => (mixed(run) ? HIDDEN : run));
    return value === "" ? kept : `${kept.trimEnd()} ${HIDDEN}`;
  });
}

/** `word` without the user, password and query of each URL in it. */
function withoutUrlSecrets(word: string): string {
  const [scheme = "", ...urls] = word.split("://");
  return [scheme, ...urls.map(withoutUserAndQuery)].join("://");
}

/** A host with a dot, or `localhost`, and its port: an `@` after it is the path's (`/@scope`, `image@sha256`). */
const HOST = /^(?:localhost|[^:@]*\.[^:@]*)(?::\d{1,5})?$/;

function withoutUserAndQuery(url: string): string {
  const at = url.lastIndexOf("@");
  const slash = url.indexOf("/");
  const inPath = slash >= 0 && slash < at && HOST.test(url.slice(0, slash));
  const bare = at < 0 || inPath ? url : `${HIDDEN}${url.slice(at)}`;
  const query = bare.indexOf("?");
  return query < 0 ? bare : `${bare.slice(0, query + 1)}${HIDDEN}`;
}
