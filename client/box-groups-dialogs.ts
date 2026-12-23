import {
  addGroup,
  allOrNone,
  canAddGroup,
  canMoveKey,
  deleteGroup,
  groupNameProblem,
  groupNamed,
  groupOf,
  moveKey,
  newGroupId,
  renameGroups,
  type BoxGroup,
  type BoxGroups,
  type GroupsChange,
} from "../shared/box-groups";
import { BOX_TEXTS } from "./boxes-texts";
import { SAVE_TEXTS } from "./ui-texts";

/*
 * The dialogs of the Boxes tab's own groups, worked out without React: what they show, and the
 * change each sends. A change is a function the screen applies to the groups as saved when it
 * writes (`useSettingsUpdater`), never a document made from the one on screen; it is checked here
 * against the document shown, so the reader sees why it cannot be made, and `writeGroups` says
 * when the groups saved by then leave it nothing to do. A change of several steps: see `allOrNone`.
 * Groups only sort the list: nothing here makes a box action.
 */

/**
 * Writes a change with `update` (the updater, `useSettingsUpdater`, which applies it to the groups as
 * saved by then and never rejects: a save, reload or change that fails answers false, D4) and gives
 * the one sentence the screen shows, or null. A change that changes nothing on the groups shown (`shown`, those the
 * dialog checked it against, never newer ones) writes nothing; one that changes nothing on the groups saved by then (a
 * group deleted or a name taken meanwhile) says so, as does a write that answers false.
 */
export async function writeGroups(
  shown: BoxGroups,
  change: GroupsChange,
  update: (change: GroupsChange) => Promise<boolean>,
): Promise<string | null> {
  if (change(shown) === shown) return null;
  let changed = false;
  const ok = await update((latest) => {
    const next = change(latest);
    changed = next !== latest;
    return next;
  });
  if (!ok) return BOX_TEXTS.groupsNotSaved;
  return changed ? null : BOX_TEXTS.groupsChangedMeanwhile;
}

export interface GroupCheck {
  /** One sentence saying what is wrong; null when the change can be made. */
  error: string | null;
  /** The change to write; null with an error. */
  change: GroupsChange | null;
}

const refused = (error: string): GroupCheck => ({ error, change: null });

function nameError(name: string, groups: readonly BoxGroup[], except?: string): string | null {
  const problem = groupNameProblem(name, groups, except);
  return problem === null ? null : BOX_TEXTS.groupNameProblems[problem];
}

export interface MoveDialog {
  title: string;
  /** One per group in the order made, then "No group" (`id` null). */
  choices: Array<{ id: string | null; label: string }>;
  /** The row's group now; null for none. */
  current: string | null;
  newChoice: string;
  newPlaceholder: string;
  hint: string;
  confirm: string;
  working: string;
  /** The way to the Edit Groups dialog; null without groups. */
  edit: string | null;
}

/** The Move dialog of a row with a group key. */
export function moveDialog(saved: BoxGroups, row: { title: string; group: string }): MoveDialog {
  return {
    title: BOX_TEXTS.moveTitle(row.title),
    choices: [...saved.groups.map((g) => ({ id: g.id, label: g.name })), { id: null, label: BOX_TEXTS.noGroup }],
    current: groupOf(saved, row.group)?.id ?? null,
    newChoice: BOX_TEXTS.newGroupChoice,
    newPlaceholder: BOX_TEXTS.newGroupName,
    hint: BOX_TEXTS.moveHint,
    confirm: BOX_TEXTS.move,
    working: BOX_TEXTS.moving,
    edit: saved.groups.length === 0 ? null : BOX_TEXTS.editGroups,
  };
}

export type MoveChoice = { kind: "group"; id: string | null } | { kind: "new"; name: string };

/**
 * What Move does with the choice: into a group, into none, or into a new group of that name (into
 * the group of that name when one was made meanwhile).
 */
export function moveCheck(saved: BoxGroups, key: string, choice: MoveChoice): GroupCheck {
  if (choice.kind === "group") {
    if (choice.id === null) return { error: null, change: (latest) => moveKey(latest, key, null) };
    const id = choice.id;
    // Deleted in another app since it was picked.
    if (!saved.groups.some((g) => g.id === id)) return refused(BOX_TEXTS.groupsChangedMeanwhile);
    if (!canMoveKey(saved, key)) return refused(BOX_TEXTS.membershipsFull);
    return { error: null, change: (latest) => moveKey(latest, key, id) };
  }
  const error = nameError(choice.name, saved.groups);
  if (error !== null) return refused(error);
  if (!canAddGroup(saved)) return refused(BOX_TEXTS.groupsFull);
  if (!canMoveKey(saved, key)) return refused(BOX_TEXTS.membershipsFull);
  const name = choice.name;
  return {
    error: null,
    change: (latest) => {
      // A group of that name made meanwhile is the one the row goes to.
      const made = groupNamed(latest, name);
      if (made !== null) return moveKey(latest, key, made.id);
      const id = newGroupId(latest);
      return allOrNone(
        (d) => addGroup(d, name, id),
        (d) => moveKey(d, key, id),
      )(latest);
    },
  };
}

/** A group as the Edit Groups dialog holds it: a saved one by its ID, or one added there (`id` null). */
export interface GroupDraft {
  key: string;
  id: string | null;
  name: string;
}

/** The saved groups as the dialog starts with them. */
export function groupDrafts(saved: BoxGroups): GroupDraft[] {
  return saved.groups.map((g) => ({ key: g.id, id: g.id, name: g.name }));
}

/** The dialog's list once the saved groups changed under it, and the sentence that says so; null when it says nothing. */
export interface FollowedGroups {
  drafts: GroupDraft[];
  said: string | null;
}

/**
 * The drafts over the groups as saved now (`saved`), when they changed since the dialog started from `before`; null
 * while they did not. What was changed here stays, every other name follows, a group made there comes in (one added here
 * by the same name is that group), and one deleted there goes, also when it was renamed here. It is another app's change
 * that is said only while something is left to save: else it was this dialog's own save, whose answer was lost.
 */
export function draftsOver(saved: BoxGroups, before: BoxGroups, drafts: readonly GroupDraft[]): FollowedGroups | null {
  if (JSON.stringify(saved.groups) === JSON.stringify(before.groups)) return null;
  const names = new Map(before.groups.map((g) => [g.id, g.name]));
  const held = new Map(drafts.map((d) => [d.id, d]));
  const shown = groupDrafts(saved).flatMap((now): GroupDraft[] => {
    const draft = held.get(now.id);
    if (draft !== undefined) return [draft.name.trim() === names.get(now.key) ? now : draft];
    // Without a draft it was deleted here, and stays so, or is new.
    return names.has(now.key) ? [] : [now];
  });
  const made = { ...saved, groups: saved.groups.filter((g) => !names.has(g.id)) };
  const next = [...shown, ...drafts.filter((d) => d.id === null && groupNamed(made, d.name) === null)];
  const { change } = saveCheck(saved, next);
  const left = change === null || change(saved) !== saved;
  return { drafts: next, said: left ? BOX_TEXTS.groupsChangedElsewhere : null };
}

export interface EditGroupsDialog {
  title: string;
  intro: string;
  add: string;
  /** Whether another group fits (`canAddGroup`). */
  canAdd: boolean;
  /** What Save takes away, by name; null while nothing was deleted in the dialog. */
  goes: string | null;
  confirm: string;
  working: string;
}

/**
 * Edit Groups: names to change, groups to delete and to add, all of it only in the dialog until *Save* writes it at
 * once (`saveCheck`). `opened` are the groups the drafts started from (`groupDrafts`, `draftsOver`).
 */
export function editGroupsDialog(opened: BoxGroups, drafts: readonly GroupDraft[]): EditGroupsDialog {
  const gone = deletedIn(opened, drafts);
  return {
    title: BOX_TEXTS.groupsTitle,
    intro: BOX_TEXTS.groupsWhat,
    add: BOX_TEXTS.addGroup,
    canAdd: canAddGroup({ ...opened, groups: drafts.map(({ key, name }) => ({ id: key, name })) }),
    goes: gone.length === 0 ? null : BOX_TEXTS.groupsGo(gone.map((g) => g.name)),
    confirm: SAVE_TEXTS.saveButton,
    working: SAVE_TEXTS.saving,
  };
}

/** The groups the drafts started from that were deleted in the dialog. */
function deletedIn(opened: BoxGroups, drafts: readonly GroupDraft[]): BoxGroup[] {
  const kept = new Set(drafts.map((d) => d.id));
  return opened.groups.filter((g) => !kept.has(g.id));
}

/**
 * Save: the groups deleted, then the names changed, then the groups added, checked as a whole against the names the
 * groups end with (so two groups can swap names, and a deleted group's name is free). An added group without a name is
 * left out. `field` is the key of the first draft whose name can't be taken: of two that clash, the later one.
 */
export function saveCheck(opened: BoxGroups, drafts: readonly GroupDraft[]): GroupCheck & { field: string | null } {
  const names = new Map(opened.groups.map((g) => [g.id, g.name]));
  const wanted = drafts.filter((d) => d.id !== null || d.name.trim() !== "");
  const changed = (d: GroupDraft) => d.id === null || d.name.trim() !== names.get(d.id);
  const final = wanted.map((d) => ({ id: d.key, name: d.name.trim() }));
  for (const [i, draft] of wanted.entries()) {
    if (!changed(draft)) continue;
    // Against the groups before it and those keeping their names, so a clash marks the later one.
    const others = final.filter((_, j) => j < i || !changed(wanted[j]!));
    const full = draft.id === null && !canAddGroup({ ...opened, groups: final.slice(0, i) });
    const error = nameError(draft.name, others, draft.key) ?? (full ? BOX_TEXTS.groupsFull : null);
    if (error !== null) return { error, field: draft.key, change: null };
  }
  const gone = new Set(deletedIn(opened, drafts).map((g) => g.id));
  const renames = new Map(wanted.flatMap((d) => (d.id !== null && changed(d) ? [[d.id, d.name] as const] : [])));
  const added = wanted.filter((d) => d.id === null).map((d) => d.name);
  const change: GroupsChange = (latest) => {
    // A group deleted here and meanwhile gone is as it should be.
    const still = latest.groups.filter((g) => gone.has(g.id));
    return allOrNone(
      ...still.map(
        (g): GroupsChange =>
          (d) =>
            deleteGroup(d, g.id),
      ),
      ...(renames.size === 0 ? [] : [(d: BoxGroups) => renameGroups(d, renames)]),
      ...added.map(
        (name): GroupsChange =>
          (d) =>
            addGroup(d, name, newGroupId(d)),
      ),
    )(latest);
  };
  return { error: null, field: null, change };
}

export interface ClearGroupsDialog {
  title: string;
  text: string;
  confirm: string;
  working: string;
}

/**
 * The way out of saved groups that cannot be read: after this confirm the screen resets the
 * document (Paseo's `reset`), which then reads as no groups. The boxes do not change.
 */
export function clearGroupsDialog(): ClearGroupsDialog {
  return {
    title: BOX_TEXTS.clearGroupsTitle,
    text: BOX_TEXTS.clearGroupsWhat,
    confirm: BOX_TEXTS.clearGroupsConfirm,
    working: BOX_TEXTS.clearingGroups,
  };
}
