import { constants } from "node:fs";
import { open, readFile, readlink, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { sep } from "node:path";
import { DATA_FOLDER } from "../shared/box-record";
import type { Settings } from "../shared/settings";
import { logLine, outside, type LogText } from "./log-text";
import { errorText, RpcError } from "./stop";

/**
 * Expands `~`, `$CREDENTIALS_DIRECTORY` and `${CREDENTIALS_DIRECTORY}` (systemd `LoadCredential`)
 * in a configured path. Other variables are left alone on purpose.
 */
export function expandPath(path: string, env: NodeJS.ProcessEnv = process.env): string {
  let out = path.trim();
  if (out === "~" || out.startsWith("~/")) out = homedir() + out.slice(1);
  const dir = env.CREDENTIALS_DIRECTORY;
  if (/\$\{?CREDENTIALS_DIRECTORY\}?/.test(out)) {
    if (!dir) throw new RpcError(logLine`${outside(path)}: CREDENTIALS_DIRECTORY is not set for the daemon`);
    out = out.replace(/\$\{CREDENTIALS_DIRECTORY\}|\$CREDENTIALS_DIRECTORY/g, dir);
  }
  return out;
}

/** Reads a one-line secret from a file, by `read`. Its errors are `RpcError`s that name the file, never its content. */
export async function readSecretFile(
  label: string,
  path: string,
  read: (file: string) => Promise<string> = (file) => readFile(file, "utf8"),
): Promise<string> {
  if (!path) throw new RpcError(logLine`No ${outside(label)} file is configured`);
  let file: string;
  try {
    file = expandPath(path);
  } catch (error) {
    throw new RpcError(logLine`Cannot read the ${outside(label)} file: ${errorText(error)}`);
  }
  let text: string;
  try {
    text = await read(file);
  } catch (error) {
    if (error instanceof RpcError) throw error;
    const code = (error as NodeJS.ErrnoException).code ?? "unknown error";
    throw new RpcError(logLine`Cannot read the ${outside(label)} file ${outside(file)} (${outside(code)})`);
  }
  const value = text.trim();
  if (!value) throw new RpcError(logLine`The ${outside(label)} file ${outside(file)} is empty`);
  return value;
}

/** A client ID and its secret, as one value so they are always passed and read together. */
export interface CredentialPair {
  id: string;
  secret: string;
}

/** Where the client ID and the client secret are kept, as the settings name them. */
export type CredentialFiles = Pick<Settings, "clientIdFile" | "clientSecretFile">;

/** The largest file of the user's own read as a client ID or secret, far past either with spaces around it. */
const OWN_MAX_BYTES = 1024;

/**
 * What Infisical hands out: a client ID is a UUID, a client secret 32 random bytes in hex (docs/infisical-api.md,
 * "Client ID and secret").
 */
const FORMS = {
  "client ID": /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i,
  "client secret": /^[0-9a-f]{64}$/i,
} as const;

/**
 * Reads the client ID and secret from files of the user's own. Every connected app can name them in the settings, and
 * the address they are sent to, so only content of the form Infisical hands out comes back, and nothing from the
 * plugin's data folder `dataDir`, by whatever path, nor from one in another Paseo home, such as the one box mode's `off`
 * moves aside: a stored pair goes only where it was entered for (`CredentialStore.read`), and the Switchboard part's
 * secret has the form of a client secret.
 */
export async function readOwnCredentialFiles(files: CredentialFiles, dataDir: string): Promise<CredentialPair> {
  const [id, secret] = await Promise.all([
    readOwnFile("client ID", files.clientIdFile, dataDir),
    readOwnFile("client secret", files.clientSecretFile, dataDir),
  ]);
  return { id, secret };
}

async function readOwnFile(label: keyof typeof FORMS, path: string, dataDir: string): Promise<string> {
  const value = await readSecretFile(label, path, async (file) => {
    const refuse = (why: LogText) => new RpcError(logLine`The ${outside(label)} file ${outside(file)} ${why}`);
    // Without a data folder yet, nothing lies in it.
    const kept = await realpath(dataDir).catch(() => dataDir);
    // Neither waits on a FIFO nor reads a device.
    const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      // Where the open file lies, whatever its path leads to by now: an agent can put a folder of its project aside for a
      // link. Without `/proc` (no Linux, so no box mode either) by its path.
      const real = await readlink(`/proc/self/fd/${handle.fd}`).catch(() => realpath(file));
      if (real.startsWith(kept + sep) || real.includes(`/${DATA_FOLDER}/`))
        throw refuse(logLine`lies in the plugin's data folder; name a file of your own, or enter the pair in the app`);
      if (!(await handle.stat()).isFile()) throw refuse(logLine`is no regular file`);
      const buffer = Buffer.alloc(OWN_MAX_BYTES + 1);
      let size = 0;
      while (size < buffer.length) {
        const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size);
        if (bytesRead === 0) break;
        size += bytesRead;
      }
      if (size > OWN_MAX_BYTES) throw refuse(logLine`is larger than ${outside(OWN_MAX_BYTES / 1024)} KiB`);
      return buffer.toString("utf8", 0, size);
    } finally {
      await handle.close();
    }
  });
  if (!FORMS[label].test(value))
    throw new RpcError(
      logLine`The ${outside(label)} file ${outside(expandPath(path))} holds no ${outside(label)} of Infisical; copy it again, alone in the file`,
    );
  return value;
}

/** Reads the client ID and the client secret from their files. */
export async function readCredentialFiles(files: CredentialFiles): Promise<CredentialPair> {
  const [id, secret] = await Promise.all([
    readSecretFile("client ID", files.clientIdFile),
    readSecretFile("client secret", files.clientSecretFile),
  ]);
  return { id, secret };
}
