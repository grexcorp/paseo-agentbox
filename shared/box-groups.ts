import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { BOX_NAME_PATTERN, characterCount, CONTROL } from "./boxes";
import { cappedArray, cappedRecord } from "./capped";

/*
 * Own groups of the Boxes tab: sections the owner makes to sort the list, like folders (a row is in
 * one group at most). Display only: nothing here reaches the box actions, their request, argv or
 * the box command. A settings document of its own, so an older plugin version neither reads nor
 * rewrites it. Plain JSON sent to every connected app: group names, box names and project IDs only.
 *
 * Every change is a function applied to the latest saved document (see `setSingleService` in
 * `shared/assignment.ts`): each is safe on any valid document, keeps the limits, and leaves the
 * document as it is (the same object) when it cannot be made there. A change of several steps:
 * see `allOrNone`.
 */

/** Most groups a document holds. */
export const MAX_GROUPS = 50;
/** Most memberships a document holds, also those whose row is gone (the box may come back). */
export const MAX_MEMBERSHIPS = 1000;
/**
 * The longest group name, in characters as `characterCount` counts them (code points): an emoji of
 * one code point is one, an emoji with a skin tone two.
 */
export const GROUP_NAME_MAX = 40;
/**
 * The `maxLength` of a group name field, which counts UTF-16 code units: at most two per code point,
 * so the field holds every trimmed name `GROUP_NAME_MAX` allows; spaces typed around a long name of
 * two-unit characters count too and can cut its end. `groupNameProblem` refuses a name too long.
 */
export const GROUP_NAME_FIELD_MAX = 2 * GROUP_NAME_MAX;
/** A group's ID: opaque and short, never shown. */
export const GROUP_ID_PATTERN = /^g[a-z0-9]{1,15}$/;
/** A Paseo project ID as a group key takes it. */
export const PROJECT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
/** The section of the rows in no group; never a group's ID. */
export const OTHER_SECTION = "other";

/**
 * A row's key in `memberOf`: `box:NAME` for a row with a box name (a box deleted and made again
 * under the name stays in its group, and a project and its box are one row), `project:ID` for a
 * project row without one. Null when the value is not of its form.
 */
export function boxKey(name: string): string | null {
  return BOX_NAME_PATTERN.test(name) ? `box:${name}` : null;
}
export function projectKey(id: string): string | null {
  return PROJECT_ID_PATTERN.test(id) ? `project:${id}` : null;
}
export function isGroupKey(key: string): boolean {
  if (key.startsWith("box:")) return BOX_NAME_PATTERN.test(key.slice(4));
  if (key.startsWith("project:")) return PROJECT_ID_PATTERN.test(key.slice(8));
  return false;
}

export interface BoxGroup {
  id: string;
  name: string;
}

export type GroupNameProblem = "empty" | "long" | "control" | "taken";

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * What is wrong with `name` (trimmed first) as the name of a new group, or of the group `except`
 * when renaming it; null when nothing is.
 */
export function groupNameProblem(name: string, groups: readonly BoxGroup[], except?: string): GroupNameProblem | null {
  const trimmed = name.trim();
  if (trimmed === "") return "empty";
  if (characterCount(trimmed) > GROUP_NAME_MAX) return "long";
  if (CONTROL.test(trimmed)) return "control";
  if (groups.some((g) => g.id !== except && sameName(g.name, trimmed))) return "taken";
  return null;
}

const groupSchema = z
  .object({
    id: z.string().regex(GROUP_ID_PATTERN),
    name: z.string().refine((name) => name === name.trim() && groupNameProblem(name, []) === null, "Not a group name"),
  })
  .strict();

/** Each group ID once, each name once ignoring case; one pass, so its cost grows with the groups alone. */
function listedOnce(groups: ReadonlyArray<{ id: string; name: string }>, ctx: z.RefinementCtx) {
  const ids = new Set<string>();
  const names = new Set<string>();
  groups.forEach((group, i) => {
    const name = group.name.toLowerCase();
    if (ids.has(group.id)) ctx.addIssue({ code: "custom", path: [i, "id"], message: "Listed twice" });
    if (names.has(name)) ctx.addIssue({ code: "custom", path: [i, "name"], message: "Listed twice" });
    ids.add(group.id);
    names.add(name);
  });
}

/** Past a cap, a document is refused before any group or membership is read (`shared/capped.ts`). */
export const boxGroupsSchema = z
  .object({
    groups: cappedArray(groupSchema, MAX_GROUPS).superRefine(listedOnce).default([]),
    /** Row key → group ID. A membership to a group that is gone is ignored. */
    memberOf: cappedRecord(
      z.string().refine(isGroupKey, "Not a group key"),
      z.string().regex(GROUP_ID_PATTERN),
      MAX_MEMBERSHIPS,
    ).default({}),
  })
  .strict();
export type BoxGroups = z.output<typeof boxGroupsSchema>;

export const boxGroupsDefinition = defineSettings({
  id: "box-groups",
  scope: "host",
  version: 1,
  schema: boxGroupsSchema,
});

export const EMPTY_GROUPS: BoxGroups = Object.freeze({ groups: [], memberOf: {} }) as BoxGroups;

const has = (memberOf: Readonly<Record<string, string>>, key: string) =>
  Object.prototype.hasOwnProperty.call(memberOf, key);

/** The group `key` is in, when that group exists; else null. */
export function groupOf(doc: BoxGroups, key: string | null): BoxGroup | null {
  return groupsOf(doc)(key);
}

/**
 * `groupOf` for many keys: the groups found by ID through a map made once, the first of an ID as `find` meets it, never
 * by a walk over the groups per key.
 */
export function groupsOf(doc: BoxGroups): (key: string | null) => BoxGroup | null {
  const byId = new Map<string, BoxGroup>();
  for (const g of doc.groups) if (!byId.has(g.id)) byId.set(g.id, g);
  return (key) => (key === null || !has(doc.memberOf, key) ? null : (byId.get(doc.memberOf[key]!) ?? null));
}

/** The group named `name` (trimmed, ignoring case); else null. */
export function groupNamed(doc: BoxGroups, name: string): BoxGroup | null {
  const trimmed = name.trim();
  return doc.groups.find((g) => sameName(g.name, trimmed)) ?? null;
}

/** The IDs a group or a membership of `doc` uses: a new group takes none of them. */
function usedIds(doc: BoxGroups): Set<string> {
  return new Set([...doc.groups.map((g) => g.id), ...Object.values(doc.memberOf)]);
}

/** An ID no group and no membership of `doc` uses. */
export function newGroupId(
  doc: BoxGroups,
  random: () => string = () => `g${Math.random().toString(36).slice(2, 12)}`,
): string {
  const used = usedIds(doc);
  for (;;) {
    const id = random();
    if (GROUP_ID_PATTERN.test(id) && !used.has(id)) return id;
  }
}

/** Whether a group can be added: fewer than `MAX_GROUPS`. The one home of that limit, for the dialogs too. */
export function canAddGroup(doc: BoxGroups): boolean {
  return doc.groups.length < MAX_GROUPS;
}

/**
 * Whether the row `key` can go into a group: it is in one already, or there are fewer than
 * `MAX_MEMBERSHIPS`. The one home of that limit, for the dialogs too.
 */
export function canMoveKey(doc: BoxGroups, key: string): boolean {
  return has(doc.memberOf, key) || Object.keys(doc.memberOf).length < MAX_MEMBERSHIPS;
}

/** Adds a group at the end; not past `MAX_GROUPS`, not with a name in use or an ID in use. */
export function addGroup(doc: BoxGroups, name: string, id: string): BoxGroups {
  if (
    !canAddGroup(doc) ||
    !GROUP_ID_PATTERN.test(id) ||
    usedIds(doc).has(id) ||
    groupNameProblem(name, doc.groups) !== null
  )
    return doc;
  return { ...doc, groups: [...doc.groups, { id, name: name.trim() }] };
}

export function renameGroup(doc: BoxGroups, id: string, name: string): BoxGroups {
  return renameGroups(doc, new Map([[id, name]]));
}

/**
 * Gives groups new names (trimmed), all at once: each is checked against the names the groups end
 * with, so two groups can swap names. All or none: when a group to rename is gone, or any name
 * cannot be taken there, nothing changes.
 */
export function renameGroups(doc: BoxGroups, names: ReadonlyMap<string, string>): BoxGroups {
  const renamed = doc.groups.filter((g) => names.has(g.id));
  if (renamed.length === 0 || renamed.length < names.size) return doc;
  const groups = doc.groups.map((g) => (names.has(g.id) ? { id: g.id, name: names.get(g.id)!.trim() } : g));
  if (renamed.some((g) => groupNameProblem(names.get(g.id)!, groups, g.id) !== null)) return doc;
  return { ...doc, groups };
}

/** Deletes a group and its memberships; its rows go to "Other". */
export function deleteGroup(doc: BoxGroups, id: string): BoxGroups {
  if (!doc.groups.some((g) => g.id === id)) return doc;
  return {
    groups: doc.groups.filter((g) => g.id !== id),
    memberOf: Object.fromEntries(Object.entries(doc.memberOf).filter(([, group]) => group !== id)),
  };
}

/**
 * Puts the row `key` into the group `id` (out of any other), or into none for null. Not into a
 * group that is gone, and not a new membership past `MAX_MEMBERSHIPS`.
 */
export function moveKey(doc: BoxGroups, key: string, id: string | null): BoxGroups {
  if (!isGroupKey(key)) return doc;
  const rest = Object.fromEntries(Object.entries(doc.memberOf).filter(([k]) => k !== key));
  if (id === null) return has(doc.memberOf, key) ? { ...doc, memberOf: rest } : doc;
  if (!doc.groups.some((g) => g.id === id)) return doc;
  if (!canMoveKey(doc, key)) return doc;
  return { ...doc, memberOf: { ...rest, [key]: id } };
}

/** A change of the groups; it gives the document it got (the same object) when it changes nothing there. */
export type GroupsChange = (doc: BoxGroups) => BoxGroups;

/**
 * A change of several steps, each applied to what the one before gave: when any of them leaves the
 * document as it is, the whole gives the document it got (the same object). Every change of more
 * than one step is built with it, so none is made in part; a step with nothing to do is left out.
 */
export function allOrNone(...steps: readonly GroupsChange[]): GroupsChange {
  return (doc) => {
    let next = doc;
    for (const step of steps) {
      const after = step(next);
      if (after === next) return doc;
      next = after;
    }
    return next;
  };
}
