import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { BOX_NAME_PATTERN, CONTROL } from "./boxes";
import { cappedArray, cappedRecord } from "./capped";

/*
 * Own groups of the Boxes tab: sections the owner makes to sort the list, like folders (a row is in
 * one group at most). Display only: nothing here reaches the box actions, their request, argv or
 * the box command. A settings document of its own, so an older plugin version neither reads nor
 * rewrites it. Plain JSON sent to every connected app: group names, box names and project IDs only.
 *
 * Every change is a function applied to the latest saved document (see `setSingleService` in
 * `shared/assignment.ts`): each is safe on any valid document, keeps the limits, and leaves the
 * document as it is (the same object) when it cannot be made there.
 */

/** Most groups a document holds. */
export const MAX_GROUPS = 50;
/** Most memberships a document holds, also those whose row is gone (the box may come back). */
export const MAX_MEMBERSHIPS = 1000;
/** The longest group name, in characters. */
export const GROUP_NAME_MAX = 40;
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
  if (trimmed.length > GROUP_NAME_MAX) return "long";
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
    memberOf: cappedRecord(z.string().refine(isGroupKey, "Not a group key"), z.string().regex(GROUP_ID_PATTERN), MAX_MEMBERSHIPS).default({}),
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

const has = (memberOf: Readonly<Record<string, string>>, key: string) => Object.prototype.hasOwnProperty.call(memberOf, key);

/** The group `key` is in, when that group exists; else null. */
export function groupOf(doc: BoxGroups, key: string | null): BoxGroup | null {
  if (key === null || !has(doc.memberOf, key)) return null;
  const id = doc.memberOf[key];
  return doc.groups.find((g) => g.id === id) ?? null;
}

/** The group named `name` (trimmed, ignoring case); else null. */
export function groupNamed(doc: BoxGroups, name: string): BoxGroup | null {
  const trimmed = name.trim();
  return doc.groups.find((g) => sameName(g.name, trimmed)) ?? null;
}

/** An ID no group and no membership of `doc` uses. */
export function newGroupId(doc: BoxGroups, random: () => string = () => `g${Math.random().toString(36).slice(2, 12)}`): string {
  const used = new Set([...doc.groups.map((g) => g.id), ...Object.values(doc.memberOf)]);
  for (;;) {
    const id = random();
    if (GROUP_ID_PATTERN.test(id) && !used.has(id)) return id;
  }
}

/** Adds a group at the end; not past `MAX_GROUPS`, not with a name in use or an ID in use. */
export function addGroup(doc: BoxGroups, name: string, id: string): BoxGroups {
  const used = doc.groups.some((g) => g.id === id) || Object.values(doc.memberOf).includes(id);
  if (doc.groups.length >= MAX_GROUPS || !GROUP_ID_PATTERN.test(id) || used || groupNameProblem(name, doc.groups) !== null) return doc;
  return { ...doc, groups: [...doc.groups, { id, name: name.trim() }] };
}

export function renameGroup(doc: BoxGroups, id: string, name: string): BoxGroups {
  return renameGroups(doc, new Map([[id, name]]));
}

/**
 * Gives groups new names (trimmed), all at once: each is checked against the names the groups end
 * with, so two groups can swap names. A rename of a group that is gone is left out; when any other
 * name cannot be taken there, nothing changes.
 */
export function renameGroups(doc: BoxGroups, names: ReadonlyMap<string, string>): BoxGroups {
  const renamed = doc.groups.filter((g) => names.has(g.id));
  if (renamed.length === 0) return doc;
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
  if (!has(doc.memberOf, key) && Object.keys(doc.memberOf).length >= MAX_MEMBERSHIPS) return doc;
  return { ...doc, memberOf: { ...rest, [key]: id } };
}

// ---- Collapsed sections: this device's own, in its device settings (`client/nav.tsx`) ---------------

/** Most collapsed sections kept on a device, over all hosts; the oldest go first. */
export const MAX_COLLAPSED = 200;
const HOST_ID_MAX = 256;
const isSection = (section: string) => section === OTHER_SECTION || GROUP_ID_PATTERN.test(section);

/** The sections collapsed on this device, per host (group IDs are the host's own). Invalid: none. */
export const collapsedSchema = cappedArray(
  z.object({ host: z.string().min(1).max(HOST_ID_MAX), section: z.string().refine(isSection) }).strict(),
  MAX_COLLAPSED,
)
  .catch([])
  .default([]);
export type Collapsed = z.output<typeof collapsedSchema>;

/** Shuts or opens a section of the host; the newest entry goes last, and the oldest past the cap go. */
export function setCollapsed(list: Collapsed, host: string, section: string, shut: boolean): Collapsed {
  if (host === "" || host.length > HOST_ID_MAX || !isSection(section)) return list;
  const rest = list.filter((c) => !(c.host === host && c.section === section));
  return shut ? [...rest, { host, section }].slice(-MAX_COLLAPSED) : rest;
}

export function collapsedIn(list: Collapsed, host: string): Set<string> {
  return new Set(list.filter((c) => c.host === host).map((c) => c.section));
}
