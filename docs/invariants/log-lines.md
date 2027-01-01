# Log lines

Code: `shared/one-line.ts`, `server/log-text.ts`, `server/plugin.ts`

Every line the plugin logs goes through one sink, `logSink` in `server/plugin.ts`. The rule for one line is
`oneLine` in `shared/one-line.ts`, the one place for it.
`server/log-text.ts` is the one maker of `LogText`, the type of a log line's text (a string is none): `logLine` for the
plugin's fixed words with values each made there, `outside` for a value from outside, on one line and cut to its cap,
`failure` for an error as its code or class name, never its message, and `infisicalFailure` for an error from Infisical
as the text `toError` left of it, without the request's secrets (S6). The type is declared in `shared/log-text.ts`, so
the answer schemas of `shared/rpc.ts` can name it for their error fields; no other module makes a value of it. The
sink, `PluginDeps.log` and the `log` of every part take only a `LogText`, so a string handed to them fails the
typecheck. The Switchboard part's `failureOf` is `failure`.
Tests of the builders in `test/log-text.test.ts`. The Switchboard part builds every log line in
`server/switchboard/texts.ts` with these builders and hands its `log` only `LogText`; the lines reach the sink like
every other (SR7, SM3); `texts.ts` re-exports this `oneLine` only for the names the part compares and shows.
Unit and property tests of `oneLine` in `test/one-line.test.ts`; the sink in `test/plugin.test.ts`,
the source checks of the shipped code in `test/shipped.tree.test.ts`.

### LG1

`oneLine` turns each run of control characters, line or paragraph separators and bidi controls into one space and trims
the ends; `outside` does the same to a value and cuts it to its cap (`LOG_PART_MAX`, 600 UTF-16 units, room for an error
text the plugin keeps from Infisical with its own text before it; never inside a character of two) with a plain `...`
marker.
Neither result holds such a character, and `outside` never runs past its cap plus the marker.

**Test:**

- "oneLine: line breaks, carriage returns, NUL, line and paragraph separators and bidi controls become one space,
  trimmed" and "oneLine: the result never holds a character that breaks a line"
- "LG1 for the builders: outside keeps a value within the cap whole; past it, cut with a plain ... marker", "LG1 for
  the builders: outside keeps a value on one line, never past its cap plus the marker", "LG1 for the builders: a log
  line of fixed words and values is one line, its values as outside made them" and "failure: an error as its code or
  class name, never its message, and it never throws" (`test/log-text.test.ts`)

### LG2

Each line the plugin and its modules log reaches `deps.log` or the console on one line and cut to `LOG_LINE_MAX` (1000)
by `outside` (LG1): a value with a line break in it (a workspace ID, an agent ID, a name, an error's message) cannot
start a line of its own.
Before the line's cap, only a single value past `LOG_PART_MAX` is cut; the list of services Infisical left out of a
session counts as one line, cut only at the line's cap, after the project it names.

**Test:**

- "LG2: the log sink puts a message handed on whole on one line and cuts it to LOG_LINE_MAX"
- "a workspace ID with a line break in it gives one log line, not two"
- "LG2: the log line names every service Infisical left out of a session"
- "LG2: the line of services Infisical left out names the project when the list runs past the line's cap"
- "LG2: a session Infisical refused keeps its whole error text in the status, and its log line names the error's class"
- "LG2: the sink takes only a LogText: a string handed to it fails the typecheck, and would give the same line",
  "LogText: the Switchboard part's log takes only LogText, so a string handed to it fails the typecheck" and "a part's
  log takes only a LogText: a string handed to it fails the typecheck" (`test/log-text.test.ts`)

### LG3

In the daemon's code (`server/`, `shared/`, `index.server.ts`) nothing but the sink reaches the console or the process's
output: not by name, not through `globalThis` or `global`, not by an import of `console` or `process`, not by reading a
member of `process` other than one on the check's list of those that do not write (`process.env`, `process.kill`; so not
`process.stderr`, `process.emitWarning` or `process._rawDebug`), not by a write to file descriptor 1 or 2, a path such
as `/dev/stderr` or `/dev/fd/2` or a stream opened on file descriptor 1 or 2 (`fd: 2`), not by a child, and in
`server/plugin.ts` not by the writer handed in (`deps.log`) other than as the argument of `logSink`. Children are an
allowlist, since Node's defaults (`fork` without `silent`, `execSync` without `stdio`) hand a child the daemon's error
output, and it holds for every file the plugin ships (by the `files` of its package.json, the app's included): a Node
built-in (with or without `node:`, by any import, `require` or `import()`) is imported only if it is one the plugin uses
(`crypto`, `fs`, `fs/promises`, `http`, `https`, `net`, `os`, `path`, `zlib`), so not `cluster` or `worker_threads`, whose workers and
threads write to the daemon's output by default, nor `util`, whose `debuglog` writes to its error output, nor `vm`; a
package is imported for more than its types (`import type`, `export type`) only if it is one the plugin uses
(`SHIPPED_PACKAGES` in the check), so Paseo's server SDK only for its types, since its `spawnProcess`, `execCommand` and
`runAcpProvider` start a program with the daemon's output and whole environment; a module is loaded only by a name
written as it is; `child_process` only in `server/child-run.ts` (and in box mode's updater, below), and there only as a
named `spawn`, called once, directly, with an options object literal of plain named properties (no spread, no computed
name, no getter) whose one `env` is a call of `childEnv` and whose one `stdio` is an array literal of `"ignore"` and
`"pipe"` (or a choice between the two); only the two runners, `server/box-command.ts` and `server/paseo-cli.ts`, use
that module, by named imports only, and call its `runInGroup` directly under its own name, never hand it on (no
re-export, other name or value of it, also not to a module that imports it from a runner); the module hands them a run's
result and a cancel, never the process; so no starter of children is within reach outside `server/child-run.ts`; no code
is made from a text (`eval`, `Function`, `process.getBuiltinModule`). One shipped file besides `server/child-run.ts` may
import `spawn` from `child_process`: box mode's updater, `box-mode/paseo-updater.mjs`, by that exact path. It never runs
in the daemon: it is the host user's own program, a systemd user unit
([Setup](../setup.md#box-mode-paseos-update-button)), and must start npm; LG3 guards the daemon's output, which it never
holds. One shipped file may import `module` and `url` and load a module by a name made at run time: box mode's copy of
Paseo's terminal worker, `box-mode/worker-copy.mjs`, by that exact path, which box mode's starter and its updater run as
the host user to load Paseo's own copy function from the install they checked
([Security](../security.md#box-mode-the-daemons-module-search)); it never runs in the daemon either.
`box-mode/node-paths.cjs`, by that exact path, may import `module` too: box mode's starter loads it into the daemon
before Paseo ([Security](../security.md#box-mode-the-daemons-module-search)). So no file of the daemon's code
(`server/`, `shared/`, `index.server.ts`) loads any of these files. What a log line holds is not this check's: the type
holds it (LG2), and a type cannot stop a way to the output. *Narrowed:* the check reads names and literals, not values
or types, and guards against the usual ways to write the thing by mistake, not against hostile code
([pattern-source-checks.md](../classes/pattern-source-checks.md)), so a way to the output known only at run time (a name
or a file descriptor held in a variable, a starter of children handed in from outside, the writer read from `deps` under
another name) is not found.

**Test:**

- "source check: in the daemon's code only the log sink reaches the console or process output" and "source check: the
  shipped code imports only the allowed built-ins and packages, starts a program only by the one spawn in
  server/child-run.ts, and runs no code made from a text", with the checks' own tests "source check of the log lines: it
  finds each way to the console or process output"
- "source check of the shipped code: a Node built-in only from the allowlist, child_process only in server/child-run.ts
  as a named spawn"
- "source check of the shipped code: one spawn, in server/child-run.ts, with the env of childEnv and ignore or pipe;
  only the two runners use that module"
- "source check of the shipped code: the two runners call runInGroup directly and hand it to no other module"
- "source check of the shipped code: a package only from the allowlist, any other only for its types, so no starter of
  Paseo's server SDK" and "source check of the shipped code: no dynamic code: eval, Function, process.getBuiltinModule,
  vm, a module loaded by a name made at run time"
- "server/child-run.ts hands out a run's result, its process's end and a cancel, nothing that starts a process" (`test/child-run.test.ts`)
- "source check: no file of the daemon's code loads box mode's updater or its copy of the terminal worker"

### LG4

A Podman run of the box list, of an image build or of a step of a box action that ends with an exit other than 0 is
logged with its exit code and why (`server/podman-exit.ts`): Podman's last `Error:` with what follows it, else the last 3
lines of its error output, at most 300 characters.
A build's line also names the step it failed at by its number and instruction, never its text.
Only for the plugin's own Containerfiles, its image's and that of the chosen languages (B53), which are public, it
has Podman's reason and the last 3 lines of each output since that step began, at most 200 characters of each.
For the host's own Containerfile the step and the exit code are all: what its commands print cannot be told apart from
Podman's reason for sure.
The error output of a program in a box (`podman exec`) is never read, and of a step that goes through a box's files
(`podman unshare`, `podman rm`) only the cause at the end of the last line is logged, never a name.
Each line is cut to 500 characters, after a whole word, before a few patterns replace what looks like a secret by `***`:
a URL's user, password and query, an `Authorization` header's value, what follows `token=` and the like, and the forms
tokens have.
The helper containers that read a host file or copy a project's rules, the removal of old images and of helper containers
left behind, and the look whether builds are allowed
log only the exit code.
None of this reaches an answer: the app keeps its fixed texts.

**Test:**

- "B221: a failed run reads as its exit code and Podman's own reason, on one line", "B221: a failed build
  of the own image says only its step's number and instruction and the exit code", "B221: Podman's reason for a failed build
  of the plugin's image leaves the step's text out", "B221: a failed build
  of the plugin's image also says the last lines of each output since its step began", "B221: a host program's words
  about a box's files give only the cause, never a name", "B221: what looks like a secret is taken out of the reason" and
  "B221: a long output of many lines with control characters gives one short line"
  (`test/podman-exit.test.ts`)
- "B214: a list of images Podman does not give is no list of boxes, never boxes out of date" (`test/built-in-boxes-swap.test.ts`)
- "B28 B76: an own build that fails ends with its own fixed reason, Podman's output only in the log"
  (`test/own-files.test.ts`)
- "B29 B150: a Podman step that fails ends the job refused with the step as its reason, its exit code and Podman's reason
  only in the log line" (`test/built-in-boxes-ports.test.ts`)
- "B53: a build of the languages that fails ends with its own fixed reason, builds nothing after it and leaves the box
  and its image; the log names the step and why" (`test/box-languages-image.test.ts`)
- "B221 with a real Podman: a failed build says its step, Podman's reason and the step's last lines, never the step's text"
  (`test/box-mode/image-build.test.ts`)
