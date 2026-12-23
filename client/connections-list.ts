import { BOX_TEXTS } from "./boxes-texts";
import type { Tone } from "./colors";
import { FIRST, focusView, type Thing } from "./connections-focus";
import type { ConnectionsModel } from "./connections-model";
import type { TabState } from "./connections-state";
import { CONNECTION_TEXTS, leading } from "./connections-texts";
import type { TabId } from "./nav";
import { uncheckedBy } from "./sb-routes";
import type { PillWord } from "./ui-texts";

/*
 * What the Connections page (`client/connections-page.tsx`) says once above its picture: which document or list cannot
 * be read, and why no route gets a message through, each with the tab that says or changes it.
 */

/** A route's pill in the sheet: its state word, coloured by its tone. */
export interface RoutePill {
  tone: Tone;
  word: PillWord;
}

/** What could not be read, or why no message gets through, in one sentence, with where to look. */
export interface Notice {
  key: "boxes" | "claude" | "vault" | "messages";
  text: string;
  /** Where to look; it names the tab (`leading`). */
  hint: string;
  /** The tab a press on it opens. */
  tab: TabId;
}

/** One sentence per source, boxes first. */
export function noticesOf(model: ConnectionsModel): Notice[] {
  const notices: Notice[] = [];
  if (model.boxes === "failed" || model.boxes === "none")
    notices.push({ key: "boxes", text: BOX_TEXTS.noOverview, hint: CONNECTION_TEXTS.saysWhy("boxes"), tab: "boxes" });
  if (model.claude === "failed") {
    notices.push({
      key: "claude",
      text: CONNECTION_TEXTS.claudeUnreadable,
      hint: CONNECTION_TEXTS.saysWhy("claude"),
      tab: "claude",
    });
  }
  if (model.vault === "failed") {
    notices.push({
      key: "vault",
      text: CONNECTION_TEXTS.vaultUnreadable,
      hint: CONNECTION_TEXTS.saysWhy("vault"),
      tab: "vault",
    });
  }
  const messages = messagesNotice(model);
  if (messages !== null)
    notices.push({ key: "messages", text: messages.text, hint: leading(messages.hint, "messages"), tab: "messages" });
  return notices;
}

/**
 * The one sentence about the routes, said once above them, where every route would say it: the messages document cannot
 * be read; the job is not here, in the one table's words (`phaseView`, said with routes or none, messages on or off:
 * the page is inactive-safe); messages are off (every route then waits for it; without a route nothing does); a read of
 * the Messages tab keeps the routes from being checked; or the part still applies a change (`applying`). A route that
 * only the Agent Vault settings keep from being checked is said by their notice, one sentence per source; while a read
 * is only out, the page's head says so.
 */
function messagesNotice(model: ConnectionsModel): { text: string; hint: string } | null {
  if (model.messages === "failed")
    return { text: CONNECTION_TEXTS.messagesUnreadable, hint: CONNECTION_TEXTS.saysWhy("messages") };
  if (model.job?.connections) return model.job.connections;
  const states = (model.routes ?? []).map((r) => r.state);
  if (states.some((s) => s.key === "off")) return { text: CONNECTION_TEXTS.messagesOff, hint: CONNECTION_TEXTS.turnOn };
  const unchecked = uncheckedBy(states);
  if (unchecked !== null && unchecked !== "services")
    return { text: CONNECTION_TEXTS.unchecked, hint: CONNECTION_TEXTS.saysWhy("messages") };
  if (model.applying) return { text: CONNECTION_TEXTS.applying, hint: CONNECTION_TEXTS.applyingHint };
  return null;
}

/**
 * All the page says of a model: its notices, and its view with each thing in the middle. For
 * `test/sb-messages-view.test.ts` alone, which still asks by the tiles of the tab the page replaced (`TabState`) and
 * for a map (`client/connections-map.ts`): with that test on the page itself, this, the map and the state go.
 */
export function connectionsView(model: ConnectionsModel, _state: TabState) {
  const things: Thing[] = [
    ...model.projects.map((p) => ({ kind: "project" as const, key: p.id })),
    ...(model.entries ?? []).map((e) => ({ kind: "service" as const, key: e.entry })),
    ...model.accounts.map((a) => ({ kind: "account" as const, key: a.name })),
  ];
  return {
    notices: noticesOf(model),
    views: things.map((chosen) => focusView(model, { state: "reading" }, { ...FIRST, kind: chosen.kind, chosen })),
  };
}
