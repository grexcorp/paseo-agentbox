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
/** The most lines of a build's output, or of an error output without an `Error:` line. */
const LAST_LINES = 5;

/** `exit <code>: <Podman's reason>`, or `exit <code>` when it gave none. */
export function podmanExit({ code, stderr }: PodmanExit): LogText {
  const { error, before } = readError(stderr);
  const reason = error === "" ? before.slice(-LAST_LINES).join(" | ") : error;
  return withReason(code, reason);
}

/**
 * The same for an image build, with the step it failed at (`step 3/7 RUN`) and the last lines that step printed. Over
 * the socket Podman puts what the steps print on its standard output, else on both.
 */
export function buildExit({ code, stdout, stderr }: PodmanExit & { stdout: string }): LogText {
  const { error, instruction, before } = readError(stderr);
  const out = lines(stdout);
  const at = out.findLastIndex((line) => STEP.test(line));
  const step = STEP.exec(out[at] ?? "");
  const printed = [...out.slice(at + 1), ...before].filter((line) => !STEP.test(line) && !line.startsWith("+"));
  const named = step ? `step ${step[1]} ${step[2]}` : instruction === "" ? "" : `step ${instruction}`;
  const last = withoutSecrets(printed.slice(-LAST_LINES).join(" | "));
  const end = withReason(code, error);
  const where = named === "" ? end : logLine`${outside(named)}, ${end}`;
  if (last === "") return where;
  const kept = last.length <= OUTPUT_MAX ? last : `...${last.slice(-OUTPUT_MAX)}`;
  return logLine`${where}; last output: ${outside(kept)}`;
}

const withReason = (code: number, reason: string): LogText => {
  const text = outside(withoutSecrets(reason), REASON_MAX);
  return text === "" ? logLine`exit ${outside(code)}` : logLine`exit ${outside(code)}: ${text}`;
};

/** A build's line for a step, also one of several stages: its number and its instruction. */
const STEP = /^(?:\[\d{1,4}\/\d{1,4}\] )?STEP (\d{1,4}\/\d{1,4}): ([A-Za-z]{1,20})/;

/** The lines of `text` that hold something, without the time and level Podman's log puts before its message. */
const lines = (text: string): string[] =>
  text
    .split(/[\r\n]/)
    .map((line) => line.trim().replace(/^time="[^"]{0,64}" level=[a-z]{1,16} msg=/, ""))
    .filter((line) => line !== "");

/** Podman's last `Error:` with the lines after it, without a step's text; and the lines before it. */
function readError(stderr: string): { error: string; instruction: string; before: string[] } {
  const all = lines(stderr);
  const at = all.findLastIndex((line) => /^Error: /.test(line));
  if (at < 0) return { error: "", instruction: "", before: all };
  const whole = all.slice(at).join(" ").slice("Error: ".length);
  const instruction = /building at STEP "([A-Za-z]{1,20})/.exec(whole)?.[1] ?? "";
  return { error: STEP_TEXTS.reduce(withoutPart, whole), instruction, before: all.slice(0, at) };
}

/** Where Podman's errors repeat a step: its text, or all of it with the image's variables. */
const STEP_TEXTS: ReadonlyArray<readonly [begin: string, end: string]> = [
  ['building at STEP "', '": '],
  ["for step {", "}: "],
];

/** `text` without what lies between `begin` and the last `end`: a step's text can hold `end` too. */
function withoutPart(text: string, [begin, end]: readonly [string, string]): string {
  const from = text.indexOf(begin);
  if (from < 0) return text;
  const to = text.lastIndexOf(end);
  return `${text.slice(0, from)}${to < from + begin.length ? "" : text.slice(to + end.length)}`;
}

const HIDDEN = "***";
/** A word that names a secret, up to its value when that is in the same word. */
const SECRET_NAME =
  /(?:token|secret|passwo?r?d|passphrase|pwd|credential|authorization|cookie|api[-_]?key|access[-_]?key|private[-_]?key)[^=:]{0,64}([=:]?)/i;
/** The word before a secret in a header's value. */
const SCHEME = /^["']?(?:bearer|basic)["']?$/i;
/** The forms tokens have: known prefixes, and long runs that hold a digit and a letter (checked where used). */
const KNOWN_TOKEN = /\b(?:gh[a-z]_|github_pat_|glpat-|sk-|xox[a-z]-|eyJ)[A-Za-z0-9_.-]{8,}/g;
const LONG_RUN = /[A-Za-z0-9_]{20,}[=-]*/g;
const BASE64_WORD = /^[A-Za-z0-9+/=]{40,}$/;

/**
 * `text` with what looks like a secret as `***`: a URL's user, password and query, the value after a word that names
 * one (`token=`, `Password:`, `Bearer`), and the forms tokens have. It goes word by word, so in linear time.
 */
export function withoutSecrets(text: string): string {
  let next = false;
  return text
    .split(/\s+/)
    .map((word) => {
      if (next) {
        next = SCHEME.test(word);
        return next ? word : HIDDEN;
      }
      if (SCHEME.test(word)) {
        next = true;
        return word;
      }
      const url = withoutUrlSecrets(word);
      const name = SECRET_NAME.exec(url);
      if (name) {
        const end = name.index + name[0].length;
        const value = url.slice(end).replace(/^["']+/, "");
        if (name[1] !== "" && value !== "") return `${url.slice(0, end)}${HIDDEN}`;
        next = name[1] !== "" || url.startsWith("--");
        return url;
      }
      if (BASE64_WORD.test(url) && /\d/.test(url)) return HIDDEN;
      return url
        .replace(KNOWN_TOKEN, HIDDEN)
        .replace(LONG_RUN, (run) => (/\d/.test(run) && /[A-Za-z]/.test(run) ? HIDDEN : run));
    })
    .join(" ")
    .trim();
}

function withoutUrlSecrets(word: string): string {
  const start = word.indexOf("://");
  if (start < 0) return word;
  const at = word.lastIndexOf("@");
  const bare = at < start ? word : `${word.slice(0, start + 3)}${HIDDEN}${word.slice(at)}`;
  const query = bare.indexOf("?", start);
  return query < 0 ? bare : `${bare.slice(0, query + 1)}${HIDDEN}`;
}
