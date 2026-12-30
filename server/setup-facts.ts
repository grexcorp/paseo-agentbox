import { readFile } from "node:fs/promises";
import { boxCommandEnv, ProgramAnswer, type BoxCommand, type RunLimits } from "./box-command";
import type { BoxImage } from "./boxes";
import { agentToolsConfig } from "../shared/paseo-config.mjs";
import { PODMAN_FROM, PODMAN_SOURCES, type PodmanSource } from "../shared/setup-checklist";
import type { ChosenGit } from "../shared/git-identity";
import { gitIdentityOf } from "./git-identity";
import { PODMAN_INFO_ARGV, podmanInfo, podmanOnPath } from "./podman-boxes";
import type {
  AgentToolsConfig,
  Late,
  PodmanInfo,
  ProviderFact,
  Refused,
  SetupFacts,
  StartFacts,
  StartRead,
} from "./setup-checklist";
import { SharedRead } from "./shared-read";
import type { PaseoCalls } from "./stop";
import { logLine, type LogText } from "./log-text";

/*
 * The setup checklist's readers (S5, "Setup checklist"): they fill `SetupFacts` from the host, Paseo and the plugin's
 * own state, and change nothing; only the checklist (`SetupChecklist` in server/setup-checklist.ts) reads through them.
 * `startRead` reads only what the lines that close starts need, as each start of the launch hooks asks; `facts` reads
 * everything for the tab. Every read that fails is a fact of its own ("could not be
 * read"), never a throw.
 */

/**
 * How long a Podman and image that close no start are taken as read for the starts that follow, so not each start asks
 * Podman; a read that closes starts is read again at the next start.
 */
export const HOST_FACTS_MS = 30_000;

const PODMAN_INFO_LIMITS: RunLimits = Object.freeze({
  timeoutMs: 10_000,
  maxBytes: 256 * 1024,
  whenOver: "fail",
  stderr: false,
});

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

const osRelease = () => readFile("/etc/os-release", "utf8");

const OS_ID = /^ID=(["']?)([a-z0-9.]+)\1\s*$/m;
const OS_VERSION = /^VERSION_ID=(["']?)([a-z0-9.]+)\1\s*$/m;

/**
 * The distribution whose packages have Podman and a pasta the boxes take (`PODMAN_FROM`), by `/etc/os-release`'s text;
 * null for every other, also one made from these, an older one or one that names no version. Pure.
 */
export function podmanSource(text: string): PodmanSource | null {
  const id = PODMAN_SOURCES.find((source) => source === OS_ID.exec(text)?.[2]);
  if (id === undefined) return null;
  const { least } = PODMAN_FROM[id];
  return least === null || Number(OS_VERSION.exec(text)?.[2]) >= least ? id : null;
}

export interface SetupReaderOptions {
  daemonEnv: NodeJS.ProcessEnv;
  command: Pick<BoxCommand, "podman" | "gitGlobal">;
  image: Pick<BoxImage, "read" | "buildable">;
  /** Infisical, the proxy and "block on failure" as the plugin has them now. */
  connection: () => Pick<SetupFacts, "vault" | "infisical" | "proxy" | "blockOnFailure">;
  now: () => number;
  /** The Git name and e-mail chosen for the boxes; null while that can't be read. Never rejects. */
  git: () => Promise<ChosenGit | null>;
  /** The text of `/etc/os-release`; read there by default. */
  osRelease?: () => Promise<string>;
  /** The daemon user's group names; by default from the process and `/etc/group`. */
  groups?: () => Promise<readonly string[] | null>;
  /** Whether Paseo runs in box mode (`BoxModeSetup.on`). */
  inBoxMode: () => boolean;
  /** The box mode line's facts (`server/box-mode-setup.ts`). */
  boxMode: (paseo: PaseoCalls) => Promise<SetupFacts["boxMode"]>;
  /** Box mode's facts while it is on, null off: read at each start (`BoxModeSetup.onFacts`). */
  boxModeOn: () => Promise<StartFacts["boxMode"]>;
  /** Whether the lines of Podman and the image close starts (the checklist's judges), so the read is not kept. */
  hostCloses: (facts: HostFacts) => boolean;
  /** The daemon log: a program the program check refused is named there with its path, as its line says. */
  log: (line: LogText) => void;
}

export type HostFacts = Pick<SetupFacts, "podman" | "image">;

/** The image while Podman has not said anything of it yet. */
const IMAGE_LATE: HostFacts["image"] = Object.freeze({
  present: null,
  building: false,
  askFirst: false,
  buildable: "late",
});

/** Reads the checklist's facts; never throws. */
export class SetupReader {
  private readonly hostRead: SharedRead<HostFacts>;
  /** The last host read whose lines close no start, with when it was read. */
  private open: { facts: HostFacts; at: number } | null = null;
  /** What the host read under way has answered so far. */
  private arrived: Partial<HostFacts["podman"]> & { image?: HostFacts["image"] } = {};

  constructor(private readonly options: SetupReaderOptions) {
    this.hostRead = new SharedRead(() => this.readHost());
  }

  /**
   * Reads the facts of the lines that may close every start (`startLines`); Podman and the image as last read while that
   * read closes nothing and is fresh, or read anew with `fresh` (the tab, so a build shows at once).
   */
  startRead(paseo: PaseoCalls, fresh = false): StartRead {
    let others: Omit<StartFacts, keyof HostFacts> | null = null;
    const rest = Promise.all([readProviders(paseo), readAgentTools(paseo), this.options.boxModeOn()]).then(
      ([providers, agentTools, boxMode]) =>
        (others = { providers, inBoxMode: this.options.inBoxMode(), agentTools, boxMode }),
    );
    return {
      facts: Promise.all([rest, this.hostFacts(fresh)]).then(([known, host]) => ({ ...known, ...host })),
      soFar: () => {
        const { onPath, info = "late", image = IMAGE_LATE } = this.arrived;
        return others === null || onPath === undefined ? null : { ...others, podman: { onPath, info }, image };
      },
    };
  }

  /** Every fact of the checklist, for the tab. */
  async facts(paseo: PaseoCalls): Promise<SetupFacts> {
    const [start, groups, git, podmanFrom, boxMode] = await Promise.all([
      this.startRead(paseo, true).facts,
      (this.options.groups ?? daemonGroups)().catch(() => null),
      this.git(),
      (this.options.osRelease ?? osRelease)().then(podmanSource, () => null),
      this.options.boxMode(paseo),
    ]);
    // The line's own facts, read once more for the tab, stand over the start's (the same while box mode is on).
    return { ...start, ...this.options.connection(), groups, git, podmanFrom, boxMode };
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
    const arrived: SetupReader["arrived"] = {};
    this.arrived = arrived;
    const onPath = await podmanOnPath(boxCommandEnv(this.options.daemonEnv).PATH).catch(() => false);
    arrived.onPath = onPath;
    const [info, image] = await Promise.all([
      (onPath ? this.podmanInfo() : Promise.resolve(null)).then((info) => (arrived.info = info)),
      this.image().then((image) => (arrived.image = image)),
    ]);
    const facts: HostFacts = { podman: { onPath, info }, image };
    this.open = this.options.hostCloses(facts) ? null : { facts, at };
    return facts;
  }

  private async image(): Promise<HostFacts["image"]> {
    const { image } = this.options;
    const [line, buildable] = await Promise.all([
      image.read().catch(() => null),
      // The list's read of an own Containerfile (cached), never the full read a build makes.
      image.buildable().catch(() => false),
    ]);
    return {
      present: line?.present ?? null,
      building: line?.job?.state === "running",
      askFirst: line?.askFirst === true,
      buildable,
    };
  }

  private async podmanInfo(): Promise<PodmanInfo | Refused | Late | null> {
    const result = await this.options.command.podman(PODMAN_INFO_ARGV, PODMAN_INFO_LIMITS).catch(() => null);
    if (result === null) return null;
    if (!result.ok && result.kind === "timeout") return "late";
    return ProgramAnswer.ofRun(result).read({
      refused: (reason) => this.refused(logLine`setup check: podman info: ${reason}`),
      failed: () => null,
      answer: ({ code, stdout }) => (code === 0 ? podmanInfo(stdout) : null),
    });
  }

  private async git(): Promise<SetupFacts["git"]> {
    const set = (answer: ProgramAnswer<string | null> | null) =>
      answer?.read({
        refused: (reason) => this.refused(logLine`setup check: git config: ${reason}`),
        failed: () => null,
        answer: (value) => !!value,
      }) ?? null;
    const chosen = await this.options.git();
    const [name, email] = await Promise.all([
      gitIdentityOf("name", chosen, this.options.command).catch(() => null),
      gitIdentityOf("email", chosen, this.options.command).catch(() => null),
    ]);
    return { name: set(name), email: set(email) };
  }

  /** A fact whose program the program check refused, with the log's `line` that names it. */
  private refused(line: LogText): Refused {
    this.options.log(line);
    return "refused";
  }
}

export async function readProviders(paseo: PaseoCalls): Promise<ProviderFact[] | null> {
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
