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
import { notHereRefusal, phaseView } from "./sb-phase";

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

/** What is typed and chosen in the form over what is saved. The secret is no part of it: it lives in its field alone. */
export interface TypedForm {
  draft: Draft;
  service: string | null;
}

const HEX = "0123456789abcdef";

/** A new secret for the messages service: 64 random hex digits (256 bits), safe in a header and one word to select. */
export function newSecret(): string {
  return [...crypto.getRandomValues(new Uint8Array(64))].map((byte) => HEX[byte % 16]).join("");
}

/**
 * Where the form's port comes from until one is saved: below the ports Linux hands out by itself (32768) and apart from
 * the proxy's own (17323) and the previews' (27100 to 27599), so one from here is as good as never taken. The
 * listener's own bind alone finds out, and the tab says so then; nothing relies on it (docs/classes/free-port-race.md).
 */
const OFFERED_PORTS = { from: 20_000, count: 7_000 };

/**
 * The port the form offers on the host `hostId`: made from its ID, so it is the same on every device and after a reload.
 * The messages service in Infisical has to name it before the form can be sent.
 */
export function offeredPort(hostId: string): number {
  let sum = 0;
  for (const char of hostId) sum = (sum * 31 + char.codePointAt(0)!) % 1_000_003;
  return OFFERED_PORTS.from + (sum % OFFERED_PORTS.count);
}

/**
 * What the form's fields show beneath what is typed: the saved values, with `port` where none is saved. So a port saved
 * elsewhere meanwhile goes before the offered one, and one emptied by hand stays empty.
 */
export const withOffer = (values: Settings, port: number): Settings =>
  values.listenPort === null ? { ...values, listenPort: port } : values;

/**
 * That per host, kept while the plugin is loaded, for when the tab opens again: Paseo closes a tab without asking, and
 * the form itself leads to Agent Vault where there is no service to choose.
 */
const typedForms = new Map<string, TypedForm>();

/** What was typed and chosen in the form of the host `hostId`. */
export const typedOn = (hostId: string): TypedForm => typedForms.get(hostId) ?? { draft: {}, service: null };

/** Keeps that, or forgets it (null) once messages are on. */
export function keepTyped(hostId: string, typed: TypedForm | null): void {
  if (typed === null) typedForms.delete(hostId);
  else typedForms.set(hostId, typed);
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
 * What the one call that stores the secret came to: null once the server stored it, else its sentence, which never holds
 * the secret; of anything else that is thrown nothing is said.
 */
export async function whyNotStored(call: () => Promise<unknown>): Promise<string | null> {
  try {
    await call();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : MESSAGES_TEXTS.token.notStored;
  }
}

/**
 * Turns messages on with what the form holds, pressed over the document `values`. Something is wrong with the form
 * (`turnOnProblems`): that is answered, and nothing is written. Else a typed secret goes first, in its own call
 * (`sendSecret`), and only once it is stored one write holds the address, the port, the service and the switch. So a
 * secret that can't be stored changes nothing, and there is no second write, which a tab left meanwhile could not make:
 * it reads the document no more.
 *
 * Only where the part is known to take no secret before a write (the whole job is off, or another program holds the
 * port) the address, the port and the service are written before the secret too: that takes the job again where it was
 * off and leaves the switch as it is, off where the whole job was. The last write holds them once more, so nothing
 * another app cleared meanwhile is missing. While the job's status is still read, or can't be read, only the part knows
 * whether it takes a secret, so the secret goes first then as well.
 *
 * Answers null once messages are on, else why not. `write` answers as the tab's writes do: null once saved, else the
 * sentence.
 */
export async function turnOnMessages(
  values: Settings,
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
    const { values: next, problem } = setMessagesService(listening, form.messagesService);
    return problem === null ? setMessagesOn(next, on) : { values: doc, problem };
  };
  const { key, settingsWritable } = phaseView(values, reads.status);
  // The first write alone takes the job, and only where it was off when pressed: turned off meanwhile it stays off.
  const taken = (doc: Settings): Settings => (settingsWritable ? doc : withJobHere(doc));
  /** One write: null once saved, else why not, which belongs to no field. */
  const wrote = async (change: (doc: Settings) => MessagesChange): Promise<TurnOnRefusal | null> => {
    const said = await write(change);
    return said === null ? null : { field: null, said };
  };
  if (!form.secretTyped) return wrote((doc) => filled(taken(doc), true));
  if (!settingsWritable || key === "starting") {
    const failed = await wrote((doc) => filled(taken(doc), messagesSwitchView(doc, reads.status).on));
    if (failed !== null) return failed;
  }
  const refused = await sendSecret();
  if (refused !== null) return { field: "secret", said: refused };
  return wrote((doc) => filled(doc, true));
}
