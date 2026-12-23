import type { QueryClient } from "@tanstack/react-query";
import { bundleGroups } from "../shared/assignment";
import type { CatalogResult, CatalogService, ConnectionTestResult } from "../shared/rpc";
import { connectionProblems, missingConnectionSettings, testProblems, type Settings } from "../shared/settings";
import { clock } from "./clock";
import { count, listOf } from "./count";
import type { Tone } from "./colors";
import { CONNECTION_TEST_KEY } from "./keys";
import type { Known } from "./known";
import type { PillWord } from "./ui-texts";

/*
 * The Agent Vault connection's one state: decided here from the saved settings, the service list and the last
 * connection test, and nowhere else. The page's status pill, the Overview's tile (`connectionState`) and the test's rows (`testView`) take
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
  /** The setup is not complete: the Agent Vault page shows only its steps, in order (F20). */
  steps: boolean;
  /** The services could not be read with a complete setup, or the plugin not asked: the page offers Try Again (F19). */
  retry: boolean;
  /** Nothing the connection needs is missing or wrong, also while the plugin cannot be asked: Projects can be set. */
  complete: boolean;
}

/**
 * A failed read of the service list as one plain sentence: what does not work and what to do, by its kind. The one
 * place that words it, for the Agent Vault tab and the Overview alike (through `connectionState`).
 */
export function catalogTrouble(failure: NonNullable<CatalogResult["failure"]>): string {
  const status = failure.status === null ? "" : ` (${failure.status})`;
  switch (failure.kind) {
    case "unreachable":
      return "Infisical cannot be reached or did not answer in time. Check the Infisical URL and this host's network, then Try Again.";
    case "unavailable":
      return `Infisical is not reachable${status}. Try Again in a moment.`;
    case "denied":
      return `Infisical refused the machine identity${status}. Check its client ID and secret, and that it is a Member of the Agent Vault project.`;
    case "not-granted":
      return "A service is no longer granted to this host's identity. Grant its bundle again in Infisical.";
    case "refused":
      return `Infisical refused the service list${status}. Check the Agent Vault project ID.`;
    case "other":
      return "The service list could not be read. Details says why.";
  }
}

/** When `iso` was, as a clock time with its weekday when it was not today. */
function clockOf(iso: string): string {
  return clock(Date.parse(iso), Date.now());
}

/**
 * The connection's state from the service list (`cat`, undefined while read), why the plugin could not be asked
 * (`failed`), and the last connection test (null before one ran) as it holds for the saved `settings` (`testFor`). What
 * is still missing is told from those settings, never from the list, which was read before the last save; only while
 * they are not read yet does the list's own word hold. A test that failed shows its failed step on the pill once the
 * settings are set up, until a test passes again or a setting it read is changed.
 */
export function connectionState(
  cat: CatalogResult | undefined,
  failed: string | null,
  last: ConnectionTestResult | null,
  settings: Settings | null,
): ConnectionState {
  const problems = settings === null ? (cat?.configProblems ?? []) : connectionProblems(settings);
  const complete = problems.length === 0;
  const steps = failed === null && !complete;
  const retry = failed !== null || (complete && !!cat?.error);
  return { ...stateWords(cat, failed, problems, testFor(last, settings)), steps, retry, complete };
}

/** The connection's words and pill, as `connectionState` gives them. */
function stateWords(
  cat: CatalogResult | undefined,
  failed: string | null,
  problems: readonly string[],
  test: ConnectionTestResult | null,
): Omit<ConnectionState, "steps" | "retry" | "complete"> {
  if (failed !== null)
    return { label: "Cannot ask the plugin", hint: failed, tone: "danger", pill: "Error", detail: null };
  if (problems.length > 0) {
    return {
      label: "Not set up yet",
      hint: `${problems.join(". ")}. The sections below go in order.`,
      tone: "warning",
      pill: "Not set up",
      detail: null,
    };
  }
  if (!cat) {
    return {
      label: "Checking the connection",
      hint: "Reading the service list…",
      tone: "muted",
      pill: "Checking",
      detail: null,
    };
  }
  if (test !== null && !test.ok) {
    const at = test.steps.find((step) => step.status === "failed");
    return {
      label: `Test failed at ${clockOf(test.ranAt)}`,
      hint: at === undefined ? "The connection test failed." : `${at.label}: ${stepTrouble(at.id)}`,
      tone: "danger",
      pill: "Test failed",
      // The failed step's own row holds its raw message.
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
      hint: "Infisical has not answered yet",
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

/** A step of the last test as its row shows it: a pill of fixed words, plain words under it, the raw message apart. */
export interface TestStepView {
  key: string;
  label: string;
  pill: PillWord;
  tone: Tone;
  hint: string | undefined;
  /** A failed step's raw message, shown only behind Details; null for any other step. */
  detail: string | null;
}

/**
 * Each step of the test (`TEST_STEPS` in server/connection-test.ts, and `run` when the test could not run): what it
 * is called in a sentence, and what its failure means and asks for, in one sentence.
 */
const STEP_WORDS: Record<string, { name: string; failed: string }> = {
  settings: {
    name: "the required settings",
    failed: "Some settings are missing or wrong. Fix them in the steps below.",
  },
  credentials: {
    name: "the credential files",
    failed: "The client ID or secret cannot be read. Store them again under Machine identity.",
  },
  login: {
    name: "the login",
    failed: "Infisical did not accept the login. Check the client ID and secret, and the Infisical URL.",
  },
  catalog: {
    name: "the Agent Vault project",
    failed: "The Agent Vault project cannot be read. Check the project ID, and that the identity is a Member of it.",
  },
  services: {
    name: "the granted services",
    failed: "No service is granted to this identity. Grant it a bundle in the Agent Vault project.",
  },
  proxy: { name: "the proxy", failed: "The proxy does not answer as an Agent Vault proxy. Check the proxy URL." },
  session: {
    name: "the test session",
    failed: "No test session could be fetched. Check the bundles granted to the identity.",
  },
  run: { name: "the test", failed: "The test could not run. Test again in a moment." },
};

/** What a failed step means and asks for, in one sentence. */
export function stepTrouble(id: string): string {
  return STEP_WORDS[id]?.failed ?? "This step failed.";
}

/** The test's rows: the Test button's hint and whether it waits, and one row per step of the last run while none runs. */
export interface TestView {
  hint: string;
  disabled: boolean;
  steps: TestStepView[];
}

const ABOUT = "One login and a test session that is revoked right away";

/** What the test still waits for, as the words after "once"; null when nothing it reads is missing or wrong (`testProblems`). */
function testWaitsFor(settings: Settings): string | null {
  if (testProblems(settings).length === 0) return null;
  const missing = missingConnectionSettings(settings).map((name) => `the ${name}`);
  if (missing.length === 0) return "the wrong settings are corrected";
  return `${listOf(missing)} ${missing.length === 1 ? "is" : "are"} set`;
}

/**
 * The test as its rows show it, from the same last test and settings `connectionState` takes. While a setting it reads
 * is missing or wrong it could only fail, so it waits and names that setting itself (`testWaitsFor`): the status row
 * above it may say something else, such as that the plugin can't be asked.
 */
export function testView(
  last: ConnectionTestResult | null,
  settings: Settings | null,
  running: boolean,
  unsaved: boolean,
): TestView {
  const test = testFor(last, settings);
  const waits = settings === null ? null : testWaitsFor(settings);
  const hint = unsaved
    ? "Save or discard your changes first; the test checks the saved settings"
    : running
      ? "Checking the saved settings…"
      : test
        ? `${test.ok ? "Passed" : "Failed"} at ${clockOf(test.ranAt)}. ${ABOUT}.`
        : waits !== null
          ? `Once ${waits}`
          : ABOUT;
  const failed = test?.steps.find((step) => step.status === "failed");
  const notChecked =
    failed === undefined
      ? "Not checked."
      : `Not checked because ${STEP_WORDS[failed.id]?.name ?? failed.label} failed first.`;
  const steps =
    test && !running
      ? test.steps.map((step): TestStepView => {
          const key = `step-${step.id}`;
          if (step.status === "ok")
            return {
              key,
              label: step.label,
              pill: "OK",
              tone: "success",
              hint: step.detail ?? undefined,
              detail: null,
            };
          if (step.status === "failed")
            return {
              key,
              label: step.label,
              pill: "Failed",
              tone: "danger",
              hint: stepTrouble(step.id),
              detail: step.detail,
            };
          return { key, label: step.label, pill: "Not checked", tone: "muted", hint: notChecked, detail: null };
        })
      : [];
  return { hint, disabled: running || unsaved || waits !== null, steps };
}

/**
 * The last test as it holds for `settings`, the settings saved now: null once a setting the test reads has changed
 * since it ran, so a saved correction drops the old failure from the pill and the rows (B112).
 */
export function testFor(last: ConnectionTestResult | null, settings: Settings | null): ConnectionTestResult | null {
  if (last === null || settings === null) return null;
  const same = Object.entries(last.ranWith).every(
    ([name, value]) => JSON.stringify(settings[name as keyof Settings]) === JSON.stringify(value),
  );
  return same ? last : null;
}

/** The row of Store in the machine identity's form: what a press does, and whether a test follows it. */
export interface StoreView {
  label: string;
  hint: string;
  tests: boolean;
}

/**
 * What Store does with the client ID and secret typed: it stores both, and tests the connection once nothing else that
 * test reads is missing or wrong (`testProblems`). While something is, it could only fail, so none runs and the row
 * names what is missing.
 */
export function storeView(settings: Settings, replacing: boolean): StoreView {
  const stored: Settings = { ...settings, clientIdFile: "stored", clientSecretFile: "stored" };
  const waitsFor = testWaitsFor(stored);
  const tests = waitsFor === null;
  const waits = `The connection can be tested once ${waitsFor} too`;
  if (replacing) {
    const replaces = "Replaces the stored ones and revokes this host's sessions";
    return {
      label: "Store the new credentials",
      hint: tests ? `${replaces}, then tests the connection` : `${replaces}. ${waits}`,
      tests,
    };
  }
  return tests
    ? { label: "Store and test", hint: "Stores both values, then tests the connection", tests }
    : { label: "Store both values", hint: waits, tests };
}

/** The number of the latest connection test, per client; the result of one before it is not shown. */
const latestTest = new WeakMap<QueryClient, number>();

/** Makes every test that has begun one of before; answers the number after them. */
function nextTest(client: QueryClient): number {
  const next = (latestTest.get(client) ?? 0) + 1;
  latestTest.set(client, next);
  return next;
}

/**
 * A connection test begins. Answers what takes its result and shows it in every tab; it answers false and shows
 * nothing once a newer test began or other credentials were stored meanwhile (`credentialsReplaced`).
 */
export function testBegins(client: QueryClient): (result: ConnectionTestResult) => boolean {
  const mine = nextTest(client);
  return (result) => {
    if (latestTest.get(client) !== mine) return false;
    client.setQueryData(CONNECTION_TEST_KEY, result);
    return true;
  };
}

/**
 * Another client ID and secret were stored: the last test's result was for the ones before, which the settings do not
 * show (the files keep their paths), so it goes, and that of a test still running is not shown.
 */
export function credentialsReplaced(client: QueryClient): void {
  nextTest(client);
  client.setQueryData(CONNECTION_TEST_KEY, null);
}

/** Whether the last test passed: then the service list is read again. */
export function testPassed(test: ConnectionTestResult): boolean {
  return test.ok;
}

/**
 * The services Infisical gave, from the plugin's answer: not read while Infisical never answered, so nothing takes that
 * for a list without services and says one is gone. Still read while the first answer is out; can't be read once that
 * failed, or while the connection is not set up.
 */
export function listedServices(cat: Known<CatalogResult>): Known<readonly CatalogService[]> {
  if (cat.state !== "read") return cat;
  const { services, fetchedAt, error, configProblems } = cat.value;
  if (fetchedAt !== null) return { state: "read", value: services };
  return { state: error === null && configProblems.length === 0 ? "reading" : "failed" };
}
