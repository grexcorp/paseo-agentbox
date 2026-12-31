// The agent instructions (GLOSSARY "Agent instructions"): the text `agent.open.before` appends to the
// system prompt of an agent in a project that an allowed pair rule starts or ends in, or that allows
// schedules set by agents. The text is one for all of them and changes only with the address for agents (invariant SM3):
// a changed one would have Paseo drop the chat's cached prompt and the model's earlier thinking. What differs by project,
// the projects it may message and its limits for schedules, stands in two variables the text names. Both only tell the
// agent how to use the listener; every request is still decided on its own, so what is out of date (pairs changed since
// the agent opened) costs a 404 at most.
import type { Instructions } from "../../shared/switchboard/rpc";
import { agentUrl, PairIndex, stage3Rules, type Settings } from "../../shared/switchboard/settings";
import type { PaseoProject, Reads } from "./reads";
import { messageTargets, PASEO_FIELDS } from "./targets";
import { instructionsText, listValue, oneLine, PROJECTS_VARIABLE, schedulesValue, SCHEDULES_VARIABLE } from "./texts";

/** The longest target name the instructions name; a longer one is left out. */
const NAME_MAX = 100;

/** Whether `name` can be given as a request must give it: not blank, on one line, at most `NAME_MAX` long. */
const nameable = (name: string): boolean => name.trim() !== "" && oneLine(name) === name && name.length <= NAME_MAX;

/** What an agent is told: the text and the variables it names, each only where it holds something. */
export interface Told {
  text: string;
  variables: Readonly<Record<string, string>>;
}

type Answer = ({ told: "text" } & Told) | Extract<Instructions, { told: "none" }>;

function variablesOf(targets: readonly string[], schedules: ReturnType<typeof stage3Rules>): Told["variables"] {
  return {
    ...(targets.length > 0 ? { [PROJECTS_VARIABLE]: listValue(targets) } : {}),
    ...(schedules !== null ? { [SCHEDULES_VARIABLE]: schedulesValue(schedules) } : {}),
  };
}

/**
 * What an agent in `projectId` is told under `values`, or why nothing: stage 2 off (`messages-off`), no address for
 * agents that counts (`no-address`), neither an allowed pair rule from or to the project nor schedules set by agents
 * on for it (`nothing`), or allowed rules from or to it, none of which a message travels (`no-target`). A message
 * reaches a project by the request path's rule (`messageTargets`: a name Paseo lists for that project alone, and a root
 * path). The targets are the projects of the allowed rules from it that a message reaches, by that name, in name order;
 * one that cannot be named as it is is left out. With `projects` null, Paseo's list could not be read: then any allowed
 * rule counts, and no target is named.
 */
export function instructionsAnswer(
  values: Settings,
  projectId: string,
  projects: readonly PaseoProject[] | null,
): Answer {
  if (!values.stage2Enabled) return { told: "none", why: "messages-off" };
  const url = agentUrl(values);
  if (url === null) return { told: "none", why: "no-address" };
  // Each rule decided through one index of the rules: `pairRule` per rule would walk all rules per rule.
  const rules = new PairIndex(values);
  const allowed = values.pairs.filter((rule) => rules.pairRule(rule.fromProject, rule.toProject) === rule);
  const into = allowed.some((rule) => rule.toProject === projectId);
  const out = allowed.filter((rule) => rule.fromProject === projectId);
  const concerned = into || out.length > 0;
  const schedules = stage3Rules(values, projectId);
  const text = instructionsText(url);
  if (projects === null)
    return concerned || schedules !== null
      ? { told: "text", text, variables: variablesOf([], schedules) }
      : { told: "none", why: "nothing" };
  // One target per rule, so looked up through maps made once: Paseo's project list has no cap.
  const reachable = messageTargets(projects, PASEO_FIELDS);
  const replies = into && reachable.reach(projectId).why.length === 0;
  const targets = out
    .map((rule) => reachable.reach(rule.toProject))
    .flatMap(({ name, why }) => (name !== null && why.length === 0 && nameable(name) ? [name] : []))
    .sort((a, b) => a.localeCompare(b));
  if (targets.length === 0 && !replies && schedules === null)
    return { told: "none", why: concerned ? "no-target" : "nothing" };
  return { told: "text", text, variables: variablesOf(targets, schedules) };
}

/** What an agent in `projectId` is told under `values`, or null for nothing (`instructionsAnswer` says why). */
export function instructionsFor(
  values: Settings,
  projectId: string,
  projects: readonly PaseoProject[] | null,
): Told | null {
  const answer = instructionsAnswer(values, projectId, projects);
  return answer.told === "text" ? { text: answer.text, variables: answer.variables } : null;
}

/** What the messages screen shows of an answer: the text, and under it what the project's variables hold. */
export function shownInstructions(answer: Answer): Instructions {
  if (answer.told === "none") return answer;
  const held = Object.entries(answer.variables).map(([name, value]) => `$${name}: ${value}`);
  return { told: "text", text: held.length === 0 ? answer.text : `${answer.text}\n\n${held.join("\n")}` };
}

/** What the last reads that went through found, for an open whose own reads fail. */
export interface LastRead {
  /** Paseo's project list, null before the first. */
  projects: readonly PaseoProject[] | null;
  /** Each workspace's project (null: Paseo does not know the workspace or its project). */
  projectOf: Map<string, string | null>;
}

/**
 * What an agent opened in `workspaceId` is told, read now: the settings, the workspace's project and Paseo's project
 * list, at once; null for nothing, also under an invalid document (logged where stage 2 applies it). A read that failed
 * takes nothing away (invariant SM3): in its place stand the settings `applied` and what `last` holds, which each read
 * that went through renews. Without either, the agent gets the text without the variables nobody could fill. `failed`
 * is the error of a failed read, for the caller's log line, or null.
 */
export async function readInstructions(
  reads: Reads,
  workspaceId: string,
  applied: Settings,
  last: LastRead,
): Promise<{ told: Told | null; failed: { error: unknown } | null }> {
  const [settings, project, projects] = await Promise.all([
    reads.settings(),
    reads.workspaceProject(workspaceId),
    reads.projects(),
  ]);
  if (project.ok) last.projectOf.set(workspaceId, project.value);
  if (projects.ok) last.projects = projects.value;
  const failed =
    settings.state === "unread" ? { error: settings.error } : !project.ok ? project : !projects.ok ? projects : null;
  if (settings.state === "invalid") return { told: null, failed };
  const values = settings.state === "ready" ? settings.values : applied;
  const projectId = last.projectOf.get(workspaceId);
  if (projectId === null) return { told: null, failed };
  if (projectId !== undefined) return { told: instructionsFor(values, projectId, last.projects), failed };
  // Whose project it is nobody knows: the text is right for any project, and says what a missing variable means.
  const url = values.stage2Enabled ? agentUrl(values) : null;
  return { told: url === null ? null : { text: instructionsText(url), variables: {} }, failed };
}
