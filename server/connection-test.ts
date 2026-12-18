import { randomUUID } from "node:crypto";
import type { ConnectionTestResult, TestStep } from "../shared/rpc";
import { infisicalUrlProblem, missingConnectionSettings, proxyUrlProblem, type Settings } from "../shared/settings";
import type { CredentialPair } from "./credentials";
import { Deadline, DeadlineError } from "./deadline";
import { REAL_CLOCK, type Clock } from "./time";
import { InfisicalClient, InfisicalError } from "./infisical";
import { fetchProxyCa, type FetchedCa } from "./proxy-ca";
import { messageOf } from "../shared/one-line";

export const TEST_STEPS = [
  ["settings", "Required settings"],
  ["credentials", "Credential files"],
  ["login", "Login to Infisical"],
  ["catalog", "Agent Vault project"],
  ["services", "Granted services"],
  ["proxy", "Proxy"],
  ["session", "Test session"],
] as const;

export type StepId = (typeof TEST_STEPS)[number][0];

/** The connection test's total time: no step begins once it has passed. */
export const CONNECTION_TEST_MS = 25_000;
/** The longest one step's call to Infisical or the proxy may take, within what is left of the total. */
export const TEST_STEP_MS = 8_000;
/** The time the revoke of the test session gets, also after the total: the one clean-up the test runs then. */
export const TEST_REVOKE_MS = 500;

type TestApi = Pick<
  InfisicalClient,
  "checkLogin" | "listServices" | "createSession" | "revokeSession" | "listOwnActiveSessions"
>;

export interface ConnectionTestDeps {
  hostId: string;
  /** Builds a client that logs in at most once, from the given credentials. */
  createApi?: (settings: Settings, clientId: string, clientSecret: string) => TestApi;
  fetchCa?: (proxyUrl: string, signal: AbortSignal) => Promise<FetchedCa>;
  /** Called with the CA the proxy step fetched, so the caller can keep it. */
  onCa?: (proxyUrl: string, ca: FetchedCa) => void | Promise<void>;
  /** Reads the client ID and secret the settings name, as the plugin's logins do. */
  readCredentials: (settings: Settings) => Promise<CredentialPair>;
  /** The wall clock, for the time the result names (`ranAt`); `Date.now` by default. */
  now?: () => number;
  /** The clock of the total and the steps; the real one unless replaced for tests. */
  clock?: Clock;
  stepTimeoutMs?: number;
  totalBudgetMs?: number;
}

class StepFailure extends Error {}

/**
 * Checks the setup one step at a time and stops at the first failure. It logs in once at most,
 * because Infisical locks Universal Auth after a few failed logins. The test session lives one
 * minute, carries a probe marker and is revoked before this returns, also after an error. Each step
 * gets the smaller of its own limit and what is left of the total, and none begins after the total;
 * only the revoke of a test session fetched in time runs after it, with its own fixed time.
 */
export async function runConnectionTest(settings: Settings, deps: ConnectionTestDeps): Promise<ConnectionTestResult> {
  const now = deps.now ?? Date.now;
  const total = deps.totalBudgetMs ?? CONNECTION_TEST_MS;
  const deadline = Deadline.start(total, deps.clock ?? REAL_CLOCK);
  const stepTimeout = deps.stepTimeoutMs ?? TEST_STEP_MS;
  const steps: TestStep[] = TEST_STEPS.map(([id, label]) => ({ id, label, status: "skipped", detail: null }));
  /** The signal of a step's call; throws instead once the total has passed, so the call does not begin. */
  const signal = () => {
    deadline.limit(stepTimeout);
    return deadline.signal(stepTimeout);
  };

  async function step<T>(id: StepId, run: () => Promise<{ value: T; detail: string | null }>): Promise<T> {
    const entry = steps.find((s) => s.id === id)!;
    try {
      const { value, detail } = await run();
      entry.status = "ok";
      entry.detail = detail;
      return value;
    } catch (error) {
      entry.status = "failed";
      entry.detail =
        error instanceof DeadlineError
          ? `The test used up its ${total / 1000} s before this step was done.`
          : explain(id, error);
      throw new StepFailure();
    }
  }

  try {
    await step("settings", async () => {
      const problems = [
        ...missingConnectionSettings(settings).map((m) => `Set the ${m}.`),
        settings.infisicalUrl ? infisicalUrlProblem(settings.infisicalUrl) : null,
        proxyUrlProblem(settings.proxyUrl),
      ].filter(Boolean);
      if (problems.length > 0) throw new Error(problems.join(" "));
      return { value: null, detail: null };
    });

    const creds = await step("credentials", async () => {
      const value = await deadline.run(Infinity, () => deps.readCredentials(settings));
      return { value, detail: "Both files are readable and not empty." };
    });

    const api = (deps.createApi ?? defaultApi)(settings, creds.id, creds.secret);

    await step("login", async () => {
      await api.checkLogin(signal());
      return { value: null, detail: `Logged in at ${settings.infisicalUrl}.` };
    });

    const services = await step("catalog", async () => {
      const list = await api.listServices(signal());
      return { value: list, detail: `Read the services of project ${settings.projectId}.` };
    });

    const probe = await step("services", async () => {
      const [first] = services;
      if (!first) {
        throw new Error(
          "The identity has no services. Grant it an access bundle that holds http or mcp services in the Agent Vault project.",
        );
      }
      const names = services.map((s) => s.name);
      const shown = names.slice(0, 8).join(", ") + (names.length > 8 ? ", …" : "");
      return { value: first.name, detail: `${names.length} service(s): ${shown}` };
    });

    await step("proxy", async () => {
      const ca = await (deps.fetchCa ?? fetchProxyCa)(settings.proxyUrl, signal());
      await deps.onCa?.(settings.proxyUrl, ca);
      return { value: null, detail: `An Agent Vault proxy answers at ${settings.proxyUrl}.` };
    });

    await step("session", async () => {
      await probeSession(api, probe, deps.hostId, signal, () => deadline.cleanup(TEST_REVOKE_MS));
      return { value: null, detail: `Fetched a session for ${probe} and revoked it right away.` };
    });
  } catch (error) {
    if (!(error instanceof StepFailure)) throw error;
  } finally {
    deadline.release();
  }

  return {
    ok: steps.every((s) => s.status === "ok"),
    steps,
    ranAt: new Date(now()).toISOString(),
  };
}

/**
 * Fetches a test session with `signal()` (which throws once the total has passed: then nothing is fetched, and
 * nothing is revoked) and revokes it, also after an error, each call of the revoke with `cleanup()`.
 */
async function probeSession(
  api: TestApi,
  service: string,
  hostId: string,
  signal: () => AbortSignal,
  cleanup: () => AbortSignal,
): Promise<void> {
  const probe = randomUUID();
  const createSignal = signal();
  let id: string | null = null;
  let createError: unknown = null;
  try {
    const session = await api.createSession(
      {
        services: [service],
        ttl: "1m",
        label: "paseo connection test",
        metadata: { app: "paseo", "paseo-host": hostId, "paseo-probe": probe },
      },
      createSignal,
    );
    id = session.id;
  } catch (error) {
    createError = error;
  } finally {
    // The session may exist even when the answer got lost, so look it up by its marker.
    const ids = id
      ? [id]
      : await api
          .listOwnActiveSessions({ "paseo-probe": probe }, cleanup())
          .then((list) => list.map((s) => s.id))
          .catch(() => [] as string[]);
    const results = await Promise.allSettled(ids.map((x) => api.revokeSession(x, cleanup())));
    const failed = results.find((r) => r.status === "rejected");
    if (!createError && failed) {
      throw new Error(
        `The test session was fetched but could not be revoked (${messageOf((failed as PromiseRejectedResult).reason)}). It expires within a minute.`,
      );
    }
  }
  if (createError) throw createError;
}

function defaultApi(settings: Settings, clientId: string, clientSecret: string): TestApi {
  return new InfisicalClient({
    baseUrl: settings.infisicalUrl,
    projectId: settings.projectId,
    readCredentials: async () => ({ id: clientId, secret: clientSecret }),
    relogin: false,
  });
}

/** A failure message plus what to do about it. Never holds a token or file content. */
function explain(id: StepId, error: unknown): string {
  const message = messageOf(error);
  if (!(error instanceof InfisicalError)) return message;
  if (id === "login") {
    if (/temporarily locked/i.test(message)) {
      return `${message}. Infisical locks the login after repeated failures. Check the client secret, wait a few minutes, then test once.`;
    }
    if (error.status === 401 || error.status === 403 || error.status === 400) {
      return `${message}. Check the client ID and secret of the identity's Universal Auth, and that the Infisical URL is the instance the identity belongs to.`;
    }
    if (error.status === 404) return `${message}. Is the Infisical URL right?`;
  }
  if (id === "catalog") {
    if (error.code === "ProjectMembershipNotFound" || error.status === 403) {
      return `${message}. Check the project ID, and add the identity to the Agent Vault project with the role Member.`;
    }
    if (error.status === 404) return `${message}. Check the Agent Vault project ID.`;
  }
  return message;
}
