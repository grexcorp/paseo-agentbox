import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { testConnectionRpc, type ConnectionTestResult, type EnteredConnection } from "../shared/rpc";
import { CATALOG_KEY, CONNECTION_TEST_KEY } from "./keys";
import { messageOf } from "../shared/one-line";
import { testBegins, testPassed } from "./connection-state";
import { useVaultSettings } from "./settings-store";
import { testedSettings, type Settings } from "../shared/settings";

/** The result of a test the plugin did not answer: one failed step, with the raw message where one may be shown. */
function noAnswer(detail: string | null, ranWith: ConnectionTestResult["ranWith"]): ConnectionTestResult {
  const steps: ConnectionTestResult["steps"] = [{ id: "run", label: "Test", status: "failed", detail }];
  return { ok: false, field: null, ranAt: new Date().toISOString(), steps, ranWith };
}

/**
 * Runs the server's connection test; the last result is shared between screens, with the settings it ran with
 * (`ranWith`). `settings` are the saved settings it is judged against (`connectionState`, `statusRow`).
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
  // How many run: new credentials are tested at once, also while the test of the ones before still runs.
  const [running, setRunning] = useState(0);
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
    const show = testBegins(queryClient);
    setRunning((n) => n + 1);
    try {
      const result = await invoke({});
      if (show(result) && testPassed(result)) void queryClient.invalidateQueries({ queryKey: CATALOG_KEY });
      return result;
    } catch (error) {
      // The saved settings as the call ended, which a save just before the run has reached.
      const failed = noAnswer(messageOf(error), testedSettings(latest.current ?? started));
      show(failed);
      return failed;
    } finally {
      setRunning((n) => n - 1);
    }
  }, [invoke, queryClient]);

  return { run, running: running > 0, result: last.data ?? null, settings: values };
}

/**
 * Tests values typed and not saved. The result is the form's alone, not the last test of the saved settings; neither it
 * nor the reason of a call that failed repeats what was typed.
 */
export function useEnteredTest(): (entered: EnteredConnection) => Promise<ConnectionTestResult> {
  const invoke = useRpc(testConnectionRpc);
  return useCallback((entered) => invoke({ entered }).catch(() => noAnswer(null, {})), [invoke]);
}
