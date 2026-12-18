import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import type { Settings } from "../shared/settings";
import { messageOf } from "../shared/one-line";

/**
 * Expands `~`, `$CREDENTIALS_DIRECTORY` and `${CREDENTIALS_DIRECTORY}` (systemd `LoadCredential`)
 * in a configured path. Other variables are left alone on purpose.
 */
export function expandPath(path: string, env: NodeJS.ProcessEnv = process.env): string {
  let out = path.trim();
  if (out === "~" || out.startsWith("~/")) out = homedir() + out.slice(1);
  const dir = env.CREDENTIALS_DIRECTORY;
  if (/\$\{?CREDENTIALS_DIRECTORY\}?/.test(out)) {
    if (!dir) throw new Error(`${path}: CREDENTIALS_DIRECTORY is not set for the daemon`);
    out = out.replace(/\$\{CREDENTIALS_DIRECTORY\}|\$CREDENTIALS_DIRECTORY/g, dir);
  }
  return out;
}

/** Reads a one-line secret from a file. Errors name the file, never its content. */
export async function readSecretFile(label: string, path: string): Promise<string> {
  if (!path) throw new Error(`No ${label} file is configured`);
  let file: string;
  try {
    file = expandPath(path);
  } catch (error) {
    throw new Error(`Cannot read the ${label} file: ${messageOf(error)}`);
  }
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "unknown error";
    throw new Error(`Cannot read the ${label} file ${file} (${code})`);
  }
  const value = text.trim();
  if (!value) throw new Error(`The ${label} file ${file} is empty`);
  return value;
}

/** A client ID and its secret, as one value so they are always passed and read together. */
export interface CredentialPair {
  id: string;
  secret: string;
}

/** Where the client ID and the client secret are kept, as the settings name them. */
export type CredentialFiles = Pick<Settings, "clientIdFile" | "clientSecretFile">;

/** Reads the client ID and the client secret from their files. */
export async function readCredentialFiles(files: CredentialFiles): Promise<CredentialPair> {
  const [id, secret] = await Promise.all([
    readSecretFile("client ID", files.clientIdFile),
    readSecretFile("client secret", files.clientSecretFile),
  ]);
  return { id, secret };
}
