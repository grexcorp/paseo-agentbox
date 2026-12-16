# Host lock and shared reads

Code: `server/host-lock.ts`, `server/shared-read.ts`

In `test/host-lock.test.ts`.

### H1

An exclusive hold waits for every shared lease, forks included, and shared requests made after it wait for it.

**Test:**

- "host lock: exclusive waits for shared leases and keeps later ones out"

### H2

Exclusive holds run one after another; an aborted wait leaves the queue; a released lease cannot be forked.
So a launch that ran out of time and goes on changes no project state without holding the lock.

**Test:**

- "host lock: exclusive runs one after another; an aborted wait leaves the queue"

### H3

A serial queue runs one item at a time, in order, and goes on after a failure.

**Test:**

- "serial queue: one item at a time, in order, failures do not stop it"

### H4

`latest()` never joins a read that began before it was called; reads never overlap; callers waiting together share the
queued read.

**Test:**

- "shared read: latest() never joins a read that began before it; reads never overlap"
