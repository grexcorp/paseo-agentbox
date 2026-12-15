// Taking over from Switchboard (task 10): read Switchboard's settings document and keys where Paseo and Switchboard
// keep them, and keep a record of the takeover in `<data dir>/switchboard/takeover.json`. Paseo offers no way to
// read another plugin's settings, so the takeover reads the file Paseo stores them in,
// `$PASEO_HOME/plugin-settings/switchboard/switchboard.json` (`{"version":1,"values":{…}}`), and Switchboard's keys in
// `$PASEO_HOME/plugin-data/switchboard/` (`secret`, `token-sha256`). Read only: each file is opened without following
// a symlink, must be a plain file of this plugin's user that no one else can open, and is refused past its size before
// it is read; nothing of Switchboard's is written, renamed or deleted. What the takeover keeps is no copy of the values
// but hashes of the parts the owner may change afterwards, so the screen can tell what changed since.
import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import { agentScheduleRules, settingsSchema, type Imported, type Settings } from "../../shared/switchboard/settings";
import type { SwitchboardFound, TakeoverStatus } from "../../shared/switchboard/rpc";
import type { DataFolder } from "../data-dir";
import { checkFolder, readPrivateFile } from "./private-file";
import { errorCode, storeError, type TakeoverRefusal } from "./texts";

/** The most Switchboard's settings file may hold; a larger one is refused before it is read or parsed. */
export const MAX_SETTINGS_BYTES = 4 * 1024 * 1024;
/** What a key file holds: 64 hex digits. A larger one is refused unread. */
const KEY_FILE_BYTES = 64;
const HEX_32 = /^[0-9a-f]{64}$/;
/** The takeover record: small, so anything larger is refused unread. */
const RECORD_BYTES = 4096;
const RECORD_FILE = join("switchboard", "takeover.json");

/** Paseo's home: `PASEO_HOME`, else `~/.paseo`, with `~` expanded, as Paseo resolves it (Switchboard's `paseoHome`). */
export function paseoHome(env: NodeJS.ProcessEnv): string {
  // An empty PASEO_HOME counts as unset, so the folder never lands in the working directory.
  const raw = env.PASEO_HOME || "~/.paseo";
  if (raw === "~") return homedir();
  return resolve(raw.startsWith("~/") ? join(homedir(), raw.slice(2)) : raw);
}

/** Where Paseo keeps Switchboard's settings document and where Switchboard keeps its keys. */
function switchboardPaths(env: NodeJS.ProcessEnv) {
  const home = paseoHome(env);
  const settingsDir = join(home, "plugin-settings", "switchboard");
  const dataDir = join(home, "plugin-data", "switchboard");
  return {
    settingsDir,
    settingsFile: join(settingsDir, "switchboard.json"),
    dataDir,
    secretFile: join(dataDir, "secret"),
    tokenHashFile: join(dataDir, "token-sha256"),
  };
}

/** Whether something is at `path` (a symlink counts): `unread` for an error other than its absence, handed to `unread`. */
async function present(path: string, unread: (error: unknown) => void): Promise<SwitchboardFound> {
  try {
    await lstat(path);
    return "yes";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "no";
    unread(error);
    return "unread";
  }
}

/**
 * Whether Switchboard's settings file or private folder exists on this host: `yes` when one does, `no` when neither
 * does, else `unread` (a path that can't be looked at), and `unread` gets why, once.
 */
export async function switchboardFound(env: NodeJS.ProcessEnv, unread: (error: unknown) => void): Promise<SwitchboardFound> {
  const paths = switchboardPaths(env);
  let told = false;
  const once = (error: unknown) => (told ? undefined : ((told = true), unread(error)));
  const found = await Promise.all([present(paths.settingsFile, once), present(paths.dataDir, once)]);
  return found.includes("yes") ? "yes" : found.includes("unread") ? "unread" : "no";
}

/** What the takeover read of Switchboard's: its values, its keys and the fingerprints of the three files. */
export interface Source {
  values: Imported;
  secretHex: string;
  /** Null when Switchboard has no service token set. */
  tokenHashHex: string | null;
  fingerprints: { settings: string; secret: string; tokenHash: string | null };
}

export type SourceRead = { ok: true; source: Source } | { ok: false; why: Exclude<TakeoverRefusal, "active">; error?: unknown };

const sha256Hex = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/** Paseo's form of a stored settings document; the values are read by the moved schema. */
const storedDocument = z.object({ version: z.literal(1), values: z.unknown() });

/** Switchboard's values from the text of its settings file, read by the moved schema (task 02), or null. */
function parseDocument(text: string): Imported | null {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  const stored = storedDocument.safeParse(json);
  if (!stored.success) return null;
  const parsed = settingsSchema.safeParse(stored.data.values);
  if (!parsed.success) return null;
  const { activeIn: _activeIn, messagesService: _messagesService, ...values } = parsed.data;
  return values;
}

/** Why a file of Switchboard's was refused, by the code of the error `checkFolder` or `readPrivateFile` raised. */
function refusalOf(error: unknown): Exclude<TakeoverRefusal, "active"> {
  switch (errorCode(error)) {
    case "STORE_TOO_LARGE":
      return "too-large";
    // Only a key file larger than a key is malformed here: the settings file names its own refusal for its size.
    case "STORE_MALFORMED":
      return "keys-malformed";
    case "STORE_NOT_A_FOLDER":
    case "STORE_SYMLINK":
    case "STORE_NOT_A_FILE":
    case "STORE_OTHER_USER":
    case "STORE_OPEN_TO_OTHERS":
      return "unsafe";
    default:
      return "unreadable";
  }
}

/**
 * Reads Switchboard's settings document and keys, read only, as files of `uid` (default: the process's): both folders
 * and the settings file and secret must exist, every file must be one `readPrivateFile` accepts, the settings file no
 * larger than `MAX_SETTINGS_BYTES` and valid for the moved schema, each key 64 lower-case hex digits. Never rejects.
 */
export async function readSwitchboard(env: NodeJS.ProcessEnv, uid: number | undefined = process.getuid?.()): Promise<SourceRead> {
  const paths = switchboardPaths(env);
  try {
    const settingsHere = await checkFolder(paths.settingsDir, uid, false);
    const dataHere = await checkFolder(paths.dataDir, uid, false);
    if (!settingsHere || !dataHere) return { ok: false, why: "not-found" };
    const text = await readPrivateFile(paths.settingsFile, uid, MAX_SETTINGS_BYTES, storeError.tooLarge);
    const secretHex = await readPrivateFile(paths.secretFile, uid, KEY_FILE_BYTES);
    const tokenHashHex = await readPrivateFile(paths.tokenHashFile, uid, KEY_FILE_BYTES);
    if (text === null || secretHex === null) return { ok: false, why: "not-found" };
    if (!HEX_32.test(secretHex) || (tokenHashHex !== null && !HEX_32.test(tokenHashHex))) return { ok: false, why: "keys-malformed" };
    const values = parseDocument(text);
    if (values === null) return { ok: false, why: "invalid" };
    const fingerprints = { settings: sha256Hex(text), secret: sha256Hex(secretHex), tokenHash: tokenHashHex === null ? null : sha256Hex(tokenHashHex) };
    return { ok: true, source: { values, secretHex, tokenHashHex, fingerprints } };
  } catch (error) {
    return { ok: false, why: refusalOf(error), error };
  }
}

// ---- What the takeover keeps ----

/** The parts of the document the screen compares with the takeover. */
type Part = "schedules" | "pairs" | "projectRules";
const PARTS: readonly Part[] = ["schedules", "pairs", "projectRules"];

type Compared = Pick<Settings, "schedules" | "pairs" | "allowSameProject" | "agentSchedules">;

/**
 * JSON with the keys of every object sorted and keys holding `undefined` left out, so the same values give the
 * same text whatever order a client wrote a record's keys in.
 */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** Each part's hash and how many entries it holds: schedules, pairs, and projects with an own-project switch or agent schedule rules. */
function partsOf(values: Compared): Record<Part, { hash: string; count: number }> {
  const projectRules = { allowSameProject: values.allowSameProject, agentSchedules: values.agentSchedules };
  return {
    schedules: { hash: sha256Hex(canonical(values.schedules)), count: values.schedules.length },
    pairs: { hash: sha256Hex(canonical(values.pairs)), count: values.pairs.length },
    projectRules: {
      hash: sha256Hex(canonical(projectRules)),
      count: new Set([...Object.keys(values.allowSameProject), ...Object.keys(values.agentSchedules)]).size,
    },
  };
}

const hex = z.string().regex(HEX_32);
const partRecord = z.object({ hash: hex, count: z.number().int().min(0) });

/** `takeover.json`: when, the fingerprints of Switchboard's files then, and each part's hash and count. */
const recordSchema = z.object({
  v: z.literal(1),
  at: z.string().max(64),
  sources: z.object({ settings: hex, secret: hex, tokenHash: hex.nullable() }),
  parts: z.object({ schedules: partRecord, pairs: partRecord, projectRules: partRecord }),
});
export type TakeoverRecord = z.output<typeof recordSchema>;

/** The record of a takeover of `source` at `at`. */
export function recordOf(source: Source, at: Date): TakeoverRecord {
  return { v: 1, at: at.toISOString(), sources: source.fingerprints, parts: partsOf(source.values) };
}

/** Writes the record through the data folder, private. */
export function writeRecord(data: DataFolder, record: TakeoverRecord): Promise<void> {
  return data.write(join(data.dir, RECORD_FILE), `${JSON.stringify(record)}\n`, 0o600);
}

/** The record, null when no takeover was made, or the error that keeps it from being read. Never rejects. */
export async function readRecord(
  data: DataFolder,
  uid: number | undefined = process.getuid?.(),
): Promise<{ ok: true; record: TakeoverRecord | null } | { ok: false; error: unknown }> {
  try {
    const text = await readPrivateFile(join(data.dir, RECORD_FILE), uid, RECORD_BYTES);
    if (text === null) return { ok: true, record: null };
    return { ok: true, record: recordSchema.parse(JSON.parse(text)) };
  } catch (error) {
    return { ok: false, error };
  }
}

/** What changed in the document now since the takeover `record`, part by part, with the counts then and now. */
export function changesSince(record: TakeoverRecord, values: Compared): NonNullable<TakeoverStatus["changedSinceImport"]> {
  const now = partsOf(values);
  const part = (name: Part) => ({ changed: now[name].hash !== record.parts[name].hash, atImport: record.parts[name].count, now: now[name].count });
  const [schedules, pairs, projectRules] = PARTS.map(part) as [ReturnType<typeof part>, ReturnType<typeof part>, ReturnType<typeof part>];
  return { changed: schedules.changed || pairs.changed || projectRules.changed, schedules, pairs, projectRules };
}

/** What the takeover's summary counts of Switchboard's values. */
export function countsOf(values: Imported) {
  return {
    schedules: values.schedules.length,
    pairs: values.pairs.length,
    agentScheduleProjects: Object.keys(values.agentSchedules).filter((id) => agentScheduleRules(values, id) !== null).length,
    listenAddressSet: values.listenAddress !== null && values.listenAddress !== "" && values.listenPort !== null,
  };
}
