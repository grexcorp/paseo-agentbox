import { isPreviewPort } from "../shared/box-record";
import { type BoxPort, type BoxPorts, PORTS_MAX } from "../shared/box-ports";
import { MAX_BOXES } from "../shared/boxes";
import type { BoxCommand, RunLimits } from "./box-command";
import { logLine, outside, type LogText } from "./log-text";
import { podmanPortsArgv } from "./podman-boxes";
import { SharedRead } from "./shared-read";

/*
 * What listens in a box (invariant B49): read from the kernel's list in the box when an app asks, which it does only
 * while a row with a preview address is open, and never by itself. Nothing is kept but what the log said.
 */

/** How long the look may take; the app asks again soon anyway. */
const LOOK: RunLimits = { timeoutMs: 5_000, maxBytes: 256 * 1024, whenOver: "cut", stderr: false };
/** From here on Linux hands ports out by itself: what listens there inside the box only is some program's own affair. */
const HANDED_OUT = 32768;
/** The state of a socket that listens, as the kernel writes it. */
const LISTENS = "0A";

/** A line of the kernel's list: its number, the address and port here, those there, and the state. */
const SOCKET = /^\s*\d+: ([0-9A-F]{8}|[0-9A-F]{32}):([0-9A-F]{4}) [0-9A-F]+:[0-9A-F]{4} ([0-9A-F]{2}) /;

/**
 * Whether `address`, as the kernel writes it (each 4 bytes with the last one first), is the loopback: 127.x.x.x, also in
 * an IPv6 socket, or `::1`. Pure.
 */
function isLoopback(address: string): boolean {
  if (address.length === 8) return address.endsWith("7F");
  return address === "00000000000000000000000001000000" || /^0{16}FFFF0000[0-9A-F]{6}7F$/.test(address);
}

/**
 * The ports in the output of `podmanPortsArgv`, those a preview can have first, then by number; null when it is no such
 * list. One that listens on more than the loopback counts as reached from outside, whatever else listens there. Pure.
 */
export function portsFrom(stdout: string): BoxPort[] | null {
  const lines = stdout.split("\n");
  if (!lines.some((line) => line.includes("local_address"))) return null;
  const inside = new Map<number, boolean>();
  for (const line of lines) {
    const [, address, hex, state] = SOCKET.exec(line) ?? [];
    if (address === undefined || hex === undefined || state !== LISTENS) continue;
    const port = Number.parseInt(hex, 16);
    if (port > 0) inside.set(port, isLoopback(address) && inside.get(port) !== false);
  }
  return [...inside]
    .map(([port, only]) => ({ port, inside: only }))
    .filter((one) => !one.inside || one.port < HANDED_OUT || isPreviewPort(one.port))
    .sort((a, b) => Number(isPreviewPort(b.port)) - Number(isPreviewPort(a.port)) || a.port - b.port)
    .slice(0, PORTS_MAX);
}

export class ListeningPorts {
  /** The looks under way, by box: all windows share one. */
  private readonly reads = new Map<string, SharedRead<BoxPorts>>();
  /** What the log said last of a box, said again only after that box's list could be read in between. */
  private readonly said = new Map<string, LogText>();

  constructor(
    private readonly options: { command: Pick<BoxCommand, "podman" | "stopping">; log: (line: LogText) => void },
  ) {}

  /** What listens in the box `name` now. Never throws. */
  async answer(name: string): Promise<BoxPorts> {
    const read = this.reads.get(name) ?? new SharedRead(() => this.look(name));
    this.reads.set(name, read);
    const answer = await read.any();
    if (!read.busy) this.reads.delete(name);
    return answer;
  }

  /** Resolves once no look is under way. */
  async settled(): Promise<void> {
    await Promise.all([...this.reads.values()].map((read) => read.settled()));
  }

  private async look(name: string): Promise<BoxPorts> {
    const { command, log } = this.options;
    const run = await command.podman(podmanPortsArgv(name), LOOK);
    // Whatever the program's exit code: it is not 0 without IPv6, too.
    const ports = run.ok ? portsFrom(run.stdout) : null;
    if (ports !== null) this.said.delete(name);
    // A look the plugin's own stop ended says nothing of the box.
    else if (!command.stopping) {
      const why = run.ok ? logLine`exit ${outside(run.code)}` : run.reason;
      const line = logLine`box ${outside(name)}: what listens in it could not be read (${why})`;
      if (line !== this.said.get(name)) log(line);
      // An app may ask for any name, also of a box long gone.
      if (this.said.size >= MAX_BOXES) this.said.clear();
      this.said.set(name, line);
    }
    return { ports };
  }
}
