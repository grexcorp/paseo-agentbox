# *Read beside the one reader* (Switchboard's name)

A read of Paseo made apart from the one function for it misses that function's checks or its time limit

**How it is handled:**

Every Paseo read of the Switchboard part is a function of `server/switchboard/reads.ts`, with its checks and its time
limit inside: the calls `PASEO_CALLS` marks `"read"`, an agent's timeline, a settings read and the CLI's schedule
list.
A source check over `server/switchboard/`, read as the compiler parses the code, finds such a read anywhere else
(SC5); a read through a name the check cannot follow is left to review.

**Covered by:**

- SC5 (`test/sb-rules.test.ts`)
- "when Paseo answers the run's lookup with another agent (an ID prefix), nothing more is read or written (fail
  closed)" (`test/sb-stage1.test.ts`)
- "the ID the badge was made for must be the agent's full ID, not a prefix Paseo would resolve"
  (`test/sb-identity.test.ts`)
