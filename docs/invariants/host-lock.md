# Host lock and shared reads

Code: `server/host-lock.ts`, `server/shared-read.ts`

In `test/host-lock.test.ts`.

### H1

An exclusive hold waits for every shared lease, forks included, and shared requests made after it wait for it.

**Test:**

- "host lock: exclusive waits for shared leases and keeps later ones out"

### H2

Exclusive holds run one after another; a wait whose deadline passes leaves the queue; a lease ends once the signal it
was asked with aborts (a launch's: its time limit), and an ended lease cannot be forked.
So a launch that ran out of time and goes on changes no project state without holding the lock. A fork is work that
outlives the lease and ends in its own turn; a session fetch or revocation under it ends at its limit on the
lifetime's clock (`SessionManager` takes its limits from the lifetime).

**Test:**

- "host lock: exclusive runs one after another; a wait whose deadline passes leaves the queue; a lease ends at its deadline"
- "work that outlives its lease ends on the plugin's time: a session request that never answers is given up 15 s later on the time given" in `test/plugin.test.ts`

### H3

A serial queue runs one item at a time, in order, and goes on after a failure.

**Test:**

- "serial queue: one item at a time, in order, failures do not stop it", "serial queue: what the last item gave stays
  with its caller, the queue keeps nothing of it"

### H4

`latest()` never joins a read that began before it was called; reads never overlap; callers waiting together share the
queued read.

**Test:**

- "shared read: latest() never joins a read that began before it; reads never overlap"
