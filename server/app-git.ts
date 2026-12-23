import { randomBytes } from "node:crypto";
import { realpath, rename } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { keyCovered } from "../shared/hosts";
import { appGitForm, type AppGitForm } from "./app-git-form";
import { BOX_COMMAND_ENV, type Boxes, type ProjectFolder } from "./boxes";
import { runInGroup, type GroupRunEnd, type GroupRunner } from "./child-run";
import type { Deadline } from "./deadline";
import { SerialQueue } from "./host-lock";
import type { AppGitReady, Launches, LaunchWorkspace } from "./launches";
import { anySignal, type Registrar, type Registration } from "./lifetime";
import { failure, logLine, outside, type LogText } from "./log-text";
import { errorText, RpcError, type PaseoCalls } from "./stop";

/*
 * Paseo's own fetch, pull and push in box mode (docs/security.md, "Box mode: Paseo's own Git"): the socket the git
 * wrapper's client (box-mode/git-client.mjs) hands them to, and their run in the project's box. A call is one line of
 * JSON, `{ cwd, args }`; the answer `{ code, stdout, stderr }` and the end. The client's end before the answer ends
 * git in the box and the call's session. Only the forms of server/app-git-form.ts run; the project is the one whose
 * box mounts the folder; the start and its session are `Launches.appGit`'s. One call at a time per project, a user's
 * before Paseo's background fetch, which always answers "nothing new" and fetches at most every `FETCH_EVERY_MS`.
 */

/** How often a repository's background fetch really runs, and the longest pause after failures, which double it. */
export const FETCH_EVERY_MS = 15 * 60_000;
export const FETCH_PAUSE_MAX_MS = 60 * 60_000;
/** The longest a call takes, its wait for its turn included: below the 120 s after which Paseo kills its git. */
export const APP_GIT_MS = 110_000;
/** The most of a call's line, and of each output of git, kept. */
const LINE_MAX = 64 * 1024;
const OUTPUT_MAX = 1024 * 1024;
const PAGE = 200;

/** The sentences of a user's fetch, pull or push that did not run or failed, each after "Agentbox: ". */
export const APP_GIT_REFUSED = Object.freeze({
  form: "this Git command is not one the app may run in a box. Run it in a terminal of the project.",
  starting: "the plugin has just started and does not know the projects yet. Open the Boxes tab, then try again.",
  noProject: "this folder belongs to no project with a box, so nothing was fetched or sent.",
  noBox: "this project has no box yet. Press Create Box in the Boxes tab, then try again.",
  late: "Git took too long and was ended. Try again; if it happens again, run it in a terminal of the project.",
  cannotRun: "Git could not be started in the box. The daemon log says why.",
  noBundle:
    "this project has no bundle, so Git ran without access. Choose one in the project's settings, then try again.",
  untrusted: "this workspace is not trusted, so Git ran without access.",
  noWorkspace:
    "Paseo lists no workspace for this folder, so Git ran without access. Open the folder in Paseo, then try again.",
  failed: "Git reported an error in the box:",
} as const);

interface Answer {
  code: number;
  stdout: string;
  stderr: string;
}

/** What one call came to: git's own end, or the sentence of why it did not run. */
type Outcome = { ok: boolean; answer: Answer };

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
  daemonEnv: NodeJS.ProcessEnv;
  /** What the starter's Podman gets beside `BOX_COMMAND_ENV` (the host profile's). */
  podmanVariables: readonly string[];
  boxes: Pick<Boxes, "projectAt" | "missing" | "running" | "command">;
  launches: Pick<Launches, "appGit">;
  /** Paseo as last seen, or null before the first hook or RPC. */
  paseo: () => PaseoCalls | null;
  projects: (paseo: PaseoCalls) => Promise<ProjectFolder[]>;
  workspace: (paseo: PaseoCalls, workspaceId: string) => Promise<LaunchWorkspace>;
  log: (line: LogText) => void;
  runner?: GroupRunner;
}

/** One project's calls: its queue, how many are in it, and what ends the background fetch in it. */
interface Turns {
  queue: SerialQueue;
  count: number;
  background: AbortController | null;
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

  constructor(private readonly options: AppGitOptions) {
    this.lifetime = options.lifetime.own("begin", () => {
      this.server?.close();
      for (const call of [...this.calls]) call.abort();
    });
  }

  /**
   * Listens under a name of its own and moves it to `socket`: a plugin loaded again takes the place of the one before,
   * whose server removes only its own name as it closes.
   */
  listen(): void {
    const { socket, log } = this.options;
    const own = `${socket}.${randomBytes(4).toString("hex")}`;
    const failed = (error: unknown) => log(logLine`the app's git commands cannot reach the plugin: ${failure(error)}`);
    const server = createServer({ allowHalfOpen: true }, (client) => this.accept(client));
    this.server = server;
    server.on("error", failed);
    server.listen(own, () => {
      rename(own, socket).catch(failed);
    });
    server.unref();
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
    const { boxes, projects } = this.options;
    const paseo = this.options.paseo();
    if (paseo === null) return refused(APP_GIT_REFUSED.starting);
    const late = { reject: () => new Error(NOT_MADE) };
    const real = await realpath(cwd).catch(() => null);
    const at =
      real === null
        ? null
        : await this.lifetime.wait(async () => boxes.projectAt(real, await projects(paseo)), limit, late);
    if (real === null || at === null) return refused(APP_GIT_REFUSED.noProject);
    const turns = this.turnsOf(at.project.id);
    if (form.kind === "background") {
      if (turns.count > 0) return { ok: true, answer: EMPTY };
      const mine = new AbortController();
      const ends = anySignal([limit.signal(Infinity), mine.signal]);
      const own = this.lifetime.deadline(APP_GIT_MS, ends.signal);
      turns.background = mine;
      const cut = () => gone.aborted || mine.signal.aborted;
      return this.inTurn(turns, own, () => this.background(paseo, real, at, form, own, cut)).finally(() => {
        if (turns.background === mine) turns.background = null;
        own.release();
        ends.release();
      });
    }
    // The user's call goes first: a background fetch under way ends now.
    turns.background?.abort();
    return this.inTurn(turns, limit, async () => {
      if (await boxes.missing(at.box)) return refused(APP_GIT_REFUSED.noBox);
      return this.run(paseo, real, at, form, limit);
    });
  }

  private turnsOf(projectId: string): Turns {
    let turns = this.turns.get(projectId);
    if (!turns) this.turns.set(projectId, (turns = { queue: new SerialQueue(), count: 0, background: null }));
    return turns;
  }

  /** Runs `work` in the project's turn, unless its time is over by then; answers no later than `limit`. */
  private inTurn(turns: Turns, limit: Deadline, work: () => Promise<Outcome>): Promise<Outcome> {
    const late = { reject: () => new Error(NOT_MADE) };
    turns.count++;
    const turn = turns.queue
      .run(() => (limit.passed ? Promise.reject(new Error(NOT_MADE)) : work()))
      .finally(() => turns.count--);
    // Late, the work still ends by itself (its own steps hold to `limit`), and the next turn waits for that.
    turn.catch(() => undefined);
    return this.lifetime.wait(turn, limit, late);
  }

  /** Paseo's own fetch: real only in a running box, for a repository with a remote, and when its pause is over. */
  private async background(
    paseo: PaseoCalls,
    real: string,
    at: { project: ProjectFolder; box: string; cwd: string },
    form: AppGitForm,
    limit: Deadline,
    /** Whether it was ended for a user's call or by Paseo. */
    cut: () => boolean,
  ): Promise<Outcome> {
    const { boxes, log } = this.options;
    const idle: Outcome = { ok: true, answer: EMPTY };
    const repo = await boxes.command.repoWithOrigin(real);
    if (repo === null) return idle;
    const key = `${at.box}\n${repo}`;
    const now = this.lifetime.time.now();
    const pace = this.paces.get(key) ?? { next: now, pause: FETCH_EVERY_MS, said: false };
    if (now < pace.next) return idle;
    if ((await boxes.missing(at.box)) || !(await boxes.running(at.box)) || limit.passed) return idle;
    for (const [other, { next }] of this.paces) if (next + FETCH_PAUSE_MAX_MS < now) this.paces.delete(other);
    pace.next = now + pace.pause;
    this.paces.set(key, pace);
    const outcome = await this.run(paseo, real, at, form, limit).catch((error: unknown) =>
      this.sentenceOf(error, limit),
    );
    // Neither a success nor the repository's failure.
    if (cut() && !outcome.ok) return outcome;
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
    const ready = await this.options.launches.appGit({ project: at.project, cwd: at.cwd, workspace }, paseo, limit);
    let end: GroupRunEnd;
    try {
      end = await this.start(ready, form, limit);
    } finally {
      // Not waited for: git's answer is there, and a revocation that fails is tried again.
      this.lifetime.background(() => ready.end());
    }
    return this.outcomeOf(end, ready, workspace);
  }

  /** Git in the box, through the own starter: its group is killed once `limit` passes, and its watcher ends git there. */
  private start(ready: AppGitReady, form: AppGitForm, limit: Deadline): Promise<GroupRunEnd> {
    const { daemonEnv, podmanVariables, runner = runInGroup } = this.options;
    const [program, ...wrap] = ready.wrap;
    if (program === undefined) throw new Error("an empty wrap");
    return runner({
      program,
      argv: [...wrap, "env", "GIT_TERMINAL_PROMPT=0", "git", ...form.argv],
      daemonEnv: { ...daemonEnv, ...ready.env },
      allowedEnv: [...BOX_COMMAND_ENV, ...podmanVariables, ...Object.keys(ready.env)],
      stderr: true,
      deadline: limit,
      maxBytes: OUTPUT_MAX,
      whenOver: "cut",
      killGroup: "abnormal",
    }).result;
  }

  private outcomeOf(end: GroupRunEnd, ready: AppGitReady, workspace: LaunchWorkspace | null): Outcome {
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
    // The own starter's sentence comes first as it is: git did not run then.
    const said = stderr.startsWith("Agentbox: ");
    const sentence = said ? "" : `Agentbox: ${failedBecause(stderr, ready, workspace)}\n`;
    return { ok: false, answer: { code: end.code ?? 1, stdout, stderr: `${sentence}${stderr}` } };
  }

  /**
   * The workspace of `projectId` whose folder is `real` or the nearest one around it; untrusted when any of that folder
   * is. Null when Paseo lists none or does not answer: the call then gets no session.
   */
  private async workspaceAt(paseo: PaseoCalls, real: string, projectId: string): Promise<LaunchWorkspace | null> {
    try {
      let nearest = "";
      let ids: string[] = [];
      let cursor: string | undefined;
      do {
        const { entries, pageInfo } = await paseo.workspaces.list({
          page: { limit: PAGE, ...(cursor === undefined ? {} : { cursor }) },
        });
        for (const entry of entries) {
          if (entry.projectId !== projectId || !entry.workspaceDirectory) continue;
          const folder = await realpath(entry.workspaceDirectory).catch(() => null);
          if (folder === null || (real !== folder && !real.startsWith(`${folder}/`))) continue;
          if (folder.length < nearest.length) continue;
          if (folder !== nearest) ids = [];
          nearest = folder;
          ids.push(entry.id);
        }
        cursor = pageInfo.nextCursor ?? undefined;
      } while (cursor !== undefined);
      const found = await Promise.all(ids.map((id) => this.options.workspace(paseo, id)));
      return found.find((ws) => ws.untrusted) ?? found[0] ?? null;
    } catch (error) {
      this.options.log(logLine`the workspace of a git command of the app is not known: ${failure(error)}`);
      return null;
    }
  }
}

/** Why git failed, as far as the plugin can tell: what kept it without access, else that it is git's own error. */
function failedBecause(stderr: string, ready: AppGitReady, workspace: LaunchWorkspace | null): string {
  if (workspace === null) return APP_GIT_REFUSED.noWorkspace;
  if (workspace.untrusted) return APP_GIT_REFUSED.untrusted;
  if (ready.session === null) return APP_GIT_REFUSED.noBundle;
  const address = /unable to access '(https?:\/\/[^/']+)/.exec(stderr)?.[1];
  const url = address === undefined ? null : urlOf(address);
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
