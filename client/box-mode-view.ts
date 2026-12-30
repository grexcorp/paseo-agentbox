import {
  folderProblem,
  foldersCommand,
  forgetFoldersCommand,
  GUARD_OFF_COMMAND,
  GUARD_ON_COMMAND,
  handOverCommand,
  readFolders,
  takeBackCommand,
  within,
  type BoxModePlace,
  type FolderProblem,
  type OwnFolders,
  type TypedFolders,
} from "../shared/box-mode-commands";
import type { SetupResult } from "../shared/rpc";
import {
  BOX_MODE_OFF_COMMAND,
  BOX_MODE_UPDATE_COMMAND,
  cliPathCommand,
  SETUP_SENTENCES,
  setupLink,
  setupStep,
  type SetupLine,
  type SetupReason,
} from "../shared/setup-checklist";
import { BOX_MODE_TEXTS } from "./box-mode-texts";
import { BOX_TEXTS } from "./boxes-texts";
import type { TabProject } from "./boxes-view";
import type { Known } from "./known";
import type { LeadTone, RowLine } from "./list";
import { boxModeLine } from "./setup-view";

/*
 * What the *Box mode* screen shows (invariant BM44), pure: where the setup stands comes from the box mode line of the
 * setup checklist alone, read anew each time, so after a restart, a cut-off command or on another device it stands at the
 * same step. The commands are made in shared/box-mode-commands.ts, of what is typed here and of what the daemon named
 * outside box mode (`BoxModePlace`); in box mode every one is fixed words. The screen only copies them.
 */

const T = BOX_MODE_TEXTS;

/** The reasons the box mode line can have. */
export type BoxModeReason = Extract<SetupReason, `boxMode${string}`> | "programRefused";

/** Where a reason stands in the guide: a step, or what the screen says instead of steps. */
export type GuidePlace = keyof typeof T.steps | "cannot" | "notHere" | "broken" | "on";

/** The one place of each reason; a new reason has none, which the type checker refuses. */
export const GUIDE_PLACES: Readonly<Record<BoxModeReason, GuidePlace>> = Object.freeze({
  boxModeSetpriv: "cannot",
  boxModeLandlock: "cannot",
  boxModeLandlockAbi: "cannot",
  boxModeUserNamespaces: "cannot",
  boxModeNosymfollow: "cannot",
  boxModeSeccomp: "cannot",
  programRefused: "notHere",
  boxModeNoPlugin: "notHere",
  boxModeNoUnit: "notHere",
  boxModeNoRuntimeDir: "notHere",
  boxModeNoSystemdRun: "notHere",
  boxModeNoPaseo: "notHere",
  boxModeOwnFileRefused: "notHere",
  boxModePreviewBaseRefused: "notHere",
  boxModeNoRoots: "folders",
  boxModeNoBoxHomes: "folders",
  boxModeNoWorktreesRoot: "folders",
  boxModeFoldersYours: "give",
  boxModeNoCliPath: "ready",
  boxModeNoCliPathUnit: "ready",
  boxModeOff: "setUp",
  boxModeSettingUp: "setUp",
  boxModeFailed: "setUp",
  boxModeSetupRefused: "setUp",
  boxModeSetupPutBack: "setUp",
  boxModeSetupStuck: "setUp",
  boxModeSetUpAlready: "setUp",
  boxModeNoNetGuard: "guard",
  boxModeNetGuardUnknown: "guard",
  boxModeRefusedNoBoxHomes: "broken",
  boxModeRefusedBadBoxHomes: "broken",
  boxModeOn: "on",
  boxModeHostFilesOld: "on",
});

const STEPS = Object.keys(T.steps) as (keyof typeof T.steps)[];

/** What a press on the screen does. */
export type GuideDoes =
  | { kind: "copy"; text: string }
  | { kind: "docs"; link: string }
  | { kind: "choose" | "give" | "setUp" | "turnOff" | "takeBack" | "again" };

export interface GuideButton {
  label: string;
  does: GuideDoes;
  disabled?: boolean;
}

export interface GuideRow {
  key: string;
  /** Its mark; null for a step whose turn has not come. */
  tone: LeadTone | null;
  title: string;
  line: RowLine;
  button: GuideButton | null;
  /** Opened: what there is to say, what the setup itself said (`said`), the docs, and what else can be done. */
  more: { notes: string[]; link: string; buttons: GuideButton[] } | null;
}

export interface BoxModeGuide {
  /** The head over the rows. */
  title: string;
  rows: GuideRow[];
  /** The row with the one main button. */
  next: string | null;
  /** The way back, folded away. */
  back: GuideRow[];
  /** Whether nothing of the setup is done yet: what box mode brings and costs is open then. */
  fresh: boolean;
  /** Why it stands there, for `GuideState.copiedAt`; null while that isn't known. */
  reason: SetupReason | null;
}

/** What the screen itself knows: that the setup was sent, and at which reason a command was copied last. */
export interface GuideState {
  sent: boolean;
  copiedAt: SetupReason | null;
}

const copyButton = (text: string): GuideButton => ({ label: BOX_TEXTS.setup.copy, does: { kind: "copy", text } });
const docsButton = (link: string): GuideButton => ({ label: BOX_TEXTS.setup.show, does: { kind: "docs", link } });
const againButton = (): GuideButton => ({ label: BOX_TEXTS.setup.again, does: { kind: "again" } });

/** The box mode line of the setup checklist, with its place in the guide; null when the checks have none. */
function lineOf(checks: SetupResult): { line: SetupLine; place: GuidePlace } | null {
  const line = boxModeLine(checks);
  const place = line === undefined ? undefined : GUIDE_PLACES[line.reason as BoxModeReason];
  return line === undefined || place === undefined ? null : { line, place };
}

const isStep = (place: GuidePlace): place is keyof typeof T.steps => (STEPS as string[]).includes(place);

/** The folders Paseo's service names now, the box homes' folder last. */
export const namedFolders = ({ roots, boxHomes }: BoxModePlace): string[] => [
  ...new Set([...roots, ...(boxHomes === null ? [] : [boxHomes])]),
];

/** The user's own folders, or null where one of them can't stand in a command. */
const ownFolders = ({ home, paseoHome }: BoxModePlace): OwnFolders | null =>
  home === null || paseoHome === null ? null : { home, paseoHome };

/** The folders a command hands over or takes back: those named, and none that is never a box's; null when there is none. */
export function folderSets(place: BoxModePlace): { given: string[]; never: string[] } | null {
  const own = ownFolders(place);
  if (own === null) return null;
  const all = namedFolders(place);
  const never = all.filter((path) => folderProblem(path, own) !== null);
  return { given: all.filter((path) => !never.includes(path)), never };
}

/** The guide by the setup's checks and what the daemon named; null while one of them was never read. */
export function boxModeGuide(
  checks: Known<SetupResult>,
  place: Known<BoxModePlace | null>,
  { sent, copiedAt }: GuideState,
): BoxModeGuide | null {
  const found = checks.state === "read" ? lineOf(checks.value) : null;
  if (checks.state === "reading" || (found !== null && place.state === "reading")) return null;
  if (found === null || place.state !== "read") {
    const { title, line } = T.unread;
    const row: GuideRow = {
      key: "unread",
      tone: "danger",
      title,
      line: { text: line },
      button: againButton(),
      more: null,
    };
    return { title: T.section.on, rows: [row], next: null, back: [], fresh: false, reason: null };
  }
  const { line, place: at } = found;
  const values = place.value;
  const back = backRows(line.reason, at, values);
  const { reason } = line;
  if (!isStep(at)) {
    const rows = [stateRow(line, at, setupLink(line))];
    return { title: T.section.on, rows, next: null, back, fresh: false, reason };
  }
  const now = STEPS.indexOf(at);
  const rows = STEPS.map((step, index): GuideRow => {
    if (index === now) return openStep(step, line, values, sent, copiedAt === line.reason);
    const done = index < now && "done" in T.steps[step];
    return {
      key: step,
      tone: done ? "success" : null,
      title: T.steps[step].title,
      line: { text: done ? (T.steps[step] as { done: string }).done : T.later },
      button: null,
      more: null,
    };
  });
  const open = rows[now]!;
  return {
    title: T.section.left(STEPS.length - now),
    rows,
    next: open.button !== null && !open.button.disabled ? open.key : null,
    back,
    fresh: now === 0,
    reason,
  };
}

/** The one row that stands instead of steps. */
function stateRow(line: SetupLine, at: Exclude<GuidePlace, keyof typeof T.steps>, link: string): GuideRow {
  const step = setupStep(line);
  // Box mode on without its box homes' folder, or with files older than the plugin: as the Boxes tab says it.
  if (step !== null) {
    const { title, why, more } = step;
    return {
      key: at,
      tone: at === "on" ? "warning" : "danger",
      title,
      line: { text: why ?? "" },
      button: step.act === "copyUpdate" ? copyButton(BOX_MODE_UPDATE_COMMAND) : docsButton(link),
      more: { notes: [more ?? SETUP_SENTENCES[line.reason]], link, buttons: [] },
    };
  }
  if (at === "on" || at === "broken")
    return { key: at, tone: "success", title: T.on.title, line: { text: T.on.line }, button: null, more: null };
  const notes = [
    SETUP_SENTENCES[line.reason],
    ...(line.variable === undefined ? [] : [BOX_TEXTS.setup.variable(line.variable)]),
  ];
  const { title, line: text } = T[at];
  return {
    key: at,
    tone: at === "cannot" ? "danger" : "warning",
    title,
    line: { text },
    button: null,
    more: { notes: [notes.join(" ")], link, buttons: [againButton()] },
  };
}

/** The step to do now. */
function openStep(
  step: keyof typeof T.steps,
  line: SetupLine,
  place: BoxModePlace | null,
  sent: boolean,
  copied: boolean,
): GuideRow {
  const link = setupLink(line);
  const { title } = T.steps[step];
  const row = (text: string, press: GuideButton | null, more: GuideRow["more"] = null): GuideRow => ({
    key: step,
    tone: line.light === "red" ? "danger" : "warning",
    title,
    line: { text: copied ? T.copied : text },
    button: press,
    more,
  });
  const choose: GuideButton = { label: T.steps.folders.button, does: { kind: "choose" } };
  if (step === "folders") {
    const { line: text, byHand } = T.steps.folders;
    // Without the daemon's unit there is no such step (`boxModeNoUnit`), but the two are read one after the other.
    return place === null || place.unit === null || ownFolders(place) === null
      ? row(byHand, docsButton(link))
      : row(text, choose);
  }
  if (step === "give") {
    const { line: text, button, never } = T.steps.give;
    const sets = place === null ? null : folderSets(place);
    if (sets === null || sets.given.length + sets.never.length === 0)
      return row(T.steps.folders.byHand, docsButton(link));
    if (sets.never.length > 0)
      return row(never.line, choose, { notes: [never.more(sets.never.join(", "))], link, buttons: [] });
    return row(text, { label: button, does: { kind: "give" } }, { notes: [], link, buttons: [choose] });
  }
  if (step === "guard") {
    const { line: text, more } = T.steps.guard;
    return line.reason === "boxModeNoNetGuard"
      ? row(text, copyButton(GUARD_ON_COMMAND), { notes: [more], link, buttons: [] })
      : row(T.unread.line, againButton());
  }
  const asked = setupStep(line);
  if (step === "setUp" && (sent || asked === null || line.reason === "boxModeSettingUp")) {
    const { line: text, button } = T.steps.setUp;
    const busy = sent || line.reason === "boxModeSettingUp";
    return {
      ...row(text, { label: button, does: { kind: "setUp" }, disabled: busy }),
      line: busy ? { state: { word: T.row.settingUp, dot: "busy" }, text } : { text },
    };
  }
  // What the checklist says of a setup that did not finish, one that is there already, and the PATH.
  const said = line.said === undefined || asked?.saidBy === undefined ? [] : [asked.saidBy, line.said];
  const press: GuideButton =
    line.reason === "boxModeSetupStuck"
      ? copyButton(BOX_MODE_OFF_COMMAND)
      : line.reason === "boxModeNoCliPath" && line.profile !== undefined
        ? copyButton(cliPathCommand(line.profile))
        : line.reason === "boxModeNoCliPath" ||
            line.reason === "boxModeNoCliPathUnit" ||
            line.reason === "boxModeSetUpAlready"
          ? docsButton(link)
          : { label: T.steps.setUp.button, does: { kind: "setUp" } };
  return {
    ...row(asked?.why ?? "", press, {
      notes: [asked?.more ?? SETUP_SENTENCES[line.reason], ...said],
      link,
      buttons: [],
    }),
    ...(step === "setUp" ? { title: asked?.title ?? title } : {}),
  };
}

/**
 * The way back. In box mode, and where it is set up while Paseo runs outside it, only `setup.sh off`, whose files the
 * guard's end would remove; after it what it leaves, each while it is there. A setup that stopped halfway has `off` as its
 * step.
 */
function backRows(reason: SetupReason, at: GuidePlace, place: BoxModePlace | null): GuideRow[] {
  const words = T.back;
  const row = (key: string, { title, line }: { title: string; line: string }, press: GuideButton): GuideRow => ({
    key,
    tone: null,
    title,
    line: { text: line },
    button: press,
    more: null,
  });
  if (at === "on" || at === "broken" || at === "guard" || reason === "boxModeSetUpAlready")
    return [row("off", words.off, { label: words.off.button, does: { kind: "turnOff" } })];
  if (place === null || reason === "boxModeSettingUp") return [];
  const { left, unit } = place;
  const given = folderSets(place)?.given ?? [];
  return [
    ...(left.guard ? [row("guard", words.guard, copyButton(GUARD_OFF_COMMAND))] : []),
    ...(left.folders && given.length > 0
      ? [row("folders", words.folders, { label: words.folders.button, does: { kind: "takeBack" } })]
      : []),
    ...(left.service && unit !== null ? [row("service", words.service, copyButton(forgetFoldersCommand(unit)))] : []),
  ];
}

/** The quiet line of the *Box mode* row in the Boxes tab. */
export function boxModeRow(checks: Known<SetupResult>): RowLine {
  const { row } = T;
  if (checks.state === "reading") return { state: { word: row.reading, dot: "busy" } };
  const found = checks.state === "failed" ? null : lineOf(checks.value);
  if (found === null) return { text: row.failed };
  const { line, place } = found;
  if (line.reason === "boxModeSettingUp") return { state: { word: row.settingUp, dot: "busy" } };
  if (!isStep(place)) return { text: row[place] };
  const done = STEPS.indexOf(place);
  return { text: done === 0 ? row.off : row.begun(done, STEPS.length) };
}

/** The folder that holds `path`. */
const above = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";

/** What the form starts with: the folders the service names, else those the app's projects lie in, and two in the home. */
export function foldersFilled(place: BoxModePlace, projects: readonly TabProject[]): TypedFolders {
  const own = ownFolders(place);
  const { roots, boxHomes, worktrees, home } = place;
  const holds = projects.flatMap(({ rootPath }) => (rootPath === "" ? [] : [above(rootPath)]));
  const named = roots.filter((path) => path !== boxHomes && path !== worktrees);
  const found = (named.length > 0 ? named : [...new Set(holds)]).filter(
    (path) => own !== null && folderProblem(path, own) === null,
  );
  // One in another adds nothing.
  const outer = found.filter((path) => !found.some((other) => other !== path && within(path, other)));
  return {
    projects: outer.join(", "),
    worktrees: worktrees ?? (home === null ? "" : `${home}/worktrees`),
    boxHomes: boxHomes ?? (home === null ? "" : `${home}/box-homes`),
  };
}

export interface ChooseView {
  /** What is wrong with each field. */
  wrong: Record<keyof TypedFolders, string | null>;
  facts: Array<{ label: string; value: string }>;
  /** The command to copy; null while something is wrong. */
  command: string | null;
}

/** The *Choose Folders* dialog for what is `typed`. */
export function chooseView(typed: TypedFolders, place: BoxModePlace, projects: readonly TabProject[]): ChooseView {
  const words = T.choose;
  const own = ownFolders(place);
  const read = own === null ? { problems: {} } : readFolders(typed, own);
  const problems: Partial<Record<keyof TypedFolders, FolderProblem>> = "problems" in read ? read.problems : {};
  const wrong = (key: keyof TypedFolders) => (problems[key] === undefined ? null : words.problems[problems[key]]);
  const folders = "folders" in read ? read.folders : null;
  const outside =
    folders === null
      ? []
      : projects.filter(({ rootPath }) => rootPath !== "" && !folders.projects.some((path) => within(rootPath, path)));
  return {
    wrong: { projects: wrong("projects"), worktrees: wrong("worktrees"), boxHomes: wrong("boxHomes") },
    facts: [
      words.ends,
      words.files,
      words.worktrees,
      ...(outside.length === 0 ? [] : [words.outside(outside.map(({ title }) => title).join(", "))]),
    ],
    command:
      folders === null || own === null || place.unit === null
        ? null
        : foldersCommand(folders, { unit: place.unit, paseoHome: own.paseoHome }),
  };
}

/** A dialog that copies one command, with the facts it says first. */
export interface CommandDialog {
  title: string;
  text: string;
  facts: Array<{ label: string; value: string }>;
  confirm: string;
  command: string;
}

/** *Give Folders…* or *Take Back…* for the folders the service names; null when there is none to name. */
export function foldersDialog(kind: "give" | "takeBack", place: BoxModePlace): CommandDialog | null {
  const given = folderSets(place)?.given ?? [];
  if (given.length === 0) return null;
  const { title, what, folders, facts, confirm } = T[kind];
  return {
    title,
    text: what,
    facts: [{ label: folders, value: given.join(", ") }, ...facts],
    confirm,
    command: kind === "give" ? handOverCommand(given) : takeBackCommand(given),
  };
}

/** *Turn Off…*: fixed words alone, as Paseo may run in box mode. */
export function turnOffDialog(): CommandDialog {
  const { title, what, facts, confirm } = T.turnOff;
  return { title, text: what, facts: [...facts], confirm, command: BOX_MODE_OFF_COMMAND };
}

/** The dialog *Set Up Box Mode…* opens before the setup starts, naming the service it stops (the line's `daemonUnit`). */
export function boxModeDialog(unit: string | null): Omit<CommandDialog, "command"> {
  const words = T.setUp;
  return {
    title: words.title,
    text: words.what,
    facts: [
      words.ends,
      words.providers,
      words.folder,
      words.image,
      BOX_TEXTS.image.loads,
      BOX_TEXTS.image.later,
      ...(unit === null ? [] : [words.stops(unit)]),
      words.guard,
      words.fails,
      words.back,
    ],
    confirm: words.confirm,
  };
}

/** The unit the setup would stop, as the line names it now. */
export const unitOf = (checks: Known<SetupResult>): string | null =>
  checks.state === "read" ? (lineOf(checks.value)?.line.daemonUnit ?? null) : null;
