// The Switchboard part, moved into this plugin: scheduled runs (stage 1), messages between projects
// (stage 2) and schedules set by agents (stage 3). `createPlugin` starts it once, after the vault's own
// hooks, and awaits its `close()` in the stop. It reaches Paseo only through the plugin's `PluginHost`
// (and the `PaseoCalls` its handlers get), files only through the plugin's `DataFolder` and Paseo's CLI
// only through the plugin's one `PaseoCli`. While the messages document's `activeIn` is not
// `agent-vault`, Switchboard still does the job and the part acts on nothing.
import { settingsDefinition } from "../../shared/switchboard/settings";
import type { DataFolder } from "../data-dir";
import type { PaseoCli } from "../paseo-cli";
import type { PluginHost, StopState } from "../stop";
import { SwitchboardKeys } from "./keys";
import type { Limits } from "./limits";
import { partText } from "./texts";

export interface SwitchboardDeps {
  /** The plugin's data folder; the part's keys are in its `switchboard/`. */
  data: DataFolder;
  /** The plugin's stop, for background work. */
  stop: StopState;
  /** The one runner of Paseo's CLI. */
  cli: PaseoCli;
  /** The clock. */
  now: () => Date;
  /** The plugin's log; the part's lines are built in `texts.ts`. */
  log: (line: string) => void;
  /** The daemon's environment. */
  env: NodeJS.ProcessEnv;
  /** Any of the part's limits (`limits.ts`); replaceable for tests. */
  limits?: Partial<Limits>;
}

export interface Switchboard {
  /** Ends the part's work; the plugin's stop awaits it. Never rejects. */
  close(): Promise<void>;
}

export function createSwitchboard(host: PluginHost, deps: SwitchboardDeps): Switchboard {
  // Paseo serves the document to the settings screens; the part only reads it.
  host.registerSettings(settingsDefinition);
  // The keys, or null when the private folder cannot be used: then the part stays off until the next
  // start, as Switchboard's stages 2 and 3 did without their store.
  const keys: Promise<SwitchboardKeys | null> = SwitchboardKeys.open(deps.data).catch((error: unknown) => {
    deps.log(partText.keysUnusable(error));
    return null;
  });
  return {
    async close() {
      // A first start writes the secret; it lands before the stop is over, or not at all.
      await keys;
    },
  };
}
