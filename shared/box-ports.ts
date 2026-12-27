import { z } from "zod";
import { cappedArray } from "./capped";

/*
 * What listens in a running box (invariant B49), as an opened row of the *Boxes* tab gets it, to say whether anything
 * answers at the box's preview addresses: the ports, and no word on which program holds one.
 */

/** The most ports one answer names; the daemon puts the previews' ports first (`server/box-ports.ts`). */
export const PORTS_MAX = 100;

export const boxPortsSchema = z
  .object({
    /** Null while it can't be read, as of a box that just stopped. */
    ports: cappedArray(
      z.object({
        port: z.number().int().min(1).max(65535),
        /** Only the box itself surely reaches it: its programs listen on `127.0.0.1` or `::1` there, and nowhere else. */
        inside: z.boolean(),
      }),
      PORTS_MAX,
    ).nullable(),
  })
  .strict();
export type BoxPorts = z.output<typeof boxPortsSchema>;
export type BoxPort = NonNullable<BoxPorts["ports"]>[number];
