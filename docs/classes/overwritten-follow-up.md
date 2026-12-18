# Pending follow-up work kept in one slot that a later event overwrites or clears, or handed to someone who cannot do it

Switchboard's *Lost intent*: a Paseo write that completes after its time limit, once the part gave up on it, with
nothing to record it

**How it is handled:**

One check per vault (`server/leftovers.ts`), with numbered notes, each with its own due time: a check runs when the
earliest note is due and clears only the notes that were due and made before its list read began, so a later note
never puts off an earlier one.
A connection or credential change keeps the old vault's check, which runs with the retired client (access token only);
if that client cannot log in, the log says that sessions of the old connection may stay active until they expire.
A stop runs every check still noted within its time, and the log says when the next start has to look.
It leaves a check to the next start only for the vault that start uses: one function decides it once for every report
at the stop (`nextStart` in `server/plugin.ts`), the vault in use only while the settings as saved still make the same
connection.
When they make another connection, the stop retires the old client, as the change it overtook would have; when they
cannot be read, also not in time (P5), the client stays able to log in for the stop's revocations.
Either way the log says its sessions may stay active until they expire.
A revocation the retired client can no longer make leaves the revocation queue, so the check of the connection in use,
which lists the host's sessions, finds it.
In the Switchboard part every timed Paseo write goes through `timedWrite` (`server/switchboard/writes.ts`), whose type
asks for its late handling: a clean-up that runs once a call that lost to its limit completes (an agent created late
is archived), or the word that says why none is needed (`LateHandling`); stage 3 keeps no intent of its own, since
Paseo's schedule list is the truth and a create with an unclear outcome counts toward the cap in memory until the list
shows it (SS3).
A source check allows `within(` only in `server/switchboard/reads.ts` and in `timedWrite` (SC5).

**Covered by:**

- S1-lost (the session model loses Infisical's answers at random, and after a stop starts the plugin anew on the same
  data)
- "review 3: a session request without an answer during a check for leftovers is looked for later", "review 3: a
  session request without an answer is looked for after a connection change", "review 3: an old connection's check for
  leftovers that cannot log in says the sessions may stay", "final review: a session request without an answer just
  before a stop is looked for at the stop", "final review: a stop that cannot look for such a session says the next
  start revokes it" and "final review: a revocation the replaced client cannot make is handed to the current
  connection's check" in `test/plugin.test.ts`
- "example: a session request without an answer at a stop that overtakes a connection change is not left to the next
  start" in `test/session.model.test.ts`
- "example: a session request without an answer at a stop that overtakes a connection change and cannot read the
  settings in its share may stay, and the log says so" in `test/session.model.test.ts`
- "final review: a later request without an answer does not put off the check for an earlier one" in
  `test/units.test.ts`
- SC5 (`test/sb-rules.test.ts`)
- "an agent create that completes after its time limit: the agent is archived once it appears, and that is logged"
  (`test/sb-late-send.test.ts`)
- "a thread record write that completes after its time limit leaves no thread record on the discarded agent"
  (`test/sb-message.test.ts`)
- SS3 (`test/sb-stage3-marks.test.ts`)
