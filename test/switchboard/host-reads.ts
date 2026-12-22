// The part's reads on the one fake Paseo host, for the tests of the part's modules that take `Reads`: Paseo's calls
// as the part's handlers get them (through `PluginStop.host`), the settings document as the part registers it, and
// Paseo's CLI through the in-process fake. A test sets up what Paseo has in the host and the CLI fake, and switches a
// call there, instead of answering a read itself.
import type { TestContext } from "node:test";
import { PaseoCli } from "../../server/paseo-cli";
import { Lifetime } from "../../server/lifetime";
import type { PaseoCalls, PluginStop } from "../../server/stop";
import { DEFAULT_LIMITS } from "../../server/switchboard/limits";
import { createReads, type Reads, type ReadsModule } from "../../server/switchboard/reads";
import { requestReads, type RequestReads } from "../../server/switchboard/request-decision";
import { tokenStatusRpc } from "../../shared/switchboard/rpc";
import { settingsDefinition } from "../../shared/switchboard/settings";
import { createHost, type Host } from "../fake-host";
import { fakePaseo, type FakePaseo } from "./fake-paseo";
import { hostProfile } from "../../server/host-profile";

/** Paseo as the part's handlers get it from the fake host: through `PluginStop.host`. */
export async function paseoOf(host: Host, stop: PluginStop): Promise<PaseoCalls> {
  let paseo!: PaseoCalls;
  stop.host(host.server).handle(tokenStatusRpc, (_input, context) => {
    paseo = context.paseo;
    return { set: false, usable: false };
  });
  await host.rpc(tokenStatusRpc.name, {});
  return paseo;
}

export interface HostReads {
  /** The fake Paseo host the reads call. */
  host: Host;
  /** The in-process fake of Paseo's CLI the schedule list runs. */
  cli: FakePaseo;
  /** Paseo's calls as a hook or RPC handler of the part gets them. */
  paseo: PaseoCalls;
  /** The reads module, under the part's default limits. */
  module: ReadsModule;
  /** The reads with `paseo`. */
  reads: Reads;
  /** The same reads as a request's, which only its decisions open (`requestContext`). */
  request: RequestReads;
}

/**
 * The part's reads on a fake host (a new one unless given), its settings document registered; the lifetime behind
 * them ends with the test.
 */
export async function hostReads(t: TestContext, host: Host = createHost()): Promise<HostReads> {
  const stop = new Lifetime();
  t.after(() => stop.end());
  const cli = fakePaseo(() => new Date().toISOString());
  const paseo = await paseoOf(host, stop);
  const module = createReads({
    settings: stop.host(host.server).registerSettings(settingsDefinition),
    cli: new PaseoCli({ lifetime: stop, profile: hostProfile({}), env: {}, runner: cli.runner }),
    limits: DEFAULT_LIMITS,
    time: stop,
  });
  return { host, cli, paseo, module, reads: module.on(paseo), request: requestReads(module)(paseo) };
}
