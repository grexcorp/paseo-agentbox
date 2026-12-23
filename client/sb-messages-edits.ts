import {
  agentOrigin,
  LISTEN_PORT_MAX,
  RATE_LIMIT_MAX,
  setMessagesOn,
  setMessagesService,
  switchTo,
  type MessagesChange,
  type Refusal,
  type Settings,
} from "../shared/switchboard/settings";
import type { Known } from "./known";
import { MESSAGES_TEXTS, type TokenStatus } from "./sb-messages-view";
import { notHereRefusal } from "./sb-phase";

/*
 * What the Messages tab (client/sb-messages-screen.tsx) writes into the messages document, without React: the listener's
 * typed fields (Switchboard's draft, its `client/draft.ts`, its listener part) with Advanced,
 * which hides them only with nothing unsaved. What the tab shows: client/sb-messages-view.ts.
 */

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
    return text.trim() === "" || wholeWithin(text, { min: 1, max: LISTEN_PORT_MAX })
      ? null
      : `A whole number from 1 to ${LISTEN_PORT_MAX}, or empty.`;
  }
  if (field === "rateLimitPerHour")
    return wholeWithin(text, { min: 1, max: RATE_LIMIT_MAX }) ? null : `A whole number from 1 to ${RATE_LIMIT_MAX}.`;
  if (text.trim().length > ADDRESS_MAX) return `At most ${ADDRESS_MAX} characters.`;
  if (field === "agentAddress")
    return text.trim() === "" || agentOrigin(text) !== null
      ? null
      : "An http or https address with a host and at most a port, or empty.";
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
export function saveDraft(
  values: Settings,
  draft: Draft,
  fields: readonly ListenerField[],
): { next: Settings; saved: ListenerField[]; refused: ListenerField[]; problem: Refusal | null } {
  const refusal = notHereRefusal(values);
  if (refusal !== null) return { next: values, saved: [], refused: [], problem: refusal };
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
export function advancedView(state: { open: boolean; changed: readonly ListenerField[]; tokenTyped: boolean }): {
  open: boolean;
  canClose: boolean;
  hint: string | null;
} {
  const unsaved = state.changed.length > 0 || state.tokenTyped;
  return {
    open: state.open,
    canClose: !(state.open && unsaved),
    hint: state.open && unsaved ? MESSAGES_TEXTS.advancedLocked : null,
  };
}

// ---- turning messages on -------------------------------------------------------------------------------------------

/** The four things messages can't do without, in the form's order; the secret's text never reaches this module. */
export const TURN_ON_FIELDS = ["listenAddress", "listenPort", "secret", "messagesService"] as const;
export type TurnOnField = (typeof TURN_ON_FIELDS)[number];

/** What the form holds; of the secret only whether one is typed. */
export interface TurnOnForm {
  listenAddress: string;
  listenPort: string;
  secretTyped: boolean;
  messagesService: string | null;
}

/** Whether a secret is known to be stored; false while that is read or can't be told. */
export const secretStored = (token: Known<TokenStatus>): boolean =>
  token.state === "read" && token.value.usable && token.value.set;

/** Whether a secret is known to be missing: one that is still read, or can't be told, is not claimed to be. */
const secretMissing = (token: Known<TokenStatus>): boolean =>
  token.state === "read" && token.value.usable && !token.value.set;

/** Whether the tab shows the form: while the address, the port, the secret or the service is missing. */
export function needsTurnOnForm(
  values: Pick<Settings, "listenAddress" | "listenPort" | "messagesService">,
  token: Known<TokenStatus>,
): boolean {
  return (
    values.listenAddress === null ||
    values.listenPort === null ||
    values.messagesService === null ||
    secretMissing(token)
  );
}

/** Whether `text` reads as one IP address other than those that stand for every interface; the listener decides for good. */
function oneAddress(text: string): boolean {
  const parts = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (parts !== null) return parts.slice(1).every((part) => Number(part) <= 255) && !/^[0.]+$/.test(text);
  return text.includes(":") && /^[\da-f:.]+$/i.test(text) && !/^[0:.]+$/.test(text);
}

/** What keeps the form from turning messages on, at the field it belongs to; empty when nothing does. */
export function turnOnProblems(form: TurnOnForm, stored: boolean): Partial<Record<TurnOnField, string>> {
  const T = MESSAGES_TEXTS.turnOn.missing;
  const address = form.listenAddress.trim();
  const port = form.listenPort.trim() === "" ? T.listenPort : problemOf("listenPort", form.listenPort);
  return {
    ...(address === "" || !oneAddress(address) ? { listenAddress: T.listenAddress } : {}),
    ...(port === null ? {} : { listenPort: port }),
    ...(form.secretTyped || stored ? {} : { secret: T.secret }),
    ...(form.messagesService === null ? { messagesService: T.messagesService } : {}),
  };
}

/**
 * Turns messages on with a `form` without problems (`turnOnProblems`): the address, the port and the service, and with
 * them the job. Where a secret is typed the switch stays off in that write, then the secret goes in its own call
 * (`sendSecret`; null where none is typed), and only once it is stored the switch goes on: messages are never on with a
 * secret that was not kept. Answers null once on, else the sentence and the field it belongs to (null: the write
 * itself failed). `write` answers as the tab's writes do: null once saved, else why not.
 */
export async function turnOnMessages(
  form: TurnOnForm,
  write: (change: (doc: Settings) => MessagesChange) => Promise<string | null>,
  sendSecret: (() => Promise<string | null>) | null,
): Promise<{ field: TurnOnField | null; said: string } | null> {
  const fields = (doc: Settings): MessagesChange => {
    const here = written(written(switchTo(doc), "listenAddress", form.listenAddress), "listenPort", form.listenPort);
    const chosen = setMessagesService(here, form.messagesService);
    return chosen.problem === null
      ? setMessagesOn(chosen.values, sendSecret === null)
      : { values: doc, problem: chosen.problem };
  };
  const saved = await write(fields);
  if (saved !== null) return { field: null, said: saved };
  if (sendSecret === null) return null;
  const refused = await sendSecret();
  if (refused !== null) return { field: "secret", said: refused };
  const on = await write((doc) => setMessagesOn(doc, true));
  return on === null ? null : { field: null, said: on };
}
