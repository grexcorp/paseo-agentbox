import {
  BOX_MODE_OFFERED,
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
 * line also with the build button while the image is missing, and the box mode line with *Set Up Box Mode…* while the
 * daemon offers it (`BOX_MODE_OFFERED`). While the box list has no overview (`noBoxOverview`, the box card's rule) the
 * Podman and image lines turn red (*Problem*, or *Not ready* where they close starts) with the card's sentence, whatever
 * the daemon judged before. Only a line that closes starts says *Not ready*, so the card's sentence points at it alone. Every word is one
 * of the fixed texts; nothing read on the host is shown, so the copyable report holds no token, path or host name.
 */

export interface SetupRowView {
  key: SetupCheck;
  title: string;
  sentence: string;
  pill: { tone: Tone; label: PillWord };
  /** The page "Recommended hardening" at this line's one anchor. */
  link: string;
  /** The image line's build button (opens the build dialog), while the image is missing or being built. */
  build: { label: string; disabled: boolean } | null;
  /** The box mode line's button (opens the box mode dialog), while the line offers the setup or it is being sent. */
  setUpBoxMode: { label: string; disabled: boolean } | null;
}

export interface SetupView {
  summary: string;
  /** The card's edge: danger while starts are closed, warning while a line wants a look. */
  tone: "danger" | "warning" | "neutral";
  /** Folded away while every line is green. */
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

/** The lines as the tab shows them: the Podman and image lines red while the box list has no overview. */
function linesShown(lines: readonly SetupLine[], list: Known<BoxesResult>): SetupLine[] {
  if (!noBoxOverview(list)) return [...lines];
  return lines.map((line) =>
    LISTED_CHECKS.has(line.check) ? { ...line, light: "red", reason: "noBoxOverview", closes: line.closes } : line,
  );
}

/**
 * The checklist as the tab shows it, with the box list as the box card reads it (`list`). `building` is whether the
 * build call is under way, so the image line's button is disabled until the answer shows the build; `settingUp` the
 * same for the box mode setup's call.
 */
export function setupView(
  answer: Known<SetupResult>,
  list: Known<BoxesResult>,
  building: boolean,
  settingUp = false,
): SetupView {
  const words = BOX_TEXTS.setup;
  if (answer.state !== "read") {
    const summary = answer.state === "reading" ? words.reading : words.failed;
    return { summary, tone: "neutral", folded: false, rows: [], report: null, boxModeUnit: null };
  }
  const lines = linesShown(answer.value.lines, list);
  const closed = setupCloses(lines);
  const look = lines.some((line) => line.light !== "green");
  const rows = lines.map((line): SetupRowView => ({
    key: line.check,
    title: SETUP_TITLES[line.check],
    sentence: [
      SETUP_SENTENCES[line.reason],
      ...(line.provider === undefined ? [] : [words.provider(line.provider)]),
      ...(line.variable === undefined ? [] : [words.variable(line.variable)]),
    ].join(" "),
    pill: { tone: TONES[line.light], label: line.closes ? words.closes : SETUP_LIGHT_WORDS[line.light] },
    link: setupLink(line.check),
    build: line.check === "image" ? imageBuild(line.reason, building) : null,
    setUpBoxMode: line.check === "boxMode" ? boxModeButton(line.reason, settingUp) : null,
  }));
  return {
    summary: closed ? words.closed : look ? words.check : words.ready,
    tone: closed ? "danger" : look ? "warning" : "neutral",
    folded: !look,
    rows,
    report: setupReport(lines, PLUGIN_VERSION),
    boxModeUnit: lines.find((line) => line.check === "boxMode")?.daemonUnit ?? null,
  };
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
    paragraphs: [words.what, words.restart, ...(unit === null ? [] : [words.stops(unit)]), words.back],
    back: { label: words.backLink, href: BOX_MODE_BACK_URL },
    confirm: words.confirm,
  };
}
