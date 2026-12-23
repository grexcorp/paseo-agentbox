import {
  BOX_MODE_OFFERED,
  HARDENING_NEXT_URL,
  setupCloses,
  setupLineWord,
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
import { boxListState, noBoxOverview } from "./box-state";
import { BOX_TEXTS } from "./boxes-texts";
import type { Tone } from "./colors";
import type { Known } from "./known";
import type { RowLine } from "./list";
import { sentences, type PillWord } from "./ui-texts";

/*
 * The setup checklist of the Boxes tab (S5, "Setup checklist"), worked out without React: what is left to do, one row
 * per step with the one button that does it, first what keeps agents from starting, then what does not work, then what
 * is worth doing; and in a last row every check that asks for nothing, with the stage the boxes stand at (LW4). While
 * the box list has no overview (`noBoxOverview`), the Podman and image lines turn red and say so in one step, whatever
 * the daemon judged before, unless the daemon itself found what is wrong with Podman (`PODMAN_FOUND`, the more exact
 * reason, which the box list cannot tell). Every word is one of the fixed texts; nothing read on the host is shown, so
 * the copyable report holds no token, path or host name.
 */

/** A button of the setup: what it does, and where the docs are for the one that opens them. */
export interface SetupButton {
  label: string;
  act: SetupStepAct;
  /** The topic of "Recommended hardening" a `docs` button opens; else null. */
  link: string | null;
  /** While what it starts is under way: it keeps its word and can't be pressed. */
  disabled: boolean;
}

/** One thing left to do. */
export interface SetupStepView {
  key: string;
  tone: Tone;
  title: string;
  line: RowLine;
  button: SetupButton | null;
}

/** The last row: everything that asks for nothing. */
export interface SetupRest {
  title: string;
  /** The stage the boxes stand at; null without a box list. */
  stage: string | null;
  /** Opened: what the stage means, each a paragraph; empty without one. */
  means: readonly string[];
  /** The docs on what makes this computer harder to break into, for the stage. */
  link: string;
  /** Opened: each check by its title with its sentence. */
  facts: Array<{ label: string; value: string }>;
  /** Opened: what can be done although nothing asks for it. */
  buttons: SetupButton[];
}

export interface SetupView {
  title: string;
  /** Before the projects: something does not work until it is done. */
  first: boolean;
  steps: SetupStepView[];
  /** The step to do next, the list's one main button: the first, while it does not work without it; else null. */
  next: string | null;
  /** Null until the checks are read. */
  rest: SetupRest | null;
  /** The copyable report, once the checks are read. */
  report: string | null;
  /** The daemon's systemd user service box mode's setup stops, for its dialog; null while the line names none. */
  boxModeUnit: string | null;
  /** What the Overview says of the setup, with the worst word of its steps; no pill while none is left. */
  summary: string;
  pill: { tone: Tone; label: PillWord } | null;
}

/** What this tab sent whose job no answer shows yet: the image's build, box mode's setup. */
export interface SetupSent {
  build: boolean;
  boxMode: boolean;
}

const NOTHING_SENT: SetupSent = { build: false, boxMode: false };

const TONES: Readonly<Record<SetupLight, Tone>> = Object.freeze({ green: "success", yellow: "warning", red: "danger" });

/** The checks the box list decides too: while it has no overview, neither may be fine. */
const LISTED_CHECKS: ReadonlySet<SetupLine["check"]> = new Set(["podman", "image"]);

/** What the daemon finds wrong with Podman itself, each with a step that puts it right. */
const PODMAN_FOUND: ReadonlySet<SetupReason> = new Set([
  "programRefused",
  "podmanMissing",
  "podmanNotRootless",
  "podmanOld",
]);

/** What the image says only because Podman is not ready: beside Podman's own step it asks for nothing. */
const FOR_PODMAN: ReadonlySet<SetupReason> = new Set(["imageNotBuildable", "noBoxOverview"]);

/**
 * The lines as the tab shows them: the Podman and image lines red while the box list has no overview, those that say
 * what is wrong with Podman as they are; the image being built while the tab's own call is under way or the box list
 * shows the build before the daemon's line does.
 */
function linesShown(lines: readonly SetupLine[], list: Known<BoxesResult>, sent: SetupSent): SetupLine[] {
  const unread = noBoxOverview(list);
  const building = imageJob(list, sent) === "running";
  return lines.map((line): SetupLine => {
    const found = line.light === "red" && PODMAN_FOUND.has(line.reason);
    if (unread && LISTED_CHECKS.has(line.check) && !found) return { ...line, light: "red", reason: "noBoxOverview" };
    if (building && line.reason === "imageMissing") return { ...line, reason: "imageBuilding" };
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
    const line: RowLine = { state: { word: BOX_TEXTS.checking, dot: "busy" } };
    const step: SetupStepView = { key: "reading", tone: "muted", title: words.checks, line, button: null };
    return { ...UNREAD, first: false, steps: [step], summary: words.reading };
  }
  if (answer.state === "failed") {
    const again = buttonOf("again", null, false);
    const step: SetupStepView = { key: "failed", tone: "danger", title: words.failed, line: {}, button: again };
    // The image can be built all the same: its step comes from the box list.
    const image = imageFromList(list, sent);
    const steps = image === null ? [step] : [step, ...stepsOf([image], list, sent)];
    return { ...UNREAD, first: true, steps, next: step.key, summary: words.failed, pill: PROBLEM };
  }
  const lines = linesShown(answer.value.lines, list, sent);
  const open = lines.filter((line) => line.light !== "green" && setupStep(line) !== null);
  const steps = stepsOf(open, list, sent);
  const left = steps.filter((step) => step.button !== null && !step.button.disabled).length;
  const closed = setupCloses(lines);
  const worst = open.find((line) => line.closes) ?? open.find((line) => line.light === "red") ?? open[0];
  const red = open.some((line) => line.light === "red");
  return {
    title: left === 0 ? words.title : words.stepsLeft(left),
    first: red,
    steps,
    next: red ? steps[0]!.key : null,
    rest: restOf(lines, open, list, sent),
    report: setupReport(lines, PLUGIN_VERSION),
    boxModeUnit: lines.find((line) => line.check === "boxMode")?.daemonUnit ?? null,
    summary: open.length === 0 ? words.ready : left === 0 ? words.underWay : words.left(left, closed),
    pill: worst === undefined ? null : { tone: TONES[worst.light], label: setupLineWord(worst) },
  };
}

const PROBLEM: SetupView["pill"] = { tone: "danger", label: "Problem" };

/** What a view says while the checks can't be shown. */
const UNREAD = {
  title: BOX_TEXTS.setup.title,
  next: null,
  rest: null,
  report: null,
  boxModeUnit: null,
  pill: null,
} as const;

/**
 * The steps of the open lines: those that close every start first, then the red ones, then the yellow ones, each in the
 * checks' order. Lines that ask for the same are one step, with the worst of their lights; the image asks for nothing
 * of its own while only Podman keeps it (`FOR_PODMAN`).
 */
function stepsOf(open: readonly SetupLine[], list: Known<BoxesResult>, sent: SetupSent): SetupStepView[] {
  const podman = open.some((line) => line.check === "podman");
  const weight = (line: SetupLine) => (line.closes ? 0 : line.light === "red" ? 1 : 2);
  const byTitle = new Map<string, SetupStepView>();
  for (const line of [...open].sort((a, b) => weight(a) - weight(b))) {
    if (podman && line.check === "image" && FOR_PODMAN.has(line.reason)) continue;
    const step = setupStep(line)!;
    if (!byTitle.has(step.title)) byTitle.set(step.title, stepView(line, step, list, sent));
  }
  return [...byTitle.values()];
}

function stepView(line: SetupLine, step: SetupStep, list: Known<BoxesResult>, sent: SetupSent): SetupStepView {
  const job = line.check === "image" ? imageJob(list, sent) : null;
  const said =
    line.reason === "imageMissing" && job !== null && job !== "running"
      ? job.failed
      : sentences([step.why, line.closes ? SETUP_CLOSED : step.means].filter((part) => part !== undefined));
  return {
    key: line.check,
    tone: TONES[line.light],
    title: step.title,
    line: { ...(step.busy === undefined ? {} : { state: { word: step.busy, dot: "busy" } }), text: said },
    button: step.act === null ? null : buttonOf(step.act, line, step.busy !== undefined),
  };
}

/** The word of each button of the setup. */
const LABELS: Readonly<Record<SetupStepAct, string>> = {
  docs: BOX_TEXTS.setup.show,
  connect: BOX_TEXTS.setup.connect,
  check: BOX_TEXTS.setup.look,
  build: BOX_TEXTS.image.build,
  boxMode: BOX_TEXTS.setup.boxMode.button,
  again: BOX_TEXTS.setup.again,
};

function buttonOf(act: SetupStepAct, line: SetupLine | null, disabled: boolean): SetupButton {
  return { label: LABELS[act], act, link: act === "docs" && line !== null ? setupLink(line) : null, disabled };
}

/** The words of the last row: every check that asks for nothing, the stage, and what can be done all the same. */
function restOf(
  lines: readonly SetupLine[],
  open: readonly SetupLine[],
  list: Known<BoxesResult>,
  sent: SetupSent,
): SetupRest {
  const words = BOX_TEXTS.setup;
  const { stage, image } = BOX_TEXTS;
  const quiet = lines.filter((line) => !open.includes(line));
  const boxMode = lines.find((line) => line.check === "boxMode");
  const starter = list.state === "read" && boxListState(list) === "read" && list.value.starter;
  const job = imageJob(list, sent);
  const built = quiet.some((line) => line.reason === "imageReady");
  const own = list.state === "read" && list.value.image?.own === true;
  const offered = boxMode !== undefined && BOX_MODE_OFFERED.includes(boxMode.reason) && !open.includes(boxMode);
  return {
    title: open.length === 0 ? words.ready : words.fine(quiet.filter((line) => line.light === "green").length),
    stage: !starter ? null : boxMode?.reason === "boxModeOn" ? stage.boxMode : stage.plain,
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
    })),
    buttons: [
      ...(offered ? [buttonOf("boxMode", boxMode, false)] : []),
      // Also once built, so the image can be built anew without setting a box up again (F13).
      ...(built ? [buttonOf("build", null, job === "running")] : []),
    ],
  };
}

/**
 * The image line from the box list, judged as the daemon judges it (`judgeImage` in server/setup-checklist.ts): being
 * built (or its call under way), else missing; null while it is there or without an image in a box list read. For when
 * the setup can't be read.
 */
function imageFromList(list: Known<BoxesResult>, sent: SetupSent): SetupLine | null {
  if (list.state !== "read" || list.value.image === null || list.value.image.present === true) return null;
  const reason: SetupReason = imageJob(list, sent) === "running" ? "imageBuilding" : "imageMissing";
  return { check: "image", closes: false, light: "yellow", reason };
}

/**
 * The build dialog: what the build does and about how long it takes, then Cancel or Build Image; with an own
 * Containerfile (`own`) also that it builds this computer's additions on top.
 */
export function imageBuildDialog(own = false): { title: string; text: string; confirm: string } {
  const { what, ownWhat } = BOX_TEXTS.image;
  return { title: BOX_TEXTS.image.title, text: own ? `${what} ${ownWhat}` : what, confirm: BOX_TEXTS.image.confirm };
}

/** Where the docs give the steps in Infisical and Paseo (docs/setup.md, "In Infisical and Paseo"). */
export const SETUP_GUIDE_URL = `${DOCS_URL}setup.md#in-infisical-and-paseo`;

/** Where the docs say how to leave box mode again (docs/setup.md, "Box mode: set up and back"). */
export const BOX_MODE_BACK_URL = `${DOCS_URL}setup.md#box-mode-set-up-and-back`;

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
  /** What box mode is, that the daemon restarts, the service it stops, and how to come back, each a paragraph. */
  paragraphs: string[];
  /** The docs on the way back. */
  back: { label: string; href: string };
  confirm: string;
}

/** The dialog *Set Up Box Mode…* opens before the setup starts, naming the service it stops (the line's `daemonUnit`). */
export function boxModeDialog(unit: string | null): BoxModeDialog {
  const words = BOX_TEXTS.setup.boxMode;
  return {
    title: words.title,
    paragraphs: [words.what, words.providers, words.restart, ...(unit === null ? [] : [words.stops(unit)]), words.back],
    back: { label: words.backLink, href: BOX_MODE_BACK_URL },
    confirm: words.confirm,
  };
}
