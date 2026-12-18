# Log lines

Code: `shared/one-line.ts`, `server/log-text.ts`, `server/plugin.ts`

Every line the plugin logs goes through one sink, `logSink` in `server/plugin.ts`. The rule for one line is
`oneLine` in `shared/one-line.ts`, the one place for it.
`server/log-text.ts` is the one maker of `LogText`, the type of a log line's text (a string is none): `logLine` for the
plugin's fixed words with values each made there, `outside` for a value from outside (`logPart`), `failure` for an
error as its code or class name, never its message, and `infisicalFailure` for an error from Infisical as the text
`toError` left of it, without the request's secrets (S6). The sink takes a `LogText`, and a string until every part
builds its lines there. The Switchboard part's `failureOf` is `failure`.
Tests of the builders in `test/log-text.test.ts`. The Switchboard part builds every log line in
`server/switchboard/texts.ts` with these builders and hands its `log` only `LogText`; the lines reach the sink like
every other (SR7, SM3); `texts.ts` re-exports this `oneLine` only for the names the part compares and shows.
Unit and property tests in `test/one-line.test.ts`; the sink and the source check in `test/plugin.test.ts`.

### LG1

`oneLine` turns each run of control characters, line or paragraph separators and bidi controls into one space and trims
the ends; `logPart` does the same to a value and cuts it to its cap (`LOG_PART_MAX`, 600 UTF-16 units, room for an error
text the plugin keeps from Infisical with its own text before it; never inside a character of two) with a plain `...`
marker.
Neither result holds such a character, and `logPart` never runs past its cap plus the marker.

**Test:**

- "oneLine: line breaks, carriage returns, NUL, line and paragraph separators and bidi controls become one space,
  trimmed"
- "logPart: a value within the cap is kept whole; past it, cut with a plain ... marker"
- "oneLine and logPart: the result never holds a character that breaks a line, and never runs past the cap plus the
  marker"
- "LG1 for the builders: outside keeps a value on one line and cut to its cap, as logPart does", "LG1 for the builders:
  a log line of fixed words and values is one line, its values as outside made them" and "failure: an error as its
  code or class name, never its message, and it never throws" (`test/log-text.test.ts`)

### LG2

Each line the plugin and its modules log reaches `deps.log` or the console on one line and cut to `LOG_LINE_MAX` (1000)
by `logPart` (LG1): a value with a line break in it (a workspace ID, an agent ID, a name, an error's message) cannot
start a line of its own.
Before the line's cap, only a single value past `LOG_PART_MAX` is cut; the list of services Infisical left out of a
session counts as one line, cut only at the line's cap, after the project it names.

**Test:**

- "LG2: the log sink puts a message handed on whole on one line and cuts it to LOG_LINE_MAX"
- "a workspace ID with a line break in it gives one log line, not two"
- "LG2: the log line names every service Infisical left out of a session"
- "LG2: the line of services Infisical left out names the project when the list runs past the line's cap"
- "LG2: a session Infisical refused keeps its whole error text in the status, and its log line names the error's class"
- "LG2: the sink gives the same line for a LogText as for a string of the same content", "LogText: the Switchboard
  part's log takes only LogText, so a string handed to it fails the typecheck" and "a part's log takes only a LogText:
  a string handed to it fails the typecheck" (`test/log-text.test.ts`)

### LG3

In the daemon's code (`server/`, `shared/`, `index.server.ts`) nothing but the sink reaches the console or the process's
output: not by name, not through `globalThis` or `global`, not by an import of `console` or `process`, not by reading a
member of `process` other than one on the check's list of those that do not write (`process.env`, `process.kill`; so not
`process.stderr`, `process.emitWarning` or `process._rawDebug`), not by a write to file descriptor 1 or 2, a path such
as `/dev/stderr` or `/dev/fd/2` or a stream opened on file descriptor 1 or 2 (`fd: 2`), not by a child, and in
`server/plugin.ts` not by the writer handed in (`deps.log`) other than as the argument of `logSink`.
Children are an allowlist, since Node's defaults (`fork` without `silent`, `execSync` without `stdio`) hand a child the
daemon's error output, and it holds for every file the plugin ships (by the `files` of its package.json, the app's
included): a Node built-in (with or without `node:`, by any import, `require` or `import()`) is imported only if it is
one the plugin uses (`crypto`, `fs`, `fs/promises`, `http`, `net`, `os`, `path`), so not `cluster` or `worker_threads`,
whose workers and threads write to the daemon's output by default, nor `util`, whose `debuglog` writes to its error
output, nor `vm`; a package is imported for more than its types (`import type`, `export type`) only if it is one the
plugin uses (`SHIPPED_PACKAGES` in the check), so Paseo's server SDK only for its types, since its `spawnProcess`,
`execCommand` and `runAcpProvider` start a program with the daemon's output and whole environment; a module is loaded
only by a name written as it is; `child_process` only in `server/child-run.ts`, and there only as a named `spawn`,
called once, directly, with an options object literal of plain named properties (no spread, no computed name, no getter)
whose one `env` is a call of `childEnv` and whose one `stdio` is an array literal of `"ignore"` and `"pipe"` (or a
choice between the two); only the two runners, `server/box-command.ts` and `server/paseo-cli.ts`, use that module, by
named imports only, and call its `runInGroup` directly under its own name, never hand it on (no re-export, other name or
value of it, also not to a module that imports it from a runner); the module hands them a run's result and a cancel,
never the process; so no starter of children is within reach outside `server/child-run.ts`; no code is made from a text
(`eval`, `Function`, `process.getBuiltinModule`).
Outside `server/switchboard/` (which builds its lines in `server/switchboard/texts.ts`), every value a `log` call in
`server/` places in its text goes through `logPart`, the one from `shared/one-line.ts` (no other declaration or import
of that name passes), or a builder of `server/log-text.ts` (`outside`, `failure`, `infisicalFailure`): a template's
every value is such a call, or a choice between two such texts; or the text is a `logLine` template of
`server/log-text.ts` (likewise no other declaration or import of that name passes), whose values the typecheck holds to
that module's builders (`LogText`), so a part built by a helper (such as the account name in
`server/claude-accounts.ts`) passes there.
A message handed to `log` whole, by its name, is put on one line by the sink.
*Narrowed:* the check reads names and literals, not values or types, and guards against the usual ways to write the
thing by mistake, not against hostile code (CONTRIBUTING.md, "Known classes"), so a way to the output known only at run
time (a name or a file descriptor held in a variable, a starter of children handed in from outside, the writer read from
`deps` under another name) is not found; it reads the arguments of calls of `log` or of a property named `log`
(`this.log`, `this.options.log`), so a log function handed on under another name is not read; a message built elsewhere
and handed on by its name is held only by the sink (LG2), not by `logPart`.

**Test:**

- "source check: in the daemon's code only the log sink reaches the console or process output, and every value in a log
  text outside switchboard goes through logPart" and "source check: the shipped code imports only the allowed built-ins
  and packages, starts a program only by the one spawn in server/child-run.ts, and runs no code made from a text", with
  the checks' own tests "source check of the log lines: it finds each way to the console or process output and a value
  outside logPart"
- "source check of the shipped code: a Node built-in only from the allowlist, child_process only in server/child-run.ts
  as a named spawn"
- "source check of the shipped code: one spawn, in server/child-run.ts, with the env of childEnv and ignore or pipe;
  only the two runners use that module"
- "source check of the shipped code: the two runners call runInGroup directly and hand it to no other module"
- "source check of the shipped code: a package only from the allowlist, any other only for its types, so no starter of
  Paseo's server SDK" and "source check of the shipped code: no dynamic code: eval, Function, process.getBuiltinModule,
  vm, a module loaded by a name made at run time"
- "server/child-run.ts hands out a run's result and a cancel, nothing that starts a process" (`test/child-run.test.ts`)
