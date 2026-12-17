import type { Changed } from "../shared/settings";
import { agentOrigin, applyImport, LISTEN_PORT_MAX, NOT_HERE, RATE_LIMIT_MAX, type Imported, type Refusal, type Settings } from "../shared/switchboard/settings";
import { MESSAGES_TEXTS } from "./sb-messages-view";
import { PHASE_TEXTS } from "./sb-phase";

/*
 * What the Messages tab (client/sb-messages-screen.tsx) writes into the messages document, without React: the copy of
 * Switchboard's values, and the listener's typed fields (Switchboard's draft, its `client/draft.ts`, its listener
 * part) with Advanced, which hides them only with nothing unsaved. What the tab shows: client/sb-messages-view.ts.
 */

// ---- the copy -----------------------------------------------------------------------------------------------------

/**
 * The document with Switchboard's values `imported` taken over (`applyImport`), only while the document still gives the
 * job to Switchboard: a switch saved since the import was answered keeps the document as it is, so a copy never
 * replaces what the part does the job with, and says that only Switchboard's keys were taken over (the import's
 * answer means they were), not its settings.
 */
export function importedInto(doc: Settings, imported: Imported): Changed<Settings> {
  return doc.activeIn !== "agent-vault" ? { values: applyImport(doc, imported), problem: null } : { values: doc, problem: PHASE_TEXTS.notCopied };
}

// ---- the listener's typed fields (Switchboard's draft, its listener part) ----------------------------------------

/** The listener's typed fields, in the tab's order. */
export const LISTENER_FIELDS = ["listenAddress", "listenPort", "agentAddress", "rateLimitPerHour"] as const;
export type ListenerField = (typeof LISTENER_FIELDS)[number];

/** The typed text per field; a field without an entry shows its saved value. */
export type Draft = Readonly<Partial<Record<ListenerField, string>>>;

/** The saved value of `field` as its input shows it. */
export function savedText(values: Settings, field: ListenerField): string {
  if (field === "listenAddress") return values.listenAddress ?? "";
  if (field === "listenPort") return values.listenPort === null ? "" : String(values.listenPort);
  if (field === "agentAddress") return values.agentAddress ?? "";
  return String(values.rateLimitPerHour);
}

/** What the input of `field` shows: the typed text, else the saved value. */
export function shownText(draft: Draft, values: Settings, field: ListenerField): string {
  return draft[field] ?? savedText(values, field);
}

/** `text` typed into `field`; text equal to the saved value drops the field from the draft. */
export function withEdit(draft: Draft, values: Settings, field: ListenerField, text: string): Draft {
  const { [field]: _, ...rest } = draft;
  return text === savedText(values, field) ? rest : { ...rest, [field]: text };
}

/** Whether `text` is a whole number within `bounds`. */
function wholeWithin(text: string, bounds: { min: number; max: number }): boolean {
  const value = Number(text.trim());
  return text.trim() !== "" && Number.isInteger(value) && value >= bounds.min && value <= bounds.max;
}

/** The most characters the document keeps of an address. */
const ADDRESS_MAX = 255;

/**
 * Why `text` cannot be saved into `field`, or null: an empty port means not set; the listen address is checked by the
 * server (the listener's state says what it refused), here only its length; the address for agents is empty or a
 * plain origin.
 */
export function problemOf(field: ListenerField, text: string): string | null {
  if (field === "listenPort") {
    return text.trim() === "" || wholeWithin(text, { min: 1, max: LISTEN_PORT_MAX }) ? null : `A whole number from 1 to ${LISTEN_PORT_MAX}, or empty.`;
  }
  if (field === "rateLimitPerHour") return wholeWithin(text, { min: 1, max: RATE_LIMIT_MAX }) ? null : `A whole number from 1 to ${RATE_LIMIT_MAX}.`;
  if (text.trim().length > ADDRESS_MAX) return `At most ${ADDRESS_MAX} characters.`;
  if (field === "agentAddress") return text.trim() === "" || agentOrigin(text) !== null ? null : "An http or https address with a host and at most a port, or empty.";
  return null;
}

/** `text` of `field` written into `values`. */
function written(values: Settings, field: ListenerField, text: string): Settings {
  const trimmed = text.trim();
  if (field === "listenAddress") return { ...values, listenAddress: trimmed === "" ? null : trimmed };
  if (field === "listenPort") return { ...values, listenPort: trimmed === "" ? null : Number(trimmed) };
  if (field === "agentAddress") return { ...values, agentAddress: trimmed === "" ? null : trimmed };
  return { ...values, rateLimitPerHour: Number(trimmed) };
}

/** The fields whose text differs from the value saved now, in the tab's order. */
export function changedFields(draft: Draft, values: Settings): ListenerField[] {
  return LISTENER_FIELDS.filter((field) => draft[field] !== undefined && draft[field] !== savedText(values, field));
}

/**
 * The document to save for `fields`, applied to the one saved by then: each of them that is changed and valid is written
 * over `values`, so whatever was saved elsewhere meanwhile stays; a changed field with a problem is not written and
 * listed in `refused`. While the job is not this plugin's nothing is written, and `problem` says so (`NOT_HERE`, which
 * the tab words by its phase, `phaseWorded`).
 */
export function saveDraft(values: Settings, draft: Draft, fields: readonly ListenerField[]): { next: Settings; saved: ListenerField[]; refused: ListenerField[]; problem: Refusal | null } {
  if (values.activeIn !== "agent-vault") return { next: values, saved: [], refused: [], problem: NOT_HERE };
  const changed = changedFields(draft, values).filter((field) => fields.includes(field));
  const refused = changed.filter((field) => problemOf(field, draft[field]!) !== null);
  const saved = changed.filter((field) => !refused.includes(field));
  return { next: saved.reduce((v, field) => written(v, field, draft[field]!), values), saved, refused, problem: null };
}

function without(draft: Draft, fields: readonly ListenerField[]): Draft {
  return Object.fromEntries(Object.entries(draft).filter(([field]) => !fields.includes(field as ListenerField)));
}

/** After the `saved` fields were saved: they show the saved values, the other edits stay unsaved. */
export const afterSave = (draft: Draft, saved: readonly ListenerField[]): Draft => without(draft, saved);

/** Drops the edits to `fields`: they show the values saved now again, the other edits stay. */
export const afterDiscard = (draft: Draft, fields: readonly ListenerField[]): Draft => without(draft, fields);

/**
 * Whether Advanced can be hidden (Switchboard's `setupView`, its lock): only with nothing unsaved, neither a typed field
 * nor a typed token, so a typed value is never folded away.
 */
export function advancedView(state: { open: boolean; changed: readonly ListenerField[]; tokenTyped: boolean }): { open: boolean; canClose: boolean; hint: string | null } {
  const unsaved = state.changed.length > 0 || state.tokenTyped;
  return { open: state.open, canClose: !(state.open && unsaved), hint: state.open && unsaved ? MESSAGES_TEXTS.advancedLocked : null };
}
