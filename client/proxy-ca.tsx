import { useCallback, useState, type ReactElement } from "react";
import type { PluginTheme } from "@getpaseo/plugin";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsRow, useToast } from "@getpaseo/plugin/client/ui";
import { proxyCaRpc, type ProxyCaStatus } from "../shared/rpc";
import { messageOf } from "../shared/one-line";
import { date as dateOf } from "./clock";
import { LearnMore, Prose, StatusPill } from "./visuals";

const caKey = (proxyUrl: string, caFile: string) => ["agentbox", "proxy-ca", proxyUrl, caFile];

function date(iso: string | null): string {
  return iso ? dateOf(Date.parse(iso)) : "unknown";
}

/**
 * Rows for the proxy CA: where launches get it from, its fingerprint and expiry, and changes.
 * Returned as a list for the caller's card, so the card draws its dividers between them.
 * `locked` holds the actions back, such as while the settings are saved. A failed fetch is a sentence with a pill, its
 * raw message behind Details, as the page's other failures are.
 */
export function useProxyCaRows(proxyUrl: string, caFile: string, theme: PluginTheme, locked = false): ReactElement[] {
  const invoke = useRpc(proxyCaRpc);
  const queryClient = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const status = useQuery({
    queryKey: caKey(proxyUrl, caFile),
    queryFn: () => invoke({}),
    enabled: !!proxyUrl,
    // The server fetches in the background after a change; look again until it has the CA.
    refetchInterval: (query) => (query.state.data?.mode === "missing" ? 5_000 : 60_000),
  });

  const call = useCallback(
    async (input: { refresh?: boolean; dismissChange?: boolean }) => {
      setBusy(true);
      try {
        const next = await invoke(input);
        queryClient.setQueryData(caKey(proxyUrl, caFile), next);
        if (input.refresh && next.error) toast.error(next.error);
      } catch (error) {
        toast.error(messageOf(error));
      } finally {
        setBusy(false);
      }
    },
    [invoke, queryClient, toast, proxyUrl, caFile],
  );

  if (!proxyUrl) return [];
  const s: ProxyCaStatus | undefined = status.data;
  if (!s) return [<SettingsRow key="ca" label="Proxy CA" hint="Loading…" />];
  if (s.mode === "configured") {
    return [<SettingsRow key="ca" label="Proxy CA" hint={`Launches get the file set under Advanced: ${s.path}`} />];
  }
  const plain = s.plainHttp
    ? " Fetched over http://, so it can be swapped in transit, like the session token. Use this only in a private network."
    : "";
  return [
    s.mode === "fetched" ? (
      <SettingsAction
        key="ca"
        label="Proxy CA"
        hint={`Fetched from the proxy, valid until ${date(s.validTo)}, checked ${date(s.fetchedAt)}.${plain}\n${s.fingerprint}\n${s.path}`}
        actionLabel={busy ? "Fetching…" : "Fetch Again"}
        disabled={busy || locked}
        onPress={() => void call({ refresh: true })}
      />
    ) : (
      <SettingsAction
        key="ca"
        label="Proxy CA"
        hint={`Not fetched yet. Launches get no CA file until it is.${plain}`}
        actionLabel={busy ? "Fetching…" : "Fetch"}
        disabled={busy || locked}
        onPress={() => void call({ refresh: true })}
      />
    ),
    ...(s.error
      ? [
          <SettingsRow
            key="ca-failed"
            label="The proxy gave no CA"
            hint={
              s.mode === "fetched"
                ? "The last check failed. Launches keep the CA fetched before; check the proxy URL."
                : "Check the proxy URL, then fetch it again."
            }
          >
            <StatusPill tone="danger" label="Failed" theme={theme} />
          </SettingsRow>,
          <LearnMore key="ca-failed-details" theme={theme}>
            <Prose lines={[s.error]} theme={theme} />
          </LearnMore>,
        ]
      : []),
    ...(s.changed
      ? [
          <SettingsAction
            key="ca-changed"
            label="The proxy's CA changed"
            hint={`On ${date(s.changed.at)}. Before: ${s.changed.previous}. If nobody renewed the proxy's certificate, check the proxy before you trust it.`}
            error="New CA"
            actionLabel="Dismiss"
            disabled={busy || locked}
            onPress={() => void call({ dismissChange: true })}
          />,
        ]
      : []),
  ];
}
