# A port a test found free, bound in a later step

So another test process can take it in between: the part's bind fails with EADDRINUSE, its requests reach that
process's listener and get its 404, or a check that nothing listens there finds the other process; also a port the
part held, closed and binds again later, and a port a test claims nothing listens on while it holds nothing there.

**How it is handled:**

A test gets a port the part binds only through `test/switchboard/stage2.ts`: `listenOnFreePort` (a settings change),
`startOnFreePort` (a start) or, for any other way of handing the part its settings, `bindOnFreePort`. Each picks a
free port, hands it to the part and moves `listenPort` to another free port while the part's bind fails with
EADDRINUSE (`onFreePort`); the settings they return carry the port the part listens on. Their settings type refuses a
`listenPort` of the caller's. A test that binds anew after a close (stage 2 off and on again, a new listen address)
takes a new port through them too.
A test that needs a port in use, or a port the part must never try, holds it with `heldPort`; one that catches the
part's own bind of a port holds it with `handedOverPort` until that bind. A claim that the part bound nothing reads
the part's status (`assertNoBind`: not listening, no failed bind), not whether something answers on the port.
`freePort` itself is not exported. The request model (`test/switchboard/request-model.ts`), which hands the part its
settings itself and moves to another port through `onFreePort`, takes its first port through `firstListenPort`.
The box mode tests' daemons (`test/box-mode/ports.ts`): the relay to a daemon on a Unix socket binds a port the system
picks and holds it (`socketRelay`), and `connect` fails at once with its output when it has ended. A daemon on TCP
starts, and starts again after a stop, through `startOnDaemonPort`, which moves it to another free port while its output
says that its port is in use. The process that took the port may be another Paseo daemon: `connect` accepts only the one
with the server id the test gave its PASEO_HOME (`giveServerId`). `test/box-mode/host.ts` still takes a random port
without any of that, `test/box-mode/start-env.test.ts` one it does not move from.

**Covered by:**

- The typecheck: a test that hands `listenOnFreePort`, `startOnFreePort` or `bindOnFreePort` a `listenPort` does not
  compile.
- `test/sb-free-port.test.ts`: `listenOnFreePort` and `startOnFreePort` move to another port while the part's bind
  fails with EADDRINUSE, and give up after five binds.
- `test/box-mode-test-ports.test.ts`: the relay's own port, its end at once, and a daemon's move to another port, also
  when another daemon answers on it, with stand-ins for Podman and Paseo's daemon
- "a busy port leaves the listener off with a log entry; the part keeps running" in `test/sb-listener.test.ts` (the
  logged failure `loggedBindStatus` reads)
- "request model: a listen port another process took before the first bind moves to a free one" and "request model: a
  listen port another process took during a restart moves to a free one" in `test/sb-request.model.test.ts`
