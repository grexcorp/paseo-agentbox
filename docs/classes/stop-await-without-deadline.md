# An await without a deadline in the stop path

So an outside call that is slow or never answers holds up the revocations past Paseo's SIGTERM or keeps the stop from
returning

**How it is handled:**

Every await and every returned call in the stop path's functions (`nextStart`, `stopping` and the stop function in
`server/plugin.ts`) is bounded by the stop's deadline or, in a turn that begins after the stop's time is up, by a time
of its own (the settings read: its own share): it goes through the lifetime's bounded wait (`stop.wait`) under the
stop's deadline, passes the stop's deadline or signal or calls another of these functions.
A source check over these named functions fails on any other, with `stop.end()` as its one named exception; what the
functions they call do with the signal is not part of it.
The details, the settings read's share of the stop's time, and what is left as it is:
invariant P5.

**Covered by:**

- P5 (`test/stop.test.ts`)
