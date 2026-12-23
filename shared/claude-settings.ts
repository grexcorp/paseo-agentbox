import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { cappedArray } from "./capped";
import { withoutTrailing } from "./outside-text";
import { canAddProject, MAX_PROJECTS, projectRecord, type Changed } from "./settings";

/**
 * Claude accounts: which account agents use, where the plugin checks each account's usage, and
 * whether it moves agents off an account at its limit. A settings document of its own. Plain JSON
 * sent to every client: names, dates and an address, never a token.
 */

/** The most characters of an account's name. */
export const ACCOUNT_NAME_MAX = 32;

/** An account's name as the gateway knows it; also the value of `ACCOUNT_ENV`. */
export const ACCOUNT_NAME = new RegExp(`^[a-z0-9]{1,${ACCOUNT_NAME_MAX}}$`);
export const accountNameSchema = z
  .string()
  .regex(ACCOUNT_NAME, `Lowercase letters and digits, at most ${ACCOUNT_NAME_MAX}`);

/**
 * The environment variable the plugin sets for the agent start; your launcher maps it to a gateway route. In a
 * built-in box the plugin sets the route itself (`gatewayRoute`).
 */
export const ACCOUNT_ENV = "CLAUDE_GATEWAY_ACCOUNT";

/**
 * What stands where a Claude token goes, in the usage check and in a built-in box: never a token, the proxy behind
 * the gateway puts the account's in.
 */
export const TOKEN_PLACEHOLDER = "placeholder";

/** Where the account's name goes in the gateway address. */
export const ACCOUNT_PLACEHOLDER = "{account}";

/** Most accounts the list holds. */
export const MAX_ACCOUNTS = 20;

const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "A date such as 2026-11-02")
  .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)), "Not a date");

export const claudeAccountSchema = z.object({
  name: accountNameSchema,
  label: z.string().trim().max(64).default(""),
  /** When `claude setup-token` made the account's token; it is valid for one year. Empty: unknown. */
  tokenCreated: z.union([dateSchema, z.literal("")]).default(""),
  /** False: never chosen automatically, neither recommended nor switched to. */
  autoSelect: z.boolean().default(true),
});
export type ClaudeAccount = z.output<typeof claudeAccountSchema>;

/** Each account once; one pass, so its cost grows with the accounts alone. */
function namedOnce(accounts: ReadonlyArray<{ name: string }>, ctx: z.RefinementCtx) {
  const seen = new Set<string>();
  accounts.forEach(({ name }, i) => {
    if (seen.has(name)) ctx.addIssue({ code: "custom", path: [i, "name"], message: `${name} is listed twice` });
    seen.add(name);
  });
}

/** Past a cap, a list or record is refused before any of its items is read (`shared/capped.ts`). */
export const claudeSettingsSchema = z.object({
  /** The gateway address of one account, with `{account}` where its name goes. Empty: no checks. */
  gatewayUrl: z.string().trim().max(512).default(""),
  /** Check every account's usage every ten minutes. */
  probe: z.boolean().default(true),
  accounts: cappedArray(claudeAccountSchema, MAX_ACCOUNTS).superRefine(namedOnce).default([]),
  /** The account new agents get; empty: none is set, and the launcher's default applies. */
  activeAccount: z.union([accountNameSchema, z.literal("")]).default(""),
  /** Paseo project ID → account name, for projects that use another account than the active one. */
  projectAccounts: projectRecord(accountNameSchema).default({}),
  /** Move an agent off an account at its limit, and give new agents another account then. */
  autoSwitch: z.boolean().default(false),
  /** Providers whose agents get an account. */
  providers: cappedArray(z.string().trim().min(1).max(64), 20).default(["claude"]),
});

export type ClaudeSettings = z.output<typeof claudeSettingsSchema>;

export const claudeSettingsDefinition = defineSettings({
  id: "claude-accounts",
  scope: "host",
  version: 1,
  schema: claudeSettingsSchema,
});

export const DEFAULT_CLAUDE_SETTINGS: ClaudeSettings = claudeSettingsSchema.parse({});

/** Checks the gateway address: http or https, `{account}` once in its path, no credentials, query or fragment. */
export function gatewayUrlProblem(value: string): string | null {
  if (!value) return null;
  if (value.split(ACCOUNT_PLACEHOLDER).length !== 2)
    return `Put ${ACCOUNT_PLACEHOLDER} once where the account's name goes`;
  let url: URL;
  try {
    url = new URL(value.replace(ACCOUNT_PLACEHOLDER, "name"));
  } catch {
    return `Enter an address such as https://gateway.example/account/${ACCOUNT_PLACEHOLDER}`;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "Use https:// or http://";
  if (url.username || url.password) return "Leave credentials out";
  if (url.search || url.hash || value.includes("?") || value.includes("#")) return "Leave out ? and #";
  if (!url.pathname.includes("/name")) return `Put ${ACCOUNT_PLACEHOLDER} in the path`;
  return null;
}

/**
 * The gateway route of `account`: the gateway address with the name in place, without a slash at its end. Null when
 * the address or the name is not valid, so nothing else is ever called.
 */
export function gatewayRoute(gatewayUrl: string, account: string): string | null {
  if (!gatewayUrl || gatewayUrlProblem(gatewayUrl) || !ACCOUNT_NAME.test(account)) return null;
  return withoutTrailing(gatewayUrl.replace(ACCOUNT_PLACEHOLDER, account), "/");
}

/** The address the usage check of `account` goes to: `/v1/messages` on its gateway route; null without one. */
export function probeUrl(gatewayUrl: string, account: string): string | null {
  const route = gatewayRoute(gatewayUrl, account);
  return route === null ? null : `${route}/v1/messages`;
}

/** The account a project's agents get: its own, else the active one; null when that is not in the list. */
export function chosenAccount(settings: ClaudeSettings, projectId: string | null): string | null {
  const name = (projectId ? settings.projectAccounts[projectId] : undefined) ?? settings.activeAccount;
  return name && settings.accounts.some((a) => a.name === name) ? name : null;
}

/**
 * Gives a project its own account (`null`: it follows the active account again). An account for one
 * project more than `MAX_PROJECTS` changes nothing and says why in one sentence. Applied to the
 * settings as saved by then, so it is safe on any of them.
 */
export function setProjectAccount(
  settings: ClaudeSettings,
  projectId: string,
  account: string | null,
): Changed<ClaudeSettings> {
  if (account !== null && !canAddProject(settings.projectAccounts, projectId)) {
    return {
      values: settings,
      problem: `At most ${MAX_PROJECTS} projects can have their own account; set another project back to the active account first`,
    };
  }
  const projectAccounts = { ...settings.projectAccounts };
  if (account === null) delete projectAccounts[projectId];
  else projectAccounts[projectId] = account;
  return { values: { ...settings, projectAccounts }, problem: null };
}

/** Why no account can be added: the list holds `MAX_ACCOUNTS`. Null when it has room. The one home of that limit, for the screen too. */
export function canAddAccount(settings: ClaudeSettings): string | null {
  return settings.accounts.length < MAX_ACCOUNTS ? null : `At most ${MAX_ACCOUNTS} accounts`;
}

/** Why the account `name` cannot be added, in one sentence: the list is full, the name is not valid or in the list already. */
export function addAccountProblem(settings: ClaudeSettings, name: string): string | null {
  const full = canAddAccount(settings);
  if (full !== null) return full;
  const parsed = accountNameSchema.safeParse(name);
  if (!parsed.success) return parsed.error.issues[0]?.message ?? "Not a valid name";
  return settings.accounts.some((a) => a.name === name) ? "This account is already in the list" : null;
}

/**
 * Adds the account `name` at the end of the list; the first one becomes the active one. One the
 * list cannot take changes nothing and says why in one sentence (`addAccountProblem`). Applied to
 * the settings as saved by then, so it is safe on any of them.
 */
export function addAccount(settings: ClaudeSettings, name: string): Changed<ClaudeSettings> {
  const problem = addAccountProblem(settings, name);
  if (problem !== null) return { values: settings, problem };
  return {
    values: {
      ...settings,
      accounts: [...settings.accounts, claudeAccountSchema.parse({ name })],
      activeAccount: settings.activeAccount || name,
    },
    problem: null,
  };
}

/**
 * Takes the account `name` off the list: projects that had it as their own follow the active account again, and when it
 * was the active one, none is active until another is chosen. Applied to the settings as saved by then.
 */
export function removeAccount(settings: ClaudeSettings, name: string): ClaudeSettings {
  return {
    ...settings,
    accounts: settings.accounts.filter((a) => a.name !== name),
    activeAccount: settings.activeAccount === name ? "" : settings.activeAccount,
    projectAccounts: Object.fromEntries(Object.entries(settings.projectAccounts).filter(([, own]) => own !== name)),
  };
}

/** The account's display name: its label, else its name. */
export function accountLabel(settings: ClaudeSettings, name: string): string {
  return settings.accounts.find((a) => a.name === name)?.label || name;
}
