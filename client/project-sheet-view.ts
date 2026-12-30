import { BOX_TEXTS } from "./boxes-texts";
import { vaultView, type BoxRow, type ClaudeProjectView, type RowNotice } from "./boxes-view";
import { chosenLine, type AssignedView } from "./assigned-services-view";
import type { ProjectStatus } from "../shared/rpc";
import type { RowLine } from "./list";
import { count } from "./count";

/*
 * What a project's sheet shows, without React: which of its box's facts and actions stand in the row Box and which in
 * the row More, and what its closed rows say.
 */

/** The rows of the sheet, in their order. */
export const SHEET_PARTS = ["box", "signIn", "account", "services", "messages", "schedules", "more"] as const;
export type SheetPart = (typeof SHEET_PARTS)[number];

export type BoxShare = Pick<BoxRow, "facts" | "buttons">;

/** What rarely changes or is needed: told and done in the row More. Everything else stands in the row Box. */
const MORE_FACTS: ReadonlySet<string> = new Set([
  BOX_TEXTS.facts.folder,
  BOX_TEXTS.facts.name,
  BOX_TEXTS.facts.memory,
  BOX_TEXTS.facts.idle,
]);
const MORE_BUTTONS: ReadonlySet<string> = new Set([
  BOX_TEXTS.moveToGroup,
  BOX_TEXTS.memory.open,
  BOX_TEXTS.idle.keep,
  BOX_TEXTS.idle.stop,
  BOX_TEXTS.setUp,
  BOX_TEXTS.remove,
]);

/**
 * What an opened box row says and can do, shared out over the sheet's rows Box and More. By what is named for More, so a
 * fact or an action added later is never lost: it stands in the row Box.
 */
export function boxShares({ facts, buttons }: BoxShare): { box: BoxShare; more: BoxShare } {
  const share = (more: boolean): BoxShare => ({
    facts: facts.filter((fact) => MORE_FACTS.has(fact.label) === more),
    buttons: buttons.filter((button) => MORE_BUTTONS.has(button.label) === more),
  });
  return { box: share(false), more: share(true) };
}

/**
 * What a project's box is doing, with how many of the project's agents run while the box does: a number read before it
 * stopped is over. Unknown or none, it says nothing of them.
 */
export function boxSays(line: RowLine, working: number | null): RowLine {
  const runs = line.state?.dot === "on" || line.state?.word === BOX_TEXTS.noNetwork;
  if (!runs || working === null || working === 0) return line;
  return { ...line, text: [`${count(working, "agent")} running`, line.text].filter((part) => part).join(" · ") };
}

/** Said over Stop and Restart while agents run in the box. */
export function boxNote(buttons: BoxShare["buttons"], working: number | null): string | null {
  return working !== null && working > 0 && buttons.some((button) => button.label === BOX_TEXTS.stop)
    ? "Stop and Restart ask again before they end the agents at work"
    : null;
}

/** What the closed row More names: what it holds for this project, so not what its box can't do now. */
export function moreSays({ facts, buttons }: BoxShare): string {
  const has = (label: string) => buttons.some((button) => button.label === label);
  const parts = [
    ...(facts.some((fact) => fact.label === BOX_TEXTS.facts.folder) ? ["folder"] : []),
    ...(has(BOX_TEXTS.moveToGroup) ? ["group"] : []),
    ...(has(BOX_TEXTS.memory.open) ? ["memory"] : []),
    ...(has(BOX_TEXTS.setUp) ? ["set up again"] : []),
    ...(has(BOX_TEXTS.remove) ? ["delete"] : []),
  ].join(", ");
  return parts.charAt(0).toUpperCase() + parts.slice(1);
}

/** The account a project's new agents get: its name and why it is this one. */
export function accountSays(view: ClaudeProjectView): RowLine {
  if (view.kind === "none") return { text: view.text };
  return { text: `${view.title}, ${view.how.charAt(0).toLowerCase()}${view.how.slice(1)}` };
}

/**
 * What a project gets of the host's services; while their list can't be read, what the plugin says it assigned, and else
 * the entries as they are stored.
 */
export function servicesSay(
  view: AssignedView | null,
  entries: readonly string[],
  defaults: boolean,
  status: ProjectStatus | undefined,
): RowLine {
  if (view !== null || status === undefined) return chosenLine(view, entries, defaults);
  const { line, dropped } = vaultView(status, null);
  return { look: dropped, text: line };
}

/** What happened to a project, each at the row of the sheet it is about. */
export function noticesOf(notices: readonly RowNotice[], part: SheetPart): RowNotice[] {
  return notices.filter((notice) => (notice.of ?? "box") === part);
}
