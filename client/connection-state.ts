import { bundleGroups } from "../shared/assignment";
import type { CatalogFailure, CatalogResult, ConnectionTestResult } from "../shared/rpc";
import { clock } from "./clock";
import { count } from "./count";
import type { Tone } from "./colors";
import type { PillWord } from "./ui-texts";

/*
 * The Agent Vault connection's one state: decided here from the service list and the last connection test, and
 * nowhere else. The page's status pill, the Overview's tile (`connectionState`) and the test's rows (`testView`) take
 * it from here, so a test that failed never sits under a pill that says Ready (B2).
 */

/**
 * The connection's state: one word on the pill, the reason or the reach under it as plain words, and the raw message
 * of a failure behind Details (`detail`, null when there is none to show).
 */
export interface ConnectionState {
  label: string;
  hint: string;
  tone: Tone;
  pill: PillWord;
  detail: string | null;
}

/**
 * A failed read of the service list as one plain sentence: what does not work and what to do, by its kind. The one
 * place that words it, for the Agent Vault tab and the Overview alike (through `connectionState`).
 */
export function catalogTrouble(failure: CatalogFailure): string {
  const status = failure.status === null ? "" : ` (${failure.status})`;
  switch (failure.kind) {
    case "unreachable":
      return "Infisical cannot be reached. Check the Infisical URL and this host's network.";
    case "unavailable":
      return `Infisical is not reachable${status}. Try Again in a moment.`;
    case "denied":
      return `Infisical refused the machine identity${status}. Check its client ID and secret, and that it is a Member of the Agent Vault project.`;
    case "not-granted":
      return "A service is no longer granted to this host's identity. Grant its bundle again in Infisical.";
    case "refused":
      return `Infisical refused the service list${status}. Check the Agent Vault project ID.`;
    case "other":
      return "The service list could not be read. Try Again in a moment.";
  }
}

/** When `iso` was, as a clock time with its weekday when it was not today. */
function clockOf(iso: string): string {
  return clock(Date.parse(iso), Date.now());
}

/**
 * The connection's state from the service list (`cat`, undefined while read), why the plugin could not be asked
 * (`failed`), and the last connection test (null before one ran). A test that failed shows its failed step on the
 * pill once the settings are set up, until a test passes again.
 */
export function connectionState(
  cat: CatalogResult | undefined,
  failed: string | null,
  test: ConnectionTestResult | null,
): ConnectionState {
  if (failed !== null)
    return { label: "Cannot ask the plugin", hint: failed, tone: "danger", pill: "Error", detail: null };
  if (!cat) {
    return {
      label: "Checking the connection",
      hint: "Reading the service list…",
      tone: "muted",
      pill: "Checking",
      detail: null,
    };
  }
  if (cat.configProblems.length > 0) {
    return {
      label: "Not set up yet",
      hint: `${cat.configProblems.join(". ")}. The sections below go in order.`,
      tone: "warning",
      pill: "Not set up",
      detail: null,
    };
  }
  if (test !== null && !test.ok) {
    const at = test.steps.find((step) => step.status === "failed");
    return {
      label: `Test failed at ${clockOf(test.ranAt)}`,
      hint: at === undefined ? "The connection test failed." : `${at.label}: ${at.detail ?? "failed"}`,
      tone: "danger",
      pill: "Test failed",
      detail: null,
    };
  }
  if (cat.error) {
    return {
      label: "Cannot read the services",
      hint: catalogTrouble(cat.failure ?? { kind: "other", status: null }),
      tone: "danger",
      pill: "Error",
      detail: cat.error,
    };
  }
  if (!cat.fetchedAt) {
    return {
      label: "Checking the connection",
      hint: "Infisical has not answered yet. Refresh the service list in a moment.",
      tone: "muted",
      pill: "Checking",
      detail: null,
    };
  }
  const bundles = bundleGroups(cat.services).filter((g) => g.bundle !== null).length;
  return {
    label: "Connected",
    hint: `${count(cat.services.length, "service")} in ${count(bundles, "bundle")} granted to this host, read at ${clockOf(cat.fetchedAt)}`,
    tone: "success",
    pill: "Ready",
    detail: null,
  };
}

/** A step of the last test as its row shows it. */
export interface TestStepView {
  key: string;
  label: string;
  hint: string | undefined;
  error: string | null;
}

/** The test's rows: the Test button's hint, and one row per step of the last run while none runs. */
export interface TestView {
  hint: string;
  steps: TestStepView[];
}

const ABOUT = "One login and a test session that is revoked right away";

/** The test as its rows show it, from the same last test `connectionState` takes. */
export function testView(test: ConnectionTestResult | null, running: boolean, unsaved: boolean): TestView {
  const hint = unsaved
    ? "Save or discard your changes first; the test checks the saved settings"
    : running
      ? "Checking the saved settings…"
      : test
        ? `${test.ok ? "Passed" : "Failed"} at ${clockOf(test.ranAt)}. ${ABOUT}.`
        : ABOUT;
  const steps =
    test && !running
      ? test.steps.map((step): TestStepView => ({
          key: `step-${step.id}`,
          label: `${step.status === "ok" ? "✓" : step.status === "failed" ? "✗" : "-"}  ${step.label}`,
          hint:
            step.status === "skipped" ? "Not checked" : step.status === "ok" ? (step.detail ?? undefined) : undefined,
          error: step.status === "failed" ? step.detail : null,
        }))
      : [];
  return { hint, steps };
}

/** Whether the last test passed: then the service list is read again. */
export function testPassed(test: ConnectionTestResult): boolean {
  return test.ok;
}
