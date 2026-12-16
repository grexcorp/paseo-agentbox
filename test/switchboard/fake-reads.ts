// Reads for the tests of the part's modules that take `Reads` and do no I/O of their own.
import type { PaseoCalls } from "../../server/stop";
import type { Reads } from "../../server/switchboard/reads";
import { requestReads, type RequestReads } from "../../server/switchboard/request-decision";

/** Reads that answer from fixed values; any other read fails the test. */
export function fakeReads(over: Partial<Reads>): Reads {
  const unused = (name: string) => () => {
    throw new Error(`unexpected read: ${name}`);
  };
  return {
    agent: unused("agent"),
    openAgents: unused("openAgents"),
    recentAgents: unused("recentAgents"),
    projects: unused("projects"),
    workspaceProject: unused("workspaceProject"),
    lists: unused("lists"),
    firstTurn: unused("firstTurn"),
    settings: unused("settings"),
    scheduleList: unused("scheduleList"),
    ...over,
  } as Reads;
}

/** The same reads as a request's, which only its decisions open (`requestContext`). */
export function fakeRequestReads(over: Partial<Reads>): RequestReads {
  const reads = fakeReads(over);
  return requestReads({ on: () => reads, settings: reads.settings })({} as PaseoCalls);
}
