// The one time limit for Paseo calls. Paseo has no way to cancel a call: a read is limited in `reads.ts`, a write
// through `timedWrite` in `writes.ts`, which states what happens when it completes after its limit. Each call runs
// under the deadline of the turn or RPC it is made in (`server/deadline.ts`): none begins once that has passed.
import { DeadlineError, type Deadline } from "../deadline";
import { requestError } from "./texts";

/** The fixed time-limit error for a deadline's error, any other as it is. */
const asTimeLimit = (error: unknown): unknown => (error instanceof DeadlineError ? requestError.timeLimit(error.ms) : error);

/**
 * `call()`, begun only while `deadline` has not passed, raced against the smaller of `ms` and what is left of it: its
 * answer, or a rejection with the fixed time-limit error once that has passed, at once and without the call when the
 * deadline had passed before it.
 */
export function within<T>(deadline: Deadline, ms: number, call: () => Promise<T>): Promise<T> {
  return deadline.run(ms, call).catch((error: unknown) => {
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
