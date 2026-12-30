import {
  BOX_MODE_OFF_COMMAND,
  BOX_MODE_RUNS,
  BOX_MODE_UPDATE_COMMAND,
  BOX_MODE_OFFERED,
  cliPathCommand,
  HARDENING_NEXT_URL,
  HARDENING_PAGE_URL,
  linesThatAsk,
  PODMAN_FROM,
  setupCloses,
  setupLink,
  setupReport,
  setupStep,
  SETUP_CLOSED,
  SETUP_SENTENCES,
  SETUP_TITLES,
  type SetupLight,
  type SetupLine,
  type SetupReason,
  type SetupStep,
  type SetupStepAct,
} from "../shared/setup-checklist";
import { DOCS_URL, PLUGIN_VERSION } from "../shared/plugin-version";
import type { BoxesResult, SetupResult } from "../shared/rpc";
import { boxListState } from "./box-state";
import { BOX_TEXTS } from "./boxes-texts";
import type { Tone } from "./colors";
import type { Known } from "./known";
import type { LeadTone, RowLine } from "./list";
import type { TabId } from "./nav";
import { sentences, type PillWord } from "./ui-texts";

/*
 * The setup checklist of the Boxes tab (S5, "Setup checklist"), worked out without React: what is left to do, one row
 * per step with the one button that does it, first what keeps agents from starting, then what does not work, then what
 * is worth doing; and in a last row every check that asks for nothing, with the stage the boxes stand at (LW4). While
 * Podman did not answer the box list, the Podman and image lines turn red and say so in one step, whatever the daemon
 * judged before, unless the daemon itself found what is wrong with Podman (`PODMAN_FOUND`, the more exact reason, which
 * the box list cannot tell). A box list the app itself could not read is a step of its own, which blames nothing on this
 * computer. Every word is one of the fixed texts but the daemon variable's name and what box mode's setup said of
 * its failure (`said`, in the opened step); neither goes into the copyable report, which holds no token, path or host
 * name. A command to copy is made here from fixed words.
 */

/** What a press in the setup does. The place it leads to stands here, so the screen can't send anyone elsewhere. */
export type SetupDoes =
  | { kind: "docs"; link: string }
  | { kind: "copy"; text: string }
  | { kind: "tab"; tab: TabId }
  | { kind: SetupRequest | PutAway | "gitIdentity" | "again" };

/** What the setup asks the daemon for, each through its dialog: the image's build, box mode's setup, no agent tools. */
export type SetupRequest = "build" | "boxMode" | "agentTools";

/** Saves that this computer needs no Agent Vault (B293); no dialog asks first. */
export type PutAway = "notNeeded";

/** A button of the setup. */
export interface SetupButton {
  label: string;
  does: SetupDoes;
  /** While what it starts is under way: it keeps its word and can't be pressed. */
  disabled: boolean;
}

/** One thing left to do. */
export interface SetupStepView {
  key: string;
  /** Its mark; null for a row that has none. */
  tone: LeadTone | null;
  title: string;
  line: RowLine;
  button: SetupButton | null;
  /** Whether no agent starts until someone does it: the next step the overview names. */
  keeps: boolean;
  /**
   * What a press on the row opens: the tab that says more, or under it where to look further, with the docs, and
   * what the setup itself said (`said`: text from outside, shown as it is and nowhere else) and what else can be done
   * with the step (`buttons`); else null.
   */
  opens: { tab: TabId } | { more: string; said?: string; link: string; buttons?: SetupButton[] } | null;
}

/** How the setup stands while something is open: it does not work, or it is only worth a look. */
export interface SetupPill {
  tone: Tone;
  label: PillWord;
}

/** The last row: everything that asks for nothing. */
export interface SetupRest {
  key: string;
  /** Whether nothing is left to do; then the row is all there is, and needs no mark that sets it apart. */
  done: boolean;
  title: string;
  /** The stage the boxes stand at; null without a box list. */
  stage: string | null;
  /** Opened: what the stage means, each a paragraph; empty without one. */
  means: readonly string[];
  /** The docs on what makes this computer harder to break into, for the stage. */
  link: string;
  /** Opened: each check by its title with its sentence, and its word in a pill where it is not fine. */
  facts: Array<{ label: string; value: string; pill: SetupPill | null }>;
  /** Opened: what can be done although nothing asks for it. */
  buttons: SetupButton[];
}

export interface SetupView {
  title: string;
  steps: SetupStepView[];
  /** The step to do next, the list's one main button: the first that does not work and has something to press. */
  next: string | null;
  /** Null until the checks are read. */
  rest: SetupRest | null;
  /** The copyable report, once the checks are read. */
  report: string | null;
  /** The daemon's systemd user service box mode's setup stops, for its dialog; null while the line names none. */
  boxModeUnit: string | null;
  /** Why what was asked for did not start, each under the row `at` until it is dismissed. */
  notes: Array<{ of: SetupRequest | PutAway; at: string; text: string }>;
  /** Whether a step closes every start. */
  closes: boolean;
  /** What the Overview says of the setup, with the word of its worst step; no pill while none is left. */
  summary: string;
  pill: SetupPill | null;
}

/** What this tab sent whose job no answer shows yet, and why what it sent last was refused. */
export type SetupSent = Readonly<Record<SetupRequest, boolean>> & {
  refused?: Readonly<Partial<Record<SetupRequest, string>>>;
  /** How *Not Needed* goes: being saved, until the checks say so, or not saved. */
  away?: "saving" | "failed" | null;
};

export const NOTHING_SENT: SetupSent = { build: false, boxMode: false, agentTools: false };

/** Where the docs give the steps in Infisical and Paseo (docs/setup.md, "In Infisical and Paseo"). */
export const SETUP_GUIDE_URL = `${DOCS_URL}setup.md#in-infisical-and-paseo`;

/** Where the docs say how to leave box mode again (docs/setup.md, "Box mode: set up and back"). */
export const BOX_MODE_BACK_URL = `${DOCS_URL}setup.md#box-mode-set-up-and-back`;

/** The tab where Agent Vault is connected and says what is wrong with its connection. */
const VAULT_TAB: TabId = "vault";

const TONES: Readonly<Record<SetupLight, LeadTone>> = Object.freeze({
  green: "success",
  yellow: "warning",
  red: "danger",
});

/** The checks the box list decides too: while Podman did not answer it, neither may be fine. */
const LISTED_CHECKS: ReadonlySet<SetupLine["check"]> = new Set(["podman", "image"]);

/** What the daemon finds wrong with Podman itself, each with a step that puts it right. */
const PODMAN_FOUND: ReadonlySet<SetupReason> = new Set([
  "programRefused",
  "podmanMissing",
  "podmanNotRootless",
  "podmanOld",
]);

/**
 * The lines as the tab shows them: the Podman and image lines red while Podman did not answer the box list, those that
 * say what is wrong with Podman as they are; the image being built while the tab's own call is under way or the box list
 * shows the build before the daemon's line does.
 */
function linesShown(lines: readonly SetupLine[], list: Known<BoxesResult>, sent: SetupSent): SetupLine[] {
  const unread = boxListState(list) === "none";
  const building = imageJob(list, sent) === "running";
  return lines.map((line): SetupLine => {
    const found = line.light === "red" && PODMAN_FOUND.has(line.reason);
    if (unread && LISTED_CHECKS.has(line.check) && !found) return { ...line, light: "red", reason: "noBoxOverview" };
    if (building && (line.reason === "imageMissing" || line.reason === "imageNotAllowed"))
      return { ...line, light: "yellow", closes: false, reason: "imageBuilding" };
    if (sent.boxMode && line.check === "boxMode") return { ...line, light: "yellow", reason: "boxModeSettingUp" };
    return line;
  });
}

/** How the image's latest build went, from the box list; `running` also while the tab's own call is under way. */
function imageJob(list: Known<BoxesResult>, sent: SetupSent): "running" | { failed: string } | null {
  if (sent.build) return "running";
  if (list.state !== "read" || list.value.image === null) return null;
  const { job } = list.value.image;
  if (job?.state === "running") return "running";
  return job?.state === "failed" && job.reason !== null ? { failed: BOX_TEXTS.image.failed[job.reason] } : null;
}

/**
 * The checklist as the tab shows it, with the box list as the tab reads it (`list`) and what the tab sent whose job no
 * answer shows yet (`sent`).
 */
export function setupView(
  answer: Known<SetupResult>,
  list: Known<BoxesResult>,
  sent: SetupSent = NOTHING_SENT,
): SetupView {
  const words = BOX_TEXTS.setup;
  if (answer.state === "reading") {
    // What the box list says already is said now: without it the projects' rows know no box's state and nothing says why.
    const known = stepsOf(linesFromList(list, sent).filter(isRed), list, sent, unreadBoxes(list));
    const line: RowLine = { text: BOX_TEXTS.checking };
    // Marked only beside steps that are: alone it most often becomes the last row, which has no mark, and no word moves.
    const tone = known.length === 0 ? null : "muted";
    const steps: SetupStepView[] = [
      ...known,
      { key: "reading", tone, title: words.checks, line, button: null, keeps: false, opens: null },
    ];
    return { ...UNREAD, steps, next: nextOf(steps), notes: notesOf(sent, steps, null), summary: words.reading };
  }
  if (answer.state === "failed") {
    const { title, why, both } = words.checkAgain;
    // The image can be built all the same: its step comes from the box list.
    const steps: SetupStepView[] = [
      {
        key: "failed",
        tone: "danger",
        title,
        line: { text: list.state === "failed" ? both : why },
        button: buttonOf("again"),
        keeps: false,
        opens: null,
      },
      ...stepsOf(linesFromList(list, sent), list, sent),
    ];
    const notes = notesOf(sent, steps, null);
    return { ...UNREAD, steps, next: nextOf(steps), notes, summary: words.failed, pill: NOT_WORKING };
  }
  const lines = linesShown(answer.value.lines, list, sent);
  const open = lines.filter((line) => line.light !== "green" && setupStep(line) !== null);
  const steps = stepsOf(open, list, sent, unreadBoxes(list));
  const left = steps.filter(asks).length;
  const closes = setupCloses(lines);
  const worst = steps.some((step) => step.tone === "danger");
  const rest = restOf(lines, open, steps.length === 0, list, sent);
  return {
    title: left === 0 ? words.title : words.stepsLeft(left),
    steps,
    next: nextOf(steps),
    rest,
    report: setupReport(lines, PLUGIN_VERSION),
    boxModeUnit: lines.find((line) => line.check === "boxMode")?.daemonUnit ?? null,
    notes: notesOf(sent, steps, rest),
    summary: rest.done ? rest.title : left === 0 ? words.underWay : words.left(left, closes),
    closes,
    pill: rest.done ? null : closes || worst ? NOT_WORKING : WORTH_A_LOOK,
  };
}

/**
 * Whether the setup stands above the projects: while something does not work, by the last answers that could be read
 * (`known`), so neither reading again nor a read that failed moves it.
 */
export function setupLeads(checks: Known<SetupResult>, list: Known<BoxesResult>): boolean {
  return setupView(orReading(checks), orReading(list)).steps.some((step) => step.tone === "danger");
}

/** An answer never read is still being read here: each new try drops the failure (react-query), so it can't hold a place. */
const orReading = <T>(answer: Known<T>): Known<T> => (answer.state === "failed" ? { state: "reading" } : answer);

const isRed = (line: SetupLine) => line.light === "red";
const isFine = (line: SetupLine) => line.light === "green";

const NOT_WORKING: SetupPill = { tone: "danger", label: "Not working" };
const WORTH_A_LOOK: SetupPill = { tone: "warning", label: "Needs a look" };

/** Whether a step asks for something: it has a button to press, or leads to the tab where it is put right. */
const asks = ({ button, opens }: SetupStepView) =>
  (button !== null && !button.disabled) || (opens !== null && "tab" in opens);

/** The step with the main button (`SetupView.next`). */
const nextOf = (steps: readonly SetupStepView[]) =>
  steps.find(({ tone, button }) => tone === "danger" && button !== null && !button.disabled)?.key ?? null;

/**
 * Where a refusal stands: under the step it was for, else under the last row, which has the same button, else under the
 * first step (the checks can't be read any more).
 */
function notesOf(sent: SetupSent, steps: readonly SetupStepView[], rest: SetupRest | null): SetupView["notes"] {
  const at = (check: SetupLine["check"]) =>
    steps.find((step) => step.key === check)?.key ?? rest?.key ?? steps[0]?.key ?? check;
  const { build, boxMode, agentTools } = sent.refused ?? {};
  const tools = steps.find(({ key }) => key === "agentTools");
  const vault = steps.find(({ opens }) => opens !== null && "buttons" in opens);
  return [
    ...(build === undefined ? [] : [{ of: "build", at: at("image"), text: build } as const]),
    ...(boxMode === undefined ? [] : [{ of: "boxMode", at: at("boxMode"), text: boxMode } as const]),
    // Gone with its step: turned off all the same, the note would say what no longer holds.
    ...(agentTools === undefined || tools === undefined
      ? []
      : [{ of: "agentTools", at: tools.key, text: agentTools } as const]),
    ...(sent.away === "failed" && vault !== undefined
      ? [{ of: "notNeeded", at: vault.key, text: BOX_TEXTS.setup.notPutAway } as const]
      : []),
  ];
}

/** What a view says while the checks can't be shown. */
const UNREAD = {
  title: BOX_TEXTS.setup.title,
  rest: null,
  report: null,
  boxModeUnit: null,
  closes: false,
  pill: null,
} as const;

/**
 * The steps of the open lines: those that close every start first, then the red ones (after `others`, red steps no line
 * stands for), then the yellow ones, each in the checks' order. Lines that ask for the same are one step, with the worst
 * of their lights; the image asks for nothing of its own while only Podman keeps it (`linesThatAsk`).
 */
function stepsOf(
  open: readonly SetupLine[],
  list: Known<BoxesResult>,
  sent: SetupSent,
  others: readonly SetupStepView[] = [],
): SetupStepView[] {
  const found = [
    ...others.map((view) => ({ weight: 1, view })),
    ...linesThatAsk(open).map((line) => ({
      weight: line.closes ? 0 : isRed(line) ? 1 : 2,
      view: stepView(line, setupStep(line)!, list, sent),
    })),
  ].sort((a, b) => a.weight - b.weight);
  const byTitle = new Map<string, SetupStepView>();
  for (const { view } of found) if (!byTitle.has(view.title)) byTitle.set(view.title, view);
  return [...byTitle.values()];
}

/**
 * Whether a line keeps agents from starting until someone does something about it. Without a provider none starts,
 * although this closes nothing (terminals and commands go on); while Paseo looks for its providers every start is
 * closed, but that passes by itself.
 */
const keepsAgents = ({ closes, reason }: SetupLine): boolean =>
  closes ? reason !== "agentToolsLoading" : reason === "wrapNoProvider";

function stepView(line: SetupLine, step: SetupStep, list: Known<BoxesResult>, sent: SetupSent): SetupStepView {
  const job = line.check === "image" ? imageJob(list, sent) : null;
  const said =
    (line.reason === "imageMissing" || line.reason === "imageNotAllowed") && job !== null && job !== "running"
      ? job.failed
      : sentences([step.why, line.closes ? SETUP_CLOSED : step.means].filter((part) => part !== undefined));
  const link = setupLink(line);
  const saving = step.putAway === true && sent.away === "saving";
  const turningOff = step.act === "agentTools" && sent.agentTools;
  const busy = saving ? BOX_TEXTS.setup.puttingAway : turningOff ? BOX_TEXTS.setup.agentTools.busy : step.busy;
  return {
    key: line.check,
    tone: TONES[line.light],
    title: step.title,
    line: { ...(busy === undefined ? {} : { state: { word: busy, dot: "busy" } }), text: said },
    button:
      step.act === null || step.act === "look"
        ? null
        : stepButton(line, step.act, step.busy !== undefined || turningOff, link),
    keeps: keepsAgents(line),
    opens:
      step.act === "look"
        ? { tab: VAULT_TAB }
        : step.more === undefined
          ? null
          : line.said === undefined || step.saidBy === undefined
            ? { more: step.more, link, ...(step.putAway ? { buttons: [notNeeded(saving)] } : {}) }
            : { more: `${step.more} ${step.saidBy}`, said: line.said, link },
  };
}

/** Puts the step away for this computer; `saving` while it does. */
const notNeeded = (saving: boolean): SetupButton => ({
  label: BOX_TEXTS.setup.notNeeded,
  does: { kind: "notNeeded" },
  disabled: saving,
});

/** The button of a step: a command to copy, for the profile or the distribution the line names, or what `buttonOf` makes. */
function stepButton(line: SetupLine, act: Exclude<SetupStepAct, "look">, disabled: boolean, link: string) {
  const copy = (text: string): SetupButton => ({ label: BOX_TEXTS.setup.copy, does: { kind: "copy", text }, disabled });
  if (act === "copyOff") return copy(BOX_MODE_OFF_COMMAND);
  if (act === "copyUpdate") return copy(BOX_MODE_UPDATE_COMMAND);
  if (act === "copyPodman")
    return line.podmanFrom === undefined
      ? buttonOf("docs", disabled, link)
      : copy(PODMAN_FROM[line.podmanFrom].command);
  if (act !== "copyPath") return buttonOf(act, disabled, link);
  return line.profile === undefined ? null : copy(cliPathCommand(line.profile));
}

/** The word of each button of a step, by what it does (`SetupStepAct`). */
const LABELS: Readonly<
  Record<Exclude<SetupStepAct, "look" | "copyPath" | "copyOff" | "copyUpdate" | "copyPodman">, string>
> = {
  docs: BOX_TEXTS.setup.show,
  connect: BOX_TEXTS.setup.connect,
  build: BOX_TEXTS.image.build,
  boxMode: BOX_TEXTS.setup.boxMode.button,
  agentTools: BOX_TEXTS.setup.agentTools.button,
  gitIdentity: BOX_TEXTS.git.enter,
  again: BOX_TEXTS.setup.again,
};

/** A button of the setup; `link` is where one that opens the docs leads. */
function buttonOf(act: keyof typeof LABELS, disabled = false, link: string = HARDENING_PAGE_URL): SetupButton {
  const does: SetupDoes =
    act === "docs" ? { kind: "docs", link } : act === "connect" ? { kind: "tab", tab: VAULT_TAB } : { kind: act };
  return { label: LABELS[act], does, disabled };
}

/** The step of a box list the app itself could not read: the daemon's checks stand, only the boxes are not known. */
const unreadBoxes = (list: Known<BoxesResult>): SetupStepView[] =>
  list.state !== "failed"
    ? []
    : [
        {
          key: "boxes",
          tone: "danger",
          title: BOX_TEXTS.setup.readBoxes.title,
          line: { text: BOX_TEXTS.setup.readBoxes.why },
          button: buttonOf("again"),
          keeps: false,
          opens: null,
        },
      ];

/** The words of the last row: every check that asks for nothing, the stage, and what can be done all the same. */
function restOf(
  lines: readonly SetupLine[],
  open: readonly SetupLine[],
  done: boolean,
  list: Known<BoxesResult>,
  sent: SetupSent,
): SetupRest {
  const words = BOX_TEXTS.setup;
  const { stage, image } = BOX_TEXTS;
  const quiet = lines.filter((line) => !open.includes(line));
  const boxMode = lines.find((line) => line.check === "boxMode");
  const runs = boxMode !== undefined && BOX_MODE_RUNS.includes(boxMode.reason);
  const starter = list.state === "read" && boxListState(list) === "read" && list.value.starter;
  const job = imageJob(list, sent);
  const built = quiet.some((line) => line.reason === "imageReady");
  const own = list.state === "read" && list.value.image?.own === true;
  const goBack: SetupButton = {
    label: words.goBack,
    does: { kind: "docs", link: BOX_MODE_BACK_URL },
    disabled: false,
  };
  const offered = boxMode !== undefined && BOX_MODE_OFFERED.includes(boxMode.reason) && !open.includes(boxMode);
  return {
    key: "rest",
    done,
    title: words.rest(!done, quiet.every(isFine)),
    stage: !starter ? null : runs ? stage.boxMode : stage.plain,
    means: starter ? [stage.means, stage.otherWrapper] : [],
    link: HARDENING_NEXT_URL,
    facts: quiet.map((line) => ({
      label: SETUP_TITLES[line.check],
      value: [
        SETUP_SENTENCES[line.reason],
        ...(line.variable === undefined ? [] : [words.variable(line.variable)]),
        ...(line.check !== "image"
          ? []
          : [
              ...(own ? [image.own] : []),
              ...(job === "running" ? [image.building] : job === null ? [] : [job.failed]),
            ]),
      ].join(" "),
      pill: isFine(line) ? null : isRed(line) || line.closes ? NOT_WORKING : WORTH_A_LOOK,
    })),
    buttons: [
      ...(runs ? [goBack] : []),
      ...(offered ? [buttonOf("boxMode")] : []),
      // Also once built, so the image can be built anew without setting a box up again (F13).
      ...(built ? [buttonOf("build", job === "running")] : []),
    ],
  };
}

/**
 * What the box list alone tells while the checks can't be shown: that Podman did not answer it, else that the image is
 * missing or being built, judged as the daemon judges it (`judgeImage` in server/setup-checklist.ts).
 */
function linesFromList(list: Known<BoxesResult>, sent: SetupSent): SetupLine[] {
  if (list.state !== "read") return [];
  if (boxListState(list) === "none") return [{ check: "podman", closes: false, light: "red", reason: "noBoxOverview" }];
  if (list.value.image === null || list.value.image.present === true) return [];
  const building = imageJob(list, sent) === "running";
  if (!building && list.value.image.askFirst)
    return [{ check: "image", closes: true, light: "red", reason: "imageNotAllowed" }];
  const reason: SetupReason = building ? "imageBuilding" : "imageMissing";
  return [{ check: "image", closes: false, light: "yellow", reason }];
}

/**
 * The build dialog: what the build does, about how long it takes, what it downloads from where and that the plugin builds
 * by itself from then on (B38), then Cancel or Build Image; with an own
 * Containerfile (`own`) also that it builds this computer's additions on top.
 */
export function imageBuildDialog(own = false): Omit<BoxModeDialog, "back"> {
  const { title, what, takes, loads, later, adds, confirm } = BOX_TEXTS.image;
  return { title, text: what, facts: [takes, loads, ...(own ? [adds] : []), later], confirm };
}

/** A page of the docs, with or without a place on it. */
const DOCS_PAGE = /^[a-z-]+\.md(#[a-z0-9-]+)?$/;

/**
 * Opens a page of the plugin's docs with `open` (Paseo's `openExternalUrl`), and nothing else, whatever `link` says
 * (B9). Gives what `open` gave, or null when it opened nothing.
 */
export function openDocs<T>(link: string | null, open: (url: string) => T): T | null {
  const own = link !== null && link.startsWith(DOCS_URL) && DOCS_PAGE.test(link.slice(DOCS_URL.length));
  return own ? open(link) : null;
}

export interface BoxModeDialog {
  title: string;
  /** What happens, such as what box mode is and that Paseo restarts. */
  text: string;
  /** What that means, a line each: for box mode what ends, the providers, what is downloaded, the service it stops, a failure, the way back. */
  facts: Array<{ label: string; value: string }>;
  /** The docs on the way back. */
  back: { label: string; href: string };
  confirm: string;
}

/** The dialog *Set Up Box Mode…* opens before the setup starts, naming the service it stops (the line's `daemonUnit`). */
export function boxModeDialog(unit: string | null): BoxModeDialog {
  const words = BOX_TEXTS.setup.boxMode;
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
      words.fails,
      words.back,
    ],
    back: { label: BOX_TEXTS.setup.goBack, href: BOX_MODE_BACK_URL },
    confirm: words.confirm,
  };
}

/** The dialog *Turn Off…* opens before Paseo's agent tools are turned off: what goes for every agent, what stays, the way back. */
export function agentToolsDialog(): Omit<BoxModeDialog, "back"> {
  const { title, what, goes, stays, back, confirm } = BOX_TEXTS.setup.agentTools;
  return { title, text: what, facts: [goes, stays, back], confirm };
}
