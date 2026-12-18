// Notes on pair rules that cannot work, for the messages screen, ported from Switchboard's `server/plugin.ts`. Checked
// against the lists the form offers (`Reads.lists`), so a rule the form could create gets no note. Information only:
// a note never changes which rules count; `pairRule` and the request path decide that. The receiving project is
// checked by the request path's own rule for a message's target (`messageTargets`), so a rule without a note is one
// whose target a message reaches.
import type { Lists, PairNoteKind, PairNotes } from "../../shared/switchboard/rpc";
import type { PairRule } from "../../shared/switchboard/settings";
import { firstBy } from "../../shared/first-by";
import { messageTargets, type Targets, type Unreached } from "./targets";
import { pairNoteText } from "./texts";

type ListedProject = Lists["projects"][number];

/** Paseo's lists looked up by ID, made once for all rules: the lists have no cap, so no rule walks them. */
interface Indexed {
  projects: Map<string, ListedProject>;
  /** The projects as a message's targets, by the request path's rule. */
  targets: Targets<ListedProject>;
  /** Each provider's model IDs. */
  providers: Map<string, Set<string>>;
}

/** The note for each reason a message does not reach the receiving project. */
const TO_NOTES: Record<Unreached, PairNoteKind> = {
  unlisted: "to-unlisted",
  "name-shared": "to-name-shared",
  "no-root": "to-no-root",
};

/** Every reason `rule` cannot work under `lists`, in a fixed order. */
function noteKinds(rule: PairRule, lists: Indexed): PairNoteKind[] {
  const kinds: PairNoteKind[] = [];
  if (!lists.projects.has(rule.fromProject)) kinds.push("from-unlisted");
  for (const why of lists.targets.reach(rule.toProject).why) kinds.push(TO_NOTES[why]);
  // The lists hold enabled providers only, so a disabled one counts as not offered.
  const models = lists.providers.get(rule.provider);
  if (models === undefined) kinds.push("provider-not-offered");
  else if (!models.has(rule.model)) kinds.push("model-not-offered");
  return kinds;
}

/** Each rule, in order, with a note for every reason it cannot work. */
export function pairNotes(rules: readonly PairRule[], lists: Lists): PairNotes {
  const providers = new Map(
    [...firstBy(lists.providers, (p) => p.provider)].map(([id, p]) => [id, new Set(p.models.map((m) => m.id))]),
  );
  const indexed: Indexed = {
    projects: firstBy(lists.projects, (p) => p.projectId),
    targets: messageTargets(lists.projects, { id: (p) => p.projectId, name: (p) => p.name, root: (p) => p.rootPath }),
    providers,
  };
  return rules.map((rule) => ({
    rule: {
      fromProject: rule.fromProject,
      toProject: rule.toProject,
      provider: rule.provider,
      model: rule.model,
      mode: rule.mode,
    },
    notes: noteKinds(rule, indexed).map((kind) => ({ kind, text: pairNoteText[kind] })),
  }));
}
