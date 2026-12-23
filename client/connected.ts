import type { PluginClientContext } from "@getpaseo/plugin/client";
import { connectedSubscription } from "../shared/rpc";

/**
 * Tells the plugin on the host that an app is connected, which brings it Paseo's calls (`connectedSubscription`): as the
 * app loads the plugin, also anew once the plugin has restarted, and again after each reconnect, as Paseo subscribes
 * again then. A host that refuses it knows Paseo from the first hook or RPC on. Answers what ends it.
 */
export function sayConnected(client: Pick<PluginClientContext, "subscribe">): () => void {
  const held = client.subscribe(connectedSubscription, {}, () => undefined);
  held.ready.catch(() => undefined);
  return () => held();
}
