import { z } from "zod";
import { GROUP_ID_PATTERN, OTHER_SECTION } from "../shared/box-groups";
import { cappedArray } from "../shared/capped";

/*
 * Which sections of the Boxes tab are folded away: this device's own, in its device settings
 * (`client/nav.tsx`), never on the host. Per host, since group IDs are the host's own.
 */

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
