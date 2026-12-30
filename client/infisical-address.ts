import { infisicalUrlProblem, onlyHere } from "../shared/settings";

/** What the address of an Agent Vault project in Infisical's web app holds (docs/infisical-api.md, "Web app"). */
export interface ProjectAddress {
  infisicalUrl: string;
  projectId: string;
}

const LONGEST = 2048;
const HEX = "[\\dabcdef]";
const UUID = `${HEX}{8}(?:-${HEX}{4}){3}-${HEX}{12}`;
/** The path from its start, with or without the organization; whatever page follows. */
const PROJECT_PATH = new RegExp(`^(?:/organizations/${UUID})?/projects/agent-vault/(${UUID})(?:/|$)`, "i");

/**
 * The Infisical URL and project ID in `text`, the address of a page of an Agent Vault project; null for anything else,
 * which stays as typed: never a guess. Only a whole ID counts, so nothing changes under someone who types.
 */
export function projectAddress(text: string): ProjectAddress | null {
  const address = text.trim();
  if (address.length > LONGEST) return null;
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  const projectId = PROJECT_PATH.exec(url.pathname)?.[1];
  if (projectId === undefined || url.username || url.password || infisicalUrlProblem(url.origin) !== null) return null;
  return { infisicalUrl: url.origin, projectId };
}

/**
 * The address *Open Infisical* opens for the Infisical URL as typed, or null where there is none: only what the settings
 * take, and none that leads each device to itself, as the app may run on another than the daemon.
 */
export function infisicalPage(typed: string): string | null {
  const address = typed.trim();
  return infisicalUrlProblem(address) === null && !onlyHere(new URL(address).hostname) ? address : null;
}

/** Opens Infisical with `open` (Paseo's `openExternalUrl`), and only at what `infisicalPage` takes (B9); else null. */
export function openInfisical<T>(typed: string, open: (url: string) => T): T | null {
  const page = infisicalPage(typed);
  return page === null ? null : open(page);
}
