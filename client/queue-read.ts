import { useCallback, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import {
  queueChangeRpc,
  queueRpc,
  queueSettingsRpc,
  type QueueAnswer,
  type QueueRead,
  type QueueSetting,
  type QueueStep,
} from "../shared/queue-rpc";
import { inTime } from "./hosts";
import { QUEUE_KEY, SB_LISTS_KEY } from "./keys";
import { STAYS_UNREAD } from "./read-again";

/*
 * What the Queue tab asks the daemon: how the queue is, every few seconds while the tab is open and in sight, and each
 * change. No answer in time is an answer of its own, never "nothing changed".
 */

/** How often the tab asks, and how often while the daemon still looks and measures. */
const READ_MS = 5_000;
const LOOKING_MS = 1_000;
/** How often it has the daemon look at every chat and measure anew, as the numbers it shows are to be as of now. */
export const LOOK_MS = 60_000;
/** How long a press on Check Again waits for the numbers it asked for; they are shown later if they come later. */
const LOOKED_MS = 20_000;
/** A change waits for what the daemon asks before it (the setup, the room), then for the write. */
const CHANGE_MS = 60_000;

type Ask = (input: { look: boolean; again: boolean }) => Promise<QueueRead>;

/** Reads the queue with `ask`, and says itself when the daemon is to measure; without React, for the tests. */
export function queueReader(ask: Ask, now: () => number, wait: (ms: number) => Promise<void>) {
  let looked: number | null = null;
  let pressed = false;
  return {
    /** The next read has everything looked at anew, also a file that could not be read, and ends once that is done. */
    press: () => void (pressed = true),
    async read(signal?: AbortSignal): Promise<QueueRead> {
      const again = pressed;
      const look = again || looked === null || now() - looked >= LOOK_MS;
      const asked = now();
      let read = await inTime(() => ask({ look, again }));
      if (look) looked = asked;
      // One that was not answered leaves the press to the next.
      if (!again) return read;
      pressed = false;
      while (read.looking && now() - asked < LOOKED_MS && signal?.aborted !== true) {
        await wait(LOOKING_MS);
        read = await inTime(() => ask({ look: false, again: false }));
      }
      return read;
    },
  };
}

/** What came of a change `ask` sends: unknown where no answer came. The error is not logged, as it may quote what was sent. */
export async function answerOf(ask: () => Promise<QueueAnswer>): Promise<QueueAnswer> {
  try {
    return await inTime(ask, CHANGE_MS);
  } catch {
    return { is: "unknown" };
  }
}

/** What came of *Read Again*, by the `read` that followed it: undefined where that one was not answered. */
export const readAgainAnswer = (read: QueueRead | undefined): QueueAnswer => ({
  is: read === undefined || read.cause?.why === "unreadable" ? "unreadable" : "done",
});

const later = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** The queue for as long as what calls it is shown, and its changes, each of which ends once the queue is read again. */
export function useQueue() {
  const client = useQueryClient();
  const getQueue = useRpc(queueRpc);
  const change = useRpc(queueChangeRpc);
  const set = useRpc(queueSettingsRpc);
  const latest = useRef<Ask>(getQueue);
  latest.current = getQueue;
  const reader = useRef<ReturnType<typeof queueReader> | null>(null);
  reader.current ??= queueReader((input) => latest.current(input), Date.now, later);
  const reads = reader.current;
  const query = useQuery({
    queryKey: QUEUE_KEY,
    queryFn: ({ signal }) => reads.read(signal),
    // An answer kept from before is shown at once and read again.
    staleTime: 0,
    refetchOnMount: "always",
    refetchInterval: ({ state }) => (state.data?.looking === true ? LOOKING_MS : READ_MS),
    refetchIntervalInBackground: false,
    // The next read is the retry, and one that failed is said at once.
    retry: false,
    meta: STAYS_UNREAD,
  });
  /** Ends a read under way, whose answer could be from before, and asks once more. */
  const fresh = useCallback(() => client.invalidateQueries({ queryKey: QUEUE_KEY }), [client]);
  const answered = useCallback(
    async (ask: () => Promise<QueueAnswer>) => {
      const answer = await answerOf(ask);
      await fresh();
      return answer;
    },
    [fresh],
  );
  const lookAnew = () => {
    reads.press();
    void client.invalidateQueries({ queryKey: SB_LISTS_KEY });
  };
  return {
    read: query.data,
    failed: query.isError || (query.data === undefined && query.errorUpdateCount > 0),
    /** Before `fresh`, or a press of `useReadAgain`: that read then looks at everything anew. */
    lookAnew,
    readAgain: async () => {
      lookAnew();
      await fresh();
      const now = client.getQueryState<QueueRead>(QUEUE_KEY);
      return readAgainAnswer(now?.status === "success" ? now.data : undefined);
    },
    change: (revision: number, step: QueueStep) => answered(() => change({ revision, step })),
    set: (revision: string, setting: QueueSetting) => answered(() => set({ revision, change: setting })),
  };
}
export type Queue = ReturnType<typeof useQueue>;

/** The queue as the daemon has it, for a line about it elsewhere: read once, and nothing is measured for it. */
export function useQueueAsItIs() {
  const getQueue = useRpc(queueRpc);
  return useQuery({ queryKey: QUEUE_KEY, queryFn: () => inTime(() => getQueue({ look: false, again: false })) });
}
