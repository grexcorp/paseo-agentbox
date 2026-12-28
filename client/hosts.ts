import type { PluginClientContext } from "@getpaseo/plugin/client";
import type { Resources } from "../shared/resources";
import { resourcesRpc } from "../shared/rpc";

/*
 * How a screen that shows several hosts asks this plugin on each of them (invariant B50). Paseo's app runs the plugin once
 * for each connected host, all in one JavaScript realm, and gives each the calls of its own host alone. So each says in one
 * place of that realm how its host is asked, and the app asks every host itself: the plugin tells no host of another. Two
 * hosts may have two versions of the plugin, so what is said here only grows, and who asks checks the answer.
 */

/** What the plugin of one host has to say for it. */
interface Voice {
  /** The host's ID as the app has it (`useHosts`). */
  id(): Promise<string>;
  /** The answer of `agentbox.resources`, in the form that host's version of the plugin gives it. */
  resources(): Promise<unknown>;
  /** Opens that host's Boxes tab. */
  openBoxes(): void;
}

/** How long a host may take to answer; the screen says then that it can't be read, and asks again. */
export const ANSWER_MS = 10_000;

/** What `ask` answers; throws what it throws, or when it takes longer than `ms`. */
export async function inTime<T>(ask: () => Promise<T>, ms = ANSWER_MS): Promise<T> {
  let end: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, fail) => {
    end = setTimeout(() => fail(new Error("no answer in time")), ms);
  });
  return Promise.race([ask(), late]).finally(() => clearTimeout(end));
}

const PLACE = Symbol.for("paseo-agentbox.hosts");
const voices = (): Set<Voice> => ((globalThis as { [PLACE]?: Set<Voice> })[PLACE] ??= new Set());

/**
 * Has this host be asked from a screen of another one, for as long as the app keeps the plugin; `openBoxes` opens its Boxes
 * tab. Answers what ends it.
 */
export function speakForHost(client: Pick<PluginClientContext, "rpc" | "paseo">, openBoxes: () => void): () => void {
  let id: Promise<string> | null = null;
  // Asked again after an error: Paseo tells a plugin its host only on its surfaces.
  const ask = () =>
    inTime(async () => (await client.paseo.hosts.list()).self.serverId).catch((error: unknown) => {
      id = null;
      throw error;
    });
  const voice: Voice = {
    id: () => (id ??= ask()),
    resources: () => client.rpc(resourcesRpc, {}),
    openBoxes,
  };
  voices().add(voice);
  // Asked at once, while the app is connected with it: one that says it only later might be any host by then.
  voice.id().catch(() => undefined);
  return () => void voices().delete(voice);
}

/**
 * Who speaks for the host `id`, the last one that began to; null when nobody does. Throws when one could not say who it
 * is, as it may be the one.
 */
async function voiceOf(id: string): Promise<Voice | null> {
  const failures: unknown[] = [];
  const asked = [...voices()].reverse().map(async (voice) => {
    const its = await voice.id().catch((error: unknown) => {
      failures.push(error);
      throw error;
    });
    if (its !== id) throw new Error("another host's");
    return voice;
  });
  // One that says nothing keeps nobody waiting for another that is there.
  return Promise.any(asked).catch(() => {
    if (failures.length > 0) throw failures[0];
    return null;
  });
}

/**
 * What the host `id` and its boxes use, asked of the plugin there; `missing` when none that can be asked runs there,
 * `version` when its answer is another version's. Throws what asking threw, or when the answer takes too long.
 */
export async function resourcesOf(id: string): Promise<Resources | "missing" | "version"> {
  const voice = await voiceOf(id);
  if (voice === null) return "missing";
  const answer = resourcesRpc.output.safeParse(await inTime(() => voice.resources()));
  return answer.success ? answer.data : "version";
}

/** Opens the Boxes tab of the host `id`; does nothing when the plugin is gone there. */
export const openBoxesOf = async (id: string): Promise<void> => (await voiceOf(id).catch(() => null))?.openBoxes();
