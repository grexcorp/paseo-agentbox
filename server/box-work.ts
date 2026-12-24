/*
 * What works with Podman on boxes at the same time (invariant B28): the actions on boxes, the first container of a new
 * image, in which Podman answers no other call for minutes, and the removal of old images.
 */

/** An action's part: from `begin` to `end`, but for the time it waits for an image (`pause` to `resume`). */
export interface BoxLease {
  /** The action takes no step of its own until `resume`: it waits for an image. */
  pause(): void;
  /** The action goes on, once nothing has the boxes' actions wait. */
  resume(): Promise<void>;
  end(): void;
}

export class BoxWork {
  /** The actions begun and not ended, and those of them that take steps now. */
  private begun = 0;
  private stepping = 0;
  /** What the actions wait for now: a first container, or a removal. */
  private closed: Promise<unknown> | null = null;
  private idle: Array<() => void> = [];

  /** `free` is called whenever the last action has ended. */
  constructor(private readonly free: () => void = () => undefined) {}

  /** Whether no action is under way, also none that waits for an image. */
  get none(): boolean {
    return this.begun === 0;
  }

  /** Resolves once the actions need not wait; null when they need not now. */
  opened(): Promise<void> | null {
    if (this.closed === null) return null;
    return (async () => {
      while (this.closed !== null) await this.closed;
    })();
  }

  /** Begins an action: at once, or once the actions need not wait. */
  begin(): BoxLease | Promise<BoxLease> {
    const opened = this.opened();
    return opened === null ? this.lease() : opened.then(() => this.begin());
  }

  /** Runs `work` while no action takes a step: new ones wait, and `quiet` says how long those under way are waited for. */
  async alone<T>(work: () => Promise<T>, quiet: (idle: Promise<void>) => Promise<unknown>): Promise<T> {
    // Looked at and set in one go, so of two that waited only one begins.
    while (this.closed !== null) await this.closed;
    const run = (async () => {
      if (this.stepping > 0) await quiet(new Promise<void>((resolve) => this.idle.push(resolve)));
      return work();
    })();
    const closed = run.then(
      () => undefined,
      () => undefined,
    );
    this.closed = closed;
    try {
      return await run;
    } finally {
      this.closed = null;
    }
  }

  private lease(): BoxLease {
    let state: "steps" | "waits" | "ended" = "steps";
    this.begun++;
    this.stepping++;
    const stops = () => {
      if (state !== "steps") return;
      if (--this.stepping === 0) for (const resolve of this.idle.splice(0)) resolve();
    };
    return {
      pause: () => {
        stops();
        if (state === "steps") state = "waits";
      },
      resume: async () => {
        while (this.closed !== null) await this.closed;
        if (state !== "waits") return;
        state = "steps";
        this.stepping++;
      },
      end: () => {
        if (state === "ended") return;
        stops();
        state = "ended";
        if (--this.begun === 0) this.free();
      },
    };
  }
}
