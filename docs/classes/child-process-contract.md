# The contract of a child process (environment allowlist, pipes, killing the group, capped output) built in each runner and tested only on the object handed to `spawn`

Switchboard's *One command, two success criteria*: call sites of one CLI command counting different answers as success

**How it is handled:**

Built once: `server/child-run.ts` is the only module that starts a program, by one `spawn` without a shell, in `/`, in
a process group of its own, its `env` made by `childEnv` (only the allowed variables, and each name in
`NODE_IMPLICIT_ENV` set to `undefined` so Node adds none; under Node's permission model Node still adds its flags in
`NODE_OPTIONS`, B4's narrowing), its `stdio` ignore or pipe.
`runInGroup` takes its limit as a deadline of the plugin's lifetime (`Lifetime.deadline`), keeps the output up to its
cap and ends a run in one `finish`, which stops waiting on the deadline, kills the group by
the caller's rule (the CLI at every end, PC3; the box runner only at one that is not the program's own exit, B23) and
releases the pipes on every path.
It hands its callers a run's result and a cancel, never the process.
`BoxCommand` and `PaseoCli` are thin wrappers around it and its only users, which call `runInGroup` directly and hand
it on to no other module (LG3's check of the shipped code, which also allows only the Node built-ins and packages the
plugin uses and no code made from a text).
The contract is tested on the started process, with `NODE_V8_COVERAGE` set in the test process.
Each CLI command of the Switchboard part has one function that runs it and decides from its answer whether it
succeeded: `readListed` in `server/switchboard/reads.ts` for the list, `createSchedule` and `deleteInPaseo` in
`server/switchboard/writes.ts` for the create and the delete; the CLI's runner is named only in those two files and in
`server/switchboard/index.ts`, which hands it on (SC5).
One exception runs outside the daemon: the own starter of built-in boxes (`server/own-starter.ts`) is a program of
its own that Paseo starts, so it cannot use `runInGroup`; it starts only Podman, by the path the plugin's program
check found, without a shell, with only the box runner's variables and the named ones (invariants OS1 to OS6).
What a child leaves running past the daemon (pasta, a box's network) lies in a scope of its own, decided in
`server/podman-scope.ts` alone (OS9).

**Covered by:**

- "a child gets exactly the allowed variables, also when the daemon has NODE_V8_COVERAGE: Podman", "a child
  gets exactly the allowed variables, also when the daemon has NODE_V8_COVERAGE: Paseo's CLI", "after a stop or the
  time limit the run's pipes are released, also when a setsid helper holds them", "server/child-run.ts hands out a run's result,
  its process's end and a cancel, nothing that starts a process", "a child that runs past its deadline ends at it, not
  before, on the lifetime's clock: both runners" (`test/child-run.test.ts`)
- B4, B23, B26 (the program check before each start, `server/program-check.ts`), PC2, PC3, PC8 (Paseo's CLI through
  that check)
- LG3 (`test/shipped.tree.test.ts`)
- SC5 (`test/sb-rules.test.ts`)
- PC1, PC6 (`test/sb-paseo-cli.test.ts`)
