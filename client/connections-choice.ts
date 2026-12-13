import { z } from "zod";

/*
 * Whether the Connections tab shows the list or the map: this device's own choice, in its device
 * settings (`deviceSettings` in `client/nav.tsx`), never on the host. A phone shows the list
 * whatever was chosen. Pure, for the tests; the one place it is read and written is
 * `useViewChoice` in `client/settings-store.ts`.
 */

export const LOOKS = ["list", "map"] as const;
export type ConnectionsLook = (typeof LOOKS)[number];

/** The choice in the device settings; an older document without it, or with a value it does not know, reads as the list. */
export const viewChoiceSchema = z.enum(LOOKS).catch("list").default("list");

/** What the tab shows: the list on a narrow screen, or where the map does not fit; else the choice. */
export function shownView(chosen: ConnectionsLook, compact: boolean, fits = true): ConnectionsLook {
  return compact || !fits ? "list" : chosen;
}

/** The device settings with the view chosen, and nothing else changed. */
export function withView<Values extends { connectionsView: ConnectionsLook }>(values: Values, view: ConnectionsLook): Values {
  return { ...values, connectionsView: view };
}
