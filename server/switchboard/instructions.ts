// The agent instructions (GLOSSARY "Agent instructions"): the text `agent.open.before` appends to the
// system prompt of an agent in a project that an allowed pair rule starts or ends in, or that allows
// schedules set by agents. It only tells the agent how to use the listener; every request is still decided
// on its own, so a text that is out of date (pairs changed since the agent opened) costs a 404 at most.
import type { Instructions } from "../../shared/switchboard/rpc";
import { agentUrl, PairIndex, stage3Rules, type Settings } from "../../shared/switchboard/settings";
import type { PaseoProject, Reads } from "./reads";
import { messageTargets, PASEO_FIELDS } from "./targets";
import { instructionsText, oneLine } from "./texts";

/** The longest target name the text names; a longer one is left out. */
const NAME_MAX = 100;

/** Whether the text can name `name` as a request must give it: not blank, on one line, at most `NAME_MAX` long. */
const nameable = (name: string): boolean => name.trim() !== "" && oneLine(name) === name && name.length <= NAME_MAX;

/**
 * The text for an agent in `projectId` under `values`, or why it gets none: stage 2 off (`messages-off`), no address for
 * agents that counts (`no-address`), neither an allowed pair rule from or to the project nor schedules set by agents
 * on for it (`nothing`), or allowed rules from or to it, none of which a message travels (`no-target`). A message
 * reaches a project by the request path's rule (`messageTargets`: a name Paseo lists for that project alone, and a root
 * path). The targets are the projects of the allowed rules from it that a message reaches, by that name, in name order;
 * one the text cannot name as it is is left out. It is told how to reply only where a message reaches it.
 */
export function instructionsAnswer(
  values: Settings,
  projectId: string,
  projects: readonly PaseoProject[],
): Instructions {
  if (!values.stage2Enabled) return { told: "none", why: "messages-off" };
  const url = agentUrl(values);
  if (url === null) return { told: "none", why: "no-address" };
  // Each rule decided through one index of the rules: `pairRule` per rule would walk all rules per rule.
  const rules = new PairIndex(values);
  const allowed = values.pairs.filter((rule) => rules.pairRule(rule.fromProject, rule.toProject) === rule);
  // One target per rule, so looked up through maps made once: Paseo's project list has no cap.
  const reachable = messageTargets(projects, PASEO_FIELDS);
  const into = allowed.some((rule) => rule.toProject === projectId);
  const replies = into && reachable.reach(projectId).why.length === 0;
  const out = allowed.filter((rule) => rule.fromProject === projectId);
  const targets = out
    .map((rule) => reachable.reach(rule.toProject))
    .flatMap(({ name, why }) => (name !== null && why.length === 0 && nameable(name) ? [name] : []))
    .sort((a, b) => a.localeCompare(b));
  const schedules = stage3Rules(values, projectId);
  if (targets.length === 0 && !replies && schedules === null)
    return { told: "none", why: out.length > 0 || into ? "no-target" : "nothing" };
  return { told: "text", text: instructionsText(url, targets, replies, schedules) };
}

/** The text for an agent in `projectId` under `values`, or null when it gets none (`instructionsAnswer` says why). */
export function instructionsFor(values: Settings, projectId: string, projects: readonly PaseoProject[]): string | null {
  const answer = instructionsAnswer(values, projectId, projects);
  return answer.told === "text" ? answer.text : null;
}

/**
 * The text for an agent opened in `workspaceId`, read now: the settings, the workspace's project and Paseo's project
 * list, at once. Null when it gets none, also under an invalid document (logged where stage 2 applies it); rejects
 * with the error of a read that failed, which the caller logs.
 */
export async function readInstructions(reads: Reads, workspaceId: string): Promise<string | null> {
  const [settings, project, projects] = await Promise.all([
    reads.settings(),
    reads.workspaceProject(workspaceId),
    reads.projects(),
  ]);
  if (settings.state === "unread") throw settings.error;
  if (!project.ok) throw project.error;
  if (!projects.ok) throw projects.error;
  if (settings.state === "invalid" || project.value === null) return null;
  return instructionsFor(settings.values, project.value, projects.value);
}
