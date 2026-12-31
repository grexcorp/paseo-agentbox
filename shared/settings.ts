import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { cappedArray, cappedRecord } from "./capped";

/** Service names as Infisical accepts them: lowercase letters, digits and hyphens. */
export const serviceNameSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "Not a valid service name");

/**
 * An assignment entry: a service name, or `bundle:<name>` for a whole access bundle. Bundle names
 * follow Infisical's slugs: lowercase letters, digits and hyphens.
 */
export const assignmentEntrySchema = z
  .string()
  .regex(/^(bundle:)?[a-z0-9][a-z0-9-]{0,63}$/, "Not a valid service or bundle name");

/** Most entries one assignment list may hold. */
export const MAX_ENTRIES = 50;

/** Most Git addresses the settings hold. */
export const MAX_GIT_URLS = 50;

/** Most projects a settings document keeps something of their own for: services, a Claude account. */
export const MAX_PROJECTS = 1000;

/** The longest session the settings accept, in hours (30 days); the shortest is 1 hour. */
export const SESSION_TTL_MAX_HOURS = 24 * 30;

/**
 * Paseo project ID → `value`, for at most `MAX_PROJECTS` projects; a larger record is refused
 * before any key or value is read. The one schema of both settings documents' records by project.
 */
export function projectRecord<Value extends z.ZodType>(value: Value) {
  return cappedRecord(z.string().min(1).max(128), value, MAX_PROJECTS);
}

/**
 * Whether `record` can keep something for `projectId`: it does already, or it holds fewer than
 * `MAX_PROJECTS` projects. The one check of that cap for every change that adds a project.
 */
export function canAddProject(record: Readonly<Record<string, unknown>>, projectId: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, projectId) || Object.keys(record).length < MAX_PROJECTS;
}

/**
 * A change of a settings document: the values to save, and, when it could not be made, why: one sentence, or for the
 * messages document's writes also a code the app words (`Refusal` in shared/switchboard/settings.ts).
 */
export interface Changed<Values, Problem = string> {
  /** The values it got (the same object) when `problem` is set. */
  values: Values;
  problem: Problem | null;
}

const trimmed = z.string().trim();

/** Key in Paseo's workspace metadata marking a workspace Paseo reported as untrusted. */
export const UNTRUSTED_KEY = "agentbox.untrusted";

/**
 * The host settings document. It is plain JSON on the daemon and is sent to every connected
 * client, so it holds file paths and choices only, never a secret. Past a cap, a list or record
 * is refused before any of its items is read (`shared/capped.ts`).
 */
export const settingsSchema = z.object({
  infisicalUrl: trimmed.max(512).default("https://app.infisical.com"),
  projectId: trimmed.max(64).default(""),
  /** The user put connecting away: this computer needs no Agent Vault. Holds only while nothing is entered (`vaultUse`). */
  notNeeded: z.boolean().default(false),
  clientIdFile: trimmed.max(1024).default(""),
  clientSecretFile: trimmed.max(1024).default(""),
  proxyUrl: trimmed.max(512).default(""),
  /** `host:port` of the proxy without TLS in front of it, for SSH services (`connectAddress`). */
  sshProxy: trimmed.max(512).default(""),
  caFile: trimmed.max(1024).default(""),
  sessionTtlHours: z.number().int().min(1).max(SESSION_TTL_MAX_HOURS).default(24),
  gitUrls: cappedArray(trimmed.max(512), MAX_GIT_URLS).default([]),
  generalProxy: z.boolean().default(false),
  includeProjectName: z.boolean().default(true),
  onFailure: z.enum(["start-without", "block"]).default("start-without"),
  /** Entries for projects without their own list: service names and `bundle:<name>`. */
  defaultServices: cappedArray(assignmentEntrySchema, MAX_ENTRIES).default([]),
  /** Paseo project id → entries (service names and `bundle:<name>`). Missing: defaults. Empty: none. */
  assignments: projectRecord(cappedArray(assignmentEntrySchema, MAX_ENTRIES)).default({}),
});

export type Settings = z.output<typeof settingsSchema>;

export const settingsDefinition = defineSettings({
  id: "vault",
  scope: "host",
  version: 1,
  schema: settingsSchema,
});

export const DEFAULT_SETTINGS: Settings = settingsSchema.parse({});

/**
 * A project's assignment entries: its own list, else the defaults for new projects. Bundles are
 * resolved against the catalog with `expandEntries`.
 */
export function assignedServices(settings: Settings, projectId: string): string[] {
  const own = settings.assignments[projectId];
  return [...new Set(own ?? settings.defaultServices)].sort();
}

/**
 * Whether a list of `count` entries is past the cap, for a project or as the defaults: the one check of `MAX_ENTRIES`
 * for every change of an assignment list.
 */
function tooManyEntries(count: number): boolean {
  return count > MAX_ENTRIES;
}

/** The Agent Vault tab's sentence for a list past `MAX_ENTRIES`, a project's or the defaults. */
function entriesText(owner: "project" | "defaults"): string {
  const holder = owner === "project" ? "A project holds" : "The defaults hold";
  return `${holder} at most ${MAX_ENTRIES} entries; switch on the whole bundle instead`;
}

/** Why a project can't get its own list: the record of projects with one is full. */
const OWN_LISTS_FULL = `At most ${MAX_PROJECTS} projects can have their own list; switch another project back to the defaults first`;

/**
 * Why a list can't be a project's own: more than `MAX_ENTRIES` entries, or the project has none of its own yet and the
 * record of projects with one is full. A code that no string is, so the type checker makes each tab say it with its own
 * controls (`OWN_LIST_TEXTS`, the Connections sheet's Add the Service).
 */
export type OwnListProblem = { kind: "too-many-entries" } | { kind: "own-lists-full" };

/** The Agent Vault tab's sentence for each `OwnListProblem`. */
export const OWN_LIST_TEXTS: Record<OwnListProblem["kind"], string> = {
  "too-many-entries": entriesText("project"),
  "own-lists-full": OWN_LISTS_FULL,
};

/** A change of a project's own list with its refusal in the Agent Vault tab's words. */
export function ownListWorded(changed: Changed<Settings, OwnListProblem>): Changed<Settings> {
  return { values: changed.values, problem: changed.problem === null ? null : OWN_LIST_TEXTS[changed.problem.kind] };
}

/**
 * Gives a project its own list (`null`: it follows the defaults again). A list of more than `MAX_ENTRIES` entries, or a
 * list for one project more than `MAX_PROJECTS`, changes nothing and says why by its code. Applied to the settings as
 * saved by then, so it is safe on any of them.
 */
export function setAssignment(
  settings: Settings,
  projectId: string,
  list: readonly string[] | null,
): Changed<Settings, OwnListProblem> {
  const assignments = { ...settings.assignments };
  if (list === null) {
    delete assignments[projectId];
    return { values: { ...settings, assignments }, problem: null };
  }
  const tidy = [...new Set(list)].sort();
  if (tooManyEntries(tidy.length)) return { values: settings, problem: { kind: "too-many-entries" } };
  if (!canAddProject(settings.assignments, projectId)) return { values: settings, problem: { kind: "own-lists-full" } };
  assignments[projectId] = tidy;
  return { values: { ...settings, assignments }, problem: null };
}

/**
 * Drops the own lists of `projectIds`, such as those of projects Paseo no longer has: each follows the defaults again.
 * Applied to the settings as saved by then; without a list to drop it gives them back as they are.
 */
export function withoutAssignments(settings: Settings, projectIds: Iterable<string>): Settings {
  const dropped = new Set(projectIds);
  const kept = Object.entries(settings.assignments).filter(([id]) => !dropped.has(id));
  if (kept.length === Object.keys(settings.assignments).length) return settings;
  return { ...settings, assignments: Object.fromEntries(kept) };
}

/**
 * Sets the entries for projects without their own list. A list of more than `MAX_ENTRIES` entries
 * changes nothing and says why in one sentence. Applied to the settings as saved by then.
 */
export function setDefaultServices(settings: Settings, list: readonly string[]): Changed<Settings> {
  if (tooManyEntries(list.length)) return { values: settings, problem: entriesText("defaults") };
  return { values: { ...settings, defaultServices: [...list] }, problem: null };
}

/**
 * The settings the connection test reads (server/connection-test.ts), by name: the test's answer names them
 * (`ranWith`), so its result holds only while they are the saved settings (`connectionState` in
 * client/connection-state.ts).
 */
export function testedSettings(
  settings: Settings,
): Pick<Settings, "infisicalUrl" | "projectId" | "clientIdFile" | "clientSecretFile" | "proxyUrl"> {
  const { infisicalUrl, projectId, clientIdFile, clientSecretFile, proxyUrl } = settings;
  return { infisicalUrl, projectId, clientIdFile, clientSecretFile, proxyUrl };
}

/** What is still missing before the plugin can fetch sessions. Empty when usable. */
export function missingConnectionSettings(settings: Settings): string[] {
  const missing: string[] = [];
  if (!settings.infisicalUrl) missing.push("Infisical URL");
  if (!settings.projectId) missing.push("Agent Vault project ID");
  if (!settings.clientIdFile && !settings.clientSecretFile) missing.push("client ID and secret");
  else if (!settings.clientIdFile) missing.push("client ID file");
  else if (!settings.clientSecretFile) missing.push("client secret file");
  if (!settings.proxyUrl) missing.push("proxy URL");
  return missing;
}

/**
 * What this computer does with Agent Vault: something of the connection is entered (`begun`; the Infisical URL alone
 * says nothing, it has a default), nothing yet (`unset`), or nothing and the user said that it is not needed.
 */
export type VaultUse = "begun" | "unset" | "notNeeded";

/** The one judgement of `VaultUse`, for the daemon's checks and the app. */
export function vaultUse(settings: Settings): VaultUse {
  const { projectId, clientIdFile, clientSecretFile, proxyUrl, notNeeded } = settings;
  if (projectId || clientIdFile || clientSecretFile || proxyUrl) return "begun";
  return notNeeded ? "notNeeded" : "unset";
}

/** An address for a message, without any user name or password in it. */
function shownUrl(value: string): string {
  try {
    const url = new URL(value);
    url.username = "";
    url.password = "";
    return url.toString();
  } catch {
    return "An address";
  }
}

/**
 * What keeps the connection test from passing with the settings it reads (`testedSettings`), each as a sentence that
 * says what to do: a required one missing, or an address that is not valid. The test's first step (`settings`) fails
 * with it, and the app offers no test before it is empty.
 */
export function testProblems(settings: Settings): string[] {
  const checks = [
    settings.infisicalUrl ? infisicalUrlProblem(settings.infisicalUrl) : null,
    proxyUrlProblem(settings.proxyUrl),
  ];
  return [
    ...missingConnectionSettings(settings).map((name) => `Set the ${name}`),
    ...checks.filter((check): check is string => check !== null),
  ];
}

/**
 * What keeps the saved settings from working, each as a sentence that says what to do: what the connection test finds
 * (`testProblems`), or an address for Git that is not valid. Empty when usable. The daemon and the app judge the
 * settings by it alike.
 */
export function connectionProblems(settings: Settings): string[] {
  const git = settings.gitUrls.flatMap((url) => {
    const problem = gitUrlProblem(url);
    return problem ? [`${shownUrl(url)}: ${problem}`] : [];
  });
  return [...testProblems(settings), ...git];
}

/** Checks a session lifetime as typed: whole hours the settings accept. */
export function sessionTtlProblem(value: string): string | null {
  const hours = Number(value);
  return Number.isInteger(hours) && hours >= 1 && hours <= SESSION_TTL_MAX_HOURS
    ? null
    : `Whole hours from 1 to ${SESSION_TTL_MAX_HOURS}`;
}

/** Checks a proxy URL: http or https, a host, no credentials, path or query. */
export function proxyUrlProblem(value: string): string | null {
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "Enter a URL such as http://agent-vault.internal:17323";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "Use http:// or https://";
  if (!url.hostname) return "The URL needs a host";
  if (url.username || url.password) return "Leave credentials out; the plugin adds the session";
  if ((url.pathname && url.pathname !== "/") || url.search || url.hash) {
    return "Use only scheme, host and port";
  }
  return onlyHere(url.hostname) ? noBoxReaches("proxy") : null;
}

/** Whether a proxy URL, also one still being typed, is one without TLS: `http:` in any case, as a URL reads it. */
export const isPlainHttp = (proxyUrl: string): boolean => /^http:/i.test(proxyUrl.trim());

const HOST_AND_PORT = "Enter host and port, such as agent-vault.internal:17323";

/** Checks the proxy's address for SSH services: a host and a port, as `infisical agent-vault connect` takes it. */
export function sshProxyProblem(value: string): string | null {
  if (!value) return null;
  const port = /^(?:\[[0-9a-f:.]+\]|[^\s/\\?#%@:[\]]+):(\d{1,5})$/i.exec(value)?.[1];
  if (port === undefined) return HOST_AND_PORT;
  if (Number(port) < 1 || Number(port) > 65_535) return "Use a port from 1 to 65535";
  let host: string;
  try {
    // As a URL reads it, so every spelling of localhost is the same one, as in the proxy URL.
    host = new URL(`http://${value}`).hostname;
  } catch {
    return HOST_AND_PORT;
  }
  return onlyHere(host) ? noBoxReaches("proxy") : null;
}

/**
 * Where `infisical agent-vault connect` reaches the proxy, as `host:port`: that of an `http://` proxy URL, else the one set for
 * it. Null when neither can be used: `connect` speaks the proxy's own TLS, so it gets nowhere through the TLS in front
 * of an `https://` proxy.
 */
export function connectAddress({ proxyUrl, sshProxy }: Pick<Settings, "proxyUrl" | "sshProxy">): string | null {
  if (!proxyUrl || proxyUrlProblem(proxyUrl)) return null;
  const url = new URL(proxyUrl);
  if (url.protocol === "http:") return `${url.hostname}:${url.port || "80"}`;
  return sshProxy && !sshProxyProblem(sshProxy) ? sshProxy : null;
}

/** Checks an address Git should reach through the proxy, such as https://git.example/. */
export function gitUrlProblem(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "Enter a URL such as https://git.example/";
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return "Use https:// or http://";
  if (url.username || url.password || url.search || url.hash) return "Use scheme, host and path only";
  return null;
}

export function infisicalUrlProblem(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "Enter a URL such as https://app.infisical.com";
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return "Use https://";
  // The login sends the client secret; in plain HTTP only to this machine.
  if (url.protocol === "http:" && !isLoopback(url.hostname)) return "Use https://; plain http only for localhost";
  if (url.username || url.password || url.search || url.hash) return "Use scheme, host and path only";
  return null;
}

/** What stands at an address that leads each computer to itself: a box looks there for it in the box. */
export const noBoxReaches = (what: "proxy" | "gateway"): string =>
  `No box reaches localhost; enter the ${what}'s address in your network`;

/**
 * Whether the host of an address, or an IP address, leads each computer to itself: `localhost`, all of 127.0.0.0/8, `::1`,
 * the address of no computer (`0.0.0.0`, `::`), and an IPv4 one of these written as IPv6. A box is a computer of its own.
 */
export function onlyHere(hostname: string): boolean {
  const host = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  const mapped = /^::ffff:(?:([0-9a-f]{1,4}):([0-9a-f]{1,4})|([\d.]+))$/.exec(host);
  if (mapped !== null) {
    const [, high, low, dotted] = mapped;
    if (dotted !== undefined) return onlyHere(dotted);
    return high === "0" ? low === "0" : parseInt(high!, 16) >> 8 === 127;
  }
  return isLoopback(host) || host === "0.0.0.0" || host === "::";
}

function isLoopback(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost" || host.endsWith(".localhost") || host === "::1" || /^127\.\d+\.\d+\.\d+$/.test(host);
}
