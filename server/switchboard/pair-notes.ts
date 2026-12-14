// Notes on pair rules that cannot work, for the messages screen, ported from Switchboard's `server/plugin.ts`. Checked
// against the lists the form offers (`Reads.lists`), so a rule the form could create gets no note. Information only:
// a note never changes which rules count; `pairRule` and the request path decide that.
import type { Lists, PairNoteKind, PairNotes } from "../../shared/switchboard/rpc";
import type { PairRule } from "../../shared/switchboard/settings";
import { pairNoteText } from "./texts";

/** Paseo's lists looked up by ID, made once for all rules: the lists have no cap, so no rule walks them. */
interface Indexed {
  projects: Map<string, Lists["projects"][number]>;
  /** Each provider's model IDs. */
  providers: Map<string, Set<string>>;
}

/** Every reason `rule` cannot work under `lists`, in a fixed order. */
function noteKinds(rule: PairRule, lists: Indexed): PairNoteKind[] {
  const kinds: PairNoteKind[] = [];
  if (!lists.projects.has(rule.fromProject)) kinds.push("from-unlisted");
  const to = lists.projects.get(rule.toProject);
  if (to === undefined) kinds.push("to-unlisted");
  // As the request path: without a root path no message agent can be started there.
  else if (!to.rootPath) kinds.push("to-no-root");
  // The lists hold enabled providers only, so a disabled one counts as not offered.
  const models = lists.providers.get(rule.provider);
  if (models === undefined) kinds.push("provider-not-offered");
  else if (!models.has(rule.model)) kinds.push("model-not-offered");
  return kinds;
}

/** The first entry for each key, as a walk with `find` would meet it. */
function firstBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T> {
  const map = new Map<string, T>();
  for (const item of items) if (!map.has(key(item))) map.set(key(item), item);
  return map;
}

/** Each rule, in order, with a note for every reason it cannot work. */
export function pairNotes(rules: readonly PairRule[], lists: Lists): PairNotes {
  const providers = new Map([...firstBy(lists.providers, (p) => p.provider)].map(([id, p]) => [id, new Set(p.models.map((m) => m.id))]));
  const indexed: Indexed = { projects: firstBy(lists.projects, (p) => p.projectId), providers };
  return rules.map((rule) => ({
    rule: { fromProject: rule.fromProject, toProject: rule.toProject, provider: rule.provider, model: rule.model, mode: rule.mode },
    notes: noteKinds(rule, indexed).map((kind) => ({ kind, text: pairNoteText[kind] })),
  }));
}
