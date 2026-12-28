// How many of a project's agents work right now, as Paseo lists them, for the project's sheet (S15).
import { openAgents } from "./open-agents";
import type { PaseoCalls } from "./stop";

/**
 * The agents of the project `projectId` whose turn runs, those in the background too, since they run in its box as well.
 * Rejects when the list can't be read to its end: a number that leaves some out would read as all of them.
 */
export async function workingAgents(paseo: Pick<PaseoCalls, "agents">, projectId: string): Promise<number> {
  const open = await openAgents(paseo, true, (ask) => ask());
  if (open === null) throw new Error("Paseo's agent list could not be read to its end");
  return open.filter(({ agent, project }) => project?.projectKey === projectId && agent.status === "running").length;
}
