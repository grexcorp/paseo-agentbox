import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import type { PluginTheme } from "@getpaseo/plugin";
import { SettingsAction, SettingsRow } from "@getpaseo/plugin/client/ui";
import { testConnectionRpc, type ConnectionTestResult } from "../shared/rpc";
import { CATALOG_KEY, CONNECTION_TEST_KEY } from "./keys";
import { messageOf } from "../shared/one-line";
import { credentialsStored, testPassed, testView } from "./connection-state";
import { useVaultSettings } from "./settings-store";
import { testedSettings, type Settings } from "../shared/settings";
import { LearnMore, Prose, StatusPill } from "./visuals";

/**
 * Runs the server's connection test; the last result is shared between screens, with the settings it ran with
 * (`ranWith`). `settings` are the saved settings it is judged against (`connectionState`, `testView`).
 */
export function useConnectionTest() {
  const queryClient = useQueryClient();
  const invoke = useRpc(testConnectionRpc);
  const settings = useVaultSettings();
  const values = settings.status === "ready" ? ((settings.values as Settings | undefined) ?? null) : null;
  // The saved settings as of the last render, for a test the plugin could not answer.
  const latest = useRef(values);
  useEffect(() => {
    latest.current = values;
  }, [values]);
  const [running, setRunning] = useState(false);
  const last = useQuery<ConnectionTestResult | null>({
    queryKey: CONNECTION_TEST_KEY,
    queryFn: () => null,
    staleTime: Infinity,
    enabled: false,
    initialData: null,
  });

  const run = useCallback(async (): Promise<ConnectionTestResult | null> => {
    const started = latest.current;
    if (started === null) return null;
    setRunning(true);
    try {
      const result = await invoke({});
      queryClient.setQueryData(CONNECTION_TEST_KEY, result);
      if (testPassed(result)) void queryClient.invalidateQueries({ queryKey: CATALOG_KEY });
      return result;
    } catch (error) {
      const failed: ConnectionTestResult = {
        ok: false,
        ranAt: new Date().toISOString(),
        steps: [{ id: "run", label: "Test", status: "failed", detail: messageOf(error) }],
        // The saved settings as the call ended, which a save just before the run (the identity form's) has reached.
        ranWith: testedSettings(latest.current ?? started),
      };
      queryClient.setQueryData(CONNECTION_TEST_KEY, failed);
      return failed;
    } finally {
      setRunning(false);
    }
  }, [invoke, queryClient]);

  /** After a new client ID and secret were stored, with the settings as saved then. */
  const stored = useCallback(
    (saved: Settings) => credentialsStored(queryClient, saved, () => void run()),
    [queryClient, run],
  );

  return { run, running, stored, result: last.data ?? null, settings: values };
}

/**
 * The test as rows for the caller's card: the Test button, then one line per step of the last run (`testView`, from
 * the same last test as the page's status pill), each with its pill; a failed step's raw message stands behind
 * Details under it. Returned as a list, so the card draws its dividers between them.
 */
export function connectionTestRows(test: ReturnType<typeof useConnectionTest>, theme: PluginTheme, unsaved = false) {
  const { result, settings, running, run } = test;
  const view = testView(result, settings, running, unsaved);
  return [
    <SettingsAction
      key="test"
      label="Test the connection"
      hint={view.hint}
      actionLabel={running ? "Testing…" : "Test"}
      disabled={view.disabled}
      onPress={() => void run()}
    />,
    ...view.steps.flatMap((step) => [
      <SettingsRow key={step.key} label={step.label} hint={step.hint}>
        <StatusPill tone={step.tone} label={step.pill} theme={theme} />
      </SettingsRow>,
      ...(step.detail === null
        ? []
        : [
            <LearnMore key={`${step.key}-details`} theme={theme}>
              <Prose lines={[step.detail]} theme={theme} />
            </LearnMore>,
          ]),
    ]),
  ];
}
