import { NO_BOX } from "../shared/box-actions";
import {
  SNAPSHOT_ENTRIES_MAX,
  SNAPSHOT_FILE_MAX,
  SNAPSHOT_FREE_MIN,
  SNAPSHOT_LIMITS_GB,
  SNAPSHOTS_DAYS,
  SNAPSHOTS_LATEST,
  SNAPSHOTS_OWN_MAX,
  type Snapshot,
  type SnapshotChanges,
  type SnapshotJob,
  type SnapshotRefusal,
  type SnapshotsAnswer,
} from "../shared/box-snapshots";
import { sizeText } from "./box-files-view";
import { clock, yearClock } from "./clock";
import { count } from "./count";
import type { Known } from "./known";
import type { RowNote } from "./list";
import { asWritten, quoted } from "./ui-texts";

/*
 * What the Snapshots screen (`client/snapshots-screen.tsx`) says and shows of the snapshots of one box (B46), without
 * React: the rows, what bringing one back would change, and what became of a press.
 */

/** The screen's ID; the Boxes tab opens it with the box's name as its one parameter. */
export const SNAPSHOTS_SCREEN = "snapshots";

/** What no snapshot holds, as a sentence goes on with it. */
const LEFT_OUT = `Git's own history, files over ${sizeText(SNAPSHOT_FILE_MAX)} and what a command makes again, such as node_modules`;
const KEEPS = `the latest ${SNAPSHOTS_LATEST} and the last one of each of ${SNAPSHOTS_DAYS} days`;

export const SNAPSHOTS_TEXTS = {
  /** The Boxes tab's button, with which the screen's title begins. */
  open: "Snapshots",
  title: (box: string) => (box === "" || box === NO_BOX ? SNAPSHOTS_TEXTS.open : `${SNAPSHOTS_TEXTS.open} of ${box}`),
  count: (n: number) => (n === 0 ? "No snapshots yet" : count(n, "snapshot")),
  unread: "The snapshots aren't read",
  take: "Take Snapshot",
  restore: "Restore…",
  remove: "Delete…",
  doing: {
    read: "Reading",
    take: "Taking a snapshot",
    compare: "Checking what changed",
    restore: "Restoring",
    remove: "Deleting",
  } satisfies Record<SnapshotJob, string>,
  takes: (used: string, limit: string | null) => (limit === null ? used : `${used} of ${limit}`),
  hourly: "One an hour while agents work",
  asked: "Only when you take one",
  holds: `A snapshot holds the project folder, its worktrees and the box's chats as they are. Left out are ${LEFT_OUT}.`,
  keeps: `Of those taken by themselves ${KEEPS} stay, as far as the space goes. Yours stay until you delete them.`,
  why: {
    own: "Taken by you",
    auto: "Taken by itself",
    restore: "From right before a restore",
  } satisfies Record<Snapshot["why"], string>,
  facts: { holds: "Holds", adds: "Takes", big: "Left out", unread: "Not readable" },
  files: (n: number, bytes: number) => `${count(n, "file")}, ${sizeText(bytes)}`,
  adds: (bytes: number) => `${sizeText(bytes)} that no older one has`,
  big: (n: number) => `${count(n, "file")} over ${sizeText(SNAPSHOT_FILE_MAX)}`,
  unreadable: (n: number) => `${count(n, "file or folder", "files and folders")} the box's own user can't read`,
  groups: { project: "Project folder", chats: "Chats", worktree: (name: string) => `Worktree ${quoted(name)}` },
  noAnswer: "The plugin didn't answer. Try again.",
  restoreDialog: {
    title: (when: string) => `Restore the Snapshot of ${asWritten(when)}`,
    text: "What you choose goes back to how it was then, and files made since are removed. A snapshot of now is taken first, so you can undo it.",
    looking: "Checking what has changed since…",
    same: "Nothing has changed since, so there is nothing to restore.",
    stays: (n: number) =>
      `Nothing can be restored. Too large by now, or not readable: ${count(n, "file")}. The rest hasn't changed.`,
    facts: [
      { label: "Not touched", value: LEFT_OUT },
      { label: "Chats", value: "Only missing ones come back, none is changed" },
      { label: "Agents at work", value: "Better wait until they rest: files change under them" },
    ],
    confirm: "Restore",
    working: "Starting…",
  },
  removeDialog: {
    title: (when: string) => `Delete the Snapshot of ${asWritten(when)}?`,
    text: "It's gone for good. The files in the box stay as they are.",
    confirm: "Delete",
    working: "Deleting…",
  },
  settings: {
    label: "Snapshots of the boxes",
    options: { off: "Off", on: "Hourly" },
    hint: {
      off: "Taken only when you press Take Snapshot in a box's Snapshots",
      on: "One an hour while agents work in a box",
    },
    space: "Space for snapshots per box",
    spaceHint: "When full, the oldest taken by themselves go; the newest three and yours stay",
    gb: (gb: number) => `${gb} GB`,
    dialog: {
      title: "Take Snapshots Every Hour",
      text: "While agents work in a box, its project folder, worktrees and chats are copied every hour. Snapshots in the box's row brings one back.",
      facts: (gb: number) => [
        {
          label: "Takes",
          value: `At most ${gb} GB per box, and none with less than ${sizeText(SNAPSHOT_FREE_MIN)} free`,
        },
        { label: "Keeps", value: `T${KEEPS.slice(1)}` },
        { label: "Holds", value: "Also files that Git ignores, such as .env; all stays on this computer" },
        { label: "Left out", value: LEFT_OUT },
      ],
      confirm: "Take Snapshots",
      working: "Saving…",
    },
  },
} as const;
const T = SNAPSHOTS_TEXTS;

/** Why a job was not done, one or two sentences each. */
export const SNAPSHOT_REFUSAL_TEXTS: Readonly<Record<SnapshotRefusal, string>> = {
  noBox: "This box isn't there any more.",
  noFolder: "The box's folders can't be used right now. The daemon log says why.",
  busy: "Something else is being done with this box's snapshots. Try again in a moment.",
  other:
    "The snapshots under this name are of another project folder. Deleting the box with its chats and settings removes them.",
  own: `There are ${SNAPSHOTS_OWN_MAX} of yours already. Delete one first.`,
  disk: `Less than ${sizeText(SNAPSHOT_FREE_MIN)} would be left on the disk. Make room first.`,
  full: "It doesn't fit in the space for snapshots. Delete one, or choose more space in the settings of the Boxes tab.",
  many: `The box's folders hold more than ${SNAPSHOT_ENTRIES_MAX.toLocaleString("en-US")} files and folders.`,
  late: "It took too long.",
  unread: "One of the box's folders can't be read by the box's own user.",
  broken: "This snapshot is damaged and can't be read any more.",
  failed: "It didn't work. The daemon log says why.",
};

/** What did not happen, before why. */
const NOT_DONE: Readonly<Record<SnapshotJob, string>> = {
  read: "The snapshots weren't read.",
  take: "No snapshot was taken.",
  compare: "What changed isn't known.",
  restore: "Not restored.",
  remove: "Nothing was deleted.",
};
/** Bringing one back begins to change files only after it could still be refused; past that it may be half done. */
const HALF_DONE: ReadonlySet<SnapshotRefusal> = new Set(["late", "failed"]);

export type SnapshotsShown = Extract<SnapshotsAnswer, { ok: true }>;
type Last = NonNullable<SnapshotsShown["last"]>;

/** How long the screen waits before it asks again: soon while something is being done or read, else for one taken by itself. */
export const snapshotsPace = (answer: SnapshotsAnswer | undefined): number =>
  answer?.ok === true && answer.doing !== null ? 1_000 : 60_000;

/** What became of the last job that is worth a line, or null; `now` is the reader's clock. */
export function endedText({ does, at, outcome }: Last, now: number): Pick<RowNote, "tone" | "text"> | null {
  if (!outcome.ok) {
    const half = does === "restore" && HALF_DONE.has(outcome.why);
    const first = half ? "The snapshot may be restored only in part." : NOT_DONE[does];
    return { tone: "danger", text: `${first} ${SNAPSHOT_REFUSAL_TEXTS[outcome.why]}` };
  }
  if (does === "take")
    return outcome.taken === undefined
      ? { tone: "warning", text: "Nothing has changed since the last snapshot, so there is no new one." }
      : { tone: "success", text: "Snapshot taken." };
  if (does !== "restore" || outcome.done === undefined) return null;
  const { stays } = outcome.done;
  const left =
    stays === 0 ? "" : ` Left as they are: ${count(stays, "file")} no snapshot has, or that changed meanwhile.`;
  return {
    tone: stays === 0 ? "success" : "warning",
    text: `Restored at ${clock(at, now)}: ${changesText({ ...outcome.done, stays: 0 })}.${left}`,
  };
}

/** Why the last one that was due by itself is none, while they are taken so; `now` is the reader's clock. */
export function missedText({ missed, hourly }: SnapshotsShown, now: number): Pick<RowNote, "tone" | "text"> | null {
  if (missed === null || hourly !== true) return null;
  return {
    tone: "warning",
    text: `At ${clock(missed.at, now)} none could be taken by itself. ${SNAPSHOT_REFUSAL_TEXTS[missed.why]}`,
  };
}

/** What bringing one back changes in a group, as a quiet line; folders are named when nothing else changes. */
export function changesText({ back, gone, again, folders, stays }: Omit<SnapshotChanges, "name">): string {
  const said = [
    back > 0 && `${back} changed back`,
    again > 0 && `${again} brought back`,
    gone > 0 && `${gone} removed`,
    back + again + gone === 0 && folders > 0 && count(folders, "folder"),
    stays > 0 && `${stays} left as they are`,
  ].filter((part) => part !== false);
  return said.length === 0 ? "nothing to change" : said.join(", ");
}

/** The words for a group: the project folder, a worktree by its name, the chats. */
export const groupTitle = (name: string): string =>
  name === "project" || name === "chats" ? T.groups[name] : T.groups.worktree(name.slice("worktree/".length));

/** A group in which bringing the snapshot back changes something; the project folder is chosen to begin with. */
export interface RestoreGroup {
  name: string;
  title: string;
  text: string;
  chosen: boolean;
}

/** The groups the dialog offers. With no change in the project folder the only other one is chosen. */
export function restoreGroups(changes: readonly SnapshotChanges[]): RestoreGroup[] {
  const moved = changes.filter(({ back, gone, again, folders }) => back + gone + again + folders > 0);
  return moved.map((group) => ({
    name: group.name,
    title: groupTitle(group.name),
    text: changesText(group),
    chosen: group.name === "project" || moved.length === 1,
  }));
}

/** Why there is no group to choose: nothing has changed, or only what can't be brought back. */
export function nothingText(changes: readonly SnapshotChanges[]): string {
  const stays = changes.reduce((all, group) => all + group.stays, 0);
  return stays === 0 ? T.restoreDialog.same : T.restoreDialog.stays(stays);
}

export interface SnapshotRow {
  id: string;
  /** When it was taken: its title, and what a dialog calls it. */
  title: string;
  text: string;
  facts: { label: string; value: string }[];
}

/** What the screen shows: being read, why there is nothing, or the snapshots with the row that says how it stands. */
export type SnapshotsView =
  | { state: "reading" }
  | { state: "refused"; why: string }
  | {
      state: "read";
      top: { title: string; doing: string | null; text: string | null };
      rows: SnapshotRow[];
    };

export function snapshotsView(read: Known<SnapshotsAnswer>): SnapshotsView {
  if (read.state === "reading") return read;
  if (read.state === "failed") return { state: "refused", why: T.noAnswer };
  const { value } = read;
  if (!value.ok) return { state: "refused", why: SNAPSHOT_REFUSAL_TEXTS[value.why] };
  const { shots, used, limit, hourly, doing } = value;
  if (shots === null && doing === "read") return { state: "reading" };
  const takes = used === null ? null : T.takes(sizeText(used), limit === null ? null : sizeText(limit));
  const how = hourly === null ? null : hourly ? T.hourly : T.asked;
  return {
    state: "read",
    top: {
      title: shots === null ? T.unread : T.count(shots.length),
      doing: doing === null ? null : T.doing[doing],
      text: [takes, how].filter((part) => part !== null).join(" · ") || null,
    },
    rows: (shots ?? []).map((shot) => ({
      id: shot.id,
      title: yearClock(shot.at),
      text: `${T.why[shot.why]} · ${sizeText(shot.added)}`,
      facts: [
        { label: T.facts.holds, value: T.files(shot.files, shot.bytes) },
        { label: T.facts.adds, value: T.adds(shot.added) },
        ...(shot.big === 0 ? [] : [{ label: T.facts.big, value: T.big(shot.big) }]),
        ...(shot.unread === 0 ? [] : [{ label: T.facts.unread, value: T.unreadable(shot.unread) }]),
      ],
    })),
  };
}

export const SNAPSHOT_SPACES = SNAPSHOT_LIMITS_GB.map((gb) => ({ label: T.settings.gb(gb), value: String(gb) }));
