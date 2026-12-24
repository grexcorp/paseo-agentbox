// How a Podman run that did not end with 0 reads in the daemon's log: its exit code and why, from what it printed. That
// text is foreign, so it is made here alone: short, on one line (server/log-text.ts), and with what looks like a secret
// taken out. The few patterns for that find no secret of an unknown form, so what the commands of the host's own
// Containerfile print is never logged, and of a build's step only its number and instruction. Nothing of it goes into an
// answer.

import { logLine, outside, type LogText } from "./log-text";

/** What of a run its reason is read from. */
export interface PodmanExit {
  code: number;
  stderr: string;
}

/** The most characters of a line that are looked at for secrets, so no pattern ever meets a long text. */
const LINE_MAX = 500;
/** The most characters of Podman's own reason, kept from its start. */
const REASON_MAX = 300;
/** The most characters of the last lines of each output of a build, kept from their end. */
const OUTPUT_MAX = 200;
/** The most lines of a reason, and of each output of a build. */
const LINES = 3;

/** `exit <code>: <Podman's reason>`, or `exit <code>` when it gave none. */
export function podmanExit({ code, stderr }: PodmanExit): LogText {
  const all = lines(stderr);
  return withReason(code, podmanError(all)?.text ?? all.slice(-LINES).map(shown).join(" "));
}

/** The cause at the end of a host program's error line: the system's words, no path and no quote. */
const CAUSE = /: ([A-Z][A-Za-z ,()-]{0,80})$/;

/**
 * The same for a run of a host program over a box's files (`podman unshare rm`), whose names are the box's to choose: when
 * Podman gave no reason of its own, only the cause at the end of the program's last line, such as `Permission denied`.
 */
export function boxFilesExit({ code, stderr }: PodmanExit): LogText {
  const all = lines(stderr);
  return withReason(code, podmanError(all)?.text ?? CAUSE.exec((all.at(-1) ?? "").slice(-LINE_MAX))?.[1] ?? "");
}

/**
 * The same for an image build, with the step it failed at (`step 3/7 RUN`). With `printed` also the last lines printed
 * since it began, of the standard output first and then of the error output: only for the plugin's own Containerfile,
 * which is public.
 */
export function buildExit(
  { code, stdout, stderr }: PodmanExit & { stdout: string },
  { printed }: { printed: boolean },
): LogText {
  const out = lines(stdout);
  const at = out.findLastIndex((line) => STEP.test(line));
  const [, number, instruction, rest = ""] = STEP.exec(out[at] ?? "") ?? [];
  const all = lines(stderr);
  const error = podmanError(all, instruction === undefined ? undefined : `${instruction}${rest}`);
  const end = withReason(code, error?.text ?? "");
  const where = instruction === undefined ? end : logLine`step ${outside(`${number} ${instruction}`)}, ${end}`;
  if (!printed) return where;
  const last = [out.slice(at + 1), all.slice(0, error?.at)]
    .map((lasting) => lasting.slice(-LINES).map(shown).join(" | "))
    .filter((text) => text !== "")
    .map((text) => (text.length <= OUTPUT_MAX ? text : `...${text.slice(-OUTPUT_MAX)}`))
    .join(" | ");
  return last === "" ? where : logLine`${where}; last output: ${outside(last)}`;
}

const withReason = (code: number, reason: string): LogText =>
  reason === "" ? logLine`exit ${outside(code)}` : logLine`exit ${outside(code)}: ${outside(reason, REASON_MAX)}`;

/** A build's line for a step, also one of several stages: its number, its instruction and the rest of its text. */
const STEP =
  /^(?:\[\d{1,4}\/\d{1,4}\] )?STEP (\d{1,4}(?:\/\d{1,4})?): (ADD|ARG|CMD|COPY|ENTRYPOINT|ENV|EXPOSE|FROM|HEALTHCHECK|LABEL|MAINTAINER|ONBUILD|RUN|SHELL|STOPSIGNAL|USER|VOLUME|WORKDIR)(\s.*)?$/i;

/** The lines of `text` that hold something, without the time and level Podman's log puts before its message. */
const lines = (text: string): string[] =>
  text
    .split(/[\r\n]+/)
    .map((line) => line.trim().replace(/^time="[^"]{0,64}" level=[a-z]{1,16} msg=/, ""))
    .filter((line) => line !== "");

const ERROR = "Error: ";

/** Podman's last `Error:` with the lines after it, without a step's text, and where it is; undefined when it gave none. */
function podmanError(all: readonly string[], step?: string): { text: string; at: number } | undefined {
  const at = all.findLastIndex((line) => line.startsWith(ERROR));
  if (at < 0) return undefined;
  const [first = "", ...more] = all.slice(at, at + LINES);
  return { text: [first.slice(ERROR.length), ...more].map((line) => shown(withoutStep(line, step))).join(" "), at };
}

/** Where Podman's errors repeat a step: its text, or all of it with the image's variables. */
const STEP_TEXTS: ReadonlyArray<readonly [begin: string, end: string]> = [
  ['building at STEP "', '": '],
  ["for step {", "}: "],
];

/** `line` without a step's text: `step` where it is known, else up to the last end one can have, as it may hold ends. */
function withoutStep(line: string, step: string | undefined): string {
  const known = step === undefined ? line : line.replaceAll(`building at STEP "${step}": `, "");
  return STEP_TEXTS.reduce((text, [begin, end]) => {
    const from = text.indexOf(begin);
    if (from < 0) return text;
    const to = text.lastIndexOf(end);
    return `${text.slice(0, from)}${to < from + begin.length ? "" : text.slice(to + end.length)}`;
  }, known);
}

/** `line` as the log may show it: cut after a whole word, so no secret is left in part, then without secrets. */
function shown(line: string): string {
  if (line.length <= LINE_MAX) return withoutSecrets(line);
  const kept = line.slice(0, LINE_MAX);
  return `${withoutSecrets(kept.slice(0, kept.search(/\s\S*$/) + 1))}...`;
}

/** What looks like a secret, each with what stands for it; applied in turn to a line of at most `LINE_MAX`. */
const SECRETS: ReadonlyArray<readonly [pattern: RegExp, instead: string]> = [
  // A URL's user and password, and its query.
  [/:\/\/[^\s/]*@/g, "://***@"],
  [/(:\/\/[^\s?]*\?)\S+/g, "$1***"],
  // A header's value, and what a variable or an option with a telling name is set to.
  [/(authorization: ?).*/i, "$1***"],
  [/((?:token|secret|passw|auth|key)[\w-]*=).*/i, "$1***"],
  // The forms tokens have: known prefixes, and a long run of letters and digits.
  [/\b(?:gh[a-z]_|github_pat_|glpat-|sk-|xox[a-z]-|eyJ)[\w.-]{8,}/g, "***"],
  [/\b(?=[A-Za-z_]*\d)(?=[\d_]*[A-Za-z])\w{20,}/g, "***"],
];

function withoutSecrets(line: string): string {
  return SECRETS.reduce((text, [pattern, instead]) => text.replace(pattern, instead), line);
}
