import {
  BOX_MODE_OFFERED,
  setupLineWord,
  SETUP_CLOSES_WORD,
  SETUP_LIGHT_WORDS,
  SETUP_SENTENCES,
  SETUP_TITLES,
  setupCloses,
  setupLink,
  setupReport,
  type SetupCheck,
  type SetupLight,
  type SetupLine,
  type SetupReason,
} from "../shared/setup-checklist";
import { PLUGIN_VERSION, REPO_URL } from "../shared/plugin-version";
import type { BoxesResult, SetupResult } from "../shared/rpc";
import { noBoxOverview } from "./box-state";
import { BOX_TEXTS } from "./boxes-texts";
import type { Tone } from "./colors";
import type { Known } from "./known";
import type { PillWord } from "./ui-texts";

/*
 * The setup checklist of the Boxes tab (S5, "Setup checklist"), worked out without React: a summary line, then each
 * line with its light as a pill, its one sentence and a link to its one topic of "Recommended hardening"; the image
 * line also with the build button (while the box list has the image line, also once built, with its sentence from
 * there: `imageLine`; else while the image is missing), and the box mode line with *Set Up Box Mode…* while the
 * daemon offers it (`BOX_MODE_OFFERED`). While the box list has no overview (`noBoxOverview`, the box card's rule) the
 * Podman and image lines turn red (*Problem*, or *Not ready* where they close starts) with the card's sentence, whatever
 * the daemon judged before, unless the daemon found the program check refused Podman (`programRefused`, the more exact
 * reason, which the box list cannot tell). Only a line that closes starts says *Not ready*, so the card's sentence points at it alone. Every word is one
 * of the fixed texts; nothing read on the host is shown, so the copyable report holds no token, path or host name.
 */

export interface SetupRowView {
  key: SetupCheck;
  title: string;
  sentence: string;
  pill: { tone: Tone; label: PillWord };
  /** The page "Recommended hardening" at this line's one anchor. */
  link: string;
  /** The image line's build button (opens the build dialog): with the box list's image line always, else while the image is missing or being built. */
  build: { label: string; disabled: boolean } | null;
  /** The box mode line's button (opens the box mode dialog), while the line offers the setup or it is being sent. */
  setUpBoxMode: { label: string; disabled: boolean } | null;
}

export interface SetupView {
  summary: string;
  /**
   * The head's pill (F14): the worst word, Not ready before Problem before Check, with how many lines say it only for
   * Not ready ("2 Not ready"; "2 Problem" would read wrong, L17); null while every line is OK. The card's edge stays
   * neutral, the colour is in this pill alone.
   */
  pill: { tone: Tone; label: PillWord; count?: number } | null;
  /** Folded away while no line is red (neither Not ready nor Problem, F14). */
  folded: boolean;
  rows: SetupRowView[];
  /** The copyable report, once the lines are read. */
  report: string | null;
  /** The daemon's systemd user service box mode's setup stops, for its dialog; null while the line names none. */
  boxModeUnit: string | null;
}

const TONES: Readonly<Record<SetupLight, Tone>> = Object.freeze({ green: "success", yellow: "warning", red: "danger" });

/** The checks the box list decides too: while it has no overview, neither may say OK. */
const LISTED_CHECKS: ReadonlySet<SetupLine["check"]> = new Set(["podman", "image"]);

/**
 * The lines as the tab shows them: the Podman and image lines red while the box list has no overview, those that say
 * the program check refused Podman as they are.
 */
function linesShown(lines: readonly SetupLine[], list: Known<BoxesResult>): SetupLine[] {
  if (!noBoxOverview(list)) return [...lines];
  return lines.map((line) =>
    LISTED_CHECKS.has(line.check) && line.reason !== "programRefused"
      ? { ...line, light: "red", reason: "noBoxOverview", closes: line.closes }
      : line,
  );
}

/**
 * What the image line adds from the box list (`imageLine` in client/boxes-view.ts, handed in by the Boxes tab): a
 * sentence after the line's own, and its build button.
 */
export interface ImageExtra {
  note: string | null;
  button: NonNullable<SetupRowView["build"]>;
}

/**
 * The checklist as the tab shows it, with the box list as the box card reads it (`list`). `building` is whether the
 * build call is under way, so the image line's button is disabled until the answer shows the build; `settingUp` the
 * same for the box mode setup's call; `image` the box list's part of the image line, while it has one.
 */
export function setupView(
  answer: Known<SetupResult>,
  list: Known<BoxesResult>,
  building: boolean,
  settingUp = false,
  image: ImageExtra | null = null,
): SetupView {
  const words = BOX_TEXTS.setup;
  if (answer.state !== "read") {
    const summary = answer.state === "reading" ? words.reading : words.failed;
    // Not readable, the image line still stands, from the box list, with its build button.
    const listed = answer.state === "failed" ? imageFromList(list, building) : null;
    const rows = listed === null ? [] : [setupRow(listed, building, settingUp, image)];
    return { summary, pill: null, folded: false, rows, report: null, boxModeUnit: null };
  }
  const lines = linesShown(answer.value.lines, list);
  const closed = setupCloses(lines);
  const look = lines.some((line) => line.light !== "green");
  const rows = lines.map((line) => setupRow(line, building, settingUp, image));
  return {
    summary: closed ? words.closed : look ? words.check : words.ready,
    pill: headPill(rows),
    folded: !rows.some((row) => row.pill.tone === TONES.red),
    rows,
    report: setupReport(lines, PLUGIN_VERSION),
    boxModeUnit: lines.find((line) => line.check === "boxMode")?.daemonUnit ?? null,
  };
}

/**
 * The image line from the box list's image line, judged as the daemon judges it (`judgeImage` in
 * server/setup-checklist.ts): there, being built (or its call under way, `building`), else missing; null without an
 * image line in a box list read. For when the setup cannot be read.
 */
function imageFromList(list: Known<BoxesResult>, building: boolean): SetupLine | null {
  if (list.state !== "read" || list.value.image === null) return null;
  const { present, job } = list.value.image;
  const line = { check: "image", closes: false } as const;
  if (present === true) return { ...line, light: "green", reason: "imageReady" };
  if (building || job?.state === "running") return { ...line, light: "yellow", reason: "imageBuilding" };
  return { ...line, light: "yellow", reason: "imageMissing" };
}

/** One line of the checklist as the tab shows it. */
function setupRow(line: SetupLine, building: boolean, settingUp: boolean, image: ImageExtra | null): SetupRowView {
  const words = BOX_TEXTS.setup;
  // The box image's part from the box list: its build button, also once built, and its sentence (F13).
  const ofImage =
    line.check === "image" && image !== null && line.reason !== "imageNotBuildable" && line.reason !== "programRefused"
      ? image
      : null;
  return {
    key: line.check,
    title: SETUP_TITLES[line.check],
    sentence: [
      SETUP_SENTENCES[line.reason],
      ...(line.variable === undefined ? [] : [words.variable(line.variable)]),
      ...(ofImage?.note == null ? [] : [ofImage.note]),
    ].join(" "),
    pill: { tone: TONES[line.light], label: setupLineWord(line) },
    link: setupLink(line.check),
    build: line.check === "image" ? (ofImage?.button ?? imageBuild(line.reason, building)) : null,
    setUpBoxMode: line.check === "boxMode" ? boxModeButton(line.reason, settingUp) : null,
  };
}

/** The head's pill: the worst word of the lines, Not ready before Problem before Check, and how many say Not ready. */
function headPill(rows: readonly SetupRowView[]): SetupView["pill"] {
  for (const label of [SETUP_CLOSES_WORD, SETUP_LIGHT_WORDS.red, SETUP_LIGHT_WORDS.yellow] as const) {
    const said = rows.filter((row) => row.pill.label === label);
    if (said.length === 0) continue;
    const tone = said[0]!.pill.tone;
    return label === SETUP_CLOSES_WORD ? { tone, label, count: said.length } : { tone, label };
  }
  return null;
}

/** The build button of the image line: while the image is missing and can be built, or being built (disabled). */
function imageBuild(reason: SetupReason, building: boolean): SetupRowView["build"] {
  const image = BOX_TEXTS.image;
  if (building || reason === "imageBuilding") return { label: image.buildingButton, disabled: true };
  return reason === "imageMissing" ? { label: image.build, disabled: false } : null;
}

/** The box mode line's button: only while the line offers the setup, disabled while its call is under way. */
function boxModeButton(reason: SetupReason, settingUp: boolean): SetupRowView["setUpBoxMode"] {
  const words = BOX_TEXTS.setup.boxMode;
  if (!BOX_MODE_OFFERED.includes(reason)) return null;
  return settingUp ? { label: words.busyButton, disabled: true } : { label: words.button, disabled: false };
}

/** Where the docs give the steps in Infisical and Paseo (docs/setup.md, "In Infisical and Paseo"). */
export const SETUP_GUIDE_URL = `${REPO_URL}/blob/main/docs/setup.md#in-infisical-and-paseo`;

/** Where the docs say how to leave box mode again (docs/setup.md, "Box mode: set up and back"). */
export const BOX_MODE_BACK_URL = `${REPO_URL}/blob/main/docs/setup.md#box-mode-set-up-and-back`;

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
