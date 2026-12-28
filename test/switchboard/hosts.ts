// Hosts with keys of paired hosts for the tests of `server/switchboard/host-keys.ts` and `host-letters.ts`: each its own
// data folder, its own clock, and writes that can be cut off.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DataFolder } from "../../server/data-dir";
import { HostKeys, type HostLink, type Partner } from "../../server/switchboard/host-keys";
import { KeyFolder } from "../../server/switchboard/key-folder";
import { tempDir } from "../temp-dir";
import { allowed } from "./harness";

/** Where the process ends in a write: before the file is moved into place (its copy stays beside it), or right after. */
export type Cut = "before" | "after" | null;

export const PAIRING = "11".repeat(16);

export class TestHost {
  readonly id: string;
  readonly dir: string;
  readonly file: string;
  readonly folder: KeyFolder;
  now = new Date("2026-12-28T10:00:00.000Z");
  /** The next write ends so. */
  cut: Cut = null;
  /** What a write cut off before its move leaves beside the file. */
  readonly leftover: string;
  #keys: HostKeys | null = null;

  constructor(id: string) {
    this.id = id;
    this.dir = join(tempDir("sb-hosts-"), "agentbox");
    this.file = join(this.dir, "switchboard", "hosts.json");
    this.leftover = join(dirname(this.file), ".hosts.json.0123456789ab.tmp");
    const land = async <T>(write: () => Promise<T>): Promise<T> => {
      const cut = this.cut;
      if (cut === null) return write();
      this.cut = null;
      if (cut === "after") await write();
      else {
        mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
        writeFileSync(this.leftover, '{"v":1,"hosts":[{"state":"off', { mode: 0o600 });
      }
      throw new Error("the process ended");
    };
    this.folder = KeyFolder.in(new DataFolder(this.dir, { land }));
  }

  get keys(): HostKeys {
    if (this.#keys === null) throw new Error("start the host first");
    return this.#keys;
  }

  /** Opens the keys again, as a start of the plugin does. */
  async start(): Promise<this> {
    this.#keys = await HostKeys.open(this.folder, () => this.now);
    return this;
  }

  text(): string {
    return readFileSync(this.file, "utf8");
  }

  /** The private keys in the file. */
  privateKeys(): string[] {
    return [...this.text().matchAll(/"privateKey":"([0-9a-f]{64})"/g)].map((found) => found[1]!);
  }

  link(pairing: string = PAIRING): HostLink {
    const link = this.keys.link(pairing);
    if (link === null) throw new Error(`${this.id} has no host paired as ${pairing}`);
    return link;
  }
}

export const startHost = (id: string): Promise<TestHost> => new TestHost(id).start();

/** What the app tells `self` about `peer`, whose public key is `peerKey`. */
export const partner = (self: TestHost, peer: TestHost, peerKey: string): Partner => ({
  self: self.id,
  peer: peer.id,
  peerKey,
  name: `name of ${peer.id}`,
  address: `http://${peer.id}.example.com:7070`,
  service: "mailbox",
});

/** Pairs the two hosts as the app does: each offers, then each gets the other's public key. */
export async function pair(a: TestHost, b: TestHost, pairing: string = PAIRING): Promise<void> {
  const [keyA, keyB] = [await a.keys.offer(pairing, allowed), await b.keys.offer(pairing, allowed)];
  await a.keys.accept(pairing, partner(a, b, keyB), allowed);
  await b.keys.accept(pairing, partner(b, a, keyA), allowed);
}

/** Two hosts paired with each other. */
export async function pairedHosts(): Promise<[TestHost, TestHost]> {
  const [a, b] = [await startHost("srv_a"), await startHost("srv_b")];
  await pair(a, b);
  return [a, b];
}
