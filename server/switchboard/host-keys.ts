// The keys of the paired hosts, in `<data dir>/switchboard/hosts.json`: this module alone makes, reads and holds them,
// and signs and checks with them. Each pairing has an Ed25519 key pair of its own on each host. The private half stays
// here: nothing hands it out, and it goes only into the file. The other host's public half comes through the app.
//
// An entry of the file is offered (this host's key is made, the other's not known yet) or paired (both known). An
// offer is stored at once, so a pairing still ends after a restart, and lives for `OFFER_LIFETIME_MS`. Every change is
// one write of the whole file after its `KeyCheck` (`KeyFolder.writeHosts`), one after another, and the entries held
// change only once it landed. An unreadable file is refused and left as it is: then there are no `HostKeys`, so nothing
// is signed, accepted or written.
//
// A key signs only one byte form (`signedForm`), which names what is signed for which purpose, the pairing, the host it
// is from and the host it is for. Letters and answers are built and read in `host-letters.ts`.
import { createHash, createPrivateKey, createPublicKey, randomBytes, sign, verify, type KeyObject } from "node:crypto";
import { z } from "zod";
import { cappedArray } from "../../shared/capped";
import { HEX_32, type KeyCheck, type KeyFolder } from "./key-folder";
import { createSerialQueue } from "./serial";
import { hostError, storeError } from "./texts";

/** The most hosts paired and offered together: the bound of everything kept per paired host. */
export const MAX_HOSTS = 20;

/** How long an offer can be answered. */
export const OFFER_LIFETIME_MS = 10 * 60 * 1000;

/** 16 random bytes as 32 lower-case hex digits: a pairing's number, and each number and one-time word in a letter. */
export const HEX_16 = /^[0-9a-f]{32}$/;

const hex32 = z.string().regex(HEX_32);
const word = z.string().min(1).max(200);

/** A paired host, but for this host's key. The two host IDs are Paseo's (`serverId`), as both hosts store them. */
const PAIRED = {
  /** This host's ID and the other's. */
  self: word,
  peer: word,
  /** The other host's public key. */
  peerKey: hex32,
  name: word,
  address: z.string().min(1).max(500),
  /** The service in Infisical that leads to the other host. */
  service: word,
};
const pairedSchema = z.strictObject(PAIRED).refine(({ self, peer }) => self !== peer);

/** What the owner's app gives this host about the other one. */
export type Partner = z.output<typeof pairedSchema>;

const KEPT = {
  pairing: z.string().regex(HEX_16),
  /** When this host's key was made. */
  made: z.iso.datetime(),
  /** The 32 bytes an Ed25519 private key is made from. */
  privateKey: hex32,
};
const entrySchema = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("offered"), ...KEPT }),
  z.strictObject({ state: z.literal("paired"), ...KEPT, ...PAIRED }),
]);
const fileSchema = z.strictObject({ v: z.literal(1), hosts: cappedArray(entrySchema, MAX_HOSTS) });
type Kept = z.output<typeof entrySchema>;

/** An entry as the app may see it: this host's public key, never the private one. */
export type KnownHost = { pairing: string; made: string; publicKey: string } & (
  { state: "offered" } | ({ state: "paired" } & Partner)
);

/** An entry as held: its keys ready to use, the private one's bytes only for the next write of the file. */
interface Entry {
  readonly kept: Kept;
  readonly publicKey: string;
  readonly signs: KeyObject;
  /** The other host's key; null for an offer. */
  readonly checks: KeyObject | null;
}

// The fixed DER bytes before the 32 of an Ed25519 key (RFC 8410): Node imports a raw key only so.
const PRIVATE_DER = Buffer.from("302e020100300506032b657004220420", "hex");
const PUBLIC_DER = Buffer.from("302a300506032b6570032100", "hex");

const publicFrom = (hex: string): KeyObject =>
  createPublicKey({ key: Buffer.concat([PUBLIC_DER, Buffer.from(hex, "hex")]), format: "der", type: "spki" });

function entryOf(kept: Kept): Entry {
  const signs = createPrivateKey({
    key: Buffer.concat([PRIVATE_DER, Buffer.from(kept.privateKey, "hex")]),
    format: "der",
    type: "pkcs8",
  });
  const publicKey = createPublicKey(signs)
    .export({ format: "der", type: "spki" })
    .subarray(PUBLIC_DER.length)
    .toString("hex");
  return { kept, publicKey, signs, checks: kept.state === "paired" ? publicFrom(kept.peerKey) : null };
}

/** The entries of the file, null when it is not one this module wrote: each pairing and each other host only once. */
function parseHosts(text: string): Kept[] | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = fileSchema.safeParse(value);
  if (!parsed.success) return null;
  const { hosts } = parsed.data;
  const peers = hosts.flatMap((h) => (h.state === "paired" ? [h.peer] : []));
  const once = new Set(hosts.map((h) => h.pairing)).size === hosts.length && new Set(peers).size === peers.length;
  return once ? hosts : null;
}

/** What a signature is for: a call that asks whether the other host is there, a letter, or the answer to either. */
export type Purpose = "hello" | "letter" | "answer";

/** The first word of the signed form; another form gets another one. */
const FORM = "agentbox-letter-v1";

/**
 * The bytes a signature covers: one line of JSON, which holds no line break of its own, so where the body begins is
 * never in doubt, and then `body` as it is sent. `answered` is the digest of the request an answer is for.
 */
function signedForm(
  purpose: Purpose,
  pairing: string,
  from: string,
  to: string,
  body: Buffer,
  answered: string | null,
): Buffer {
  return Buffer.concat([Buffer.from(`${JSON.stringify([FORM, purpose, pairing, from, to, answered])}\n`), body]);
}

const digestOf = (form: Buffer): string => createHash("sha256").update(form).digest("hex");

const SIGNATURE = /^[0-9a-f]{128}$/;

/**
 * A paired host, for signing to it and checking what it signed. It works only while the pairing it was taken from
 * stands: after an unpair it signs nothing and nothing checks out.
 */
export interface HostLink {
  readonly pairing: string;
  /** This host's ID and the other's. */
  readonly self: string;
  readonly peer: string;
  /** Signs `body` for the other host: the signature (128 hex digits) and the digest an answer to it names. */
  sign(purpose: Purpose, body: Buffer, answered?: string): { signature: string; digest: string };
  /** The digest of `body` when the other host signed it for this one and this purpose, else null. Never throws. */
  check(purpose: Purpose, body: Buffer, signature: unknown, answered?: string): string | null;
}

export class HostKeys {
  #entries: ReadonlyMap<string, Entry>;
  readonly #queue = createSerialQueue();
  readonly #folder: KeyFolder;
  readonly #clock: () => Date;

  private constructor(folder: KeyFolder, clock: () => Date, entries: ReadonlyMap<string, Entry>) {
    this.#folder = folder;
    this.#clock = clock;
    this.#entries = entries;
  }

  /**
   * Opens the keys in `folder`, as the files of `options.uid` (default: the process's); none while the file does not
   * exist, which makes no file. Refuses, with an error of `storeError` or one from the file system, what
   * `KeyFolder.readHosts` refuses and a file that is not one this module wrote.
   */
  static async open(folder: KeyFolder, clock: () => Date, options: { uid?: number } = {}): Promise<HostKeys> {
    const hosts = (await folder.readHosts(options.uid ?? process.getuid?.(), parseHosts)) ?? [];
    return new HostKeys(folder, clock, new Map(hosts.map((kept) => [kept.pairing, entryOf(kept)])));
  }

  /**
   * Makes and stores this host's key for the pairing `pairing` (`HEX_16`, the same on both hosts) and answers its
   * public half. An offer that still lives answers the same key again, so a lost answer is asked for again.
   */
  offer(pairing: string, check: KeyCheck): Promise<string> {
    if (!HEX_16.test(pairing)) return Promise.reject(storeError.notStorable("pairing"));
    return this.#change(async (entries) => {
      const before = entries.get(pairing);
      if (before?.kept.state === "paired") throw hostError.alreadyPaired();
      if (before !== undefined) return before.publicKey;
      const made = entryOf({
        state: "offered",
        pairing,
        made: this.#clock().toISOString(),
        privateKey: randomBytes(32).toString("hex"),
      });
      await this.#write(check, new Map([...entries, [pairing, made]]));
      return made.publicKey;
    });
  }

  /**
   * Pairs with `partner` on this host's living offer `pairing`. The same partner with the same key a second time
   * changes nothing; a pairing that has another one, or a host paired under another number, is refused.
   */
  accept(pairing: string, partner: Partner, check: KeyCheck): Promise<void> {
    const parsed = pairedSchema.safeParse(partner);
    if (!parsed.success) return Promise.reject(storeError.notStorable("paired host"));
    const { self, peer, peerKey } = parsed.data;
    return this.#change(async (entries) => {
      const kept = entries.get(pairing)?.kept;
      if (kept?.state === "paired" && kept.self === self && kept.peer === peer && kept.peerKey === peerKey) return;
      const taken = [...entries.values()].some((e) => e.kept.state === "paired" && e.kept.peer === peer);
      if (kept?.state === "paired" || taken) throw hostError.alreadyPaired();
      if (kept === undefined) throw hostError.offerGone();
      const { made, privateKey } = kept;
      const paired = entryOf({ state: "paired", pairing, made, privateKey, ...parsed.data });
      await this.#write(check, new Map([...entries, [pairing, paired]]));
    });
  }

  /**
   * Deletes the pairing or offer `pairing` with its keys, also an offer that ran out but is still in the file; one the
   * file does not hold changes nothing.
   */
  unpair(pairing: string, check: KeyCheck): Promise<void> {
    return this.#change(async (entries) => {
      if (!this.#entries.has(pairing)) return;
      await this.#write(check, new Map([...entries].filter(([id]) => id !== pairing)));
    });
  }

  /** The paired hosts and the offers that still live, without any private key. */
  known(): KnownHost[] {
    return [...this.#living().values()].map(({ kept, publicKey }) => {
      const { privateKey: _privateKey, ...shown } = kept;
      return { ...shown, publicKey };
    });
  }

  /** The paired host of `pairing`, null when there is none. */
  link(pairing: string): HostLink | null {
    const entry = this.#entries.get(pairing);
    if (entry === undefined || entry.kept.state !== "paired" || entry.checks === null) return null;
    const { signs, checks } = entry;
    const { self, peer } = entry.kept;
    const stands = () => this.#entries.get(pairing) === entry;
    return {
      pairing,
      self,
      peer,
      sign: (purpose, body, answered) => {
        if (!stands()) throw hostError.notPaired();
        const form = signedForm(purpose, pairing, self, peer, body, answered ?? null);
        return { signature: sign(null, form, signs).toString("hex"), digest: digestOf(form) };
      },
      check: (purpose, body, signature, answered) => {
        if (!stands() || typeof signature !== "string" || !SIGNATURE.test(signature)) return null;
        const form = signedForm(purpose, pairing, peer, self, body, answered ?? null);
        return verify(null, form, checks, Buffer.from(signature, "hex")) ? digestOf(form) : null;
      },
    };
  }

  /** Nothing of the keys, whatever turns them into text. */
  toJSON(): Record<string, never> {
    return {};
  }

  toString(): string {
    return "HostKeys";
  }

  /** The entries without the offers that ran out; a clock set back does not make an offer live longer than twice. */
  #living(): ReadonlyMap<string, Entry> {
    const now = this.#clock().getTime();
    return new Map(
      [...this.#entries].filter(
        ([, { kept }]) => kept.state === "paired" || Math.abs(now - Date.parse(kept.made)) < OFFER_LIFETIME_MS,
      ),
    );
  }

  /** Runs `work` once the changes before it ended, on the entries living then. */
  #change<T>(work: (entries: ReadonlyMap<string, Entry>) => Promise<T>): Promise<T> {
    return this.#queue.run("hosts", () => work(this.#living()));
  }

  /** Writes the file with `entries` once `check` allowed it; they are the ones held only once it landed. */
  async #write(check: KeyCheck, entries: ReadonlyMap<string, Entry>): Promise<void> {
    if (entries.size > MAX_HOSTS) throw hostError.full();
    const hosts = [...entries.values()].map(({ kept }) => kept);
    await this.#folder.writeHosts(check, JSON.stringify({ v: 1, hosts }));
    this.#entries = entries;
  }
}
