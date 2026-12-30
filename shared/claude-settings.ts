import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { cappedArray } from "./capped";
import { withoutTrailing } from "./outside-text";
import { canAddProject, MAX_PROJECTS, noBoxReaches, onlyHere, projectRecord, type Changed } from "./settings";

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
 * The environment variable the plugin sets for the agent start: the account's name. The account's way through the
 * gateway the plugin sets beside it (`gatewayRoute`).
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

/** The most accounts one order holds, its first one included. */
export const MAX_ORDER = 10;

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

/** The accounts after the first of an order; one listed twice or not known counts for nothing (`accountOrder`). */
const orderSchema = cappedArray(accountNameSchema, MAX_ORDER - 1);

/** Past a cap, a list or record is refused before any of its items is read (`shared/capped.ts`). */
export const claudeSettingsSchema = z.object({
  /** The gateway address of one account, with `{account}` where its name goes. Empty: no checks. */
  gatewayUrl: z.string().trim().max(512).default(""),
  /** Check every account's usage every ten minutes. */
  probe: z.boolean().default(true),
  accounts: cappedArray(claudeAccountSchema, MAX_ACCOUNTS).superRefine(namedOnce).default([]),
  /** The account new agents get; empty: none is set, and the plugin sets no account for them. */
  activeAccount: z.union([accountNameSchema, z.literal("")]).default(""),
  /** Paseo project ID → account name, for projects that use another account than the active one. */
  projectAccounts: projectRecord(accountNameSchema).default({}),
  /** The accounts after the active one, in the order agents go on at a limit; not set: the plugin chooses. */
  accountOrder: orderSchema.optional(),
  /** Paseo project ID → the accounts after its own (`projectAccounts`), for projects with an order of their own. */
  projectOrders: projectRecord(orderSchema).default({}),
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
  return onlyHere(url.hostname) ? noBoxReaches("gateway") : null;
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

/** The accounts an agent gets one after another, by the settings alone. */
export interface AccountOrder {
  /** The account the project starts with: the first of `names`, else `chosenAccount`. */
  first: string | null;
  /** Every account of the order, the first included; null while none is set and the plugin chooses. */
  names: readonly string[] | null;
  /** Whether the project has this order of its own, so a change of the one for all changes nothing here. */
  own: boolean;
  /** Whether the project has an account of its own, with an order of its own or without. */
  fixed: boolean;
}

/**
 * The order of a project (null: of agents without one): its own; else its own account and then the order for all; else
 * the order for all. Each listed account counts once, at its first place, and one not listed is
 * passed over, also at the top, so a document written by hand stays usable.
 */
export function accountOrder(settings: ClaudeSettings, projectId: string | null): AccountOrder {
  const account =
    projectId !== null && Object.hasOwn(settings.projectAccounts, projectId)
      ? [settings.projectAccounts[projectId]!]
      : [];
  const fixed = account.length > 0;
  const own = fixed && Object.hasOwn(settings.projectOrders, projectId!);
  if (!own && settings.accountOrder === undefined)
    return { first: chosenAccount(settings, projectId), names: null, own, fixed };
  const after = own ? settings.projectOrders[projectId!]! : [settings.activeAccount, ...settings.accountOrder!];
  const listed = new Set(settings.accounts.map((a) => a.name));
  const names = [...new Set([...account, ...after])].filter((name) => listed.has(name));
  return { first: names[0] ?? null, names, own, fixed };
}

/** The places after `first` once it leads the order `names`: where it stood before, the ones ahead of it move up. */
const behind = (first: string, names: readonly string[]) =>
  [...new Set(names)].filter((name) => name !== "" && name !== first).slice(0, MAX_ORDER - 1);

/** Makes `name` the active account; in a set order it takes the first place, and the one there before the second. */
export function useAccount(settings: ClaudeSettings, name: string): ClaudeSettings {
  return {
    ...settings,
    activeAccount: name,
    ...(settings.accountOrder === undefined
      ? {}
      : { accountOrder: behind(name, [settings.activeAccount, ...settings.accountOrder]) }),
  };
}

const without = <T>(record: Readonly<Record<string, T>>, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));

/**
 * Sets the order for all (`projectId` null) or a project's own, its first account included; `names` null takes it away:
 * the plugin chooses again, or the project follows the order and the account for all. Accounts taken off the list
 * meanwhile are left out. Refused as `setProjectAccount` is. Applied to the settings as saved by then.
 */
export function setAccountOrder(
  settings: ClaudeSettings,
  projectId: string | null,
  names: readonly string[] | null,
): Changed<ClaudeSettings> {
  if (names === null) {
    if (projectId !== null) return setProjectAccount(settings, projectId, null);
    const { accountOrder: _gone, ...rest } = settings;
    return { values: rest, problem: null };
  }
  const [first, ...after] = names.filter((name) => settings.accounts.some((a) => a.name === name));
  if (first === undefined) return { values: settings, problem: "None of these accounts is in the list any more" };
  if (projectId === null)
    return { values: { ...settings, activeAccount: first, accountOrder: behind(first, after) }, problem: null };
  const { values, problem } = setProjectAccount(settings, projectId, first);
  if (problem !== null) return { values, problem };
  return {
    values: { ...values, projectOrders: { ...values.projectOrders, [projectId]: behind(first, after) } },
    problem: null,
  };
}

/**
 * Gives a project its own account (`null`: it follows the active account again, and the order for all). In an order of
 * its own the account takes the first place. An account for one
 * project more than `MAX_PROJECTS` changes nothing and says why in one sentence. Applied to the
 * settings as saved by then, so it is safe on any of them: an account that went meanwhile is refused too.
 */
export function setProjectAccount(
  settings: ClaudeSettings,
  projectId: string,
  account: string | null,
): Changed<ClaudeSettings> {
  if (account !== null && !settings.accounts.some((a) => a.name === account))
    return { values: settings, problem: "This account isn't in the list any more; choose another one" };
  if (account !== null && !canAddProject(settings.projectAccounts, projectId)) {
    return {
      values: settings,
      problem: `At most ${MAX_PROJECTS} projects can have their own account; set another project back to the active account first`,
    };
  }
  if (account === null)
    return {
      values: {
        ...settings,
        projectAccounts: without(settings.projectAccounts, projectId),
        projectOrders: without(settings.projectOrders, projectId),
      },
      problem: null,
    };
  const own = Object.hasOwn(settings.projectOrders, projectId) ? settings.projectOrders[projectId]! : null;
  const before = Object.hasOwn(settings.projectAccounts, projectId) ? settings.projectAccounts[projectId]! : "";
  return {
    values: {
      ...settings,
      projectAccounts: { ...settings.projectAccounts, [projectId]: account },
      projectOrders:
        own === null
          ? settings.projectOrders
          : { ...settings.projectOrders, [projectId]: behind(account, [before, ...own]) },
    },
    problem: null,
  };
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
 * Takes the account `name` off the list and out of every order, in one change. Where it was the first of one, the next
 * takes its place; without an order the projects that had it as their own follow the active account again, and when it
 * was the active one, none is active until another is chosen. Applied to the settings as saved by then.
 */
export function removeAccount(settings: ClaudeSettings, name: string): ClaudeSettings {
  const accounts = settings.accounts.filter((a) => a.name !== name);
  const listed = new Set(accounts.map((a) => a.name));
  /** What is left of an order whose first account is `first`. */
  const left = (first: string, after: readonly string[]): readonly string[] =>
    first === name ? after.filter((n) => listed.has(n)) : [first, ...after.filter((n) => n !== name)];
  const { accountOrder: order, ...rest } = settings;
  const [active = "", ...after] = left(settings.activeAccount, order ?? []);
  const projectAccounts: Record<string, string> = {};
  const projectOrders: Record<string, string[]> = {};
  for (const [id, first] of Object.entries(settings.projectAccounts)) {
    const own = Object.hasOwn(settings.projectOrders, id) ? settings.projectOrders[id]! : null;
    const [next, ...others] = left(first, own ?? []);
    if (next === undefined) continue;
    projectAccounts[id] = next;
    if (own !== null) projectOrders[id] = others;
  }
  return {
    ...rest,
    accounts,
    activeAccount: active,
    projectAccounts,
    projectOrders,
    // With one account left there is nothing to order, and accounts added later are not left out unseen.
    ...(order === undefined || accounts.length < 2 ? {} : { accountOrder: after }),
  };
}

/** The account's display name: its label, else its name. */
export function accountLabel(settings: ClaudeSettings, name: string): string {
  return settings.accounts.find((a) => a.name === name)?.label || name;
}
