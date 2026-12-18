# State the plugin keeps where an agent can write it, taken as the plugin's own

**How it is handled:**

What decides a limit is also kept by the part itself: each thread's replies and done in `switchboard/threads.json`
(`server/switchboard/thread-state.ts`), and a record counts for no more than that.
Open instance: stage 1's run record (`switchboard/handled`) sits in the run's metadata too; a run that removes it is
handled again (its push is deduplicated by Paseo's key, an archive needs a silent first answer).

**Covered by:**

- SN4
