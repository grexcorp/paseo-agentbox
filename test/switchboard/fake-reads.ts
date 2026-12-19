// Reads for the cost tests of the part's modules that take `Reads` (`sb-project-lists`): they measure the module's own
// work on long lists, so the reads answer the lists as they are, without the fake host's own work per item. Every
// other test of a module that takes `Reads` runs it on the one fake host (`host-reads.ts`).
import type { Reads } from "../../server/switchboard/reads";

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
