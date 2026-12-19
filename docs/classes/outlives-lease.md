# Work that outlives its lease changes shared state, or starts after the plugin stopped (Switchboard's *Outlives the stop*)

**How it is handled:**

A launch's work on project state runs only under `held(lease, …)` in `server/sessions.ts`, which forks the launch's
lease first: once the lease has ended (the launch ran out of time), the work stops there, before it decides or changes
anything.
The launch's lease ends by itself once the signal it was asked with aborts (`HostLock.shared` in
`server/host-lock.ts`), so no caller has to end it by hand.
Work that may outlive the launch (a fetch, a renewal) takes a lease of its own before it marks anything; its requests
to Infisical end at their limit on the lifetime's clock (`SessionManager` takes its limits from `Lifetime`), the same
clock that ends the rest of the plugin's work.
Decisions about sessions (hand out, fetch, renew, revoke) are made only under a lease, in the project's turn or with
the host lock held exclusively.
Outside these, project state only records and reports: `prune` drops expired sessions, `recordError` keeps the last
error for the panel, and `trackAgent`, `untrackAgent` and `trackTerminal` note who uses which session for "restart
needed"; none of them decides anything.
The CA path goes to launches only once its record is written, so the next start finds what launches used.
The stop is one object with two moments (`PluginStop` in `server/stop.ts`): once it has *begun*, nothing new starts
and nothing changes Paseo or sends a notification, also not work already under way; once it is *over* (its stop
function returned, also after running out of time), nothing lands.
Both are enforced at choke points every caller passes, not by checks in each caller: everything the plugin registers
with Paseo or calls on it goes through `PluginStop.host` (RPCs, hooks, usage source, settings listeners,
notifications, and Paseo's API narrowed to `PASEO_CALLS`), where every call `PASEO_CALLS` names a change and every
notification throws "The plugin stopped" once the stop has begun (`refuseOnceBegun`), so a change added there is
refused without more code and no caller needs to check `begun` before a Paseo change; and every file write or deletion
goes through `DataFolder` (`server/data-dir.ts`), whose writes refuse once the stop is over and which the stop waits
for while under way.
Background work reads the stop's `begun` (Claude account checks, resumes).
The box command starts in one place, `BoxCommand` (`server/box-command.ts`), shared by the box list (with its profile
list) and the box actions; it registers with the plugin's lifetime for the stop's begin, so once the stop has begun it
starts no program, and the runs
under way (list and profile reads and action jobs) are killed with their process group, a job then ending `failed`
with "stopped with the plugin".
An action call answers at once and leaves its job to run, so the stop, not the call, ends it.
Paseo's CLI starts in one place too, `PaseoCli` (`server/paseo-cli.ts`, handed the lifetime as `lifetime`), which
registers the same way:
once the stop has begun it starts no run, and the runs under way are killed with their process group and end
`stopped`.
However a run of it ends, also when `paseo` ended first, its process group is killed then, so nothing in that group
outlives the run (a program in a session of its own leaves the group, PC3).
The Switchboard part's stages 1, 2 and 3 still ask the stop's `begun` right before each Paseo change and push, the
clean-up of an agent a message made and the owner's push about a new agent schedule too (SR11, SX1; in stage 1 a
source check in `test/sb-rules.test.ts` finds a write not preceded by `stopped()` after its last await): not to
enforce the rule, which the central refusal holds anyway, but only so the part does not make the call and its log
gives the right reason, that the stop has begun, instead of a failed write.
What each moment guarantees is in P1-P3; what stays outside (what Paseo does with a call made before the stop was
over, requests to Infisical) is under "Not covered" there, with no change planned.

**Covered by:**

- S5-renew (the session model lets launches run out of time at random points)
- H2 (a lease ends at its deadline; an ended lease cannot be forked)
- "work that outlives its lease ends on the plugin's time: a session request that never answers is given up 15 s later on the time given" in `test/plugin.test.ts`
- "review 3: a start that runs out of time during its workspace lookup does not stop renewals" in
  `test/plugin.test.ts`
- "ci: launches get the CA path only once its record is written, so a restart finds it" and "ci: a stop waits for a CA
  write under way" in `test/proxy-ca.test.ts`
- B8 (`test/box-source.test.ts`)
- B16 (`test/box-actions.test.ts`)
- PC3, PC5 (`test/sb-paseo-cli.test.ts`)
- SR11 (`test/sb-stage1-stop.test.ts`, the stop's begin walked over every step of stage 1, and the source check in
  `test/sb-rules.test.ts` with its self-test)
- SX1 (`test/sb-late-send.test.ts`, `test/sb-schedules.test.ts`)
- P1-P3 (`test/stop.test.ts`)
