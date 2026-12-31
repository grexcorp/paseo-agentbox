import type { BoxPort } from "../shared/box-ports";
import { isPreviewPort } from "../shared/box-record";
import { previewAddress } from "../shared/boxes";
import type { PreviewBase } from "../shared/preview-base";
import { BOX_TEXTS } from "./boxes-texts";
import { count, listOf } from "./count";
import type { Known } from "./known";

/*
 * What an opened row of the Boxes tab says of its box's preview addresses (invariant B49): each address and what listens
 * at it in the box; and on a host reached over Tailscale the dialog with the command that makes them answer there, which
 * is only copied.
 */

const T = BOX_TEXTS.servers;

/** A line of an opened row. */
export interface RowFact {
  label: string;
  value: string;
  /** Only of a running box's preview address: the port in the box it leads to (`withServers`). */
  port?: number;
  /** Only of an update that waits until nothing runs in the box: what still does is said here (`withHolds`). */
  waits?: true;
}

/** How many other ports a line names. */
const NAMED = 3;

/** The port of the built-in box's preview `address` at `base`, the same one in the box; null for any other address. */
function portOf(address: string, base: PreviewBase): number | null {
  const port = Number(new URL(address).port);
  return isPreviewPort(port) && previewAddress(base, port) === address ? port : null;
}

/** Whether the host's preview base is its name in a tailnet, where only Tailscale's own proxy answers with https. */
const overTailscale = (base: PreviewBase) => base.startsWith("https://") && base.endsWith(".ts.net");

/**
 * The lines of a box's preview `addresses`, each one `safePreview` kept at `base`, with its port where the box can be
 * `asked` what listens there. Pure.
 */
export const previewFacts = (addresses: readonly string[], base: PreviewBase, asked: boolean): RowFact[] =>
  addresses.map((value, index) => {
    const port = asked ? portOf(value, base) : null;
    return { label: BOX_TEXTS.previewLine(index + 1), value, ...(port === null ? {} : { port }) };
  });

/** The ports of a box's preview `addresses` that a command can make answer in the tailnet; none on any other host. Pure. */
export const tailnetPorts = (addresses: readonly string[], base: PreviewBase): number[] =>
  overTailscale(base) ? addresses.flatMap((address) => portOf(address, base) ?? []) : [];

/** A line of that dialog; `command` where its value is one to run, drawn as such, word for word as it is copied (L24). */
interface OtherDevicesFact {
  label: string;
  value: string;
  command?: true;
}

/** The dialog with the command that opens a box's preview to the other devices in the tailnet. */
export interface OtherDevicesDialog {
  title: string;
  text: string;
  /** The command, where it is run, who can open the preview then, how long, and what ends it. */
  facts: OtherDevicesFact[];
  confirm: string;
  /** What the confirm copies; the plugin runs it nowhere. */
  command: string;
}

/** That dialog for the preview `ports` of a box (`tailnetPorts`), one command for each; `title` is its row's. Pure. */
export function otherDevicesDialog(title: string, ports: readonly number[]): OtherDevicesDialog {
  const D = T.otherDevices;
  const command = ports.map(D.serve).join(" && ");
  return {
    title: D.title(title),
    text: D.what,
    facts: [
      { label: D.command, value: command, command: true },
      ...D.facts,
      // Not `&&`: ending one that was never served fails, and those after it have to end all the same.
      { label: D.end, value: ports.map(D.off).join("; "), command: true },
    ],
    confirm: D.confirm,
    command,
  };
}

/** Whether `facts` hold a line whose port is worth a look into the box. */
export const asksPorts = (facts: readonly RowFact[]): boolean => facts.some(({ port }) => port !== undefined);

/**
 * `facts` with a line after each preview address that says what listens at its port in the box, as `known` has it: null
 * where the box could not be asked. Where nothing listens at the first one, its line names the ports that do, those
 * reached from outside the box first, as a server on another port is the usual reason. Pure.
 */
export function withServers(facts: readonly RowFact[], known: Known<BoxPort[] | null>): RowFact[] {
  const previews = facts.flatMap(({ port }) => port ?? []);
  return facts.flatMap((fact) => {
    if (fact.port === undefined) return [fact];
    const nth = previews.indexOf(fact.port) + 1;
    return [fact, { label: T.line(nth), value: serverLine(fact.port, nth === 1, previews, known) }];
  });
}

function serverLine(port: number, first: boolean, previews: readonly number[], known: Known<BoxPort[] | null>): string {
  if (known.state === "reading") return T.reading;
  if (known.state === "failed" || known.value === null) return T.unread;
  const here = known.value.find((one) => one.port === port);
  if (here !== undefined) return here.inside ? T.inside : T.listens(port);
  const others = known.value.filter((one) => !previews.includes(one.port));
  if (!first || others.length === 0) return T.nothing(port);
  const named = [...others].sort((a, b) => Number(a.inside) - Number(b.inside)).slice(0, NAMED);
  const more = others.length - named.length;
  return T.elsewhere(
    port,
    listOf([...named.map((one) => String(one.port)), ...(more === 0 ? [] : [count(more, "more", "more")])]),
  );
}
