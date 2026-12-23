import { firstBy } from "../shared/first-by";
import type { RowAction } from "./list";

/** What a button of a list says, and whether ↗ stands behind it: what its width comes from. */
export type ButtonWords = Pick<RowAction, "label" | "outside">;

/**
 * The words buttons that are equally wide make room for: each of `buttons` once, in the order met. In one pass, since a
 * list has as many rows as Paseo has projects (docs/classes/more-than-linear-work.md). Pure, for the tests.
 */
export function buttonRoom(buttons: readonly ButtonWords[]): ButtonWords[] {
  return [...firstBy(buttons, (b) => `${b.outside === true ? "↗" : ""}${b.label}`).values()];
}
