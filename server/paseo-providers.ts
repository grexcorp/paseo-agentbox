import { BUILT_IN_PROVIDERS, builtInProviderOf, parseConfig, providerEntries } from "../shared/paseo-config.mjs";
import { paseoConfigText } from "./paseo-worktrees";

/**
 * Whether the provider `id` runs Claude Code: Paseo's own, or one of its `config.json` that extends it. The file is
 * read only for a provider Paseo does not bring. Throws when it cannot be read or holds no JSON object.
 */
export async function runsClaude(daemonEnv: NodeJS.ProcessEnv, id: string): Promise<boolean> {
  if (BUILT_IN_PROVIDERS.includes(id)) return id === "claude";
  const text = await paseoConfigText(daemonEnv);
  if (text === null) return false;
  const config = parseConfig(text);
  if (config === null) throw new Error("not a JSON object");
  return builtInProviderOf(providerEntries(config), id) === "claude";
}
