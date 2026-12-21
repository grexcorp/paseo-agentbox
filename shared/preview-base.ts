/*
 * The base of a built-in box's preview address (docs/setup.md, "Built-in boxes"): `PREVIEW_URL` in the box, the link
 * in the Boxes tab and the one http address the tab opens are `<base>:<port>/` of it. The one rule for a base, for the
 * plugin, the app and box mode's starter (box-mode/check-preview-base.mjs runs it with node), so it imports nothing.
 */

declare const checked: unique symbol;
/** A base `previewBase` took; only it makes one. */
export type PreviewBase = string & { readonly [checked]: true };

/** The base when none is given: the host's own loopback, where the preview port is published. */
export const DEFAULT_PREVIEW_BASE = "http://127.0.0.1" as PreviewBase;

/** A label of a host name: letters, digits and inner hyphens in lower case, at most 63. */
const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
/** `http` or `https`, then a host of labels: no port, path, user, password, query or fragment, no upper case. */
const BASE = new RegExp(`^https?://${LABEL}(?:\\.${LABEL})*$`);
/** The longest host name DNS allows. */
const MAX_HOST = 253;

/**
 * `value` as a base, or null when it is none: `http://` or `https://` and a host of the characters `LABEL` allows,
 * at most 253 long, which URL parsing writes back as it is (no number spelling it turns into another IPv4 address).
 * Pure; never throws.
 */
export function previewBase(value: unknown): PreviewBase | null {
  if (typeof value !== "string" || !BASE.test(value)) return null;
  if (value.slice(value.indexOf("//") + 2).length > MAX_HOST) return null;
  try {
    return new URL(`${value}/`).href === `${value}/` ? (value as PreviewBase) : null;
  } catch {
    return null;
  }
}
