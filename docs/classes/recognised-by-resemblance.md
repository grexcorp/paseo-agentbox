# *Recognised by resemblance* (Switchboard's name)

The plugin acts on something because it looks like its own, by fields the owner can reproduce or by the form of a
value

**How it is handled:**

An agent schedule of a project is one whose name in Paseo's schedule list ends in a mark the part signed with its
secret for that project (`everyAgentSchedule` and `agentSchedulesOf` in `server/switchboard/agent-schedules.ts`, the
signature in `server/switchboard/keys.ts`); a schedule without a mark that verifies is never counted, listed, deleted
or tidied up as one, whatever else it shares with one.
Paseo's list is the only truth; no copy of it is kept.

**Covered by:**

- SS2 (`test/sb-stage3-marks.test.ts`), "blocker: a schedule identical to an agent schedule but without a valid mark
  is never counted, listed, deleted or enabled for stage 1"
- SK1 (`test/sb-keys.test.ts`)
