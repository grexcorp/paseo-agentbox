import { timeoutSignal } from "./lifetime";
import type { CatalogFailure, CatalogService } from "../shared/rpc";
import { OtherAddressError } from "./credential-store";
import { InfisicalError, untrusted } from "./infisical";
import { SharedRead } from "./shared-read";
import type { LogText } from "./log-text";
import { errorText } from "./stop";
import { wallMs } from "./time";

export interface CatalogSnapshot {
  services: CatalogService[];
  fetchedAt: number | null;
  /** Why the last read failed, as the app shows it; null after a read that worked. */
  error: LogText | null;
  /** The kind of that failure (`failureOf`); null exactly when `error` is. */
  failure: CatalogFailure | null;
}

/** The kind of a failed read, from Infisical's status and code; `other` for an error that is not Infisical's. */
export function failureOf(error: unknown): CatalogFailure {
  if (error instanceof OtherAddressError) return { kind: "other-address", status: null };
  if (!(error instanceof InfisicalError)) return { kind: "other", status: null };
  const status = error.status;
  // No answer at all: a certificate not trusted, not reachable, or no answer in time.
  if (status === null) return { kind: untrusted(error.message) ? "certificate" : "unreachable", status };
  // An answer that refused nothing, such as one without an access token.
  if (status < 400) return { kind: "other", status };
  if (error.code === "ServiceNotGranted") return { kind: "not-granted", status };
  if (status === 401 || status === 403) return { kind: "denied", status };
  if (status >= 500) return { kind: "unavailable", status };
  return { kind: "refused", status };
}

/**
 * Caches the services granted to the plugin's identity. Infisical allows 60 reads per minute, so
 * readers share one cached list and one read at a time. A refresh never reports a read that began
 * before it was asked for.
 */
export class Catalog {
  private services: CatalogService[] = [];
  private fetchedAt: number | null = null;
  /** When the last read failed; null after one that worked. */
  private failedAt: number | null = null;
  private error: LogText | null = null;
  private failure: CatalogFailure | null = null;
  private readonly reads: SharedRead<CatalogService[]>;

  constructor(
    private readonly load: (signal?: AbortSignal) => Promise<CatalogService[]>,
    private readonly now: () => number = wallMs,
    private readonly timeoutMs = 15_000,
    /** Called after every successful read, with the list as read. */
    private readonly onRead: (services: CatalogService[]) => void = () => {},
  ) {
    // Shared by all callers, so it runs on its own time limit rather than one caller's signal.
    this.reads = new SharedRead(() =>
      this.load(timeoutSignal(this.timeoutMs)).then(
        (services) => {
          this.services = services;
          this.fetchedAt = this.now();
          this.failedAt = null;
          this.error = null;
          this.failure = null;
          this.onRead(services);
          return services;
        },
        (error: unknown) => {
          this.failedAt = this.now();
          this.error = errorText(error);
          this.failure = failureOf(error);
          throw error;
        },
      ),
    );
  }

  snapshot(): CatalogSnapshot {
    return { services: this.services, fetchedAt: this.fetchedAt, error: this.error, failure: this.failure };
  }

  /** Whether a read is under way or waits for its turn, so the snapshot is not the last word. */
  get busy(): boolean {
    return this.reads.busy;
  }

  /** Whether no read goes on and the last one failed less than `ms` ago, so its error still stands. */
  failedWithin(ms: number): boolean {
    if (this.busy || this.failedAt === null) return false;
    const ago = this.now() - this.failedAt;
    return ago >= 0 && ago < ms;
  }

  /** Returns a list no older than `maxAgeMs`, reading when needed. Throws when none is available. */
  async get(maxAgeMs: number): Promise<CatalogService[]> {
    if (this.fetchedAt !== null && this.now() - this.fetchedAt <= maxAgeMs) return this.services;
    return this.reads.any();
  }

  /** Reads the list again, with a read that begins after this call. */
  refresh(): Promise<CatalogService[]> {
    return this.reads.latest();
  }
}
