import { useCallback, useState, type ReactElement } from "react";
import type { PluginTheme } from "@getpaseo/plugin";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { copyText, useToast } from "@getpaseo/plugin/client/ui";
import { proxyCaRpc, type ProxyCaStatus } from "../shared/rpc";
import { messageOf } from "../shared/one-line";
import { dayOf, proxyCaLine } from "./connection-state";
import { RowMore, type RowLine, type RowNote } from "./list";
import { showAnew } from "./read-again";
import { Button, Facts, type Fact } from "./visuals";

/** The proxy's CA as the plugin holds it, for what reads it again. */
export const PROXY_CA_KEY = ["agentbox", "proxy-ca"];
const caKey = (proxyUrl: string, caFile: string) => [...PROXY_CA_KEY, proxyUrl, caFile];

/** Fetched without TLS, the CA is as open to a swap on the way as the session token. */
const PLAIN_HTTP =
  "Fetched over http://, so it can be swapped in transit, like the session token. Use this only in a private network.";

/** The Proxy CA's row in the settings list: its quiet line, what happened to it, and what it opens. */
export interface ProxyCaRow {
  line: RowLine;
  notes: RowNote[];
  part: ReactElement;
}

export interface ProxyCaView {
  /** The proxy at this address has answered before: the plugin holds the CA it gave. */
  worked: boolean;
  /** Why the plugin's last check of the proxy failed; null where it did not, or none is made. */
  error: string | null;
  /** `said`: the status row says already that the proxy does not answer (`proxyCaLine`). */
  row(said: boolean): ProxyCaRow;
}

/**
 * The proxy CA for its row: where launches get it from, its fingerprint and expiry as label and value, and fetching it
 * again. `locked` holds the actions back, such as while the settings are saved.
 */
export function useProxyCaRows(proxyUrl: string, caFile: string, theme: PluginTheme, locked: boolean): ProxyCaView {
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
        // What became of it stands in the row, also a check that failed.
        await showAnew(queryClient, caKey(proxyUrl, caFile), () => invoke(input));
      } catch (error) {
        toast.error(messageOf(error));
      } finally {
        setBusy(false);
      }
    },
    [invoke, queryClient, toast, proxyUrl, caFile],
  );

  const ca = status.data;
  const fetched = ca?.mode === "fetched";
  const row = (said: boolean): ProxyCaRow => {
    const read = ca ?? (status.isError ? null : undefined);
    const explained = [...(ca?.plainHttp ? [PLAIN_HTTP] : []), ...(ca?.error && !said ? [ca.error] : [])];
    return {
      line: busy ? { state: { word: "Fetching…", dot: "busy" } } : proxyCaLine(read, said),
      notes: ca?.changed
        ? [
            {
              key: "changed",
              tone: "warning",
              text: `The proxy's CA changed on ${dayOf(ca.changed.at)}. If nobody renewed the proxy's certificate, check the proxy before you trust it. Before: ${ca.changed.previous}`,
              onDismiss: () => void call({ dismissChange: true }),
            },
          ]
        : [],
      part: (
        <RowMore
          notes={explained}
          actions={
            ca === undefined || ca.mode === "configured"
              ? []
              : [
                  {
                    label: fetched ? "Fetch Again" : "Fetch",
                    disabled: busy || locked,
                    onPress: () => void call({ refresh: true }),
                  },
                ]
          }
          theme={theme}
        >
          <Facts facts={ca === undefined ? [] : caFacts(ca, copyFingerprint, theme)} theme={theme} />
        </RowMore>
      ),
    };
  };
  return { worked: fetched, error: ca?.error ?? null, row };

  function copyFingerprint(fingerprint: string) {
    void copyText(fingerprint).then(
      () => toast.show("Fingerprint copied"),
      () => toast.error("The fingerprint couldn't be copied. Select it instead."),
    );
  }
}

/** What is known of the CA, each as its label and its value; what is not known has no line. */
function caFacts(ca: ProxyCaStatus, copy: (fingerprint: string) => void, theme: PluginTheme): Fact[] {
  const { fingerprint, path } = ca;
  const fetched = ca.mode === "fetched";
  return [
    ...(fetched
      ? [
          { label: "Valid until", value: dayOf(ca.validTo) },
          { label: "Checked", value: dayOf(ca.fetchedAt) },
        ]
      : []),
    ...(fingerprint === null
      ? []
      : [
          {
            label: "Fingerprint",
            value: fingerprint,
            action: <Button size="small" label="Copy" icon="Copy" onPress={() => copy(fingerprint)} theme={theme} />,
          },
        ]),
    ...(path === null ? [] : [{ label: "File", value: path }]),
  ];
}
