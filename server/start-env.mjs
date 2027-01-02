// Which variables a start in a built-in box gets, by name: one table (invariants OS6 and OS10). The one source for the
// plugin, which names them in the wrap (`wrapEnvNames`, server/own-starter.ts), for the own starter, which checks each
// name and value again, and for the test that measures what Paseo sets (test/box-mode/start-env.test.ts). The starter's
// text holds this file as it is (`START_ENV_SOURCE`, server/start-env-source.ts, made from it by
// scripts/starter-sources.mjs). So it is plain JavaScript without an import, and none of its names is defined again in
// the starter.

const AGENTS = ["claude", "agent"];
const TERMINALS = ["terminal", "service"];
const WITH_SHELL = [...TERMINALS, "command"];
const HOOKED = [...AGENTS, ...WITH_SHELL];
const EVERY = [...HOOKED, "neutral"];

/** The hosts no proxy stands before, the fixed value of `NO_PROXY` in a box: the box's own. */
export const BOX_NO_PROXY = "127.0.0.1,localhost,::1";

const plugin = (name, why, starts = EVERY) => ({ name, by: "plugin", starts, why });
const loopback = (name) => ({
  ...plugin(name, "the box's own servers are reached without the general proxy (buildEnv)"),
  form: /^127\.0\.0\.1,localhost,::1$/,
});
const paseo = (name, starts, why, more = {}) => ({ name, by: "paseo", starts, why, ...more });
const service = (name, why) => ({ name, by: "request", starts: ["service"], why });
const omitted = (name, why) => ({ name, by: "paseo", starts: [], why });

/**
 * One row for each name; a `*` in it stands for one or more capitals, digits and underscores.
 * - `starts`: the kinds of start that get it: `claude` (Claude Code), `agent` (another provider), `terminal`, `service`
 *   (the terminal of a service of paseo.json, `isServiceStart`), `command` (a worktree's setup and teardown command,
 *   and a port script, which Paseo sends through the same hook), `neutral` (a start without the plugin's
 *   hook). None: left out on purpose.
 * - `by`: `plugin` for what the plugin puts into the request's variables, named only when they hold it; `paseo` for what
 *   Paseo or its Agent SDK sets, mostly after the hook, so it is named whatever they hold; `request` for what Paseo
 *   sets in the request itself, before the hook, so it is named only when the request holds it and the value is never
 *   the daemon's.
 * - `form`: the form of the value. The starter passes no other, so a name with a form is named also when the daemon's
 *   environment holds it. A `paseo` name without one is not named then: the starter could not tell the daemon's value.
 * - `workspace`: only a start with a workspace gets it.
 * Whatever has no row, and never a token of the host, stays out.
 */
export const START_ENV = Object.freeze([
  plugin("AGENT_VAULT_PROXY", "the session's proxy (buildEnv)"),
  plugin("INFISICAL_AGENT_VAULT_URL", "the session's proxy (buildEnv)"),
  plugin("AGENT_VAULT_CA_FILE", "the proxy's CA (buildEnv)"),
  plugin("INFISICAL_AGENT_VAULT_SESSION_TOKEN", "the session, for Infisical's CLI to reach SSH services (buildEnv)"),
  plugin("INFISICAL_AGENT_VAULT_PROXY_ADDRESS", "the proxy, for Infisical's CLI (buildEnv)"),
  plugin("INFISICAL_AGENT_VAULT_CA_FILE", "the proxy's CA, for Infisical's CLI (buildEnv)"),
  plugin("INFISICAL_DOMAIN", "the session's Infisical, for Infisical's CLI (buildEnv)"),
  plugin("AGENTBOX_SERVICES", "the session's services by name, as the instructions say (server/agent-instructions.ts)"),
  plugin("HTTPS_PROXY", "the general proxy (buildEnv)"),
  plugin("HTTP_PROXY", "the general proxy (buildEnv)"),
  plugin("https_proxy", "the general proxy (buildEnv)"),
  plugin("http_proxy", "the general proxy (buildEnv)"),
  loopback("NO_PROXY"),
  loopback("no_proxy"),
  plugin("NODE_EXTRA_CA_CERTS", "the proxy's CA (buildEnv)"),
  plugin("SSL_CERT_FILE", "the proxy's CA (buildEnv)"),
  plugin("GIT_SSL_CAINFO", "the proxy's CA (buildEnv)"),
  plugin("GIT_CONFIG_COUNT", "Git's entries for the proxy (buildEnv)"),
  plugin("GIT_CONFIG_KEY_*", "Git's entries for the proxy, up to their count (buildEnv)"),
  plugin("GIT_CONFIG_VALUE_*", "Git's entries for the proxy, up to their count (buildEnv)"),
  plugin("CLAUDE_GATEWAY_ACCOUNT", "the Claude account's name for the gateway, checked"),
  plugin("ANTHROPIC_BASE_URL", "the gateway's route, only with the placeholder as the token (invariant OS8)"),
  plugin("ANTHROPIC_AUTH_TOKEN", "the placeholder, never a token (invariant OS8)"),
  {
    ...plugin("CLAUDE_CODE_PROMPT_CACHE_TTL", "a chat's cache lasts an hour behind the gateway too (withClaudeRoute)", [
      "claude",
    ]),
    form: /^(?:5m|1h)$/,
  },
  // The one value of the host that is meant: its time zone.
  paseo("TZ", EVERY, "the host's time zone", { form: /^[A-Za-z0-9_+\-:/.,<>]{0,64}$/ }),
  paseo("SWITCHBOARD_BADGE", HOOKED, "the Switchboard part sets it after the vault's hook"),
  paseo("SWITCHBOARD_PROJECTS", AGENTS, "the projects an agent may message, as the Switchboard part's text says"),
  paseo("SWITCHBOARD_SCHEDULES", AGENTS, "the limits for schedules set by agents, as the Switchboard part's text says"),

  paseo(
    "CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING",
    ["claude"],
    "without it Claude keeps no file checkpoints: no rewind of files",
    { form: /^true$/ },
  ),
  paseo("CLAUDE_AGENT_SDK_VERSION", ["claude"], "without it Claude writes no automatic chat title", {
    form: /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[0-9A-Za-z.-]{1,40})?$/,
  }),
  paseo("CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS", ["claude"], "without it Claude does not report when a turn ends", {
    form: /^1$/,
  }),
  paseo("CLAUDE_CODE_SDK_READS_SESSION_STATE", ["claude"], "the Agent SDK's side of the same report", { form: /^1$/ }),
  paseo("BUN_ENABLE_CRASH_REPORTING", ["claude"], "turns the crash reports of Claude's runtime off", { form: /^0$/ }),

  paseo("PASEO_AGENT_ID", AGENTS, "a project's scripts tell their agent by it"),
  paseo("PASEO_AGENT_CWD", AGENTS, "a project's scripts tell their agent's folder by it"),
  paseo("PASEO_WORKSPACE_ID", HOOKED, "a project's scripts tell their workspace by it", { workspace: true }),
  paseo("PASEO_SOURCE_CHECKOUT_PATH", WITH_SHELL, "a worktree's commands copy files such as .env from there"),
  paseo("PASEO_ROOT_PATH", WITH_SHELL, "Paseo's older name for the same"),
  paseo("PASEO_WORKTREE_PATH", WITH_SHELL, "the worktree's folder"),
  paseo("PASEO_BRANCH_NAME", WITH_SHELL, "the worktree's branch"),
  paseo("PASEO_WORKTREE_PORT", WITH_SHELL, "the port Paseo keeps for the worktree"),
  paseo("PASEO_SCRIPTNAME", ["command"], "a port script tells its service by it"),
  paseo("TERM", TERMINALS, "what Paseo's terminal understands", { form: /^xterm-256color$/ }),
  // "kitty" up to Paseo 0.23.3, "paseo" from 0.23.4 on.
  paseo("TERM_PROGRAM", TERMINALS, "programs tell by it what the terminal can show", { form: /^(?:kitty|paseo)$/ }),
  paseo("COLORTERM", TERMINALS, "programs show all colors only with it (Paseo 0.23.4)", { form: /^truecolor$/ }),
  paseo("COLORFGBG", TERMINALS, "programs tell a light from a dark theme by it (Paseo up to 0.23.3)", {
    form: /^\d{1,3}(?:;(?:\d{1,3}|default)){1,2}$/,
  }),

  service("HOST", "the address the service listens on; the starter sets 0.0.0.0 for the box's own preview port"),
  service("PASEO_PORT", "the port the service listens on, which the starter forwards (invariant OS12)"),
  service("PASEO_URL", "the service's address"),
  service("PASEO_SERVICE_*_PORT", "the port of each service of the workspace"),
  service("PASEO_SERVICE_*_URL", "the address of each service of the workspace"),

  omitted("CLAUDE_CODE_ENTRYPOINT", "Paseo takes it out again: Claude has none outside a box either"),
  omitted("PASEO_TERMINAL_ID", "belongs to the terminal's report to the daemon, which no box reaches"),
  omitted("PASEO_ACTIVITY_TOKEN", "a token of the daemon"),
  omitted("PASEO_TERMINAL_ACTIVITY_URL", "an address of the host"),
  omitted("PASEO_HOOK_CLI", "a program of the host"),
  omitted("PASEO_CLI", "a program of the host: Paseo's CLI, for the PATH of its terminals (Paseo 0.23.4)"),
  omitted("NoDefaultCurrentDirectoryInExePath", "Paseo sets it for itself, for Windows"),
  omitted("PWD", "the shell's in the box"),
  omitted("ANTHROPIC_API_KEY", "a key from Paseo's config: the box has its own way to Claude (invariant OS8)"),
  omitted("CLAUDE_CODE_OAUTH_TOKEN", "a token from Paseo's config"),
  omitted("OPENAI_API_KEY", "a key from Paseo's config"),
  omitted("CLAUDE_CONFIG_DIR", "a folder of the host"),
  omitted("CODEX_HOME", "a folder of the host"),
]);

/** Whether `name` is the row's name, its `*` taken as `START_ENV` says. */
function startEnvNames(row, name) {
  const [head, tail] = row.name.split("*");
  if (tail === undefined) return name === head;
  if (!name.startsWith(head) || !name.endsWith(tail)) return false;
  return /^[A-Z0-9_]+$/.test(name.slice(head.length, name.length - tail.length));
}

/** The table's row for the variable `name`, null when it has none. */
export function startEnvRow(name) {
  return START_ENV.find((row) => startEnvNames(row, name)) ?? null;
}

/** Whether a terminal of `source` with the request's variables `env` is a service's: Paseo gives only those a port. */
export function isServiceStart(source, env) {
  return source === "script" && env.PASEO_PORT !== undefined;
}

/** Whether `value` has the form the row asks for; a row without a form takes any. */
export function startEnvFits(row, value) {
  return row.form === undefined || row.form.test(value);
}
