import { X509Certificate } from "node:crypto";
import { constants } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { logLine, outside, type LogText } from "./log-text";

/** The CA the plugin fetched from the proxy, in its data folder (`ProxyCaStore`). */
export const PROXY_CA_FILE = "proxy-ca.pem";
/** The copy of the CA's certificates in the plugin's data folder that boxes outside box mode mount. */
export const BOX_CA_FILE = "box-proxy-ca.pem";

/** The CA file launches get now. */
export interface CaFile {
  /** The path the launches' variables name. */
  path: string;
  /** The plugin fetched it from the proxy into its own data folder; else a setting names it, which every app can change. */
  fetched: boolean;
}

/** The CA file launches get now; `missing` while there is to be one and none can be had; null when there is to be none. */
export type CaFileNow = CaFile | "missing" | null;

/** The certificates of a CA file as PEM text written anew, or why there are none: a sentence's end, never its content. */
type Certificates = { ok: true; pem: string } | { ok: false; why: LogText };

const no = (why: LogText): Certificates => ({ ok: false, why });
const OTHER = logLine`holds a block that is no readable certificate`;

/**
 * Reads the CA file `file` of at most `maxBytes`, opened without following a link and without waiting on a FIFO. A
 * setting can name any file the daemon reads, so only what parses as a certificate comes back, never the file's text.
 */
export async function readCertificates(file: string, maxBytes: number): Promise<Certificates> {
  let handle: FileHandle;
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  } catch {
    return no(logLine`can't be read`);
  }
  try {
    if (!(await handle.stat()).isFile()) return no(logLine`is no regular file`);
    const buffer = Buffer.alloc(maxBytes + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size);
      if (bytesRead === 0) break;
      size += bytesRead;
    }
    if (size > maxBytes) return no(logLine`is larger than ${outside(maxBytes / 1024)} KiB`);
    return certificatesOf(buffer.toString("latin1", 0, size));
  } catch {
    return no(logLine`can't be read`);
  } finally {
    await handle.close();
  }
}

/**
 * The certificates in `text`, each parsed and written anew. Text between them is passed over, as many bundles name each
 * certificate there, and so are lines with a `#` before them, also a block's. A block of another kind, such as a private
 * key, or one that doesn't parse refuses the whole file.
 */
function certificatesOf(text: string): Certificates {
  const pems: string[] = [];
  let block: string[] | null = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (block === null) {
      if (line === "-----BEGIN CERTIFICATE-----") block = [line];
      else if (!line.startsWith("#") && /-----(?:BEGIN|END)/.test(line)) return no(OTHER);
      continue;
    }
    block.push(line);
    if (line === "-----END CERTIFICATE-----") {
      try {
        pems.push(new X509Certificate(block.join("\n")).toString().trim());
      } catch {
        return no(OTHER);
      }
      block = null;
    } else if (!/^[A-Za-z0-9+/=]+$/.test(line)) return no(OTHER);
  }
  if (block !== null) return no(OTHER);
  return pems.length === 0 ? no(logLine`holds no certificate`) : { ok: true, pem: `${pems.join("\n")}\n` };
}
