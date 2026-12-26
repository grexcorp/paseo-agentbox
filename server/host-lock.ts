import { logLine } from "./log-text";
import { RpcError } from "./stop";

/**
 * The host-level lock around sessions. Launches hold it shared; changes that must not interleave
 * with them (connection change, credential change, stop) hold it exclusively. An
 * exclusive holder waits for every shared lease to end and keeps new ones out until it is done;
 * exclusive holders run one after another, in the order they asked. Waiters are served in order,
 * so a waiting exclusive holder is not overtaken by later launches.
 */
export class HostLock {
  private holders = 0;
  private exclusiveHeld = false;
  private readonly waiting: Array<{ exclusive: boolean; grant: () => void }> = [];

  /**
   * Waits for a shared lease that ends once `ends` aborts (a launch's: its time limit), so the lease has no timer of
   * its own and ends on whatever clock ends the caller. When `ends` aborts first, the request leaves the queue and the
   * promise rejects with `LockWaitAbortedError`; nothing was held then.
   */
  shared(ends: AbortSignal): Promise<Lease> {
    if (ends.aborted) return Promise.reject(new LockWaitAbortedError());
    if (!this.exclusiveHeld && this.waiting.length === 0) return Promise.resolve(this.grant(ends));
    return new Promise<Lease>((resolve, reject) => {
      const waiter = {
        exclusive: false,
        grant: () => {
          ends.removeEventListener("abort", onAbort);
          resolve(this.grant(ends));
        },
      };
      const onAbort = () => {
        const i = this.waiting.indexOf(waiter);
        if (i >= 0) this.waiting.splice(i, 1);
        this.pump();
        reject(new LockWaitAbortedError());
      };
      ends.addEventListener("abort", onAbort, { once: true });
      this.waiting.push(waiter);
    });
  }

  /** Runs `work` alone: after every shared lease ended, before any later lease or exclusive run. */
  async exclusive<T>(work: () => Promise<T>): Promise<T> {
    if (this.exclusiveHeld || this.holders > 0 || this.waiting.length > 0) {
      await new Promise<void>((resolve) => this.waiting.push({ exclusive: true, grant: resolve }));
    }
    this.exclusiveHeld = true;
    try {
      return await work();
    } finally {
      this.exclusiveHeld = false;
      this.pump();
    }
  }

  /** @internal A lease, ending once `ends` aborts when given. */
  grant(ends?: AbortSignal): Lease {
    this.holders++;
    return new Lease(this, ends);
  }

  /** @internal */
  release(): void {
    this.holders--;
    if (this.holders === 0) this.pump();
  }

  private pump(): void {
    while (!this.exclusiveHeld) {
      const head = this.waiting[0];
      if (!head) return;
      if (head.exclusive) {
        if (this.holders > 0) return;
        this.waiting.shift();
        // Marked held at once, so nothing slips in before the holder resumes.
        this.exclusiveHeld = true;
        head.grant();
        return;
      }
      this.waiting.shift();
      head.grant();
    }
  }
}

/**
 * A shared hold on the host lock. One `HostLock.shared` gives ends with the signal it was asked with; a fork is work that outlives the
 * lease (a session fetch the launch stops waiting for) and ends in its own turn.
 */
export class Lease {
  private held = true;
  private readonly lock: HostLock;
  private readonly ends: AbortSignal | undefined;
  private readonly end = () => this.release();

  constructor(lock: HostLock, ends?: AbortSignal) {
    this.lock = lock;
    this.ends = ends;
    ends?.addEventListener("abort", this.end, { once: true });
  }

  get active(): boolean {
    return this.held;
  }

  /**
   * A second lease on the same hold, granted at once even while an exclusive holder waits, for
   * work that may outlive the caller's lease (a session fetch the launch stops waiting for).
   * Throws once this lease has ended.
   */
  fork(): Lease {
    if (!this.held) throw new LeaseEndedError();
    return this.lock.grant();
  }

  release(): void {
    if (!this.held) return;
    this.held = false;
    this.ends?.removeEventListener("abort", this.end);
    this.lock.release();
  }
}

export class LockWaitAbortedError extends RpcError {
  constructor() {
    super(logLine`Gave up waiting for the host lock`);
    this.name = "LockWaitAbortedError";
  }
}

export class LeaseEndedError extends RpcError {
  constructor() {
    super(logLine`The start ran out of time`);
    this.name = "LeaseEndedError";
  }
}

/** Runs work one item at a time, in the order it was handed in. */
export class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve();
  private pending = 0;

  run<T>(work: () => Promise<T> | T): Promise<T> {
    this.pending++;
    const next = this.tail.then(work);
    const ended = () => void this.pending--;
    // Without the result, which only the caller gets: the queue outlives it.
    this.tail = next.then(ended, ended);
    return next;
  }

  /** Whether something handed in still runs or waits for its turn. */
  get busy(): boolean {
    return this.pending > 0;
  }

  /** Resolves once everything handed in so far has run. */
  async idle(): Promise<void> {
    await this.tail;
  }
}
