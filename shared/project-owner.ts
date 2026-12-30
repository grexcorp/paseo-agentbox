import { z } from "zod";
import { MAX_BOXES } from "./boxes";
import { cappedArray } from "./capped";

/*
 * Whose the files of a project are outside box mode (B52), as the app says it: *Create Box* gives them to the box's
 * user, and they stay the box's until someone takes them back (`takeBack`, shared/box-actions.ts).
 */

/** `partly`: a change of owner did not come to its end. `other`: another user's, and nothing says why. */
export const PROJECT_OWNERS = ["yours", "box", "partly", "other"] as const;
export type ProjectOwner = (typeof PROJECT_OWNERS)[number];

/**
 * The projects whose files are not the user's, by their folder. `read` is false while that is not known: then nothing is
 * said of any, and *Create Box* asks all the same. Null in box mode, where the folders were the boxes' before.
 */
export const projectOwnersSchema = z
  .object({
    read: z.boolean(),
    projects: cappedArray(z.object({ project: z.string(), files: z.enum(["box", "partly", "other"]) }), MAX_BOXES),
  })
  .nullable();
export type ProjectOwnersView = z.output<typeof projectOwnersSchema>;
