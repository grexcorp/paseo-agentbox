import { useQuery } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { PORT_RETRY_MS, jobStatusRpc, type JobState, type JobStatus } from "../shared/switchboard/rpc";
import type { Settings } from "../shared/switchboard/settings";
import type { Known } from "./known";
import { SB_JOB_KEY } from "./keys";
import { statusPollMs } from "./sb-phase";

/*
 * The one read of where the job is (the job's status), for every surface that shows or allows something by it:
 * the Messages tab and the Overview's tiles, Scheduled runs, Threads and Connections, with one key and one pace.
 * It is also the one place the part's answer becomes a `Known`: a status that says the part could not read the
 * document (`unread`) is not readable here, like an answer that failed, so no other client file has a way of its own
 * to say "not readable" for the job.
 */

/** Where the job is, as read: the part's status, but never `unread`, which is no read (`jobKnown`). */
export interface JobRead {
  state: Exclude<JobState, "unread">;
  /** The part tries its listen address again, so the state may change by itself (`jobStatusRpc`). */
  retrying?: true | undefined;
}

/**
 * The part's answer as the view models take it: still read while nothing has answered, not readable where the read
 * failed with nothing before it or the part could not read the document (`unread`), else read.
 */
export function jobKnown(data: JobStatus | undefined, isError: boolean): Known<JobRead> {
  if (data === undefined) return isError ? { state: "failed" } : { state: "reading" };
  if (data.state === "unread") return { state: "failed" };
  return { state: "read", value: { state: data.state, ...(data.retrying ? { retrying: true } : {}) } };
}

/**
 * Where the job is, read again on every saved change of the document (`revision`: what changed since the copy follows
 * it), and every `PORT_RETRY_MS`, as often as the part tries the port, while the job is here and the part waits
 * (`statusPollMs`).
 */
export function useJobStatus(document: Known<Settings>, revision: string | null): Known<JobRead> {
  const status = useRpc(jobStatusRpc);
  const query = useQuery({
    queryKey: [...SB_JOB_KEY, revision],
    queryFn: () => status({}),
    placeholderData: (previous) => previous,
    refetchInterval: (q) =>
      statusPollMs(
        document,
        q.state.data === undefined ? { state: "reading" } : jobKnown(q.state.data, false),
        PORT_RETRY_MS,
      ),
  });
  return jobKnown(query.data, query.isError);
}
