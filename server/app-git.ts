import { realpath } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { keyCovered } from "../shared/hosts";
import { appGitForm, type AppGitForm } from "./app-git-form";
import { projectAt, type Boxes, type ProjectFolder, type WrappedRunner } from "./boxes";
import type { Deadline } from "./deadline";
import { SerialQueue } from "./host-lock";
import type { AppGitReady, Launches, LaunchWorkspace } from "./launches";
import { anySignal, type Registrar, type Registration } from "./lifetime";
import { failure, logLine, outside, type LogText } from "./log-text";
import { OWN_STARTER_SENTENCES } from "./own-starter";
import { pagedList } from "./paged-list";
import { SharedRead } from "./shared-read";
import { errorText, RpcError, type PaseoCalls } from "./stop";
import { serveAt } from "./unix-socket";

/*
 * Paseo's own fetch, pull and push in box mode (docs/security.md, "Box mode: Paseo's own Git"): the socket the git
 * wrapper's client (box-mode/git-client.mjs) hands them to, and their run in the project's box. A call is one line of
 * JSON, `{ cwd, args }`; the answer `{ code, stdout, stderr }` and the end. The client's end before the answer ends
 * git in the box and the call's session. Only the forms of server/app-git-form.ts run; the project is the one whose
 * box mounts the folder; the start and its session are `Launches.appGit`'s. One call at a time per project, a user's
 * before Paseo's background fetch, which always answers "nothing new" and fetches each remote at most every
 * `FETCH_EVERY_MS`.
 */

/** How often the background fetch of a repository's remote really runs, and the longest pause after failures, which double it. */
export const FETCH_EVERY_MS = 15 * 60_000;
export const FETCH_PAUSE_MAX_MS = 60 * 60_000;
/**
 * The longest a call takes, its wait for its turn included: below the 120 s after which Paseo kills a fetch for a
 * worktree. A pull, a push and the app's *Fetch* get 300 s (`USER_OPERATION_TIMEOUT_MS` in checkout-git.js), *Fetch* and
 * *Sync* for all their calls together.
 */
export const APP_GIT_MS = 110_000;
/** The longest a look through all projects' boxes takes: it waits only for Paseo's lists and the boxes' records. */
export const APP_LOOK_MS = 10_000;
/**
 * Git's own variables for a call: it never asks for a login, and it speaks English whatever the box's language is, as
 * `failedBecause` reads its text. UTF-8, as the hooks get it too.
 */
const GIT_IN_BOX = ["GIT_TERMINAL_PROMPT=0", "LC_ALL=C.UTF-8", "LANGUAGE="];
/** The most of a call's line, and of each output of git, kept. */
const LINE_MAX = 64 * 1024;
const OUTPUT_MAX = 1024 * 1024;
/** How long a box action waits for the end of a background fetch, which takes a moment. */
const END_MS = 5_000;
/** Each sentence the own starter ends with instead of starting git. */
const STARTER_REFUSALS: ReadonlySet<string> = new Set(
  Object.values(OWN_STARTER_SENTENCES).map((sentence) => `Agentbox: ${sentence}`),
);

/** The sentences of a user's fetch, pull or push that did not run or failed, each after "Agentbox: ". */
export const APP_GIT_REFUSED = Object.freeze({
  form: "this Git command is not one the app may run in a box. Run it in a terminal of the project.",
  starting:
    "the plugin has just started and doesn't know the projects yet. Try again in a moment; if it stays so, open the Boxes tab first.",
  noProject: "this folder belongs to no project with a box, so nothing was fetched or sent.",
  noLook:
    "the project of this folder could not be looked up in time, so nothing was fetched or sent. Try again in a moment.",
  noBox: "this project has no box yet. Press Create Box in the Boxes tab, then try again.",
  late: "Git took too long and was ended. Try again; if it happens again, run it in a terminal of the project.",
  cannotRun: "Git could not be started in the box. The daemon log says why.",
  noBundle:
    "this project has no bundle, so Git ran without access. Choose one in the project's settings, then try again.",
  notSetUp:
    "the connection to Infisical is not set up, so Git ran without access. Set it up in the plugin's settings, then try again.",
  untrusted: "this workspace is not trusted, so Git ran without access.",
  noWorkspace:
    "Paseo lists no workspace for this folder, so Git ran without access. Open the folder in Paseo, then try again.",
  unknownWorkspace:
    "the workspace of this folder could not be looked up in Paseo, so Git ran without access. Try again in a moment; if it stays so, the daemon log says why.",
  ssh: "Git went to a remote over SSH, where the project's access doesn't apply. Give that remote its https:// address in a terminal of the project (git remote set-url), then try again.",
  failed: "Git reported an error in the box:",
} as const);

interface Answer {
  code: number;
  stdout: string;
  stderr: string;
}

/** What one call came to: git's own end, or the sentence of why it did not run; `busy` when a box action held the box. */
type Outcome = { ok: boolean; answer: Answer; busy?: boolean };

/** The workspace a folder belongs to: null when Paseo lists none, `unknown` when that could not be found out. */
type FoundWorkspace = LaunchWorkspace | "unknown" | null;

/** A background fetch that was not made, which is no failure of the repository. */
const NOT_MADE = "not made";

const EMPTY: Answer = Object.freeze({ code: 0, stdout: "", stderr: "" });
const refused = (sentence: string): Outcome => ({
  ok: false,
  answer: { code: 128, stdout: "", stderr: `Agentbox: ${sentence}\n` },
});

export interface AppGitOptions {
  /** Where to listen: a path in a folder only the daemon's user reaches. */
  socket: string;
  lifetime: Registrar;
  boxes: Pick<Boxes, "mounted" | "missing" | "running" | "used" | "fetch" | "command">;
  launches: Pick<Launches, "appGit">;
  /** Paseo's calls, or null while there are none after a start (`Lifetime.paseoSeen`). */
  paseo: () => PaseoCalls | null;
  projects: (paseo: PaseoCalls) => Promise<ProjectFolder[]>;
  workspace: (paseo: PaseoCalls, workspaceId: string) => Promise<LaunchWorkspace>;
  log: (line: LogText) => void;
  /** What runs git behind its wrap; the boxes' own runner by default. */
  runner?: WrappedRunner;
}

type RunEnd = Awaited<ReturnType<WrappedRunner>>;

/** One project's calls: its box, its queue, how many are in it, and the background fetch in it. */
interface Turns {
  box: string;
  queue: SerialQueue;
  count: number;
  background: { cut: AbortController; over: Promise<unknown> } | null;
}

/** When a repository's next real background fetch may run, its present pause, and whether its failure is logged. */
interface Pace {
  next: number;
  pause: number;
  said: boolean;
}

/** The app's git commands: listens from `listen` until the plugin stops. */
export class AppGit {
  private readonly lifetime: Registration;
  private readonly calls = new Set<AbortController>();
  private readonly turns = new Map<string, Turns>();
  private readonly paces = new Map<string, Pace>();
  private server: Server | null = null;

  /**
   * The folders of all projects' boxes, read once for the calls that come at the same time, as those of Paseo's round do.
   * Bounded well below a call's own limit (`APP_LOOK_MS`), as a read that does not end holds up all calls behind it.
   */
  private readonly mounted = new SharedRead(async () => {
    const { boxes, projects } = this.options;
    const paseo = this.options.paseo();
    // One queued behind another begins only once that has ended.
    if (paseo === null || this.lifetime.begun) throw new Error(NOT_MADE);
    const read = async () => boxes.mounted(await projects(paseo));
    return this.lifetime.within(APP_LOOK_MS, read(), {
      reject: () => new RpcError(logLine`Agentbox: ${outside(APP_GIT_REFUSED.noLook)}`),
    });
  });

  constructor(private readonly options: AppGitOptions) {
    this.lifetime = options.lifetime.own("begin", () => {
      this.server?.close();
      for (const call of [...this.calls]) call.abort();
    });
  }

  /** Listens at `socket` (`serveAt`). */
  listen(): void {
    const { socket, log } = this.options;
    const failed = (error: unknown) => log(logLine`the app's git commands cannot reach the plugin: ${failure(error)}`);
    const server = createServer({ allowHalfOpen: true }, (client) => this.accept(client));
    this.server = server;
    serveAt(server, socket)
      .then(() => server.on("error", failed))
      .catch(failed);
  }

  /** Reads one call from `client` and answers it; its end, close or error before that ends the call. */
  private accept(client: Socket): void {
    const call = new AbortController();
    this.calls.add(call);
    let line = "";
    let asked = false;
    const gone = () => {
      call.abort();
      this.calls.delete(call);
    };
    client.setEncoding("utf8");
    client.on("error", gone);
    client.on("close", gone);
    client.on("end", () => {
      gone();
      client.end();
    });
    client.on("data", (chunk: string) => {
      if (asked) return;
      line += chunk;
      const end = line.indexOf("\n");
      if (end < 0) {
        if (line.length > LINE_MAX) client.destroy();
        return;
      }
      asked = true;
      this.lifetime.background(async () => {
        const answer = await this.answer(line.slice(0, end), call.signal);
        if (!call.signal.aborted) client.end(JSON.stringify(answer));
        else client.destroy();
      });
    });
  }

  /** The answer to one line of a client. Never throws. */
  async answer(line: string, gone: AbortSignal): Promise<Answer> {
    const asked = parseCall(line);
    const form = asked && appGitForm(asked.args);
    if (!asked || !form) return refused(APP_GIT_REFUSED.form).answer;
    const limit = this.lifetime.deadline(APP_GIT_MS, gone);
    try {
      const { answer } = await this.call(asked.cwd, form, limit, gone);
      return form.kind === "background" ? EMPTY : answer;
    } catch (error) {
      if (form.kind === "background") return EMPTY;
      return this.sentenceOf(error, limit).answer;
    } finally {
      limit.release();
    }
  }

  /** Why a call did not run, from what was thrown on the way; an error without a sentence goes to the log. */
  private sentenceOf(error: unknown, limit: Deadline): Outcome {
    if (limit.passed) return refused(APP_GIT_REFUSED.late);
    if (error instanceof RpcError) {
      const text: string = errorText(error);
      return refused(text.replace(/^Agentbox: /, ""));
    }
    this.options.log(logLine`a git command of the app did not run: ${failure(error)}`);
    return refused(APP_GIT_REFUSED.cannotRun);
  }

  /** Finds the project and takes the call's turn there. */
  private async call(cwd: string, form: AppGitForm, limit: Deadline, gone: AbortSignal): Promise<Outcome> {
    const { boxes } = this.options;
    const paseo = this.options.paseo();
    if (paseo === null) return refused(APP_GIT_REFUSED.starting);
    const late = { reject: () => new Error(NOT_MADE) };
    const real = await realpath(cwd).catch(() => null);
    // Before the project is looked for, which reads every project's box record: nothing to fetch, nothing to look for.
    const fetches = form.kind === "background" && real !== null ? form : null;
    const repo =
      fetches && real !== null
        ? await this.lifetime.wait(boxes.command.repoWithRemote(real, fetches.remote), limit, late)
        : null;
    if (fetches && repo === null) return { ok: true, answer: EMPTY };
    const at =
      real === null ? null : projectAt(real, await this.lifetime.wait(() => this.mounted.latest(), limit, late));
    if (real === null || at === null) return refused(APP_GIT_REFUSED.noProject);
    const turns = this.turnsOf(at.project.id, at.box);
    if (fetches && repo !== null) {
      const from = `${repo}\n${fetches.remote}`;
      if (turns.count > 0) return { ok: true, answer: EMPTY };
      const mine = new AbortController();
      const ends = anySignal([limit.signal(Infinity), mine.signal]);
      const own = this.lifetime.deadline(APP_GIT_MS, ends.signal);
      const cut = () => gone.aborted || mine.signal.aborted;
      const { turn, answer } = this.inTurn(turns, own, () => this.background(paseo, real, from, at, form, own, cut));
      const background = { cut: mine, over: turn.catch(() => undefined) };
      turns.background = background;
      this.lifetime.background(async () => {
        await background.over;
        if (turns.background === background) turns.background = null;
      });
      return answer.finally(() => {
        own.release();
        ends.release();
      });
    }
    // The user's call goes first: a background fetch under way ends now.
    turns.background?.cut.abort();
    return this.inTurn(turns, limit, async () => {
      if (await boxes.missing(at.box)) return refused(APP_GIT_REFUSED.noBox);
      boxes.used(at.box);
      return this.run(paseo, real, at, form, limit);
    }).answer;
  }

  /** Ends the background fetch in box `box`, if one runs, and waits for that: for a box action, which needs it alone. */
  async endBackground(box: string): Promise<void> {
    for (const turns of this.turns.values()) {
      if (turns.box !== box || turns.background === null) continue;
      turns.background.cut.abort();
      await this.lifetime.within(END_MS, turns.background.over, { resolve: undefined });
    }
  }

  private turnsOf(projectId: string, box: string): Turns {
    let turns = this.turns.get(projectId);
    if (!turns) this.turns.set(projectId, (turns = { box, queue: new SerialQueue(), count: 0, background: null }));
    // A project whose folder moved has another box.
    turns.box = box;
    return turns;
  }

  /** Runs `work` in the project's `turn`, unless its time is over by then; `answer` comes no later than `limit`. */
  private inTurn(
    turns: Turns,
    limit: Deadline,
    work: () => Promise<Outcome>,
  ): { turn: Promise<Outcome>; answer: Promise<Outcome> } {
    const late = { reject: () => new Error(NOT_MADE) };
    turns.count++;
    const turn = turns.queue
      .run(() => (limit.passed ? Promise.reject(new Error(NOT_MADE)) : work()))
      .finally(() => turns.count--);
    // Late, the work still ends by itself (its own steps hold to `limit`), and the next turn waits for that.
    turn.catch(() => undefined);
    return { turn, answer: this.lifetime.wait(turn, limit, late) };
  }

  /** Paseo's own fetch, `from` a repository and its remote: real only in a running box, and when its pause is over. */
  private async background(
    paseo: PaseoCalls,
    real: string,
    from: string,
    at: { project: ProjectFolder; box: string; cwd: string },
    form: AppGitForm,
    limit: Deadline,
    /** Whether it was ended for a user's call or by Paseo. */
    cut: () => boolean,
  ): Promise<Outcome> {
    const { boxes, log } = this.options;
    const idle: Outcome = { ok: true, answer: EMPTY };
    const key = `${at.box}\n${from}`;
    const now = this.lifetime.time.now();
    const pace = this.paces.get(key) ?? { next: now, pause: FETCH_EVERY_MS, said: false };
    if (now < pace.next) return idle;
    if ((await boxes.missing(at.box)) || !(await boxes.running(at.box)) || limit.passed) return idle;
    for (const [other, { next }] of this.paces) if (next + FETCH_PAUSE_MAX_MS < now) this.paces.delete(other);
    pace.next = now + pace.pause;
    this.paces.set(key, pace);
    const outcome = await boxes
      .fetch(at.box, () => this.run(paseo, real, at, form, limit))
      .catch((error: unknown) => this.sentenceOf(error, limit));
    // Neither a success nor the repository's failure: Paseo's next round fetches.
    if ((cut() || outcome.busy) && !outcome.ok) {
      pace.next = now;
      return outcome;
    }
    if (outcome.ok) {
      pace.pause = FETCH_EVERY_MS;
      pace.next = now + FETCH_EVERY_MS;
      pace.said = false;
      return outcome;
    }
    pace.pause = Math.min(pace.pause * 2, FETCH_PAUSE_MAX_MS);
    pace.next = now + pace.pause;
    if (!pace.said)
      log(logLine`the background fetch in box ${outside(at.box)} failed: ${outside(outcome.answer.stderr.trim())}`);
    pace.said = true;
    return outcome;
  }

  /** Runs `form` in the box with a session of its own, which ends with it. */
  private async run(
    paseo: PaseoCalls,
    real: string,
    at: { project: ProjectFolder; cwd: string },
    form: AppGitForm,
    limit: Deadline,
  ): Promise<Outcome> {
    const late = { reject: () => new Error(NOT_MADE) };
    const workspace = await this.lifetime.wait(this.workspaceAt(paseo, real, at.project.id), limit, late);
    const known = workspace === "unknown" ? null : workspace;
    const ready = await this.options.launches.appGit(
      { project: at.project, cwd: at.cwd, workspace: known },
      paseo,
      limit,
    );
    let end: RunEnd;
    try {
      end = await this.start(ready, form, limit);
    } finally {
      // Not waited for: git's answer is there, and a revocation that fails is tried again.
      this.lifetime.background(() => ready.end());
    }
    return this.outcomeOf(end, ready, workspace);
  }

  /** Git in the box, through the own starter: its group is killed once `limit` passes, and its watcher ends git there. */
  private start(ready: AppGitReady, form: AppGitForm, limit: Deadline): Promise<RunEnd> {
    const { boxes, runner = (command) => boxes.command.wrapped(command) } = this.options;
    const [program, ...wrap] = ready.wrap;
    if (program === undefined) throw new Error("an empty wrap");
    return runner({
      program,
      argv: [...wrap, "env", ...GIT_IN_BOX, "git", ...form.argv],
      env: ready.env,
      deadline: limit,
      maxBytes: OUTPUT_MAX,
    });
  }

  private outcomeOf(end: RunEnd, ready: AppGitReady, workspace: FoundWorkspace): Outcome {
    if (end.kind === "timeout" || end.kind === "cancelled") return refused(APP_GIT_REFUSED.late);
    if (end.kind !== "exit") {
      const why = end.kind === "refused" ? logLine`${outside(end.path)} ${outside(end.reason)}` : outside(end.kind);
      this.options.log(logLine`a git command of the app did not start: ${why}`);
      return refused(APP_GIT_REFUSED.cannotRun);
    }
    const token = ready.session?.token;
    const clean = (text: string) => (token ? text.replaceAll(token, "[session]") : text);
    const stdout = clean(end.stdout);
    const stderr = clean(end.stderr);
    if (end.code === 0) return { ok: true, answer: { code: 0, stdout, stderr } };
    // The starter says first that it waits for the box's swap or its creation, also when git then runs.
    let text = stderr;
    for (const waited of [OWN_STARTER_SENTENCES.swapping, OWN_STARTER_SENTENCES.creating])
      if (text.startsWith(`Agentbox: ${waited}\n`)) text = text.slice(`Agentbox: ${waited}\n`.length);
    // The starter's own sentence alone: git did not run. Anything else is git's, also what a hook in the box prints.
    const refusal = text.trimEnd();
    const sentence = STARTER_REFUSALS.has(refusal) ? "" : `Agentbox: ${failedBecause(text, ready, workspace)}\n`;
    return {
      ok: false,
      answer: { code: end.code ?? 1, stdout, stderr: `${sentence}${text}` },
      busy: refusal === `Agentbox: ${OWN_STARTER_SENTENCES.busy}`,
    };
  }

  /**
   * The workspace of `projectId` whose folder is `real` or the nearest one around it; an untrusted one when any
   * workspace, of whatever project, has such a folder: what lies there may be a stranger's. Null when Paseo lists none,
   * `unknown` when it does not answer or its list has no end: the call then gets no session either way.
   */
  private async workspaceAt(paseo: PaseoCalls, real: string, projectId: string): Promise<FoundWorkspace> {
    try {
      const listed = await pagedList((page) =>
        paseo.workspaces.list({
          page,
          filter: { includeBackground: true },
          sort: [{ key: "project_id", direction: "asc" }],
        }),
      );
      if (listed === null) {
        this.options.log(logLine`the workspace of a git command of the app is not known: Paseo's list has no end`);
        return "unknown";
      }
      const around: { id: string; own: boolean; depth: number }[] = [];
      for (const entry of listed) {
        if (!entry.workspaceDirectory) continue;
        const folder = await realpath(entry.workspaceDirectory).catch(() => null);
        if (folder === null || (real !== folder && !real.startsWith(`${folder}/`))) continue;
        around.push({ id: entry.id, own: entry.projectId === projectId, depth: folder.length });
      }
      around.sort((a, b) => b.depth - a.depth);
      const found = await Promise.all(
        around.map(async ({ id, own }) => ({ own, workspace: await this.options.workspace(paseo, id) })),
      );
      const chosen = found.find(({ workspace }) => workspace.untrusted) ?? found.find(({ own }) => own);
      return chosen?.workspace ?? null;
    } catch (error) {
      this.options.log(logLine`the workspace of a git command of the app is not known: ${failure(error)}`);
      return "unknown";
    }
  }
}

/**
 * The lines git and curl end with when the remote, or the proxy before it, refuses the access (401, 403 or 407), with
 * the address where the line names one. A 404 is none: git says the same of an address with a typing error.
 */
const HTTP_REFUSED = [
  /^fatal: could not read (?:Username|Password) for '(https?:\/\/[^']+)'/m,
  /^fatal: Authentication failed for '(https?:\/\/[^']+)'/m,
  /^fatal: unable to access '(https?:\/\/[^']+)': (?:The requested URL returned error: |CONNECT tunnel failed, response |Received HTTP code )(?:401|403|407)\b/m,
  /^error: RPC failed; HTTP (?:401|403|407)\b/m,
];
/**
 * The lines of a remote over SSH without access: ssh's own, and those of git and the shell in a box without ssh, as the
 * built-in image is. A connection ssh cannot make is none, nor git's "Could not read from remote repository.", which
 * comes for a wrong path too. They count only with git's own end of a failed connection (`SSH_ENDED`), as a hook that
 * calls ssh prints them too.
 */
const SSH_REFUSED = [
  /^\S+: Permission denied \([a-z0-9,-]+\)\.$/m,
  /^Host key verification failed\.$/m,
  /^error: cannot run ssh: /m,
  /: ssh: (?:command )?not found$/m,
];
const SSH_ENDED = /^fatal: (?:Could not read from remote repository\.|unable to fork)$/m;

/** Why git failed: what kept it without access when it failed at the access, else that it is git's own error. */
function failedBecause(stderr: string, ready: AppGitReady, workspace: FoundWorkspace): string {
  if (SSH_ENDED.test(stderr) && SSH_REFUSED.some((line) => line.test(stderr))) return APP_GIT_REFUSED.ssh;
  const refusal = HTTP_REFUSED.map((line) => line.exec(stderr)).find((found) => found !== null);
  if (!refusal) return APP_GIT_REFUSED.failed;
  if (workspace === "unknown") return APP_GIT_REFUSED.unknownWorkspace;
  if (workspace === null) return APP_GIT_REFUSED.noWorkspace;
  if (workspace.untrusted) return APP_GIT_REFUSED.untrusted;
  if (ready.notSetUp) return APP_GIT_REFUSED.notSetUp;
  if (ready.session === null) return APP_GIT_REFUSED.noBundle;
  const url = refusal[1] === undefined ? null : urlOf(refusal[1]);
  if (url === null) return APP_GIT_REFUSED.failed;
  const key = `${url.hostname}:${url.port || (url.protocol === "https:" ? "443" : "80")}`;
  if (keyCovered(key, ready.session.hostKeys)) return APP_GIT_REFUSED.failed;
  return `${outside(url.host)} is in none of this project's bundles, so Git had no access to it.`;
}

function urlOf(text: string): URL | null {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

/** A client's line as its folder and arguments, or null. Pure. */
function parseCall(line: string): { cwd: string; args: string[] } | null {
  try {
    const call = JSON.parse(line) as { cwd?: unknown; args?: unknown } | null;
    const { cwd, args } = call ?? {};
    if (typeof cwd !== "string" || !cwd.startsWith("/") || !Array.isArray(args)) return null;
    return args.every((arg): arg is string => typeof arg === "string") ? { cwd, args } : null;
  } catch {
    return null;
  }
}
