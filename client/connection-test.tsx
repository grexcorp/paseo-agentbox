import { useCallback, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsRow } from "@getpaseo/plugin/client/ui";
import { testConnectionRpc, type ConnectionTestResult } from "../shared/rpc";
import { CATALOG_KEY } from "./keys";
import { messageOf } from "../shared/one-line";
import { testPassed, testView } from "./connection-state";

const TEST_KEY = ["agentbox", "connection-test"];

/** Runs the server's connection test; the last result is shared between screens. */
export function useConnectionTest() {
  const queryClient = useQueryClient();
  const invoke = useRpc(testConnectionRpc);
  const [running, setRunning] = useState(false);
  const last = useQuery<ConnectionTestResult | null>({
    queryKey: TEST_KEY,
    queryFn: () => null,
    staleTime: Infinity,
    enabled: false,
    initialData: null,
  });

  const run = useCallback(async (): Promise<ConnectionTestResult | null> => {
    setRunning(true);
    try {
      const result = await invoke({});
      queryClient.setQueryData(TEST_KEY, result);
      if (testPassed(result)) void queryClient.invalidateQueries({ queryKey: CATALOG_KEY });
      return result;
    } catch (error) {
      const failed: ConnectionTestResult = {
        ok: false,
        ranAt: new Date().toISOString(),
        steps: [{ id: "run", label: "Test", status: "failed", detail: messageOf(error) }],
      };
      queryClient.setQueryData(TEST_KEY, failed);
      return failed;
    } finally {
      setRunning(false);
    }
  }, [invoke, queryClient]);

  return { run, running, result: last.data ?? null };
}

/**
 * The test as rows for the caller's card: the Test button, then one line per step of the last run (`testView`, from
 * the same last test as the page's status pill). Returned as a list, so the card draws its dividers between them.
 */
export function connectionTestRows(test: ReturnType<typeof useConnectionTest>, unsaved = false) {
  const { result, running, run } = test;
  const view = testView(result, running, unsaved);
  return [
    <SettingsAction
      key="test"
      label="Test the connection"
      hint={view.hint}
      actionLabel={running ? "Testing..." : "Test"}
      disabled={running || unsaved}
      onPress={() => void run()}
    />,
    ...view.steps.map((step) => <SettingsRow key={step.key} label={step.label} hint={step.hint} error={step.error} />),
  ];
}
