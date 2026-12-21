import { readFile } from "node:fs/promises";
import { boxCommandEnv, boxCommandNamed, type BoxCommand, type RunLimits } from "./box-command";
import type { BoxImage } from "./box-image";
import { BOX_STARTER_VAR } from "./launch-wrap";
import { PODMAN_INFO_ARGV, podmanInfo, podmanOnPath } from "./podman-boxes";
import { setupCloses } from "../shared/setup-checklist";
import {
  hostLines,
  type AgentToolsConfig,
  type HostMode,
  type ProviderFact,
  type SetupFacts,
  type StartFacts,
} from "./setup-checklist";
import { SharedRead } from "./shared-read";
import type { PaseoCalls } from "./stop";

/*
 * The setup checklist's readers (S5, "Setup checklist"): they fill `SetupFacts` from the host, Paseo and the plugin's
 * own state, and change nothing. `startFacts` reads only what the lines that close starts need, as each start of the
 * launch hooks asks; `facts` reads everything for the tab. Every read that fails is a fact of its own ("could not be
 * read"), never a throw.
 */

/**
 * How long a Podman and image that close no start are taken as read for the starts that follow, so not each start asks
 * Podman; a read that closes starts is read again at the next start.
 */
export const HOST_FACTS_MS = 30_000;

/**
 * How long a start waits, within its hook's budget, while a provider that would close it is still loading in Paseo's
 * snapshot (Paseo has not looked for its program yet, as right after the daemon starts); how often it reads again
 * meanwhile. Still loading after that, the start is refused.
 */
export const PROVIDERS_LOADING_MS = 5_000;
export const PROVIDERS_POLL_MS = 250;

const PODMAN_INFO_LIMITS: RunLimits = Object.freeze({
  timeoutMs: 10_000,
  maxBytes: 256 * 1024,
  whenOver: "fail",
  stderr: false,
});

/** The host's mode as the checklist judges it: starter named, else box command named, else built-in. Pure. */
export function hostMode(daemonEnv: NodeJS.ProcessEnv): HostMode {
  const starter = daemonEnv[BOX_STARTER_VAR];
  if (starter !== undefined && starter !== "") return "starter";
  return boxCommandNamed(daemonEnv) ? "boxCommand" : "builtIn";
}

/**
 * The providers of Paseo's snapshot entries, as the checklist reads them. Pure. A provider counts as on while Paseo
 * may start it: enabled, and not `unavailable` (Paseo found no program of it; it lists claude, codex, copilot, opencode
 * and pi as enabled until told otherwise, installed or not). One still loading or in error counts as on.
 */
export function providerFacts(
  entries: readonly {
    provider: string;
    enabled?: boolean | undefined;
    launchWrap?: boolean | undefined;
    status?: string | undefined;
  }[],
): ProviderFact[] {
  return entries.map((e) => ({
    id: e.provider,
    enabled: e.enabled !== false && e.status !== "unavailable",
    launchWrap: e.launchWrap === true,
    loading: e.status === "loading",
  }));
}

interface ToolsSwitches {
  tools?: { enabled?: unknown } | null;
  mcp?: { enabled?: unknown; injectIntoAgents?: unknown } | null;
  providers?: Record<string, { paseoTools?: { enabled?: unknown } | null } | null> | null;
}

/**
 * Paseo's agent tools as its daemon config has them (`config.get`): the global switch `tools.enabled`, or without
 * `tools` the older `mcp.enabled` and `mcp.injectIntoAgents` (Paseo's `resolveDaemonToolsFromMutableConfig`); and each
 * provider with `paseoTools.enabled: false` (`agents.providers` in config.json). Pure.
 */
export function agentToolsConfig(config: unknown): AgentToolsConfig | null {
  if (config === null || typeof config !== "object") return null;
  const c = config as ToolsSwitches;
  const globalOff =
    c.tools !== undefined && c.tools !== null
      ? c.tools.enabled === false
      : c.mcp?.enabled === false || c.mcp?.injectIntoAgents === false;
  const providersOff = Object.entries(c.providers ?? {})
    .filter(([, p]) => p?.paseoTools?.enabled === false)
    .map(([id]) => id);
  return { globalOff, providersOff };
}

/** The names of the groups `gids` in `/etc/group`'s text; a group the file does not name is left out. Pure. */
export function groupNames(etcGroup: string, gids: readonly number[]): string[] {
  const wanted = new Set(gids);
  const names: string[] = [];
  for (const line of etcGroup.split("\n")) {
    const [name, , gid] = line.split(":");
    if (name && gid !== undefined && /^\d+$/.test(gid) && wanted.has(Number(gid))) names.push(name);
  }
  return names;
}

/** The daemon user's groups by name, from `process.getgroups()` and `/etc/group`; null when either cannot be read. */
async function daemonGroups(): Promise<readonly string[] | null> {
  try {
    const gids = process.getgroups?.();
    if (gids === undefined) return null;
    return groupNames(await readFile("/etc/group", "utf8"), gids);
  } catch {
    return null;
  }
}

export interface SetupReaderOptions {
  daemonEnv: NodeJS.ProcessEnv;
  command: Pick<BoxCommand, "podman" | "gitGlobal">;
  image: Pick<BoxImage, "read" | "target">;
  /** Infisical, the proxy and "block on failure" as the plugin has them now. */
  connection: () => Pick<SetupFacts, "infisical" | "proxy" | "blockOnFailure">;
  now: () => number;
  /** The daemon user's group names; by default from the process and `/etc/group`. */
  groups?: () => Promise<readonly string[] | null>;
  /** The box mode line's facts (`server/box-mode-setup.ts`). */
  boxMode: (paseo: PaseoCalls) => Promise<SetupFacts["boxMode"]>;
}

type HostFacts = Pick<SetupFacts, "podman" | "image">;

/** Reads the checklist's facts; never throws. */
export class SetupReader {
  private readonly hostRead: SharedRead<HostFacts>;
  /** The last host read whose lines close no start, with when it was read. */
  private open: { facts: HostFacts; at: number } | null = null;

  constructor(private readonly options: SetupReaderOptions) {
    this.hostRead = new SharedRead(() => this.readHost());
  }

  get mode(): HostMode {
    return hostMode(this.options.daemonEnv);
  }

  /**
   * The facts of the lines that may close every start (`startLines`); Podman and the image as last read while that
   * read closes nothing and is fresh, or read anew with `fresh` (the tab, so a build shows at once).
   */
  async startFacts(paseo: PaseoCalls, fresh = false): Promise<StartFacts> {
    const mode = this.mode;
    const [providers, agentTools, host] = await Promise.all([
      readProviders(paseo),
      mode === "boxCommand" ? Promise.resolve(null) : readAgentTools(paseo),
      mode === "builtIn" ? this.hostFacts(fresh) : Promise.resolve(NO_HOST_FACTS),
    ]);
    return { mode, providers, agentTools, ...host };
  }

  /** Every fact of the checklist, for the tab. */
  async facts(paseo: PaseoCalls): Promise<SetupFacts> {
    const builtIn = this.mode === "builtIn";
    const [start, groups, git, boxMode] = await Promise.all([
      this.startFacts(paseo, true),
      (this.options.groups ?? daemonGroups)().catch(() => null),
      builtIn ? this.git() : Promise.resolve({ name: null, email: null }),
      this.options.boxMode(paseo),
    ]);
    return { ...start, ...this.options.connection(), groups, git, boxMode };
  }

  /** Podman and the image: the last read that closes nothing while it is fresh, else a read (shared meanwhile); with
   * `fresh` always a read that begins now. */
  private async hostFacts(fresh: boolean): Promise<HostFacts> {
    const open = this.open;
    if (!fresh && open !== null && this.options.now() - open.at < HOST_FACTS_MS) return open.facts;
    return fresh ? this.hostRead.latest() : this.hostRead.any();
  }

  private async readHost(): Promise<HostFacts> {
    const at = this.options.now();
    const onPath = await podmanOnPath(boxCommandEnv(this.options.daemonEnv).PATH).catch(() => false);
    const [info, line, target] = await Promise.all([
      onPath ? this.podmanInfo() : Promise.resolve(null),
      this.options.image.read().catch(() => null),
      // The list's read of an own Containerfile (cached), never the full read a build makes.
      this.options.image.target(true).catch(() => ({ ok: false as const })),
    ]);
    const facts: HostFacts = {
      podman: { onPath, info },
      image: { present: line?.present ?? null, building: line?.job?.state === "running", buildable: target.ok },
    };
    this.open = setupCloses(hostLines(facts)) ? null : { facts, at };
    return facts;
  }

  private async podmanInfo() {
    const result = await this.options.command.podman(PODMAN_INFO_ARGV, PODMAN_INFO_LIMITS).catch(() => null);
    return result?.ok && result.code === 0 ? podmanInfo(result.stdout) : null;
  }

  private async git(): Promise<SetupFacts["git"]> {
    const set = (answer: { value: string | null } | null) => (answer === null ? null : !!answer.value);
    const [name, email] = await Promise.all([
      this.options.command.gitGlobal("user.name").catch(() => null),
      this.options.command.gitGlobal("user.email").catch(() => null),
    ]);
    return { name: set(name), email: set(email) };
  }
}

const NO_HOST_FACTS: HostFacts = Object.freeze({
  podman: { onPath: false, info: null },
  image: { present: null, building: false, buildable: false },
});

async function readProviders(paseo: PaseoCalls): Promise<ProviderFact[] | null> {
  try {
    return providerFacts((await paseo.providers.snapshot()).entries);
  } catch {
    return null;
  }
}

async function readAgentTools(paseo: PaseoCalls): Promise<AgentToolsConfig | null> {
  try {
    return agentToolsConfig((await paseo.config.get()).config);
  } catch {
    return null;
  }
}
