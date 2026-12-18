# Text from outside in a log line (a value with a line break in it starts a line of its own that looks like the plugin's)

**How it is handled:**

One sink (`logSink` in `server/plugin.ts`) puts every line on one line with the one rule (`oneLine` in
`shared/one-line.ts`) and cuts it to `LOG_LINE_MAX`, before it reaches the log.
The type holds the rest: `server/log-text.ts` is the one maker of `LogText`, the type of a log line's text, and the
sink, `PluginDeps.log` and the `log` of every part take only a `LogText`. A value placed in a line by its builders
(`logLine`, `outside`, `failure`, `infisicalFailure`) is a `LogText` and is on one line and short; a string is not, so
the typecheck finds a value without a builder (invariants LG1 and LG2).
The Switchboard part uses the same builders: its `log` (`SwitchboardDeps` in `server/switchboard/index.ts`) and the
`log` of each of its modules take only a `LogText`, each line built in `server/switchboard/texts.ts` with `logLine` and
each value through `outside` or `failureOf` (invariants LG1 and LG2), and hand it to the sink.
A source check fails on any other way to the console or the process's output in the daemon's code (by name, through
the global object, by import, by file descriptor, by the writer handed in past the sink; LG3 names what it cannot see),
which a type cannot stop.
Children are an allowlist, not a list of bad forms: the shipped code imports only the Node built-ins and the packages
it uses (Paseo's server SDK, whose helpers start programs, only for its types), so `child_process` only in
`server/child-run.ts`, only as `spawn` with an explicit `stdio` of `"ignore"` and `"pipe"` (the child process contract,
[child-process-contract.md](child-process-contract.md)).

**Covered by:**

- LG1, LG2, LG3
- SR7 (`test/sb-stage1.test.ts`), "a schedule ID with a line break cannot start a log line of its own" and its
  carriage return and line separator cases
