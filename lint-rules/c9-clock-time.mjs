// @ts-check
// Invariant C9 (docs/invariants/claude-accounts.md, also SS4 in docs/invariants/agent-schedules.md): no clock time is
// made on the daemon, whose time zone is not the reader's (docs/classes/daemon-time-zone.md). This rule reports, in
// every script file of `server/` and `shared/`, any name, string or template text that holds `toLocaleTimeString`,
// `getHours`, `getMinutes`, `hour12` or `hourCycle`, also inside a longer word: a call `d.toLocaleTimeString()` or
// `d.getHours()`, a key `d["getMinutes"]` or `` d[`getMinutes`] ``, `Date.prototype.getHours`, an Intl option
// `{ hour12: false }`, `{ hour12 }` or `{ "hourCycle": "h23" }`, a destructured `const { getHours } = d`, a type
// `Intl.DateTimeFormatOptions["hourCycle"]`. Comments are not code. It does not see a name built at run time, nor
// `getUTCHours`, `{ hour: "numeric" }` or `toLocaleString` with a time.
const CLOCK = "toLocaleTimeString|getHours|getMinutes|hour12|hourCycle";
const message =
  "C9: no clock time is made on the daemon: server/ and shared/ say how long; clock times are written only in the app (client/clock.ts).";

export default {
  files: ["server/**", "shared/**"],
  selectors: [
    `Identifier[name=/${CLOCK}/]`,
    `Literal[value=/${CLOCK}/]`,
    `TemplateElement[value.raw=/${CLOCK}/]`,
  ].map((selector) => ({ selector, message })),
};
