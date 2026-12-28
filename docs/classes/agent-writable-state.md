# State the plugin keeps where an agent can write it, taken as the plugin's own

**How it is handled:**

What decides a limit is also kept by the part itself: each thread's replies and done in `switchboard/threads.json`
(`server/switchboard/thread-state.ts`), and a record counts for no more than that. The structure holds it: the thread
record has one owner, `ThreadState`, whose only read hands a record out verified and already as fresh as its count
(`held`), and whose writes seal, write and count together; the record's key, seal and check are named nowhere else
(`test/thread-record-owner.test.ts`, in CI).
The queue of tasks is kept in the plugin's data folder alone (`server/queue/store.ts`, Q1), and nothing seen of a chat
closes an entry or frees one that waits (Q7).
Open instance: stage 1's run record (`switchboard/handled`) sits in the run's metadata too; a run that removes it is
handled again (its push is deduplicated by Paseo's key, an archive needs a silent first answer).

**Covered by:**

- SN4
- Q1 and Q7 (`test/queue-store.test.ts`, `test/queue-rules.test.ts`)
- "no file but the thread record's owner, its test and the tests' one helper names the record's key, seal or check"
  (`test/thread-record-owner.test.ts`)
