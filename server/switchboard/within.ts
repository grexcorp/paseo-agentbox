// The part's words for a time limit: a deadline's error (`DeadlineError`, `server/deadline.ts`) as the part's own
// request error. The limits themselves are the lifetime's (`server/lifetime.ts`): every deadline of the part comes from
// it, on the plugin's one clock, and a Paseo call runs under one through `Deadline.run`. Paseo has no way to cancel a
// call: a read is limited in `reads.ts`, a write through `timedWrite` in `writes.ts`, which states what happens when it
// completes after its limit. None begins once the deadline of the turn or RPC it is made in has passed.
import { DeadlineError, type Deadline } from "../deadline";
import type { Lifetime } from "../lifetime";
import { requestError } from "./texts";

/** What the part takes of the plugin's lifetime for its time limits: deadlines on the plugin's one clock. */
export type PartTime = Pick<Lifetime, "deadline">;

/** The fixed time-limit error for a deadline's error, any other as it is. */
const asTimeLimit = (error: unknown): unknown =>
  error instanceof DeadlineError ? requestError.timeLimit(error.ms) : error;

/**
 * `limited`, a call raced against a deadline (`Deadline.run`): its answer, or the fixed time-limit error once that
 * deadline's limit has passed; any other error as it is.
 */
export function within<T>(limited: Promise<T>): Promise<T> {
  return limited.catch((error: unknown) => {
    throw asTimeLimit(error);
  });
}

/** `call()`, begun now unless `deadline` has passed: then it throws the fixed time-limit error, and nothing is called. */
export function beginWithin<T>(deadline: Deadline, call: () => Promise<T>): Promise<T> {
  if (deadline.passed) throw requestError.timeLimit(0);
  return call();
}

/** The limit of one CLI call of at most `ms`, within what is left of `deadline`; throws the fixed time-limit error once it has passed. */
export function limitWithin(deadline: Deadline, ms: number): number {
  try {
    return deadline.limit(ms);
  } catch (error) {
    throw asTimeLimit(error);
  }
}
