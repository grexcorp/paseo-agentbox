import { oneLine } from "../shared/one-line";
import { SERVICES_ENV } from "./env";

/*
 * The agent instructions (S5, "Agent instructions"): the one text source for what an agent in its box must know about
 * it, appended to an interactive open through `appendSystemPrompt` whenever the open runs behind the launch wrap and
 * the provider applies appended texts (server/launches.ts). It is one fixed text (invariant AI2): a changed one would
 * have Paseo drop a chat's cached prompt and the model's earlier thinking. So what differs between starts stands in the
 * variables, which the text names, never their values: whether there is a session, its services, SSH, Git's entries, the
 * general proxy and the preview.
 */

/** The most characters of one service name that are kept. */
const NAME_MAX = 64;

/** Invisible format characters (zero width, tag characters and the like), which could hide text in a name. */
const FORMAT_CHARACTERS = /\p{Cf}+/gu;

/** A service name as an agent sees it: one line, no invisible format character, no backtick, cut to `NAME_MAX`. */
function shownName(name: string): string {
  return oneLine(name.replaceAll("`", " "))
    .replace(FORMAT_CHARACTERS, "")
    .replace(/ {2,}/g, " ")
    .slice(0, NAME_MAX)
    .trim();
}

/** The mark of an SSH server among the services, as the text names it. */
const SSH_MARK = "(SSH)";

/** The value of `SERVICES_ENV`: the names of a session's `services`, with a mark at those that are SSH servers (`ssh`). */
export function servicesValue(services: readonly string[], ssh: readonly string[]): string {
  return services
    .map((service) => ({ name: shownName(service), marked: ssh.includes(service) }))
    .filter(({ name }) => name !== "")
    .map(({ name, marked }) => (marked ? `${name} ${SSH_MARK}` : name))
    .join(", ");
}

const BOX_PART = [
  "# Agentbox: your box",
  "",
  "You run inside the box of this project, started there by the Agentbox plugin. These notes are the same at every " +
    "start. What applies to your process stands in its variables, which can differ from an earlier start in this chat: " +
    "look at them again when you need them.",
].join("\n");

const PROXY_PART = [
  "## Services through the Agent Vault proxy",
  "",
  "Credentials never reach you. Access to the project's services goes through the Agent Vault proxy, which adds the " +
    "credentials on the way out. Its address is in the variable `AGENT_VAULT_PROXY`; it holds a session token, so " +
    "never print, log or copy its value, not into a file either. The proxy's CA certificate is the file named in " +
    "`AGENT_VAULT_CA_FILE`, if that is set.",
  "If `AGENT_VAULT_PROXY` is empty or not set, your process has no Agent Vault session: no service of the project is " +
    "reachable through the proxy. Say so; do not look for credentials or another way.",
  `With a session, \`${SERVICES_ENV}\` names the services it covers, separated by commas (empty: none). Any other host ` +
    "answers `host_not_allowed`: say so, do not look for another way. Take the services' addresses from the project " +
    "itself (its docs or config); never guess host names.",
  'Call a service with `curl --proxy "$AGENT_VAULT_PROXY" ${AGENT_VAULT_CA_FILE:+--cacert "$AGENT_VAULT_CA_FILE"} <url>`, ' +
    'without auth headers. If `[ "$HTTPS_PROXY" = "$AGENT_VAULT_PROXY" ]` holds, `HTTPS_PROXY`, `HTTP_PROXY` and their ' +
    "lower-case forms are set to the proxy for every program, and its CA in `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE` and " +
    "`GIT_SSL_CAINFO`. Otherwise set the proxy only on the process that calls a service, never in your shell.",
  "An app of yours gets a placeholder instead of a key; the proxy puts the real one in. Real keys never go into a file.",
].join("\n");

const SSH_PART = [
  "## SSH services",
  "",
  `SSH servers are marked \`${SSH_MARK}\` in \`${SERVICES_ENV}\`; the mark is not part of the name. \`curl\` and a plain ` +
    "`ssh` don't reach them, only Infisical's CLI: run `infisical agent-vault connect <name>` in the background and keep " +
    "it running while you use the server, then end it. It opens a port on 127.0.0.1 and prints an example `ssh` command: " +
    "use that, with any user name and no password; the proxy logs in.",
  "If one is marked but `INFISICAL_AGENT_VAULT_SESSION_TOKEN` is empty or not set, it can't be reached: the proxy's " +
    "address for SSH or its certificate is missing. Say so; the user sets the address in the plugin's settings, tab " +
    "*Agent Vault*, row *Behavior*. Do not look for another way.",
  "What the CLI needs is set in the variables, so add no flags; `INFISICAL_AGENT_VAULT_SESSION_TOKEN` holds the session " +
    "token, so never print it.",
  "What a remote command writes to standard error doesn't arrive: end it with `2>&1`.",
  "Keep each `ssh` command's input open: no `</dev/null` and no `ssh -n`. Seconds after the input ends the proxy cuts the " +
    "output off, sometimes with exit code 0. Copy files with `scp`, then compare checksums on both sides.",
  "Start a long command in the background on the server and ask for its result later: " +
    "`nohup sh -c '<command>; echo $? >/tmp/<job>.exit' >/tmp/<job>.log 2>&1 </dev/null &` (that `</dev/null` is the " +
    "server's, so it is fine; put no `cd ... &&` before it, or `ssh` waits for the end).",
  "If `infisical` or `ssh` is missing in the box, say so: the user adds them to the box image.",
].join("\n");

const GIT_PART = [
  "## Git without credentials",
  "",
  "With a session, Git is set up through the environment (`GIT_CONFIG_COUNT` and the `GIT_CONFIG_KEY_*` entries) to send " +
    "the addresses the proxy serves through it: those in keys of the form `http.<address>.proxy`. Clone, fetch and push " +
    "those over `https://` without credentials: no token in a URL, no credential helper. The entries' values hold the " +
    "session token, so never print them. Without such a key, no address of Git goes through the proxy by itself.",
].join("\n");

const PREVIEW_PART = [
  "## Preview",
  "",
  "If `PREVIEW_URL` is set, the user can open what the box serves on the port the host forwards for previews (the " +
    "project's docs say which) at that address. If `PREVIEW_URLS` is set too, there are several addresses to have more " +
    "than one page open at once: it holds them all, separated by spaces, the first the same as `PREVIEW_URL`; each opens " +
    "what listens on the port it names, on all interfaces, unless the project's docs say otherwise. Show a page only that " +
    "way. If `PREVIEW_URL` is empty or not set, the project has no preview: say so.",
].join("\n");

const UPLOADS_PART = [
  "## Files the user attaches",
  "",
  'A file the user attaches reaches you as "Uploaded file: … Path: …". That path lies in Paseo\'s upload folder: ' +
    "read-only in the box and not kept with the project. When the file belongs to the work, first copy it to " +
    "`tmp/uploads/` in the project (same name; when that name is taken, add a suffix instead of overwriting) and " +
    "work from the copy.",
].join("\n");

const NOT_HERE_PART = [
  "## What does not work here",
  "",
  "- No root and no `sudo`: install what you need for the project without root (a virtual environment, " +
    "`npm install`, a program in your home).",
  "- No container runtime (Docker, Podman) inside the box.",
  "- Nothing in the box is reachable from outside but the preview, if it has one: open no other ports and " +
    "no tunnels, and deploy nowhere to show something.",
].join("\n");

/** The instructions of every open behind the wrap. */
export const AGENT_INSTRUCTIONS = [
  BOX_PART,
  PROXY_PART,
  SSH_PART,
  GIT_PART,
  PREVIEW_PART,
  UPLOADS_PART,
  NOT_HERE_PART,
].join("\n\n");
