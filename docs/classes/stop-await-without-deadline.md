# An await without a deadline in the stop path

So an outside call that is slow or never answers holds up the revocations past Paseo's SIGTERM or keeps the stop from
returning

**How it is handled:**

By structure, with no source check left.
The stop is `Lifetime.stopWithin` (`server/lifetime.ts`): every owner of work that must end with the plugin registers
where it is created (`Lifetime.own`) with a phase of the stop and its step, and the stop runs the phases in order
(`begin`, then `STOP_PHASES`: the read the stop decides with, the revocations, the writes handed in and the parts that
close, the report), waiting for each phase only through the stop's deadline, so no step can hold the stop past it.
The owners the plugin builds (the proxy CA store, the untrusted store, the Claude accounts, the Switchboard part, the
box command and the Paseo CLI runner) take `Registrar`, which offers nothing but `own`, so each reaches the clock and
the stop's state only by registering. The type holds it: work past a call (`background`, `answerWithin`, `later`,
`every`, `signal`) starts only from the `Registration` that `own` answers, never from `Lifetime`, so a part handed the
whole `Lifetime` cannot start it without registering. The calls under way and the work they handed on are waited for
in one place, at the start of the stop's write phase.
The plugin's stop function (`stopPlugin` in `server/plugin.ts`) makes the deadline and calls `stopWithin`; it lists no
owner.
Inside a step, the sessions' turn reads the settings within its own share (`STOP_READ_MS`), and a turn that begins after
the stop's time is up revokes within a time of its own.
*Narrowed:* the stop's last step, `PluginStop.end`, waits for the writes under way without a deadline (each a few file
operations, see P3).
The details and what is left as it is: invariant P5.

**Covered by:**

- "lifetime: the stop runs its phases in order, each once every owner of the one before has ended, and then is over",
  "lifetime: an owner that hangs is cut at the stop's deadline, and the later phases still run, as does one whose step
  fails", "lifetime: work that outlives a call starts only from an owner's registration, never from the lifetime
  itself" (a type test), "lifetime: the stop's write phase begins once every call under way and the work it handed on
  have ended" (`test/lifetime.test.ts`)
- P5 (`test/stop.test.ts`)
