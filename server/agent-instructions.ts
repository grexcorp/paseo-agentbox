import { oneLine } from "../shared/one-line";
import { carriesToken, CONNECT_ADDRESS, connectIsOwn, parseGitConfigCount, SERVICES_ENV } from "./env";

/*
 * The agent instructions (S5, "Agent instructions"): the one text source for what an agent in its box must know about
 * it, appended to an interactive open through `appendSystemPrompt` whenever the open runs behind the launch wrap and
 * the provider applies appended texts (server/plugin.ts). Each open gets only the parts that apply to it: the proxy and
 * its CA, Git without credentials, the session's services by name, the preview, attached files, and what does not
 * work. The text names variables, never their values: the facts below hold no value of a variable.
 */

/** What the text of one open is built from. Holds no value of a variable, so none can reach the text. */
export interface InstructionFacts {
  /** The open's Agent Vault session as the agent's variables show it; null without one. */
  session: {
    /** `AGENT_VAULT_CA_FILE` is set. */
    ca: boolean;
    /** The proxy is set for every program (`HTTPS_PROXY` and the others with the session's token). */
    general: boolean;
    /** Git sends some addresses through the proxy (`GIT_CONFIG_*` entries with the session's token). */
    git: boolean;
    /** The session's services by name, each on one line. */
    services: readonly string[];
    /** Those of them that are SSH servers, and whether the variables to reach them are set; null for none. */
    ssh: { names: readonly string[]; reachable: boolean } | null;
  } | null;
  /** The box's preview: the port inside the box, or null when the host forwards one of its choosing; null for none. */
  preview: { port: number | null } | null;
}

/** The most characters of one service name the text keeps, and the most names it lists. */
const NAME_MAX = 64;
const NAMES_MAX = 40;

/** Invisible format characters (zero width, tag characters and the like), which could hide text in a name. */
const FORMAT_CHARACTERS = /\p{Cf}+/gu;

/**
 * A service name as the text shows it: one line, no invisible format character, no backtick that would end its code
 * span, cut to `NAME_MAX`.
 */
function shownName(name: string): string {
  return oneLine(name.replaceAll("`", " "))
    .replace(FORMAT_CHARACTERS, "")
    .replace(/ {2,}/g, " ")
    .slice(0, NAME_MAX)
    .trim();
}

/** The value of `SERVICES_ENV`: the names as the text shows them. */
export const servicesValue = (services: readonly string[]): string => shownNames(services).join(", ");

const shownNames = (services: readonly string[]): string[] => services.map(shownName).filter((name) => name !== "");

/** Whether the variables hold a Git entry this plugin made: an `http.<address>.proxy` key with the session's token. */
function hasGitEntry(env: Readonly<Record<string, string>>): boolean {
  const count = parseGitConfigCount(env.GIT_CONFIG_COUNT) ?? 0;
  // Over the entries there are, never up to the count: an open's variables may name any count.
  return Object.keys(env).some((name) => {
    const index = /^GIT_CONFIG_KEY_(\d+)$/.exec(name)?.[1];
    return (
      index !== undefined &&
      Number(index) < count &&
      /^http\..+\.proxy$/.test(env[name] ?? "") &&
      carriesToken(env[`GIT_CONFIG_VALUE_${index}`])
    );
  });
}

/**
 * The facts of one open from the variables it gets (`env`, null without a session), the session's services, the
 * box's preview and which of the services are SSH servers (`ssh`). Only whether a variable is set is read, never what it holds.
 */
export function instructionFacts(
  env: Readonly<Record<string, string>> | null,
  services: readonly string[],
  preview: InstructionFacts["preview"],
  ssh: readonly string[] = [],
): InstructionFacts {
  if (env === null || !carriesToken(env.AGENT_VAULT_PROXY)) return { session: null, preview };
  return {
    session: {
      ca: (env.AGENT_VAULT_CA_FILE ?? "") !== "",
      general: carriesToken(env.HTTPS_PROXY),
      git: hasGitEntry(env),
      services: shownNames(services),
      ssh: ssh.length === 0 ? null : { names: shownNames(ssh), reachable: connectIsOwn(env) },
    },
    preview,
  };
}

function servicesLine(services: readonly string[]): string {
  if (services.length === 0) return "This session covers no service.";
  const shown = services.slice(0, NAMES_MAX).map((name) => `\`${name}\``);
  const more = services.length > NAMES_MAX ? ` and ${services.length - NAMES_MAX} more` : "";
  return `This session covers these services: ${shown.join(", ")}${more}. When they change, \`${SERVICES_ENV}\` names the ones your process has.`;
}

function proxyPart(session: NonNullable<InstructionFacts["session"]>): string {
  const lines = [
    "## Services through the Agent Vault proxy",
    "",
    "Credentials never reach you. Access to the project's services goes through the Agent Vault proxy, which adds the " +
      "credentials on the way out. Its address is in the variable `AGENT_VAULT_PROXY`; it holds a session token, so " +
      "never print, log or copy its value, not into a file either.",
  ];
  if (session.ca) lines.push("The proxy's CA certificate is the file named in `AGENT_VAULT_CA_FILE`.");
  lines.push(
    servicesLine(session.services) +
      " Any other host answers `host_not_allowed`: say so, do not look for another way. Take the services' addresses " +
      "from the project itself (its docs or config); never guess host names.",
  );
  if (session.general) {
    lines.push(
      "`HTTPS_PROXY`, `HTTP_PROXY` and their lower-case forms are set to the proxy for every program" +
        (session.ca ? ", and its CA in `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE` and `GIT_SSL_CAINFO`." : "."),
    );
  } else {
    const ca = session.ca ? ' --cacert "$AGENT_VAULT_CA_FILE"' : "";
    lines.push(
      "Set the proxy only on the process that calls a service, never in your shell: for example " +
        `\`curl --proxy "$AGENT_VAULT_PROXY"${ca} <url>\`, without auth headers.`,
    );
  }
  if (session.ssh === null)
    lines.push(
      `Is \`${CONNECT_ADDRESS}\` set later, SSH servers have joined the services: \`infisical agent-vault connect <name>\` ` +
        "opens a port on 127.0.0.1 for one and prints how to use it; end it when you are done.",
    );
  lines.push(
    "An app of yours gets a placeholder instead of a key; the proxy puts the real one in. Real keys never go into a file.",
  );
  return lines.join("\n");
}

/** For a chat opened before its session could reach an SSH service: its later processes get the variables (S13). */
const SSH_LATER =
  `Once \`${CONNECT_ADDRESS}\` is set, they can: \`infisical agent-vault connect <name>\` opens a port on 127.0.0.1 and ` +
  "prints how to use it; end it when you are done.";

function sshPart({ names, reachable }: NonNullable<NonNullable<InstructionFacts["session"]>["ssh"]>): string {
  const more = names.length > NAMES_MAX ? ` and ${names.length - NAMES_MAX} more` : "";
  const shown = names.slice(0, NAMES_MAX).map((name) => `\`${name}\``);
  const which = `SSH servers among the services: ${shown.join(", ")}${more}.`;
  if (!reachable)
    return [
      "## SSH services",
      "",
      `${which} They can't be reached in this start: the proxy's address for SSH or its certificate is missing. Say so; ` +
        "the user sets the address in the plugin's settings, tab *Agent Vault*, row *Behavior*. Do not look for another way. " +
        SSH_LATER,
    ].join("\n");
  return [
    "## SSH services",
    "",
    `${which} \`curl\` and a plain \`ssh\` don't reach them, only Infisical's CLI: run \`infisical agent-vault connect <name>\` ` +
      "in the background and keep it running while you use the server, then end it. It opens a port on 127.0.0.1 and prints an example `ssh` command: use that, " +
      "with any user name and no password; the proxy logs in.",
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
}

const GIT_PART = [
  "## Git without credentials",
  "",
  "Git is set up through the environment (`GIT_CONFIG_COUNT` and the `GIT_CONFIG_KEY_*` entries) to send the " +
    "addresses the proxy serves through it. Clone, fetch and push those over `https://` without credentials: no token " +
    "in a URL, no credential helper. The keys name the addresses; the values hold the session token, so never print " +
    "them.",
].join("\n");

const NO_SESSION_PART = [
  "## No Agent Vault session",
  "",
  "No Agent Vault session for this start: no service of the project is reachable through the proxy. Say so; do not " +
    `look for credentials or another way. Once \`${SERVICES_ENV}\` is set, the project has got the services it names ` +
    "since. Reach them through the proxy in `AGENT_VAULT_PROXY`, with the CA file in `AGENT_VAULT_CA_FILE` if that is " +
    'set: `curl --proxy "$AGENT_VAULT_PROXY" ${AGENT_VAULT_CA_FILE:+--cacert "$AGENT_VAULT_CA_FILE"} <url>`, without ' +
    "credentials, which the proxy " +
    "adds. Set the proxy only on the process that calls a service, and never print its value: it holds a session token. A " +
    "new chat gets these notes in full.",
].join("\n");

function previewPart(port: number | null): string {
  const where =
    port === null
      ? "If `PREVIEW_URL` is set, the user can open what the box serves on the port the host forwards for previews " +
        "(the project's docs say which) at that address."
      : `Whatever listens on port ${port} inside the box, on all interfaces, the user can open at the address in ` +
        "`PREVIEW_URL`.";
  return [
    "## Preview",
    "",
    `${where} If \`PREVIEW_URLS\` is set too, there are several addresses to have more than one page open at once: it ` +
      "holds them all, separated by spaces, the first the same as `PREVIEW_URL`; each opens what listens on " +
      "the port it names, on all interfaces, unless the project's docs say otherwise. " +
      `Show a page only that way. If \`PREVIEW_URL\` is empty or not set, the project has no preview: say so.`,
  ].join("\n");
}

const UPLOADS_PART = [
  "## Files the user attaches",
  "",
  'A file the user attaches reaches you as "Uploaded file: … Path: …". That path lies in Paseo\'s upload folder: ' +
    "read-only in the box and not kept with the project. When the file belongs to the work, first copy it to " +
    "`tmp/uploads/` in the project (same name; when that name is taken, add a suffix instead of overwriting) and " +
    "work from the copy.",
].join("\n");

function notHerePart(preview: boolean): string {
  return [
    "## What does not work here",
    "",
    "- No root and no `sudo`: install what you need for the project without root (a virtual environment, " +
      "`npm install`, a program in your home).",
    "- No container runtime (Docker, Podman) inside the box.",
    `- Nothing in the box is reachable from outside${preview ? " but the preview, if it has one" : ""}: open no other ports and ` +
      "no tunnels, and deploy nowhere to show something.",
  ].join("\n");
}

/** The instructions for one open behind the wrap: the parts that apply to its facts, nothing else. */
export function agentInstructions(facts: InstructionFacts): string {
  const parts = [
    "# Agentbox: your box\n\nYou run inside the box of this project, started there by the Agentbox plugin. " +
      "These notes describe this start.",
  ];
  if (facts.session === null) parts.push(NO_SESSION_PART);
  else {
    parts.push(proxyPart(facts.session));
    if (facts.session.ssh) parts.push(sshPart(facts.session.ssh));
    if (facts.session.git) parts.push(GIT_PART);
  }
  if (facts.preview !== null) parts.push(previewPart(facts.preview.port));
  parts.push(UPLOADS_PART, notHerePart(facts.preview !== null));
  return parts.join("\n\n");
}
