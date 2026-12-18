// The one rule for which project a message reaches (SN1): a message names its target by the exact name Paseo lists
// for it, a name Paseo lists for more than one project names none, and a message agent is started only in a project
// with a root path. The request path (`decideMessage`), the agent instructions (`instructionsAnswer`) and the notes on
// pair rules (`pairNotes`) all go by it, so a route the screens call working is one a message reaches, and the
// instructions name only targets a message reaches (docs/classes/state-per-surface.md: display against the code that
// runs).
import { firstBy } from "../../shared/first-by";
import type { PaseoProject } from "./reads";

/** The project a message's `to` names, or why it names none: no project by that name, or more than one. */
export type TargetByName<P> = { ok: true; project: P } | { ok: false; reason: "unknown-target" | "ambiguous-target" };

/** Why no message reaches a project: Paseo does not list it, lists its name for another project too, or it has no root path. */
export type Unreached = "unlisted" | "name-shared" | "no-root";

/** Paseo's project list as message targets, looked up through maps made once: the list has no cap. */
export interface Targets<P> {
  byName(to: string): TargetByName<P>;
  /**
   * Whether a message reaches `projectId`: the name a message gives it (null while Paseo does not list it), and every
   * reason none reaches it, in a fixed order (`unlisted` alone, else `name-shared` and `no-root`); reached when empty.
   */
  reach(projectId: string): { name: string | null; why: Unreached[] };
}

/** How the targets read a project: its ID, the name Paseo lists it under, and its root path. */
export interface ProjectFields<P> {
  id(project: P): string;
  name(project: P): string;
  root(project: P): string | null | undefined;
}

/** How the targets read Paseo's project list as `paseo.projects.list` answers it. */
export const PASEO_FIELDS: ProjectFields<PaseoProject> = {
  id: (p) => p.projectId,
  name: (p) => p.projectDisplayName,
  root: (p) => p.projectRootPath,
};

/** The root path a message agent is started in, or null when the project has none (the request path's `no-root-path`). */
export function startRoot(root: string | null | undefined): string | null {
  return root ? root : null;
}

/** The targets of `projects`, each read through `fields`. */
export function messageTargets<P>(projects: readonly P[], fields: ProjectFields<P>): Targets<P> {
  const named = new Map<string, P[]>();
  for (const project of projects) {
    const same = named.get(fields.name(project));
    if (same === undefined) named.set(fields.name(project), [project]);
    else same.push(project);
  }
  const byId = firstBy(projects, fields.id);
  const byName = (to: string): TargetByName<P> => {
    const matches = named.get(to) ?? [];
    if (matches.length === 0) return { ok: false, reason: "unknown-target" };
    if (matches.length > 1) return { ok: false, reason: "ambiguous-target" };
    return { ok: true, project: matches[0]! };
  };
  return {
    byName,
    reach(projectId) {
      const project = byId.get(projectId);
      if (project === undefined) return { name: null, why: ["unlisted"] };
      const name = fields.name(project);
      const why: Unreached[] = [];
      // Reached by name exactly when its own name, as a message gives it, leads back to it.
      const found = byName(name);
      if (!found.ok || fields.id(found.project) !== projectId) why.push("name-shared");
      if (startRoot(fields.root(project)) === null) why.push("no-root");
      return { name, why };
    },
  };
}
