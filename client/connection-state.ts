import type { QueryClient } from "@tanstack/react-query";
import { bundleGroups } from "../shared/assignment";
import { messageOf } from "../shared/one-line";
import {
  CONNECT_FIELDS,
  MAX_CATALOG,
  type CatalogFailure,
  type CatalogResult,
  type CatalogService,
  type ConnectField,
  type ConnectionTestResult,
  type CredentialsStatus,
  type EnteredConnection,
  type ProxyCaStatus,
  type TestCause,
} from "../shared/rpc";
import {
  connectAddress,
  connectionProblems,
  DEFAULT_SETTINGS,
  infisicalUrlProblem,
  proxyUrlProblem,
  testProblems,
  vaultUse,
  type Settings,
} from "../shared/settings";
import { clock, date } from "./clock";
import { count, listOf } from "./count";
import type { Tone } from "./colors";
import { applyDraft, toDraft } from "./draft";
import { CONNECTION_TEST_KEY } from "./keys";
import type { Known } from "./known";
import type { RowLine } from "./list";
import type { PillWord } from "./ui-texts";

/*
 * The Agent Vault connection's one state: decided here from the saved settings, the service list and the last
 * connection test, and nowhere else. The tab's status row (`statusRow`) and the Overview's row (`connectionState`) take
 * it from here, so a test that failed never stands beside a row that says all is fine (B2). And how the form connects
 * (`connect`), with why it did not in the same words. Without React, so the tests run what the app runs.
 */

/** The connection's state: one word on the pill, and the reason or the reach under it as plain words. */
export interface ConnectionState {
  label: string;
  hint: string;
  tone: Tone;
  pill: PillWord;
  /** The setup is not complete: the Agent Vault tab asks for what is missing (F20). */
  steps: boolean;
  /** Nothing the connection needs is missing or wrong, also while the plugin cannot be asked. */
  complete: boolean;
  /** Nothing of it is entered, and the user said that this computer needs none. */
  notNeeded: boolean;
}

/** What the status row's one button does. */
export type StatusDoes =
  /** Runs the connection test. */
  | { kind: "test" }
  /** Reads the services again. */
  | { kind: "read" }
  /** Opens the row that holds this field, with the field ready to type in. */
  | { kind: "change"; field: AddressField }
  /** Opens the credentials, ready for a new client ID and secret. */
  | { kind: "credentials" };

/** The saved fields a failure can point at, each typed in a row of the settings. */
export type AddressField = "infisicalUrl" | "projectId" | "proxyUrl" | "gitUrls";

/** What is wrong with the connection: why, as one short thought, and what puts it right. */
interface Wrong {
  reason: string;
  does: StatusDoes;
  /** The raw message, null when there is none. */
  detail: string | null;
}

/** The connection as it is: the one verdict behind the Overview's row and the tab's status row. */
type Verdict =
  | { is: "notSetUp"; problems: readonly string[] }
  | { is: "checking"; line: string }
  | { is: "connected"; services: number; bundles: number | null; readAt: string }
  | ({ is: "wrong"; label: string } & Wrong);

/** The host of an address, or the address as typed where it is none. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url || "not set";
  }
}

/** When `iso` was, as a clock time with its weekday when it was not today. */
function clockOf(iso: string): string {
  return clock(Date.parse(iso), Date.now());
}

/** What a test that did not pass says of why: the step, the value it points at, and its cause (`TEST_CAUSES`). */
interface FailedStep {
  /** `run` where the plugin did not answer at all. */
  step: string;
  field: ConnectField | null;
  cause: TestCause | null;
}

function failedStep({ steps, field, cause }: ConnectionTestResult): FailedStep {
  return { step: steps.find((s) => s.status === "failed")?.id ?? "run", field, cause };
}

const WAIT = "Infisical asks to wait after too many requests";

/**
 * Why a step of the test failed (`fieldOf` and `causeOf` in server/connection-test.ts): one thought, the same in the
 * form, under the field it blames, and in the status row, which names the address itself.
 */
function stepReason({ step, field, cause }: FailedStep, at: { infisical: string; proxy: string }): string {
  if (step === "run") return "The plugin didn't answer";
  if (cause === "certificate")
    return `This host doesn't trust the certificate at ${field === "proxyUrl" ? at.proxy : at.infisical}`;
  if (cause === "many-services")
    return `This identity has more than ${MAX_CATALOG} services; grant it fewer in Infisical`;
  if (cause === "other-address") return "This client ID and secret are for another Infisical address; enter both again";
  if (cause === "own-address") return "This address leads to this computer, where no box reaches the proxy";
  switch (field) {
    case "infisicalUrl":
      return `No Infisical answers at ${at.infisical}`;
    case "proxyUrl":
      return `No Agent Vault proxy answers at ${at.proxy}`;
    case "projectId":
      return "No Agent Vault project with this ID that the identity is a member of";
    case "clientSecret":
      return step === "credentials"
        ? "The daemon can't read the files with the client ID and secret"
        : "Infisical refused this ID and secret; repeated failures lock it for minutes";
    case "clientId":
      return "This identity has no services; grant it a bundle or a service in Infisical";
    case null:
      return step === "session"
        ? "Only the test session failed; try again, else check what the identity is granted"
        : WAIT;
  }
}

const OUTAGE = "Infisical doesn't answer right now";

/**
 * What puts right what `field` is to blame for; null where nothing typed here does, such as a bundle not granted or a
 * certificate not trusted (`cause`).
 */
function fixOf({ field, cause }: Pick<FailedStep, "field" | "cause">): StatusDoes | null {
  if (cause === "other-address") return { kind: "credentials" };
  if (cause === "own-address") return { kind: "change", field: "proxyUrl" };
  if (cause !== null) return null;
  if (field === "infisicalUrl" || field === "proxyUrl" || field === "projectId") return { kind: "change", field };
  return field === "clientSecret" ? { kind: "credentials" } : null;
}

/**
 * Why the last read of the service list failed, by its kind (`catalogFailureSchema`); `worked`: it was read before. Where
 * the answer can come from the address, the project or a gateway before Infisical, no value is blamed: the button runs
 * the connection test, which goes step by step and can tell.
 */
function unreadReason(
  { kind, status }: CatalogFailure,
  worked: boolean,
  settings: Settings | null,
): Pick<Wrong, "reason" | "does"> {
  const read: StatusDoes = { kind: "read" };
  const test: StatusDoes = { kind: "test" };
  const code = status === null ? "" : ` (${status})`;
  const as = (step: string, field: ConnectField, cause: TestCause | null = null) => {
    const failed = { step, field, cause };
    return { reason: stepReason(failed, addresses(settings)), does: fixOf(failed) ?? read };
  };
  switch (kind) {
    case "unreachable":
      // An address that gave the list before is no wrong one.
      return worked ? { reason: OUTAGE, does: read } : as("login", "infisicalUrl");
    case "certificate":
      return as("login", "infisicalUrl", "certificate");
    case "unavailable":
      return { reason: `${OUTAGE}${code}`, does: read };
    case "denied":
      return status === 403 ? as("catalog", "projectId") : as("login", "clientSecret");
    case "refused":
      return status === 429 ? { reason: WAIT, does: read } : { reason: `${NO_LIST}${code}`, does: test };
    case "other-address":
      return as("credentials", "clientSecret", "other-address");
    case "not-granted":
      return { reason: "A service is no longer granted; grant it or its bundle again in Infisical", does: read };
    case "other":
      return { reason: NO_LIST, does: test };
  }
}

const NO_LIST = "The service list can't be read";

function addresses(settings: Pick<Settings, "infisicalUrl" | "proxyUrl"> | null): { infisical: string; proxy: string } {
  return { infisical: hostOf(settings?.infisicalUrl ?? ""), proxy: hostOf(settings?.proxyUrl ?? "") };
}

/**
 * Whether the services, read after a failed test, show that what failed then works again. The plugin reads them with the
 * login it holds, so they say nothing of the client ID and secret, nor of the proxy or a session.
 */
function outlived(test: ConnectionTestResult, { error, fetchedAt, services }: CatalogResult): boolean {
  if (error !== null || fetchedAt === null || Date.parse(fetchedAt) <= Date.parse(test.ranAt)) return false;
  switch (failedStep(test).step) {
    case "run":
    case "catalog":
      return true;
    case "login":
      return test.field !== "clientSecret";
    case "services":
      return services.length > 0;
    default:
      return false;
  }
}

/** The verdict from what `connectionState` takes; its order says what outranks what. */
function verdictOf(
  cat: CatalogResult | undefined,
  failed: string | null,
  problems: readonly string[],
  test: ConnectionTestResult | null,
  settings: Settings | null,
): Verdict {
  if (failed !== null) {
    const reason = "The plugin didn't answer";
    return {
      is: "wrong",
      label: "Can't ask the plugin",
      reason,
      does: { kind: "read" },
      detail: failed,
    };
  }
  if (problems.length > 0) return { is: "notSetUp", problems };
  const worked = (cat?.fetchedAt ?? null) !== null;
  if (test !== null && !test.ok && !(cat && outlived(test, cat))) {
    const { field, cause } = test;
    // The address gave the service list before, or its Infisical says itself that it is down: then it is not wrong.
    const down = field === "infisicalUrl" && cause === null && (worked || cat?.failure?.kind === "unavailable");
    return {
      is: "wrong",
      label: `Test failed at ${clockOf(test.ranAt)}`,
      reason: down ? OUTAGE : stepReason(failedStep(test), addresses(settings)),
      does: (down ? null : fixOf(test)) ?? { kind: "test" },
      detail: test.steps.find((s) => s.status === "failed")?.detail ?? null,
    };
  }
  if (!cat) return { is: "checking", line: "Reading the service list…" };
  if (cat.error) {
    const why = unreadReason(cat.failure ?? { kind: "other", status: null }, worked, settings);
    return { is: "wrong", label: "Can't read the services", ...why, detail: cat.error };
  }
  if (cat.fetchedAt === null) return { is: "checking", line: "Infisical hasn't answered yet" };
  const groups = bundleGroups(cat.services);
  // A service granted by itself is in none of them, so the count of the bundles would say too much.
  const bundles = groups.some((g) => g.bundle === null) ? null : groups.length;
  return { is: "connected", services: cat.services.length, bundles, readAt: cat.fetchedAt };
}

/** What is granted to this host, as the status says it; `bundles` is null where not every service is in one. */
const granted = (services: number, bundles: number | null) =>
  count(services, "service") + (bundles === null ? "" : ` in ${count(bundles, "bundle")}`);

/**
 * The connection's state from the service list (`read`, undefined while it is being read), why the plugin could not be
 * asked (`failed`), and the last connection test (null before one ran) as it holds for the saved `settings` (`testFor`).
 * What is still missing is told from those settings, never from the list, which was read before the last save; only while
 * they are not read yet does the list's own word hold. One read with other settings counts as none (`listFor`). A test that
 * failed shows on the pill once the settings are set up, until a test passes again, a setting it read is changed or the
 * services read since show that it works (`outlived`).
 */
export function connectionState(
  read: CatalogResult | undefined,
  failed: string | null,
  last: ConnectionTestResult | null,
  settings: Settings | null,
): ConnectionState {
  const cat = listFor(read, settings);
  const problems = settings === null ? (cat?.configProblems ?? []) : connectionProblems(settings);
  const complete = problems.length === 0;
  const steps = failed === null && !complete;
  const verdict = verdictOf(cat, failed, problems, testFor(last, settings), settings);
  const notNeeded = settings !== null && vaultUse(settings) === "notNeeded";
  return { ...stateWords(verdict), steps, complete, notNeeded };
}

/** A verdict as `ConnectionState` words it. */
function stateWords(verdict: Verdict): Omit<ConnectionState, "steps" | "complete" | "notNeeded"> {
  switch (verdict.is) {
    case "wrong": {
      const { label, reason } = verdict;
      return { label, hint: reason, tone: "danger", pill: "Not working" };
    }
    case "notSetUp":
      return {
        label: "Not set up yet",
        hint: `${verdict.problems.join(". ")}.`,
        tone: "warning",
        pill: "Not set up",
      };
    case "checking":
      return { label: "Checking the connection", hint: verdict.line, tone: "muted", pill: "Checking" };
    case "connected": {
      const { services, bundles, readAt } = verdict;
      const hint = `${granted(services, bundles)} granted to this host, read at ${clockOf(readAt)}`;
      return { label: "Connected", hint, tone: "success", pill: "Active" };
    }
  }
}

/** The status row's one button. */
export interface StatusButton {
  label: string;
  does: StatusDoes;
  disabled: boolean;
}

/**
 * The status row of the tab once the connection is set up: how it is, why, and the one button that comes next. Where a
 * value is wrong the button opens it, where something is down it tries again, else it tests.
 */
export interface StatusRowView {
  tone: "success" | "danger" | "muted";
  title: string;
  /** What is under way, in the line's place. */
  busy: string | null;
  line: string;
  /** The line asks for a look, though the services are there. */
  look: boolean;
  button: StatusButton;
  /** The raw message of a failure, shown only where the row is opened. */
  detail: string | null;
  /** The line says that the proxy does not answer: then no other row of the tab says it too. */
  saysProxy: boolean;
}

const TRY_AGAIN = "Try Again";

/** What the status row's button says where something is wrong, by what it does. */
function fixLabel(does: StatusDoes): string {
  switch (does.kind) {
    case "change":
      return does.field === "projectId" ? "Change Project ID" : "Change Address";
    case "credentials":
      return "Change Credentials";
    case "test":
    case "read":
      return TRY_AGAIN;
  }
}

export function statusRow({
  cat,
  failed,
  last,
  settings,
  proxyWorked,
  proxyError,
  testing,
  reading,
  unsaved,
}: {
  cat: CatalogResult | undefined;
  failed: string | null;
  last: ConnectionTestResult | null;
  settings: Settings;
  /** The proxy at the saved address has answered before (`ProxyCaView`): then it is down, not its address wrong. */
  proxyWorked: boolean;
  /** Why the plugin's own last check of the proxy failed (`ProxyCaView`); null where it did not. */
  proxyError: string | null;
  /** A connection test runs. */
  testing: boolean;
  /** The services are read again. */
  reading: boolean;
  /** A value is typed and not saved: the test reads the saved ones, so it waits. */
  unsaved: boolean;
}): StatusRowView {
  const test = testFor(last, settings);
  const verdict = verdictOf(listFor(cat, settings), failed, connectionProblems(settings), test, settings);
  const busy = testing ? "Testing…" : reading ? "Checking…" : null;
  if (verdict.is === "wrong" || verdict.is === "notSetUp") {
    // Where only an address for Git is wrong; all else that is missing shows the form (`asksToConnect`).
    const { reason, does, detail }: Wrong =
      verdict.is === "wrong"
        ? verdict
        : { reason: verdict.problems[0]!, does: { kind: "change", field: "gitUrls" }, detail: null };
    const saysProxy = does.kind === "change" && does.field === "proxyUrl";
    // One that answers and that no box reaches is put right by its address alone.
    const unreachable = test?.cause === "own-address";
    const next: StatusDoes = saysProxy && proxyWorked && !unreachable ? { kind: "test" } : does;
    const button: StatusButton = { label: fixLabel(next), does: next, disabled: busy !== null };
    return { tone: "danger", title: "Not connected", busy, line: reason, look: false, button, detail, saysProxy };
  }
  const known = verdict.is === "connected";
  // Said here only where nothing else is; else the Proxy CA's own row says it.
  const proxy = known && !unsaved ? proxyError : null;
  const line = unsaved
    ? "Save or discard your changes first; the test checks the saved settings"
    : proxy !== null
      ? "The last check of the proxy failed"
      : !known
        ? verdict.line
        : test?.ok === true
          ? `${granted(verdict.services, verdict.bundles)}, test passed at ${clockOf(test.ranAt)}`
          : `${granted(verdict.services, verdict.bundles)} granted to this host`;
  return {
    tone: known ? "success" : "muted",
    title: known ? "Connected" : "Checking the connection",
    busy,
    line,
    look: proxy !== null,
    button: { label: "Test", does: { kind: "test" }, disabled: busy !== null || unsaved },
    detail: proxy,
    saysProxy: proxy !== null,
  };
}

/**
 * The last test as it holds for `settings`, the settings saved now: null once a setting the test reads has changed
 * since it ran, so a saved correction drops the old failure (B112).
 */
export function testFor(last: ConnectionTestResult | null, settings: Settings | null): ConnectionTestResult | null {
  if (last === null || settings === null) return null;
  return areSaved(last.ranWith, settings) ? last : null;
}

/**
 * Whether `some` settings, by name, are what `settings` holds. One this app doesn't know, as a newer plugin names it, says
 * nothing.
 */
function areSaved(some: Readonly<Record<string, unknown>>, settings: Settings): boolean {
  return Object.entries(some).every(
    ([name, value]) =>
      !Object.hasOwn(settings, name) || JSON.stringify(settings[name as keyof Settings]) === JSON.stringify(value),
  );
}

/**
 * The service list as it holds for `settings`, the settings saved now: none once the plugin read it with others, or says
 * that something is missing while nothing is in those saved now, or the other way round. So it is right after a save, also
 * one in another app, which this one hears of only by the settings; `useCatalog` asks until the plugin read it with those.
 */
export function listFor(cat: CatalogResult | undefined, settings: Settings | null): CatalogResult | undefined {
  if (cat === undefined || settings === null) return cat;
  const lacks = connectionProblems(settings).length > 0;
  return cat.configProblems.length > 0 === lacks && areSaved(cat.readWith ?? {}, settings) ? cat : undefined;
}

/** Whether the last test, as it holds for `settings`, failed. */
export function testFailed(last: ConnectionTestResult | null, settings: Settings | null): boolean {
  return testFor(last, settings)?.ok === false;
}

/** Whether the tab shows the form that connects: while anything the connection test needs is missing or wrong. */
export function asksToConnect(settings: Settings): boolean {
  return testProblems(settings).length > 0;
}

/** The client ID and secret as typed. They stand in one object outside React's state, which `connect` empties. */
export interface TypedPair {
  clientId: string;
  clientSecret: string;
}

/** The files that hold a client ID and secret, by their paths. */
export type CredentialFiles = Pick<Settings, "clientIdFile" | "clientSecretFile">;

/** The addresses a connection needs, as typed. */
export type Addresses = Pick<Settings, "infisicalUrl" | "projectId" | "proxyUrl">;

/**
 * Why the saved address in `field` can't work, while the field still shows it: the form then says it without a press. One
 * that is typed is judged by the press alone.
 */
export function savedProblem(field: keyof Addresses, shown: Addresses, saved: Addresses): string | null {
  if (saved[field] === "" || shown[field] !== saved[field] || field === "projectId") return null;
  return (field === "proxyUrl" ? proxyUrlProblem : infisicalUrlProblem)(saved[field]);
}

/**
 * Where the client ID and secret come from: typed now, stored in the app before, or files the user manages, which the
 * settings (`paths`, as typed) name; then nothing is asked for here.
 */
export type PairSource = "typed" | "stored" | "files";

/** `typing`: new ones are being typed over the stored ones. While the daemon's answer (`status`) is out, no file is the store's. */
export function pairSource(paths: CredentialFiles, status: CredentialsStatus | undefined, typing: boolean): PairSource {
  const { clientIdFile, clientSecretFile } = paths;
  const stores = clientIdFile === status?.clientIdFile && clientSecretFile === status.clientSecretFile;
  if ((clientIdFile !== "" || clientSecretFile !== "") && !stores) return "files";
  return typing || (status?.storedAt ?? null) === null ? "typed" : "stored";
}

/** What each value is called where it is missing. */
const FIELD_NAMES: Record<ConnectField, string> = {
  infisicalUrl: "Infisical URL",
  projectId: "project ID",
  clientId: "client ID",
  clientSecret: "client secret",
  proxyUrl: "proxy URL",
};

const isTyped = (identity: TypedPair | CredentialFiles): identity is TypedPair => "clientId" in identity;

/** What is still empty, as the form says it beside its button; null once all is there. */
export function connectLacks({ infisicalUrl, projectId, proxyUrl }: Addresses, filled: PairFilled): string | null {
  const values: Record<ConnectField, boolean> = {
    infisicalUrl: infisicalUrl.trim() !== "",
    projectId: projectId.trim() !== "",
    clientId: filled.clientId,
    clientSecret: filled.clientSecret,
    proxyUrl: proxyUrl.trim() !== "",
  };
  const missing = CONNECT_FIELDS.filter((field) => !values[field]).map((field) => FIELD_NAMES[field]);
  return missing.length === 0 ? null : `Still missing: ${listOf(missing)}`;
}

/** Whether a client ID and a secret are there, typed or in files: all the app's state knows of them. */
export type PairFilled = Record<keyof TypedPair, boolean>;

/** Why connecting stopped: under the field to blame, or beside the button where none is. */
export interface ConnectTrouble {
  /** Whether something the test found is wrong, or it passed and only what comes after it failed. */
  at: "test" | "save";
  field: ConnectField | null;
  /** As it stands under that field. */
  text: string;
  /** The same where that field is not in sight: it names the value itself. */
  alone: string;
}

/** A failed test of entered values as the form says it. */
function connectTrouble(result: ConnectionTestResult, entered: EnteredConnection): ConnectTrouble {
  const failed = failedStep(result);
  const { step, field } = failed;
  const said = (text: string, alone = text): ConnectTrouble => ({ at: "test", field, text, alone });
  if (step === "settings" && field !== null) {
    const problem =
      field === "infisicalUrl"
        ? infisicalUrlProblem(entered.infisicalUrl)
        : field === "proxyUrl"
          ? proxyUrlProblem(entered.proxyUrl)
          : null;
    const name = FIELD_NAMES[field];
    return problem === null ? said(`Enter the ${name}`) : said(problem, `Check the ${name}: ${problem}`);
  }
  // Typed, a value is refused for how it looks, before any login; the files are read by the daemon.
  if (step === "credentials" && field !== null && isTyped(entered.identity))
    return said(`This is no ${FIELD_NAMES[field]}; paste it without spaces or line breaks`);
  const here = stepReason(failed, { infisical: "this address", proxy: "this address" });
  return said(here, stepReason(failed, addresses(entered)));
}

/** What `connect` runs, one after the other. */
export interface ConnectSteps {
  /** Tests the values without saving any; a plugin that does not answer is a failed test. */
  test(entered: EnteredConnection): Promise<ConnectionTestResult>;
  /** Puts the typed pair into files of the daemon, for the Infisical at `infisicalUrl`, where it was tested. */
  store(pair: TypedPair, infisicalUrl: string): Promise<CredentialFiles>;
  /** Writes the settings with these files; false when they could not be written, or no answer came. */
  write(files: CredentialFiles): Promise<boolean>;
  /** Has the daemon delete the pair just stored unless the settings name it after all; never rejects. */
  takeBack(): Promise<void>;
  /** Every step of the test passed; from here on something is written. */
  passed(): void;
}

/** How connecting ended; `stored` names the files that hold the pair from here on, null while what is typed still does. */
export interface ConnectEnd {
  trouble: ConnectTrouble | null;
  stored: CredentialFiles | null;
}

/** The addresses as a save writes them (`applyDraft`), so what is tested is what is saved. */
function asSaved({ infisicalUrl, projectId, proxyUrl }: Addresses): Addresses {
  const typed = { ...toDraft(DEFAULT_SETTINGS), infisicalUrl, projectId, proxyUrl };
  const saved = applyDraft(DEFAULT_SETTINGS, typed, ["infisicalUrl", "projectId", "proxyUrl"]);
  return { infisicalUrl: saved.infisicalUrl, projectId: saved.projectId, proxyUrl: saved.proxyUrl };
}

/**
 * Connects: tests the values as a save would write them, and only when every step passed puts the pair into its files,
 * then writes the settings. The typed pair is emptied as soon as it is in its files; when the settings can't be written
 * after that, those files stand in for it, so another try needs nothing typed again. In place of files of the user's own
 * (`overOwn`) they can't: the settings name those until they are written, so what is typed stays until then, and what
 * was stored is taken back.
 */
export async function connect(
  addresses: Addresses,
  identity: TypedPair | CredentialFiles,
  steps: ConnectSteps,
  overOwn = false,
): Promise<ConnectEnd> {
  const entered: EnteredConnection = { ...asSaved(addresses), identity: { ...identity } };
  const result = await steps.test(entered);
  if (!result.ok) return { trouble: connectTrouble(result, entered), stored: null };
  steps.passed();
  const notSaved = (text: string): ConnectTrouble => ({ at: "save", field: null, text, alone: text });
  const empty = () => {
    if (isTyped(identity)) Object.assign(identity, { clientId: "", clientSecret: "" });
  };
  let files: CredentialFiles;
  try {
    files = isTyped(identity) ? await steps.store(identity, entered.infisicalUrl) : identity;
  } catch (error) {
    return { trouble: notSaved(messageOf(error)), stored: null };
  }
  if (!overOwn) empty();
  if (!(await steps.write(files))) {
    if (overOwn) await steps.takeBack();
    return { trouble: notSaved("The settings couldn't be written"), stored: overOwn ? null : files };
  }
  empty();
  return { trouble: null, stored: files };
}

/** The settings with these files; as they are where they name them already, so nothing is written (`updateDocument`). */
export function withFiles(values: Settings, { clientIdFile, clientSecretFile }: CredentialFiles): Settings {
  if (values.clientIdFile === clientIdFile && values.clientSecretFile === clientSecretFile) return values;
  return { ...values, clientIdFile, clientSecretFile };
}

/** The last row of what is typed: what a press does or what became of it, and its one button. */
export interface ConnectRowView {
  title: string;
  line: string | null;
  /** The line says what is wrong. */
  wrong: boolean;
  button: string;
  disabled: boolean;
}

const NOT_IN_USE = "The new client ID and secret aren't in use";

/**
 * What the row says before a press: for all five values of the form, for a new client ID and secret in place of the
 * stored ones, and for one in place of files of the user's own. `failed` is what a toast says first (`awayText`).
 */
export const CONNECT_ROWS = {
  connect: {
    title: "Tests everything once, then saves",
    line: null,
    button: "Connect",
    failed: "Agent Vault isn't connected",
  },
  replace: {
    title: "Tests both once, then stores them",
    line: "Replaces the stored ones and revokes this host's sessions",
    button: "Store",
    failed: NOT_IN_USE,
  },
  instead: {
    title: "Tests both once, then stores them",
    line: "Takes the place of your files and revokes this host's sessions",
    button: "Store",
    failed: NOT_IN_USE,
  },
} as const;

export type ConnectRow = (typeof CONNECT_ROWS)[keyof typeof CONNECT_ROWS];

/**
 * What a toast says of a press that failed after its tab was left, where neither the row nor a field is in sight: what
 * did not happen, then why.
 */
export function awayText({ failed }: ConnectRow, { alone }: ConnectTrouble): string {
  return `${failed}. ${alone}${/[.!?]$/.test(alone) ? "" : "."}`;
}

/** `lacks`: what is still missing before a press can help, null when nothing is. */
export function connectRow(
  trouble: ConnectTrouble | null,
  lacks: string | null,
  { title, line, button }: ConnectRow = CONNECT_ROWS.connect,
): ConnectRowView {
  const disabled = lacks !== null;
  if (trouble === null) return { title, line: lacks ?? line, wrong: false, button, disabled };
  // What a field is to blame for stands there, and only there.
  const text = trouble.field === null ? trouble.text : null;
  return {
    title:
      trouble.at === "test" ? "Nothing is saved until every step works" : "Everything works, but it isn't saved yet",
    line: lacks ?? text,
    wrong: lacks === null && text !== null,
    button: TRY_AGAIN,
    disabled,
  };
}

/** What a row says whose own answer could not be read; why stands in the status row alone. */
export const NOT_READ = "Can't be read right now";

/**
 * What the Proxy CA row says while it is closed: what launches get, and before it what asks for a look. `ca` is
 * undefined while it is read, null where it could not be. `said`: the status row says already that the proxy does not
 * answer, so its failure is not told a second time.
 */
export function proxyCaLine(ca: ProxyCaStatus | undefined | null, said: boolean): RowLine {
  if (ca === undefined) return { text: "Loading…" };
  if (ca === null) return { text: NOT_READ };
  if (ca.mode === "configured") return { text: "Launches get your own file" };
  const failed = ca.error !== null && !said;
  if (ca.mode === "missing")
    return { look: failed ? "Could not be fetched" : "Not fetched yet", text: "Launches get no CA file until it is" };
  const text = `Fetched from the proxy, valid until ${dayOf(ca.validTo)}`;
  return { look: failed ? "The last check failed" : null, text };
}

/** The day of `iso` for the reader, as the Proxy CA's facts say it. */
export function dayOf(iso: string | null): string {
  return iso === null ? "unknown" : date(Date.parse(iso));
}

/**
 * The result of a test the plugin did not answer: one failed step, with the raw message where one may be shown. `cat` is
 * the service list known by then. Its time is the daemon's, which this device's clock can be behind: a list read before
 * must not count as read after (`outlived`).
 */
export function unanswered(
  detail: string | null,
  ranWith: ConnectionTestResult["ranWith"],
  cat?: CatalogResult,
): ConnectionTestResult {
  const steps: ConnectionTestResult["steps"] = [{ id: "run", label: "Test", status: "failed", detail }];
  const ranAt = new Date(Math.max(Date.now(), Date.parse(cat?.fetchedAt ?? "") || 0)).toISOString();
  return { ok: false, field: null, cause: null, ranAt, steps, ranWith };
}

/** The number of the latest connection test, per client; the result of one before it is not shown. */
const latestTest = new WeakMap<QueryClient, number>();

/** Makes every test that has begun one of before; answers the number after them. */
function nextTest(client: QueryClient): number {
  const next = (latestTest.get(client) ?? 0) + 1;
  latestTest.set(client, next);
  return next;
}

/**
 * A connection test begins. Answers what takes its result and shows it in every tab; it answers false and shows
 * nothing once a newer test began or the connection became another meanwhile (`forgetTest`).
 */
export function testBegins(client: QueryClient): (result: ConnectionTestResult) => boolean {
  const mine = nextTest(client);
  return (result) => {
    if (latestTest.get(client) !== mine) return false;
    client.setQueryData(CONNECTION_TEST_KEY, result);
    return true;
  };
}

/**
 * The connection is another one than the last test ran with, though the settings need not show it: another client ID and
 * secret were stored (the files keep their paths), or the form connected, whose own test passed. So the last result goes,
 * and that of a test still running is not shown.
 */
export function forgetTest(client: QueryClient): void {
  nextTest(client);
  client.setQueryData(CONNECTION_TEST_KEY, null);
}

/** Whether the last test passed: then the service list is read anew. */
export function testPassed(test: ConnectionTestResult): boolean {
  return test.ok;
}

/**
 * The services Infisical gave, from the plugin's answer: not read while Infisical never answered, so nothing takes that
 * for a list without services and says one is gone. Still read while the first answer is out; can't be read once that
 * failed, or while the connection is not set up.
 */
export function listedServices(cat: Known<CatalogResult>): Known<readonly CatalogService[]> {
  if (cat.state !== "read") return cat;
  const { services, fetchedAt, error, configProblems } = cat.value;
  if (fetchedAt !== null) return { state: "read", value: services };
  return { state: error === null && configProblems.length === 0 ? "reading" : "failed" };
}

/** What the Behavior row says while it is closed: first what SSH services lack, as no agent reaches one without it. */
export function behaviorLine(settings: Settings, services: readonly Pick<CatalogService, "type">[]): RowLine {
  if (services.some((service) => service.type === "ssh") && connectAddress(settings) === null)
    return { look: "SSH services need the proxy's address for SSH" };
  const { sessionTtlHours, gitUrls } = settings;
  return {
    text: `Sessions of ${count(sessionTtlHours, "hour")}, ${count(gitUrls.length, "Git address", "Git addresses")}`,
  };
}
