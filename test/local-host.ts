import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";

/*
 * A name for this computer that the plugin can't tell from another one's. No box reaches `127.0.0.1`, so the plugin takes
 * no proxy and no Claude gateway there (B296); what stands in for them in the tests listens there all the same.
 */

/** Leads to 127.0.0.1 in every process that imports this module; elsewhere it is a name that leads nowhere. */
export const LOCAL_HOST = "this-computer.example";

/** A second one, for a change from one proxy to another. */
export const OTHER_LOCAL_HOST = "again-this-computer.example";

/** The address `url` at 127.0.0.1 under that name. */
export const namedLocal = (url: string): string => url.replace("//127.0.0.1:", `//${LOCAL_HOST}:`);

const realLookup = dns.lookup;
type Lookup = (host: string, ...rest: unknown[]) => void;
dns.lookup = Object.assign(
  ((host, ...rest) =>
    (realLookup as Lookup)([LOCAL_HOST, OTHER_LOCAL_HOST].includes(host) ? "127.0.0.1" : host, ...rest)) as Lookup,
  realLookup,
) as typeof dns.lookup;
// The named imports of the server's modules follow.
syncBuiltinESMExports();
