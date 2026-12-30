import type { z } from "zod";
import {
  DEFAULT_FILE_LIMIT_MB,
  FILE_LIMITS_MB,
  FILE_MAX_BYTES,
  FILE_PART_BYTES,
  FILES_LISTED_MAX,
  fileChangeRpc,
  fileEntriesRpc,
  fileListRpc,
  filePlacesRpc,
  filePutRpc,
  fileReadRpc,
  fileThereRpc,
  type FileLimitMb,
  type FilePlace,
  mbBytes,
  type FileRefusal,
  fileWriteRpc,
  PACK_NAME_CHARS,
  PACK_NAMED_MAX,
} from "../shared/box-files";
import type { BoxRecord } from "../shared/box-record";
import type { BoxCommand, RunLimits } from "./box-command";
import { logLine, outside, type LogText } from "./log-text";
import {
  BOX_HOME,
  boxContainers,
  type FileAnswer,
  fileAnswer,
  podmanBoxContainersArgv,
  podmanFilesArgv,
} from "./podman-boxes";
import { wallMs } from "./time";

/*
 * The Files screen's part of the boxes (B43): lists, reads, writes and changes the files of one box. All of it happens
 * in the box, as the box's user, through the one program `podmanFilesArgv` runs there: the plugin itself opens, writes
 * or removes no file of a box on the host, where a link the box plants would lead into the host's own files. So the app
 * can do here what an agent in the box can do, and no more. What the box answers is the box's word: it is read as data
 * of a fixed form and shown, and nothing on the host follows from it.
 */

/**
 * How long the program in the box may take from the request on, however long Podman takes to start it; it then ends by
 * itself. Below `RUN_MS`, so its answer still comes, and nothing in the box goes on after the app's.
 */
const PROGRAM_MS = 15_000;
/** How long Podman may take with it: below the 25 s the plugin has for a call's answer, with time left for `state`. */
const RUN_MS = 18_000;
const STATE_MS = 5_000;
/** One part as base64, or the longest names of a full list, with room to spare. */
const ANSWER_BYTES = 4 * 1024 * 1024;

type Refused = { ok: false; why: FileRefusal };
const refused = (why: FileRefusal): Refused => ({ ok: false, why });
/** A request that is not one: nothing runs. Only its names come from a person. */
const NOT_ONE = refused("badName");

type Places = z.output<typeof filePlacesRpc.output>;

/** What is done, in the log's words; a rename's and an upload's end included, never a name of the box's files. */
const DONE = {
  write: "uploaded a file",
  makeFolder: "made a folder",
  rename: "renamed an entry",
  pack: "packed an archive",
} as const;
const DONE_TO_EACH = { remove: "deleted", move: "moved", put: "uploaded" } as const;
const IN_PLACE = {
  project: "in the project folder",
  worktrees: "in the worktrees folder",
  home: "in its home",
} as const satisfies Record<FilePlace, string>;

export interface BoxFilesOptions {
  command: BoxCommand;
  /** The box's record, null without one: its home can be looked at all the same. */
  record: (name: string) => Promise<BoxRecord | null>;
  /** Someone works with the box's files, which is no session (`server/box-idle.ts`). */
  used: (name: string) => void;
  /** The largest file as saved now, in MB; null while that can't be read. Answers in little time and never rejects. */
  limitMb: () => Promise<FileLimitMb | null>;
  log: (line: LogText) => void;
}

export class BoxFiles {
  /** The largest file as last read: a moment in which it can't be read refuses nothing that was allowed. */
  private limitMb: FileLimitMb = DEFAULT_FILE_LIMIT_MB;

  constructor(private readonly options: BoxFilesOptions) {}

  /** The places of a running box. */
  async places(input: unknown): Promise<Places> {
    const asked = filePlacesRpc.input.safeParse(input);
    if (!asked.success) return NOT_ONE;
    const { box } = asked.data;
    const state = await this.stateOf(box);
    // Without Podman's answer nobody knows whether there is a box: its home is not offered as if there were.
    if (state !== "running") return refused(state ?? "failed");
    const folders = await this.folders(box);
    const places = (["project", "worktrees", "home"] as const).flatMap((place) => {
      const folder = folders[place];
      return folder === null ? [] : [{ place, folder }];
    });
    return { ok: true, places };
  }

  async list(input: unknown): Promise<FileAnswer<"list">> {
    const asked = fileListRpc.input.safeParse(input);
    if (!asked.success) return NOT_ONE;
    const { box, place, path } = asked.data;
    return this.run(box, place, "list", { does: "list", path, shown: FILES_LISTED_MAX });
  }

  async read(input: unknown): Promise<FileAnswer<"part">> {
    const asked = fileReadRpc.input.safeParse(input);
    if (!asked.success) return NOT_ONE;
    const { box, place, ...rest } = asked.data;
    const request = { does: "read", ...rest, max: FILE_MAX_BYTES, part: FILE_PART_BYTES };
    const answer = await this.run(box, place, "part", request);
    return answer.ok && rest.offset === 0 && (await this.tooBig(answer.size)) ? refused("tooBig") : answer;
  }

  async write(input: unknown): Promise<FileAnswer<"written">> {
    const asked = fileWriteRpc.input.safeParse(input);
    if (!asked.success) return NOT_ONE;
    const { box, place, data: text, ...rest } = asked.data;
    const data = Buffer.from(text, "base64");
    const end = rest.offset + data.length;
    // Every part full but the last: what an upload costs follows from the file's size alone.
    if (end > rest.size || (end < rest.size && data.length !== FILE_PART_BYTES)) return NOT_ONE;
    const over = rest.offset === 0 && (await this.tooBig(rest.size));
    const answer = over ? refused("tooBig") : await this.run(box, place, "written", { does: "write", ...rest }, data);
    if (!answer.ok || end === rest.size) this.note(box, place, "write", answer);
    return answer;
  }

  async change(input: unknown): Promise<FileAnswer<"changed">> {
    const asked = fileChangeRpc.input.safeParse(input);
    if (!asked.success) return NOT_ONE;
    const { box, place, ...rest } = asked.data;
    const bounds = rest.does === "pack" ? { tell: PACK_NAMED_MAX, tellChars: PACK_NAME_CHARS } : {};
    const answer = await this.run(box, place, "changed", { ...rest, ...bounds });
    if (rest.does !== "drop") this.note(box, place, rest.does, answer);
    return answer;
  }

  async entries(input: unknown): Promise<FileAnswer<"each">> {
    const asked = fileEntriesRpc.input.safeParse(input);
    if (!asked.success) return NOT_ONE;
    const { box, place, ...rest } = asked.data;
    const answer = await this.run(box, place, "each", rest);
    this.noteEach(box, place, rest.does, answer);
    return answer;
  }

  async there(input: unknown): Promise<FileAnswer<"there">> {
    const asked = fileThereRpc.input.safeParse(input);
    if (!asked.success) return NOT_ONE;
    const { box, place, ...rest } = asked.data;
    return this.run(box, place, "there", { does: "there", ...rest });
  }

  async put(input: unknown): Promise<FileAnswer<"tree">> {
    const asked = filePutRpc.input.safeParse(input);
    if (!asked.success) return NOT_ONE;
    const { box, place, data: text, ...rest } = asked.data;
    const data = Buffer.from(text, "base64");
    const size = rest.things.reduce((sum, thing) => sum + (thing.kind === "file" ? thing.size : 0), 0);
    if (data.length !== size || size > FILE_PART_BYTES) return NOT_ONE;
    const answer = await this.run(box, place, "tree", { does: "put", ...rest }, data);
    this.noteEach(box, place, "put", answer);
    return answer;
  }

  private noteEach(
    box: string,
    place: FilePlace,
    does: keyof typeof DONE_TO_EACH,
    answer: FileAnswer<"each"> | FileAnswer<"tree">,
  ): void {
    const what = logLine`box files: ${outside(box)}: ${outside(DONE_TO_EACH[does])}`;
    const where = logLine`entries ${outside(IN_PLACE[place])}`;
    if (!answer.ok) this.options.log(logLine`${what} ${where}: refused (${outside(answer.why)})`);
    else {
      const [done, asked] = [answer.did - answer.stayed.length, answer.did].map((n) => outside(String(n)));
      this.options.log(logLine`${what} ${done!} of ${asked!} ${where}`);
    }
  }

  /**
   * Whether a file of `size` is over the limit, asked at its first part: one under way goes on by the limit it began with.
   * One within the smallest choice asks for no settings.
   */
  private async tooBig(size: number): Promise<boolean> {
    if (size <= mbBytes(FILE_LIMITS_MB[0])) return false;
    this.limitMb = (await this.options.limitMb()) ?? this.limitMb;
    return size > mbBytes(this.limitMb);
  }

  /** The folders of the box's places, as the box has them: each is mounted on itself. */
  private async folders(box: string): Promise<Record<FilePlace, string | null>> {
    const record = await this.options.record(box);
    return { project: record?.project ?? null, worktrees: record?.worktrees ?? null, home: BOX_HOME };
  }

  /** Runs the program in the box for one request; every name in it goes in on the program's input. */
  private async run<K extends "list" | "part" | "written" | "changed" | "each" | "tree" | "there">(
    box: string,
    place: FilePlace,
    kind: K,
    request: { does: string; path: readonly string[] } & Record<string, unknown>,
    data: Buffer = Buffer.alloc(0),
  ): Promise<FileAnswer<K>> {
    const root = (await this.folders(box))[place];
    if (root === null) return refused("noBox");
    this.options.used(box);
    // The box has the host's clock.
    const until = wallMs() + PROGRAM_MS;
    const json = Buffer.from(JSON.stringify({ ...request, root, home: place === "home", until }), "utf8");
    const input = Buffer.concat([Buffer.from(`${json.length} ${data.length}\n`, "latin1"), json, data]);
    const limits: RunLimits = { timeoutMs: RUN_MS, maxBytes: ANSWER_BYTES, whenOver: "fail", stderr: false };
    const run = await this.options.command.podman(podmanFilesArgv(box, PROGRAM_MS), limits, input);
    const answer = run.ok && run.code === 0 ? fileAnswer(run.stdout, kind) : null;
    if (answer !== null) return answer;
    if (!run.ok && run.kind === "timeout") return refused("late");
    const state = await this.stateOf(box);
    if (state !== null && state !== "running") return refused(state);
    const reason = !run.ok ? run.reason : run.code === 0 ? outside("no answer") : logLine`exit ${outside(run.code)}`;
    this.options.log(logLine`box files: ${outside(box)}: ${outside(request.does)} failed (${reason})`);
    return refused("failed");
  }

  /** Whether the box runs, or why nothing can run in it; null when Podman does not say. */
  private async stateOf(box: string): Promise<"running" | "noBox" | "notRunning" | null> {
    const limits: RunLimits = { timeoutMs: STATE_MS, maxBytes: ANSWER_BYTES, whenOver: "fail", stderr: false };
    const listed = await this.options.command.podman(podmanBoxContainersArgv(box), limits);
    const states = listed.ok && listed.code === 0 ? boxContainers(listed.stdout, box) : null;
    if (states === null) return null;
    if (states.box === null) return "noBox";
    return states.box === "running" ? "running" : "notRunning";
  }

  private note(box: string, place: FilePlace, does: keyof typeof DONE, answer: FileAnswer<"written">): void {
    const what = logLine`box files: ${outside(box)}: ${outside(DONE[does])} ${outside(IN_PLACE[place])}`;
    this.options.log(answer.ok ? what : logLine`${what}: refused (${outside(answer.why)})`);
  }
}
