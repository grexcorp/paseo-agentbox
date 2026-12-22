// The Switchboard part's harness: `startPart` starts the part on the one fake Paseo host (test/fake-host.ts) as
// `createPlugin` does: through a `Lifetime` and its `host`, with a data folder and the one runner of Paseo's CLI.
import { join, basename } from "node:path";
import type { TestContext } from "node:test";
import { DataFolder } from "../../server/data-dir";
import type { GroupRunner } from "../../server/child-run";
import { PaseoCli } from "../../server/paseo-cli";
import { Lifetime } from "../../server/lifetime";
import { REAL_CLOCK, type Clock } from "../../server/time";
import { createSwitchboard, type SwitchboardDeps } from "../../server/switchboard/index";
import { SwitchboardKeys, type KeyCheck } from "../../server/switchboard/keys";
import { createHost, type Host } from "../fake-host";
import { boundChecked } from "../harness";
import { fakePaseo } from "./fake-paseo";
import { hostProfile } from "../../server/host-profile";

export * from "../fake-host";
/** A change's check that allows it: for tests about the keys' files, not about the decision a change rests on. */
export const allowed: KeyCheck = async () => undefined;

/** A change of the keys that waits in their queue. */
export type KeyChange = "setTokenHash";

/**
 * Spies on a started part's keys until the test ends: each write of its data folder (`writeTogether`, by file names)
 * goes to `onWrite` before it begins, where a test may hold it; each change of the keys goes to `onQueued` once it is
 * queued, before its turn comes, so a test may act while it waits there.
 */
export function spyKeys(
  t: TestContext,
  part: { data: DataFolder },
  spy: { onWrite?(names: string[]): Promise<void> | void; onQueued?(change: KeyChange): Promise<void> | void },
): void {
  const write = part.data.writeTogether.bind(part.data);
  part.data.writeTogether = async (files) => {
    await spy.onWrite?.(files.map((f) => basename(f.path)));
    return write(files);
  };
  for (const method of ["setTokenHash"] as const) {
    const change = SwitchboardKeys.prototype[method] as (...args: unknown[]) => Promise<void>;
    Object.assign(SwitchboardKeys.prototype, {
      async [method](this: SwitchboardKeys, ...args: unknown[]) {
        const done = change.apply(this, args);
        // A change refused while `onQueued` runs is no unhandled rejection: its caller still gets the refusal.
        done.catch(() => undefined);
        await spy.onQueued?.(method);
        return done;
      },
    });
    t.after(() => Object.assign(SwitchboardKeys.prototype, { [method]: change }));
  }
}

/** What `startPart` starts the part with; every field has a default. */
export interface PartOptions {
  /** The messages document stored before the start. */
  settings?: unknown;
  /** The daemon's environment; by default only `PASEO_HOME`, the host's folder. */
  env?: NodeJS.ProcessEnv;
  /**
   * The runner of Paseo's CLI: by default a new in-process fake (`fakePaseo` in `test/switchboard/fake-paseo.ts`),
   * answering as Paseo with no schedules; `runInGroup` only for a test about a started program.
   */
  runner?: GroupRunner;
  /** Any other of the part's deps. */
  deps?: Partial<Omit<SwitchboardDeps, "data" | "stop" | "cli">>;
  /**
   * The clock the plugin's lifetime runs on, and with it the part: the real one by default (`wallAt` for a set wall
   * clock).
   */
  time?: Clock;
  /** Fills the data folder (`<host folder>/data`, not made yet) before the start. */
  seed?: (dataDir: string) => void;
  /** The fake host to start on, as a new plugin process on the same host and data; a new one by default. */
  host?: Host;
}

/**
 * The real clock with the wall clock `wall`: time limits run as in production, the part reads its dates from `wall`.
 */
export function wallAt(wall: () => Date): Clock {
  return { now: REAL_CLOCK.now, timer: REAL_CLOCK.timer, wall };
}

/** The part started on a fake host, and how to stop it as the plugin's stop does. */
export interface StartedPart {
  host: Host;
  /** The plugin's lifetime the part was started under. */
  stop: Lifetime;
  /** The one runner of Paseo's CLI the part got. */
  cli: PaseoCli;
  /** The part's data folder: `<host folder>/data`. */
  data: DataFolder;
  part: ReturnType<typeof createSwitchboard>;
  /** Stops as the plugin does: the stop begins, the part closes, the stop is over. Safe to call twice. */
  close(): Promise<void>;
}

/**
 * Starts the part as `createPlugin` does: a `Lifetime` on the test's clock, its `host` over the fake server, a data
 * folder and a `PaseoCli` under that stop, then `createSwitchboard`. The test stops it when it ends.
 */
export async function startPart(t: TestContext, options: PartOptions = {}): Promise<StartedPart> {
  const started = await openPart(options);
  t.after(started.close);
  return started;
}

/**
 * `startPart` without a test to stop it: for a test that starts one per generated case. Within one test,
 * close each before opening the next.
 */
export async function openPart(options: PartOptions = {}): Promise<StartedPart> {
  const host = options.host ?? createHost();
  if (options.settings !== undefined) await host.setSettings(options.settings);
  const clock = options.time ?? REAL_CLOCK;
  const stop = new Lifetime({ clock, log: boundChecked((line) => host.logs.push(line)) });
  options.seed?.(join(host.dir, "data"));
  const data = new DataFolder(join(host.dir, "data"), stop);
  const env = options.env ?? { PASEO_HOME: host.dir };
  const runner = options.runner ?? fakePaseo(() => clock.wall().toISOString()).runner;
  const cli = new PaseoCli({ lifetime: stop, profile: hostProfile({}), env, runner });
  const part = createSwitchboard(stop.host(host.server), {
    data,
    stop,
    cli,
    log: (line) => host.logs.push(line),
    ...options.deps,
  });
  let closing: Promise<void> | null = null;
  const close = () =>
    (closing ??= (async () => {
      stop.begin();
      await stop.idle();
      try {
        await part.close();
      } finally {
        await stop.end();
      }
    })());
  return { host, stop, cli, data, part, close };
}
