import { homeAccount, type Place } from "../shared/claude-model";
import type { ClaudeStatus } from "../shared/claude-rpc";
import {
  accountLabel,
  accountOrder,
  MAX_ORDER,
  type AccountOrder,
  type ClaudeSettings,
} from "../shared/claude-settings";
import { clock } from "./clock";
import type { RowLine } from "./list";
import { asWritten, quoted } from "./ui-texts";

/*
 * Which account a project has now, and in which order the accounts are used up at a limit: what every screen says of it,
 * worked out without React. The daemon decides by the same functions (`homeAccount`, `accountOrder`).
 */

/** What a project's agents get: by the settings (`order`), and where it was moved to at a limit (`moved`), while that stands. */
export interface ProjectHome {
  account: string | null;
  moved: Place | null;
  order: AccountOrder;
}

/** The account of each project (null: of the agents without one), asked one by one. */
export function projectHomes(
  settings: ClaudeSettings,
  status: Pick<ClaudeStatus, "places"> | null,
): (projectId: string | null) => ProjectHome {
  const places = new Map((status?.places ?? []).map((place) => [place.projectId, place]));
  return (projectId) => {
    const order = accountOrder(settings, projectId);
    const place = places.get(projectId) ?? null;
    const account = homeAccount({ order, place }, settings.accounts);
    return { account, moved: place !== null && account !== order.first ? place : null, order };
  };
}

/** How many projects have each account now, of those with one of their own or moved to one; the others have the active one. */
export function projectsOn(settings: ClaudeSettings, status: ClaudeStatus | null): ReadonlyMap<string, number> {
  const homeOf = projectHomes(settings, status);
  const ids = new Set([
    ...Object.keys(settings.projectAccounts),
    ...(status?.places ?? []).flatMap(({ projectId }) => projectId ?? []),
  ]);
  const on = new Map<string, number>();
  for (const id of ids) {
    const { account } = homeOf(id);
    if (account !== null) on.set(account, (on.get(account) ?? 0) + 1);
  }
  return on;
}

/** An order in one line, short enough for a phone: "Work, then Studio and 8 more". */
export function orderLine(settings: ClaudeSettings, names: readonly string[]): string {
  const [first, second, ...more] = names;
  if (first === undefined) return "No account";
  if (second === undefined) return `Only ${accountLabel(settings, first)}, then agents wait`;
  const line = `${accountLabel(settings, first)}, then ${accountLabel(settings, second)}`;
  return more.length === 0 ? line : `${line} and ${more.length} more`;
}

/**
 * Whether an order is offered: only while agents are moved at all, and from three accounts on, as with two the other one
 * is the next anyway. One that is set can be taken away in any case.
 */
export function orderOffered(settings: ClaudeSettings, set: boolean): boolean {
  return set || (settings.autoSwitch && settings.accounts.length > 2);
}

export const NEXT_ACCOUNT = "Which account comes next";
export const CHOOSE_AUTOMATICALLY = "Choose Automatically";
export const USE_ORDER_FOR_ALL = "Use the Order for All";
export const SET_ORDER = "Set Order…";
export const SET_OWN_ORDER = "Set Own Order…";
export const CHANGE_ORDER = "Change Order…";

/** The row on the order for all under *At the limit*; null while none is offered. */
export function orderRow(settings: ClaudeSettings): { title: string; line: string; button: string } | null {
  const { names } = accountOrder(settings, null);
  if (settings.accounts.length < 2 || !orderOffered(settings, names !== null)) return null;
  return {
    title: NEXT_ACCOUNT,
    line: names === null ? "The one whose limits last longest" : orderLine(settings, names),
    button: names === null ? SET_ORDER : CHANGE_ORDER,
  };
}

/** What the dialog that orders the accounts starts with, for all (`project` null) or for one project. */
export interface OrderDialogView {
  title: string;
  /** The order as set, or the one to start from. */
  names: readonly string[];
  /** Whether one is set, so saving it unchanged does nothing. */
  set: boolean;
  /** The way back, while one is set; the button that takes it. */
  back: string | null;
}

export function orderDialog(settings: ClaudeSettings, project: { id: string; title: string } | null): OrderDialogView {
  const order = accountOrder(settings, project?.id ?? null);
  const set = project === null ? order.names !== null : order.own;
  // Nobody starts with an empty list: the order that holds now, else the first account and then each that may be chosen.
  const names = order.names ?? [
    ...new Set([
      ...(order.first === null ? [] : [order.first]),
      ...settings.accounts.filter((a) => a.autoSelect).map((a) => a.name),
    ]),
  ];
  return {
    title: project === null ? "Order Accounts" : `Order Accounts for ${quoted(project.title)}`,
    names: names.slice(0, MAX_ORDER),
    set,
    back: !set ? null : project === null ? CHOOSE_AUTOMATICALLY : USE_ORDER_FOR_ALL,
  };
}

export const ORDER_TEXT = "At a limit, agents go on with the first account from the top that has room.";
export const ORDER_LEFT_OUT = "Not in this order: agents are never moved to these";
export const ORDER_FULL = `An order holds at most ${MAX_ORDER} accounts`;

/** An account in the dialog: its place, and what is to be known of it there. */
export interface OrderItem {
  name: string;
  title: string;
  slot: number;
  /** Its place in the order, from 1; null outside it. */
  place: number | null;
  line: string | null;
}

/** The accounts in the dialog: those in the order `names`, then the rest. One taken off the list meanwhile is gone. */
export function orderItems(
  settings: ClaudeSettings,
  names: readonly string[],
): { order: OrderItem[]; rest: OrderItem[] } {
  const items = new Map(
    settings.accounts.map((a, slot) => [
      a.name,
      {
        name: a.name,
        title: accountLabel(settings, a.name),
        slot,
        place: null,
        line: a.autoSelect ? null : "Skipped: it can't be chosen automatically",
      },
    ]),
  );
  const order = names.flatMap((name) => items.get(name) ?? []);
  for (const { name } of order) items.delete(name);
  // The first one is where agents start, also where it is never chosen by itself.
  return {
    order: order.map((item, i) => ({ ...item, place: i + 1, ...(i === 0 ? { line: "New agents start here" } : {}) })),
    rest: [...items.values()].map((item) => ({ ...item, line: null })),
  };
}

/** What a press on one of an account's buttons in the order does, read aloud with the account and where it stands. */
export function orderPress({ title, place }: OrderItem, press: "up" | "down" | "out"): string {
  return press === "out" ? `Take ${title} out` : `Move ${title} ${press} from place ${place}`;
}

/** `names` with the one at `place` moved one up (`by` -1) or down (1); the same where there is no place for it. */
export function movedBy(names: readonly string[], place: number, by: -1 | 1): readonly string[] {
  const [one, other] = [names[place], names[place + by]];
  if (one === undefined || other === undefined) return names;
  return names.map((name, i) => (i === place ? other : i === place + by ? one : name));
}

/** The longest name the button that leads back to it holds beside a project's row on a phone. */
const BACK_NAME = 14;

/** What a row of *Projects* says, and the button that sends its agents back while they were moved at a limit. */
export interface HomeRow {
  line: RowLine;
  back: string | null;
}

/**
 * The line and the button of a project that was moved at a limit: where it is, since when, and back to its first account;
 * no button while it has none.
 */
export function movedRow(
  settings: ClaudeSettings,
  { moved, order }: { moved: Place; order: AccountOrder },
  now: number,
): HomeRow {
  const first = order.first === null ? null : accountLabel(settings, order.first);
  return {
    line: {
      text: `On ${accountLabel(settings, moved.account)} since ${clock(moved.at, now)}, as ${accountLabel(settings, moved.from)} was full`,
    },
    back: first === null ? null : first.length > BACK_NAME ? "Go Back" : `Back to ${asWritten(first)}`,
  };
}
