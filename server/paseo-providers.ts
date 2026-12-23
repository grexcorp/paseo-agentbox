import { BUILT_IN_PROVIDERS, builtInProviderOf, parseConfig, providerEntries } from "../shared/paseo-config.mjs";
import { paseoConfigText } from "./paseo-worktrees";

/**
 * Whether the provider `id` runs Claude Code: Paseo's own, or one of its `config.json` that extends it. The file is
 * read only for a provider Paseo does not bring. Throws when it cannot be read.
 */
export async function runsClaude(daemonEnv: NodeJS.ProcessEnv, id: string): Promise<boolean> {
  if (BUILT_IN_PROVIDERS.includes(id)) return id === "claude";
  const text = await paseoConfigText(daemonEnv);
  const config = text === null ? null : parseConfig(text);
  return config !== null && builtInProviderOf(providerEntries(config), id) === "claude";
}
