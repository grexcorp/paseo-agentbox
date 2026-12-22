import {
  addGroup,
  allOrNone,
  canAddGroup,
  canMoveKey,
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
 * the one sentence the screen shows, or null. A change that changes nothing on the groups shown
 * writes nothing; one that changes nothing on the groups saved by then (a group deleted or a name
 * taken meanwhile) says so, as does a write that answers false.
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

export interface EditGroupsDialog {
  title: string;
  intro: string;
  groups: BoxGroup[];
  /** Under the list; null without groups. */
  deleteHint: string | null;
  addPlaceholder: string;
  /** Closes and drops the names typed. */
  cancel: string;
  /** Saves the names typed, and adds what the add field holds: Add while there are no groups, else Done. */
  confirm: string;
  /**
   * Whether an Add button stands beside the add field, so a group is added and the dialog stays: only while there are
   * groups. Without groups the dialog is New Group, with one field and one main action, Add (F24).
   */
  addBeside: boolean;
}

export function editGroupsDialog(saved: BoxGroups): EditGroupsDialog {
  const none = saved.groups.length === 0;
  return {
    title: none ? BOX_TEXTS.firstGroupTitle : BOX_TEXTS.groupsTitle,
    intro: BOX_TEXTS.groupsWhat,
    groups: saved.groups,
    deleteHint: none ? null : BOX_TEXTS.groupsDeleteHint,
    addPlaceholder: none ? BOX_TEXTS.firstGroupPlaceholder : BOX_TEXTS.addGroupPlaceholder,
    cancel: BOX_TEXTS.cancel,
    confirm: none ? BOX_TEXTS.addGroup : BOX_TEXTS.done,
    addBeside: !none,
  };
}

/** Add: a new group of that name at the end. */
export function addCheck(saved: BoxGroups, text: string): GroupCheck {
  const error = nameError(text, saved.groups);
  if (error !== null) return refused(error);
  if (!canAddGroup(saved)) return refused(BOX_TEXTS.groupsFull);
  return { error: null, change: (latest) => addGroup(latest, text, newGroupId(latest)) };
}

/**
 * Done: the names changed in the list, then what is typed in the add field, checked as a whole
 * against the names the groups end with (so two groups can swap names). `field` is the group's
 * ID, or `add`, of the first name that cannot be taken: of two renames that clash, the later one.
 */
export function doneCheck(
  saved: BoxGroups,
  drafts: ReadonlyMap<string, string>,
  addText: string,
): GroupCheck & { field: string | null } {
  const renames = new Map<string, string>();
  for (const group of saved.groups) {
    const draft = drafts.get(group.id);
    if (draft !== undefined && draft.trim() !== group.name) renames.set(group.id, draft);
  }
  const final = saved.groups.map((g) => ({ id: g.id, name: renames.get(g.id)?.trim() ?? g.name }));
  for (const [i, group] of final.entries()) {
    const draft = renames.get(group.id);
    if (draft === undefined) continue;
    // Against the groups before it and those keeping their names, so a clash marks the later rename.
    const error = nameError(
      draft,
      final.filter((g, j) => j < i || !renames.has(g.id)),
      group.id,
    );
    if (error !== null) return { error, field: group.id, change: null };
  }
  const adding = addText.trim() !== "";
  if (adding) {
    const error = nameError(addText, final) ?? (canAddGroup(saved) ? null : BOX_TEXTS.groupsFull);
    if (error !== null) return { error, field: "add", change: null };
  }
  const steps: GroupsChange[] = [];
  if (renames.size > 0) steps.push((d) => renameGroups(d, renames));
  if (adding) steps.push((d) => addGroup(d, addText, newGroupId(d)));
  return { error: null, field: null, change: allOrNone(...steps) };
}

export interface ClearGroupsDialog {
  title: string;
  text: string;
  confirm: string;
}

/**
 * The way out of saved groups that cannot be read: after this confirm the screen resets the
 * document (Paseo's `reset`), which then reads as no groups. The boxes do not change.
 */
export function clearGroupsDialog(): ClearGroupsDialog {
  return { title: BOX_TEXTS.clearGroupsTitle, text: BOX_TEXTS.clearGroupsWhat, confirm: BOX_TEXTS.clearGroupsConfirm };
}
