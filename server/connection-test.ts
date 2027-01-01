import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { networkInterfaces } from "node:os";
import type { ConnectField, ConnectionTestAnswer, EnteredConnection, TestCause, TestStepAnswer } from "../shared/rpc";
import { infisicalUrlProblem, onlyHere, testedSettings, testProblems, type Settings } from "../shared/settings";
import type { CredentialPair } from "./credentials";
import { OtherAddressError } from "./credential-store";
import { DeadlineError } from "./deadline";
import type { Lifetime } from "./lifetime";
import { InfisicalClient, InfisicalError, untrusted } from "./infisical";
import { infisicalFailure, logLine, outside, type LogText } from "./log-text";
import { fetchProxyCa, ProxyError, type FetchedCa } from "./proxy-ca";
import { errorText, RpcError } from "./stop";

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
  /** The plugin's lifetime, whose clock times the total and the steps and gives the time the result names (`ranAt`). */
  lifetime: Pick<Lifetime, "deadline" | "time">;
  /**
   * The settings hold values entered in the app and not saved: the answer then repeats none of them, neither in a step's
   * detail nor in `ranWith`.
   */
  entered?: boolean;
  /** Box mode, whose network guard keeps the boxes from every address of this computer. */
  boxMode?: boolean;
  /** The addresses the host `name` leads to; replaced in tests. */
  addressesOf?: (name: string) => Promise<readonly string[]>;
  stepTimeoutMs?: number;
  totalBudgetMs?: number;
}

/** The proxy answers the daemon at an address of this computer, where no box gets to it. */
class OwnAddressError extends RpcError {}

const addressesOf = async (name: string): Promise<string[]> =>
  (await lookup(name, { all: true })).map(({ address }) => address);

/**
 * Whether the host of `proxyUrl` leads to this computer alone, by an address no box reaches: one of the loopback, as
 * Debian's `/etc/hosts` gives the computer's own name, and in box mode any of its own. False while nobody can tell, so
 * a name that isn't found in time says nothing.
 */
async function leadsHere(proxyUrl: string, { boxMode = false, ...deps }: ConnectionTestDeps, signal: AbortSignal) {
  const name = new URL(proxyUrl).hostname.replace(/^\[|\]$/g, "");
  const late = new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new Error("late"))));
  const found = await Promise.race([(deps.addressesOf ?? addressesOf)(name), late]).catch(() => []);
  const own = boxMode
    ? Object.values(networkInterfaces()).flatMap((at) => (at ?? []).map(({ address }) => address))
    : [];
  return found.length > 0 && found.every((address) => onlyHere(address) || own.includes(address));
}

class StepFailure extends Error {}

/**
 * The saved settings with the values entered in the app in their place, for a test of them. An entered pair stands for
 * its files by a word that is never read, so the required settings are judged as with saved ones; files entered are
 * read as saved ones are.
 */
export function withEntered(saved: Settings, entered: EnteredConnection): Settings {
  const { infisicalUrl, projectId, proxyUrl, identity } = entered;
  const files =
    "clientId" in identity
      ? {
          clientIdFile: identity.clientId.trim() && "entered",
          clientSecretFile: identity.clientSecret.trim() && "entered",
        }
      : { clientIdFile: identity.clientIdFile.trim(), clientSecretFile: identity.clientSecretFile.trim() };
  return { ...saved, infisicalUrl, projectId, proxyUrl, ...files };
}

/** One of a client ID and secret entered in the app cannot be one, told before any login. */
export class EnteredValueError extends RpcError {
  constructor(
    readonly field: ConnectField,
    message: LogText,
  ) {
    super(message);
  }
}

/**
 * Checks the setup one step at a time and stops at the first failure. It logs in once at most,
 * because Infisical locks Universal Auth after a few failed logins. The test session lives one
 * minute, carries a probe marker and is revoked before this returns, also after an error. Each step
 * gets the smaller of its own limit and what is left of the total, and none begins after the total;
 * only the revoke of a test session fetched in time runs after it, with its own fixed time.
 */
export async function runConnectionTest(settings: Settings, deps: ConnectionTestDeps): Promise<ConnectionTestAnswer> {
  const now = () => deps.lifetime.time.wall().getTime();
  const total = deps.totalBudgetMs ?? CONNECTION_TEST_MS;
  const deadline = deps.lifetime.deadline(total);
  const stepTimeout = deps.stepTimeoutMs ?? TEST_STEP_MS;
  const steps: TestStepAnswer[] = TEST_STEPS.map(([id, label]) => ({ id, label, status: "skipped", detail: null }));
  /** The signal of a step's call; throws instead once the total has passed, so the call does not begin. */
  const signal = () => {
    deadline.limit(stepTimeout);
    return deadline.signal(stepTimeout);
  };

  let field: ConnectField | null = null;
  let cause: TestCause | null = null;

  async function step<T>(id: StepId, run: () => Promise<{ value: T; detail: LogText | null }>): Promise<T> {
    const entry = steps.find((s) => s.id === id)!;
    try {
      const { value, detail } = await run();
      entry.status = "ok";
      entry.detail = deps.entered ? null : detail;
      return value;
    } catch (error) {
      entry.status = "failed";
      cause = causeOf(id, error);
      field = fieldOf(id, error, cause, settings);
      if (!deps.entered)
        entry.detail =
          error instanceof DeadlineError
            ? logLine`The test used up its ${outside(total / 1000)} s before this step was done.`
            : explain(id, error);
      throw new StepFailure();
    }
  }

  try {
    await step("settings", async () => {
      const problems = testProblems(settings);
      // The settings' own problems, which can repeat a value of them (an address).
      if (problems.length > 0) throw new RpcError(outside(`${problems.join(". ")}.`));
      return { value: null, detail: null };
    });

    const creds = await step("credentials", async () => {
      const value = await deadline.run(Infinity, () => deps.readCredentials(settings));
      return { value, detail: logLine`Both files are readable and not empty.` };
    });

    const api = (deps.createApi ?? defaultApi)(settings, creds.id, creds.secret);

    await step("login", async () => {
      await api.checkLogin(signal());
      return { value: null, detail: logLine`Logged in at ${outside(settings.infisicalUrl)}.` };
    });

    const services = await step("catalog", async () => {
      const list = await api.listServices(signal());
      return { value: list, detail: logLine`Read the services of project ${outside(settings.projectId)}.` };
    });

    const probe = await step("services", async () => {
      const [first] = services;
      if (!first) {
        throw new RpcError(
          logLine`The identity has no services. Grant it an access bundle that holds http, mcp or ssh services, or such a service by itself, in the Agent Vault project.`,
        );
      }
      const names = services.map((s) => s.name);
      const shown = names.slice(0, 8).join(", ") + (names.length > 8 ? ", …" : "");
      return {
        value: first.name,
        detail:
          names.length === 1
            ? logLine`1 service: ${outside(shown)}`
            : logLine`${outside(names.length)} services: ${outside(shown)}`,
      };
    });

    await step("proxy", async () => {
      const at = signal();
      const ca = await (deps.fetchCa ?? fetchProxyCa)(settings.proxyUrl, at);
      if (await leadsHere(settings.proxyUrl, deps, at))
        throw new OwnAddressError(
          logLine`The proxy answers this host at ${outside(settings.proxyUrl)}, an address of this computer that no box reaches.`,
        );
      await deps.onCa?.(settings.proxyUrl, ca);
      return { value: null, detail: logLine`An Agent Vault proxy answers at ${outside(settings.proxyUrl)}.` };
    });

    await step("session", async () => {
      await probeSession(api, probe, deps.hostId, signal, () => deadline.cleanup(TEST_REVOKE_MS));
      return { value: null, detail: logLine`Fetched a session for ${outside(probe)} and revoked it right away.` };
    });
  } catch (error) {
    if (!(error instanceof StepFailure)) throw error;
  } finally {
    deadline.release();
  }

  return {
    ok: steps.every((s) => s.status === "ok"),
    field,
    cause,
    steps,
    ranAt: new Date(now()).toISOString(),
    ranWith: deps.entered ? {} : testedSettings(settings),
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
      throw new RpcError(
        logLine`The test session was fetched but could not be revoked (${errorText((failed as PromiseRejectedResult).reason)}). It expires within a minute.`,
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

/** The first of the values the required settings lack or have wrong, in the order the app asks for them. */
function wrongSetting(settings: Settings): ConnectField {
  if (!settings.infisicalUrl || infisicalUrlProblem(settings.infisicalUrl) !== null) return "infisicalUrl";
  if (!settings.projectId) return "projectId";
  if (!settings.clientIdFile) return "clientId";
  if (!settings.clientSecretFile) return "clientSecret";
  return "proxyUrl";
}

/** What more a failed step's error says of why than the value it points at. */
function causeOf(id: StepId, error: unknown): TestCause | null {
  if (error instanceof OtherAddressError) return "other-address";
  if (error instanceof OwnAddressError) return "own-address";
  const status = error instanceof InfisicalError ? error.status : undefined;
  // No answer of Infisical's at all, or the proxy's: only there does a certificate stand in the way.
  if ((status === null || error instanceof ProxyError) && untrusted((error as Error).message)) return "certificate";
  // The catalog that is answered and still not read lists more than the plugin takes (`listServices`).
  return id === "catalog" && status === 200 ? "many-services" : null;
}

/**
 * The value a failed step points at. Infisical that gives no answer, one of its own errors or a page that is not its API
 * points at its address; a refused login at the secret, as Infisical does not say which of the pair is wrong; an
 * identity without services, or with more than the plugin reads, at the client ID, which names it. Null where no value
 * is to blame: a rate limit, or a test session that could not be fetched though everything before it worked.
 */
function fieldOf(id: StepId, error: unknown, cause: TestCause | null, settings: Settings): ConnectField | null {
  if (error instanceof EnteredValueError) return error.field;
  if (cause === "many-services") return "clientId";
  const status = error instanceof InfisicalError ? error.status : null;
  const refused = status === 400 || status === 401 || status === 403;
  switch (id) {
    case "settings":
      return wrongSetting(settings);
    case "credentials":
      return "clientSecret";
    case "login":
      return status === 429 ? null : refused ? "clientSecret" : "infisicalUrl";
    case "catalog":
      return status === 429 ? null : refused || status === 404 || status === 422 ? "projectId" : "infisicalUrl";
    case "services":
      return "clientId";
    case "proxy":
      return "proxyUrl";
    case "session":
      return null;
  }
}

/**
 * A failure as `errorText` gives it, plus what to do about it for an error of Infisical. Never holds a token or file
 * content.
 */
function explain(id: StepId, error: unknown): LogText {
  if (!(error instanceof InfisicalError)) return errorText(error);
  const message = infisicalFailure(error);
  if (id === "login") {
    if (/temporarily locked/i.test(message)) {
      return logLine`${message}. Infisical locks the login after repeated failures. Check the client secret, wait a few minutes, then test once.`;
    }
    if (error.status === 401 || error.status === 403 || error.status === 400) {
      return logLine`${message}. Check the client ID and secret of the identity's Universal Auth, and that the Infisical URL is the instance the identity belongs to.`;
    }
    if (error.status === 404) return logLine`${message}. Is the Infisical URL right?`;
  }
  if (id === "catalog") {
    if (error.code === "ProjectMembershipNotFound" || error.status === 403) {
      return logLine`${message}. Check the project ID, and add the identity to the Agent Vault project with the role Member.`;
    }
    if (error.status === 404) return logLine`${message}. Check the Agent Vault project ID.`;
  }
  return message;
}
