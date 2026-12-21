import {
  SETUP_LIGHT_WORDS,
  SETUP_SENTENCES,
  SETUP_TITLES,
  setupLink,
  setupReport,
  type SetupCheck,
  type SetupLight,
} from "../shared/setup-checklist";
import { PLUGIN_VERSION } from "../shared/plugin-version";
import type { SetupResult } from "../shared/rpc";
import { BOX_TEXTS } from "./boxes-texts";
import type { Tone } from "./colors";
import type { Known } from "./known";

/*
 * The setup checklist of the Boxes tab (S5, "Setup checklist"), worked out without React: a summary line, then each
 * line with its light as a pill, its one sentence and a link to its one topic of "Recommended hardening"; the image
 * line also with the build button while the image is missing. Every word is one of the fixed texts; nothing read on
 * the host is shown, so the copyable report holds no token, path or host name.
 */

export interface SetupRowView {
  key: SetupCheck;
  title: string;
  sentence: string;
  pill: { tone: Tone; label: string };
  /** The page "Recommended hardening" at this line's one anchor. */
  link: string;
  /** The image line's build button (opens the build dialog), while the image is missing or being built. */
  build: { label: string; disabled: boolean } | null;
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
}

const TONES: Readonly<Record<SetupLight, Tone>> = Object.freeze({ green: "success", yellow: "warning", red: "danger" });

/**
 * The checklist as the tab shows it. `building` is whether the build call is under way, so the image line's button is
 * disabled until the answer shows the build.
 */
export function setupView(answer: Known<SetupResult>, building: boolean): SetupView {
  const words = BOX_TEXTS.setup;
  if (answer.state !== "read") {
    const summary = answer.state === "reading" ? words.reading : words.failed;
    return { summary, tone: "neutral", folded: false, rows: [], report: null };
  }
  const { lines } = answer.value;
  const closed = lines.some((line) => line.closes);
  const look = lines.some((line) => line.light !== "green");
  const rows = lines.map((line): SetupRowView => ({
    key: line.check,
    title: SETUP_TITLES[line.check],
    sentence: SETUP_SENTENCES[line.reason],
    pill: { tone: TONES[line.light], label: line.closes ? words.closes : SETUP_LIGHT_WORDS[line.light] },
    link: setupLink(line.check),
    build: line.check === "image" ? imageBuild(line.reason, building) : null,
  }));
  return {
    summary: closed ? words.closed : look ? words.check : words.ready,
    tone: closed ? "danger" : look ? "warning" : "neutral",
    folded: !look,
    rows,
    report: setupReport(lines, PLUGIN_VERSION),
  };
}

/** The build button of the image line: while the image is missing and can be built, or being built (disabled). */
function imageBuild(reason: SetupResult["lines"][number]["reason"], building: boolean): SetupRowView["build"] {
  const image = BOX_TEXTS.image;
  if (building || reason === "imageBuilding") return { label: image.buildingButton, disabled: true };
  return reason === "imageMissing" ? { label: image.build, disabled: false } : null;
}
