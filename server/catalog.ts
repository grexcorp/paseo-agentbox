import { timeoutSignal } from "./lifetime";
import type { CatalogService } from "../shared/rpc";
import { SharedRead } from "./shared-read";
import type { LogText } from "./log-text";
import { errorText } from "./stop";
import { wallMs } from "./time";

export interface CatalogSnapshot {
  services: CatalogService[];
  fetchedAt: number | null;
  /** Why the last read failed, as the app shows it; null after a read that worked. */
  error: LogText | null;
}

/**
 * Caches the services granted to the plugin's identity. Infisical allows 60 reads per minute, so
 * readers share one cached list and one read at a time. A refresh never reports a read that began
 * before it was asked for.
 */
export class Catalog {
  private services: CatalogService[] = [];
  private fetchedAt: number | null = null;
  private error: LogText | null = null;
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
          this.error = null;
          this.onRead(services);
          return services;
        },
        (error: unknown) => {
          this.error = errorText(error);
          throw error;
        },
      ),
    );
  }

  snapshot(): CatalogSnapshot {
    return { services: this.services, fetchedAt: this.fetchedAt, error: this.error };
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
