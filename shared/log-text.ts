// The type of a `LogText`, a text made only by the builders of server/log-text.ts (see there): a type alone, so the
// answer schemas of shared/rpc.ts can name it and the app loads nothing of the daemon. No value of the type is made
// here or anywhere but in server/log-text.ts.

declare const made: unique symbol;

/** The text of a log line or of a part of one, made only by the builders of server/log-text.ts. */
export type LogText = string & { readonly [made]: "LogText" };
