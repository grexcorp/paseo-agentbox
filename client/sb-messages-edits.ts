import {
  agentOrigin,
  LISTEN_PORT_MAX,
  RATE_LIMIT_MAX,
  setMessagesOn,
  setMessagesService,
  switchTo,
  turnOff,
  type MessagesChange,
  type Refusal,
  type Settings,
} from "../shared/switchboard/settings";
import type { Known } from "./known";
import {
  MESSAGES_TEXTS,
  messagesSwitchView,
  noServices,
  type JobAction,
  type MessagesReads,
  type NeedDoes,
  type TokenStatus,
} from "./sb-messages-view";
import { notHereRefusal } from "./sb-phase";

/*
 * What the Messages tab (client/sb-messages-screen.tsx) writes into the messages document, without React: the listener's
 * typed fields (Switchboard's draft, its `client/draft.ts`, its listener part), and the form and the switch that turn
 * messages on. What the tab shows: client/sb-messages-view.ts.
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
      : `A whole number from 1 to ${LISTEN_PORT_MAX}, or empty`;
  }
  if (field === "rateLimitPerHour")
    return wholeWithin(text, { min: 1, max: RATE_LIMIT_MAX }) ? null : `A whole number from 1 to ${RATE_LIMIT_MAX}`;
  if (text.trim().length > ADDRESS_MAX) return `At most ${ADDRESS_MAX} characters`;
  if (field === "agentAddress")
    return text.trim() === "" || agentOrigin(text) !== null
      ? null
      : "An http or https address with a host and at most a port, or empty";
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

/**
 * Saves `fields` of `draft` with `write` (null once saved, else why not, undefined while another write runs), and answers
 * what is typed and not saved then: a value refused at its field too, and all of it where nothing was written.
 */
export async function saveTyped(
  draft: Draft,
  fields: readonly ListenerField[],
  write: (change: (doc: Settings) => MessagesChange) => Promise<string | null | undefined>,
): Promise<Draft> {
  // As of the last time it was applied: a change is applied again after another app saved in between.
  const last: { saved: ListenerField[] } = { saved: [] };
  const said = await write((doc) => {
    const { next, saved, problem } = saveDraft(doc, draft, fields);
    last.saved = saved;
    return { values: next, problem };
  });
  return said === null ? afterSave(draft, last.saved) : draft;
}

/** Drops the edits to `fields`: they show the values saved now again, the other edits stay. */
export const afterDiscard = (draft: Draft, fields: readonly ListenerField[]): Draft => without(draft, fields);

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

const IPV4_PART = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const IPV4 = new RegExp(`^${IPV4_PART}(?:\\.${IPV4_PART}){3}$`);

/**
 * Whether `text` is an address as the listener takes it (`listenTarget`): one IP address, no name, and none that stands
 * for every interface. An IPv6 one is read as agents get it, in brackets (`agentOrigin`).
 */
function oneAddress(text: string): boolean {
  if (IPV4.test(text)) return text !== "0.0.0.0";
  const origin = /^[\w:.]+$/.test(text) ? agentOrigin(`http://[${text}]`) : null;
  return origin !== null && origin !== "http://[::]" && origin !== "http://[::ffff:0:0]";
}

/** What is wrong with a listen address and port that both have to be set, at its field; empty when nothing is. */
export function listenProblems(
  form: Pick<TurnOnForm, "listenAddress" | "listenPort">,
): Partial<Record<"listenAddress" | "listenPort", string>> {
  const T = MESSAGES_TEXTS.turnOn.missing;
  return {
    ...(oneAddress(form.listenAddress.trim()) ? {} : { listenAddress: T.listenAddress }),
    ...(wholeWithin(form.listenPort, { min: 1, max: LISTEN_PORT_MAX }) ? {} : { listenPort: T.listenPort }),
  };
}

/** The fields of the dialog that an open point's *Set…* opens, by what it sets. */
export const SET_FIELDS = {
  listen: ["listenAddress", "listenPort"],
  agents: ["agentAddress"],
} as const satisfies Partial<Record<Extract<NeedDoes, { kind: "set" }>["what"], readonly ListenerField[]>>;

/** What keeps that dialog from saving, at its field; empty when nothing does. Listening takes an address and a port. */
export function setProblems(
  what: keyof typeof SET_FIELDS,
  draft: Draft,
  values: Settings,
): Partial<Record<ListenerField, string>> {
  const text = (field: ListenerField) => shownText(draft, values, field);
  if (what === "listen")
    return listenProblems({ listenAddress: text("listenAddress"), listenPort: text("listenPort") });
  const problem = problemOf("agentAddress", text("agentAddress"));
  return problem === null ? {} : { agentAddress: problem };
}

/** Why messages can't go through the service `name`: there is no list it is in, none is chosen, or it is gone from the list. */
function serviceProblem(name: string | null, services: Known<readonly string[]>): string | null {
  const none = noServices(services);
  if (none !== null) return none;
  if (name === null) return MESSAGES_TEXTS.turnOn.missing.messagesService;
  return services.state !== "read" || services.value.includes(name)
    ? null
    : MESSAGES_TEXTS.check.service.gone.line(name);
}

/** What keeps the form from turning messages on, at the field it belongs to; empty when nothing does. */
export function turnOnProblems(
  form: TurnOnForm,
  { token, services }: Pick<MessagesReads, "token" | "services">,
): Partial<Record<TurnOnField, string>> {
  const service = serviceProblem(form.messagesService, services);
  return {
    ...listenProblems(form),
    ...(form.secretTyped || secretStored(token) ? {} : { secret: MESSAGES_TEXTS.turnOn.missing.secret }),
    ...(service === null ? {} : { messagesService: service }),
  };
}

/** `doc` with the job here: turned on where it was turned off, else as it is, so where the job is stays unset (MT6). */
const withJobHere = (doc: Settings): Settings => (notHereRefusal(doc) === null ? doc : switchTo(doc));

/** What the switch Messages between projects writes: switched on where the whole job is off, it turns that on too. */
export function switchMessages(doc: Settings, on: boolean): MessagesChange {
  return setMessagesOn(on ? withJobHere(doc) : doc, on);
}

/** What the whole job's button writes: messages, scheduled runs and threads, all turned on or off. */
export const switchJob = (doc: Settings, action: JobAction): MessagesChange => ({
  values: action === "turn-on" ? switchTo(doc) : turnOff(doc),
  problem: null,
});

/** Why the form did not turn messages on: the sentence, and the field it belongs to (null: the write itself failed). */
export interface TurnOnRefusal {
  field: TurnOnField | null;
  said: string;
}

/**
 * Turns messages on with what the form holds. Something is wrong with it (`turnOnProblems`): that is answered, and nothing
 * is written. Else the address, the port and the service go in one write, and with them the job. Where a secret is typed
 * the switch stays as it is in that write (off where the whole job was), then the secret goes in its own call
 * (`sendSecret`), and only once it is stored a last write turns the switch on, with the form's fields once more, so
 * nothing another app cleared meanwhile is missing. So a press that fails never turns messages on, nor off where they
 * worked with the secret stored before. Answers null once on, else why not. `write` answers as the tab's writes do: null
 * once saved, else the sentence.
 */
export async function turnOnMessages(
  form: TurnOnForm,
  reads: Pick<MessagesReads, "status" | "token" | "services">,
  write: (change: (doc: Settings) => MessagesChange) => Promise<string | null>,
  sendSecret: () => Promise<string | null>,
): Promise<TurnOnRefusal | null> {
  const problems = turnOnProblems(form, reads);
  for (const field of TURN_ON_FIELDS) {
    const said = problems[field];
    if (said !== undefined) return { field, said };
  }
  const filled = (doc: Settings, on: boolean): MessagesChange => {
    const listening = written(written(doc, "listenAddress", form.listenAddress), "listenPort", form.listenPort);
    const { values, problem } = setMessagesService(listening, form.messagesService);
    return problem === null ? setMessagesOn(values, on) : { values: doc, problem };
  };
  const saved = await write((doc) =>
    filled(withJobHere(doc), !form.secretTyped || messagesSwitchView(doc, reads.status).on),
  );
  if (saved !== null) return { field: null, said: saved };
  if (!form.secretTyped) return null;
  const refused = await sendSecret();
  if (refused !== null) return { field: "secret", said: refused };
  const on = await write((doc) => filled(doc, true));
  return on === null ? null : { field: null, said: on };
}
