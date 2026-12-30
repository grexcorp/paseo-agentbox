import { X509Certificate } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { withoutTrailing } from "../shared/outside-text";
import type { ProxyCaAnswer } from "../shared/rpc";
import { isPlainHttp } from "../shared/settings";
import { PROXY_CA_FILE } from "./ca-file";
import type { DataFolder, FileWrite } from "./data-dir";
import { logLine, outside, type LogText } from "./log-text";
import { readLimited } from "./limited-body";
import { SharedRead } from "./shared-read";
import { timeoutSignal, type Registrar } from "./lifetime";
import { errorText, RpcError } from "./stop";
import { wallMs } from "./time";

/** The proxy's CA as `GET <proxy>/_agent-vault/ca` hands it out, checked and described. */
export interface FetchedCa {
  pem: string;
  /** SHA-256 of the certificate, as `SHA256:AA:BB:…`. Computed here, not taken from the answer. */
  fingerprint: string;
  validTo: string;
  isCa: boolean;
}

const MAX_BYTES = 64 * 1024;

/** What a fetch of the proxy's CA fails with: a text of fixed words and the proxy's address, shown in the app. */
export class ProxyError extends RpcError {
  constructor(text: LogText) {
    super(text);
    this.name = "ProxyError";
  }
}

const TLS_CODES = new Set([
  "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "CERT_HAS_EXPIRED",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);

/**
 * Fetches the proxy's CA certificate. Needs no session, so it also shows whether an Agent Vault
 * proxy answers at the configured address. Errors are short and name the address only.
 */
export async function fetchProxyCa(
  proxyUrl: string,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<FetchedCa> {
  const base = withoutTrailing(proxyUrl, "/");
  const at = outside(base);
  let response: Response;
  try {
    response = await fetchImpl(`${base}/_agent-vault/ca`, {
      headers: { accept: "application/json" },
      redirect: "error",
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw new ProxyError(logLine`The proxy at ${at} did not answer in time`);
    const code = (error as { cause?: { code?: string } }).cause?.code;
    if (code && TLS_CODES.has(code)) {
      throw new ProxyError(
        logLine`The daemon host does not trust the TLS certificate of the proxy at ${at} (${outside(code)}). Give the proxy a certificate the host trusts, or start the daemon with NODE_EXTRA_CA_CERTS.`,
      );
    }
    throw new ProxyError(
      code
        ? logLine`The proxy is not reachable at ${at} (${outside(code)})`
        : logLine`The proxy is not reachable at ${at}`,
    );
  }
  if (!response.ok) {
    throw new ProxyError(
      logLine`The proxy at ${at} answered HTTP ${outside(response.status)} for /_agent-vault/ca; is this the Agent Vault proxy's address?`,
    );
  }
  const text = await readLimited(response, MAX_BYTES);
  if (text === null) throw new ProxyError(logLine`The proxy's CA answer is too large`);
  let pem: unknown;
  try {
    pem = (JSON.parse(text) as { certificate?: unknown }).certificate;
  } catch {
    pem = null;
  }
  if (typeof pem !== "string" || !pem.includes("BEGIN CERTIFICATE")) {
    throw new ProxyError(
      logLine`The answer of ${at}/_agent-vault/ca holds no certificate; is this the Agent Vault proxy?`,
    );
  }
  let cert: X509Certificate;
  try {
    cert = new X509Certificate(pem);
  } catch {
    throw new ProxyError(logLine`The certificate from ${at}/_agent-vault/ca cannot be read`);
  }
  if (!cert.ca) {
    throw new ProxyError(
      logLine`The certificate from ${at}/_agent-vault/ca is not a CA certificate; is this the Agent Vault proxy?`,
    );
  }
  return {
    pem: cert.toString().trim() + "\n",
    fingerprint: `SHA256:${cert.fingerprint256}`,
    validTo: new Date(cert.validTo).toISOString(),
    isCa: cert.ca,
  };
}

interface StoredCa {
  proxyUrl: string;
  fingerprint: string;
  validTo: string;
  fetchedAt: string;
  /** Set when the proxy handed out a different CA than before, until dismissed. */
  changedAt: string | null;
  previousFingerprint: string | null;
}

const REFETCH_MS = 6 * 3_600_000;
const RETRY_MS = 5 * 60_000;

function normalize(proxyUrl: string): string {
  return withoutTrailing(proxyUrl.trim(), "/");
}

/**
 * Keeps the proxy's CA in the plugin's data folder for launches whose CA path setting is empty.
 * The file path never changes, so launches keep identical variables when the CA is renewed.
 */
export class ProxyCaStore {
  readonly pemPath: string;
  /**
   * Whether the stored file is known to be the CA from before the one its proxy handed out last (`load`), so a launch
   * waits for the fetch under way as it does while none is stored.
   */
  behind = false;
  private readonly statePath: string;
  private state: StoredCa | null = null;
  private error: { proxyUrl: string; message: LogText } | null = null;
  /** When the last fetch from a URL failed; a failed URL is retried after RETRY_MS. */
  private failedAt = new Map<string, number>();
  /** Fetches per proxy URL: one at a time for each. */
  private readonly fetches = new Map<string, SharedRead<void>>();
  private chain: Promise<unknown> = Promise.resolve();

  /**
   * `owners`: the plugin's lifetime, where the store registers to have the stop wait, in its write phase (which begins
   * once the calls under way have ended), for every write they handed in, so the next start reads them.
   */
  constructor(
    private readonly folder: DataFolder,
    owners: Registrar,
    private readonly fetchCa: (proxyUrl: string, signal?: AbortSignal) => Promise<FetchedCa> = fetchProxyCa,
    private readonly now: () => number = wallMs,
    private readonly log: (text: LogText) => void = () => {},
    /** The proxy URL launches use now; a fetch that ends after a change is dropped. */
    private readonly currentProxy: () => string | null = () => null,
  ) {
    this.pemPath = join(folder.dir, PROXY_CA_FILE);
    this.statePath = join(folder.dir, "proxy-ca.json");
    owners.own("write", () => this.idle());
  }

  /** Reads what an earlier run stored. A missing or damaged record means: fetch again. */
  async load(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(this.statePath, "utf8")) as Partial<StoredCa>;
      const pem = await readFile(this.pemPath, "utf8");
      const cert = new X509Certificate(pem);
      const fingerprint = `SHA256:${cert.fingerprint256}`;
      if (typeof raw.proxyUrl !== "string") return;
      if (fingerprint !== raw.fingerprint && fingerprint === raw.previousFingerprint) {
        // The record of a changed CA landed and its file did not: launches still have the one from before. The changed one
        // is fetched again at once, and then told as changed.
        const fetchedAt = (await stat(this.pemPath)).mtime.toISOString();
        const validTo = new Date(cert.validTo).toISOString();
        this.state = {
          proxyUrl: raw.proxyUrl,
          fingerprint,
          validTo,
          fetchedAt,
          changedAt: null,
          previousFingerprint: null,
        };
        this.failedAt.set(raw.proxyUrl, 0);
        this.behind = true;
        return;
      }
      if (fingerprint !== raw.fingerprint) return;
      this.state = {
        proxyUrl: raw.proxyUrl,
        fingerprint,
        validTo: typeof raw.validTo === "string" ? raw.validTo : new Date(cert.validTo).toISOString(),
        fetchedAt: typeof raw.fetchedAt === "string" ? raw.fetchedAt : new Date(0).toISOString(),
        changedAt: typeof raw.changedAt === "string" ? raw.changedAt : null,
        previousFingerprint: typeof raw.previousFingerprint === "string" ? raw.previousFingerprint : null,
      };
    } catch {
      this.state = null;
    }
  }

  /** The stored CA file for this proxy, or "" while none was fetched from it. */
  pathFor(proxyUrl: string): string {
    return this.state && this.state.proxyUrl === normalize(proxyUrl) ? this.pemPath : "";
  }

  /** Whether a fetch is due: none stored yet (retried every few minutes), or the last is old. */
  due(proxyUrl: string): boolean {
    const url = normalize(proxyUrl);
    if (this.fetches.get(url)?.busy) return false;
    const failed = this.failedAt.get(url);
    if (failed !== undefined && this.now() - failed <= RETRY_MS) return false;
    if (this.state?.proxyUrl === url && failed === undefined) {
      return this.now() - Date.parse(this.state.fetchedAt) > REFETCH_MS;
    }
    return true;
  }

  /**
   * Fetches and stores the CA. Callers asking for the same proxy at once share one fetch; with
   * `fresh`, the fetch begins after the call (one under way is not joined).
   */
  refresh(proxyUrl: string, options: { fresh?: boolean } = {}): Promise<void> {
    const url = normalize(proxyUrl);
    let fetches = this.fetches.get(url);
    if (!fetches) {
      fetches = new SharedRead(() =>
        this.fetchCa(url, timeoutSignal(10_000))
          .then((ca) => this.store(url, ca, { onlyCurrent: true }))
          .catch((error: unknown) => {
            this.error = { proxyUrl: url, message: errorText(error) };
            this.failedAt.set(url, this.now());
            throw error;
          }),
      );
      this.fetches.set(url, fetches);
    }
    return options.fresh ? fetches.latest() : fetches.any();
  }

  /** Waits for a fetch from this proxy that is under way, if any. */
  async settled(proxyUrl: string): Promise<void> {
    await this.fetches.get(normalize(proxyUrl))?.settled();
  }

  /**
   * Keeps a CA fetched from `proxyUrl`, for example by the connection test. With `onlyCurrent`,
   * only while `proxyUrl` is the proxy launches use, checked when the write's turn comes: the store
   * keeps one CA, and one from a proxy replaced meanwhile must not take its place.
   */
  store(proxyUrl: string, ca: FetchedCa, options: { onlyCurrent?: boolean } = {}): Promise<void> {
    const url = normalize(proxyUrl);
    // Writes run one after another, so the file and the record always match.
    return this.write(async () => {
      const current = options.onlyCurrent ? this.currentProxy() : null;
      if (current !== null && normalize(current) !== url) return;
      const previous = this.state;
      const fetchedAt = new Date(this.now()).toISOString();
      let record: StoredCa;
      let message: LogText | null = null;
      if (previous && previous.proxyUrl === url && previous.fingerprint === ca.fingerprint) {
        record = { ...previous, validTo: ca.validTo, fetchedAt };
      } else {
        const changed = previous !== null && previous.proxyUrl === url;
        record = {
          proxyUrl: url,
          fingerprint: ca.fingerprint,
          validTo: ca.validTo,
          fetchedAt,
          changedAt: changed ? fetchedAt : null,
          previousFingerprint: changed ? previous!.fingerprint : null,
        };
        message = changed
          ? logLine`the proxy's CA changed from ${outside(previous!.fingerprint)} to ${outside(ca.fingerprint)}`
          : logLine`stored the CA of the proxy at ${outside(url)} (${outside(ca.fingerprint)})`;
      }
      // The file is written every time, so one deleted in the meantime comes back; together with its record and after
      // it, so a failure leaves launches the file as it was. They get the path only then, so a restart finds what they use.
      await this.save(record, [{ path: this.pemPath, content: ca.pem, mode: 0o644 }]).catch(async (error: unknown) => {
        this.failedAt.set(url, this.now());
        // The new record may be in place without its file: the one from before comes back, so a restart knows the change.
        if (previous) await this.save(previous).catch(() => undefined);
        throw error;
      });
      this.state = record;
      this.behind = false;
      if (message) this.log(message);
      if (this.error?.proxyUrl === url) this.error = null;
      this.failedAt.delete(url);
    });
  }

  /** Hides the notice about a changed CA. */
  dismissChange(): Promise<void> {
    return this.write(async () => {
      if (!this.state?.changedAt) return;
      const record = { ...this.state, changedAt: null, previousFingerprint: null };
      await this.save(record);
      this.state = record;
    });
  }

  /** Hands a write in, to run after those before it. */
  private write(work: () => Promise<void>): Promise<void> {
    const next = this.chain.then(work);
    this.chain = next.catch(() => undefined);
    return next;
  }

  status(caFile: string, proxyUrl: string): ProxyCaAnswer {
    const url = normalize(proxyUrl);
    const plainHttp = isPlainHttp(url);
    if (caFile) {
      return {
        mode: "configured",
        path: caFile,
        fingerprint: null,
        validTo: null,
        fetchedAt: null,
        changed: null,
        error: null,
        plainHttp,
      };
    }
    const own = this.state && this.state.proxyUrl === url ? this.state : null;
    return {
      mode: own ? "fetched" : "missing",
      path: own ? this.pemPath : null,
      fingerprint: own?.fingerprint ?? null,
      validTo: own?.validTo ?? null,
      fetchedAt: own?.fetchedAt ?? null,
      changed: own?.changedAt ? { at: own.changedAt, previous: own.previousFingerprint ?? "" } : null,
      error: this.error?.proxyUrl === url ? this.error.message : null,
      plainHttp,
    };
  }

  private async save(state: StoredCa, after: readonly FileWrite[] = []): Promise<void> {
    const content = JSON.stringify(state, null, 2) + "\n";
    await this.folder.writeTogether([{ path: this.statePath, content, mode: 0o600 }, ...after]);
  }

  /** Resolves once every write handed in so far has ended. */
  async idle(): Promise<void> {
    await this.chain;
  }
}
