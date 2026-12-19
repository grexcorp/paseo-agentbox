# Schedules set by agents

Code (stage 3): `server/switchboard/requests.ts`, `request-decision.ts`, `schedule-request.ts`, `cron.ts`, `writes.ts`, `agent-schedules.ts`, `schedule-list.ts`

Switchboard's `POST /schedules`, `GET /schedules` and `DELETE /schedules/<id>`, the mark, the cap, the owner's push
and the RPCs `agent-schedules` and `agent-schedules.delete` (its `docs/stage-3.md`), moved into the part. Two
changes: the owner's delete reads the settings last and refuses while the job is turned off (fail closed when they
cannot be read), and the minimum interval's wall clock is read from the zone's offset from UTC, as Paseo reads it,
instead of a formatted clock time (C9). Tests in `test/sb-schedules.test.ts`, `test/sb-list-delete.test.ts`,
`test/sb-stage3-marks.test.ts`, `test/sb-bounds.test.ts`, `test/sb-cron-property.test.ts` and
`test/sb-schedule-list.test.ts`, on the helpers of `test/switchboard/stage3.ts`.

Not covered, a limit of Paseo ([upstream watch](../../.claude/skills/upstream-watch/SKILL.md), "Paseo, the schedule
list"): Paseo sets a schedule's `lastRunAt` only when a run ends (`finishRun` in
`packages/server/src/server/schedule/service.ts`, as of 0.20.3 to 0.21.6, premise `last-run-at-run-end`), never when it claims a run or creates
the run's agent, and also when the run failed before it had an agent (its working folder is gone, which also
completes the schedule, or its workspace or agent could not be created). When a run's agent is deleted, Paseo
removes it from the agent list and `lastRunAt` stays. The schedule list takes the last run from the schedule's
newest run agent (SS8), and a run that ended without an agent or whose agent was deleted has none, so the list then
shows the run before it, with that run's result, as the last. The time shown is a run agent's creation; Paseo's
`lastRunAt`, the end of the last run, only in SS8's two cases without a run agent: none in the last 35 days, or an
agent list that cannot be read, which shows it for every schedule.

### SS1

A schedule is created, listed and deleted only in the requesting agent's own project: the project and the working
directory come from the sender's placement and Paseo's root path of that project, nothing in the body counts.

**Test:**

- "blocker: project and cwd come from the sender's placement; cwd and project fields in the body are ignored"
- "an agent in Beta creates its schedule in Beta's root, under Beta's switch only"
- "blocker: GET /schedules lists only the sender project's agent schedules, never the owner's or another project's"
- "blocker: the owner's schedules, another project's agent schedules and unknown IDs get the identity refusal's 404 and
  no CLI delete"

### SS2

An agent schedule of a project is a schedule Paseo lists whose name ends in a mark signed with the part's secret for
that project (SK1); only such a schedule is counted, listed, deleted (by an agent or on the settings screen) or tidied
up as one.
A schedule without a valid mark is never deleted, whoever made it.
A value the plugin sends is compared in the form Paseo stores it: a schedule's name trimmed at both ends, an unpaired
surrogate turned into U+FFFD.

**Test:**

- "blocker: a schedule identical to an agent schedule but without a valid mark is never counted, listed, deleted or
  enabled for stage 1"
- "blocker: a mark that names Beta but is signed for Alpha verifies for nobody: not for Alpha's agents, not for Beta's,
  not on the settings page"
- "a schedule made with the stored secret is listed, counted and deletable here: its mark verifies"
- "a schedule made with the stored secret can be deleted on the settings screen"
- "blocker: a schedule with Switchboard's name but no valid mark is never deleted, by an agent or on the settings
  screen"
- "blocker: the delete RPC refuses any ID that is not an agent schedule with a valid mark, without a CLI delete"

### SS3

Every guard rail is decided before the CLI's create: the project's switch, the rate limit, the cap (a create with an
unclear outcome counts for two CLI time limits, then as Paseo lists it), the expiry, an approved provider and mode, the
prompt's and name's limits, the cron grammar, a first run before the expiry and no two runs closer than the minimum
interval; the project's own limits at their bounds hold.

**Test:**

- "blocker: over the cap, the fourth agent schedule of a project gets 429 and no create call; another project keeps its
  own cap"
- "parallel requests cannot take more places than the cap"
- "a create with an unclear outcome counts toward the cap: in memory before Paseo's list shows it, through the list
  after"
- "blocker: any two runs up to the expiry closer than the minimum interval get 404 and no CLI call but the cap's ls"
- "blocker: a missing expiry, or one beyond the project's maximum, gets 404 and no CLI call"
- "blocker: a provider and mode not on the project's approved list get 404 and no CLI call; there is no default mode"
- "at the highest cap, 20, the project's 20th agent schedule is created and the 21st gets 429 without a create call"

### SS4

The minimum-interval check sees exactly the runs Paseo starts: Paseo's five-field grammar and day rule, minute by minute
in the schedule's time zone (UTC without one), a wall-clock time repeated when summer time ends counted twice; the
zone's offset is read as Paseo reads it, and no clock time is formatted on the daemon.

**Test:**

- "property: POST /schedules refuses a too-short interval or a cron without a run before the expiry exactly when the run
  times found minute by minute say so"
- "the runs are those of the schedule's time zone, including a wall-clock time repeated when summer time ends"
- the lint rule `invariant/c9-clock-time` ([lint-rules/c9-clock-time.mjs](../../lint-rules/c9-clock-time.mjs)), run by
  `npm run lint`: server/ and shared/ never format a clock time

### SS5

A prompt reaches the CLI only as its last argument, after `--`, and never a list, a log line, a push or an answer; a log
line carries IDs, the prompt's length, codes and fixed words, one per request.

**Test:**

- "blocker: a prompt starting with - or holding shell syntax arrives as exactly one argument, the last, after --"
  (that no shell runs it: PC2 in [paseo-cli.md](paseo-cli.md), on a started program)
- "blocker: prompt text reaches no argument but the last, also when the name is left out"
- "one log line per request: time, sender agent and project, the schedule, prompt length and code; never the prompt"
- "GET /schedules answers 200 with the sender project's agent schedules: ID, name, cron, time zone, next run and expiry,
  never the prompt"
- "the settings screen's RPC lists every project's agent schedules with Paseo's name, cron, next run and status and the
  mark's expiry, never a prompt"

### SS6

Fail closed: without Paseo's list no create, list or delete; without the settings no delete on the settings screen;
while the job is turned off the settings screen still lists agent schedules, and its delete refuses with one sentence
and no CLI delete.

**Test:**

- "fail closed: a list that cannot be read refuses the create: 404 and no create call"
- "fail closed: when Paseo's list cannot be read, GET /schedules gets the identity refusal's 404"
- "fail closed: when Paseo's list cannot be read, a create and a delete are refused and stage 1 leaves an agent
  schedule's run alone"
- "when the settings cannot be read, the settings screen's list and delete both fail, without a CLI delete"
- "while the job is turned off, the settings screen lists agent schedules but its delete refuses, without a CLI
  delete"

### SS7

Each new agent schedule sends the owner at most one push, the project name as title and a fixed body, decided again on
the settings read right after the create (`decidePush`, SX1): none when they cannot be read or are invalid, when
the job is turned off again, or once the plugin's stop has begun; a push that fails or is rate limited leaves the
schedule as created, and so does a push not sent.
The settings screen's two RPCs keep within their one time limit, the list and the delete together.

**Test:**

- "the owner gets one push: the project name as title, the fixed body, opening the settings screen"
- "a push that fails or is rate limited does not undo the schedule: still 202, kept, logged"
- "turned off while paseo schedule create runs: the schedule stays, the owner's push is not sent"
  (`test/sb-fresh-decision.test.ts`)
- "the settings screen's delete: the ls before it and the delete together stay within the RPC's one time limit"
- "when Paseo's list cannot be read, the settings screen lists nothing and says so, within its own CLI time limit"

### SS8

The schedules RPC (`readScheduleList`) gives each schedule `ls` lists the last run it knows: the newest run of the last
35 days (an agent with the schedule's label `paseo.schedule-id`, archived ones included, never a background agent or a
subagent) with its creation time and result; without such a run, and for every schedule when the agent list cannot be
read, Paseo's `lastRunAt` with no result, or none.
A run Paseo ended without an agent, or whose agent was deleted, is not seen (the limit above).

**Test:**

- "a schedule with its name, cadence, status and next run; project and last run from its newest run"
- "without a run in the last 35 days: no project, and the last run only as Paseo's time, or none"
- "background agents and subagents with the schedule's label are not its runs"
- "a list that cannot be read answers no schedules; runs that cannot be read leave out projects and results"

### SS9

`GET /schedules` answers from its decision (`decideList`, which a delete shares: `ownSchedulesNow`): one `ls`, then the
sender (it exists, is not archived and is placed in the project it was identified in), then the settings (the part doing
the job, stage 3 on for its project, the rate limit), read last; nothing is awaited between that read and the answer,
which gives out only that list's agent schedules of the project.
A sender moved to another project, the settings changed or a new token set while its request waited in its project's
queue or its `ls` ran gets that refusal's status (404, or 429 for a lowered rate limit) and nothing of the old project.
A route in `requests.ts` reads nothing of Paseo itself: its context and the listener's deps give it no read to make,
a type error otherwise (SR10 says what the type leaves open). A source check holds the rest: an answer with Paseo's data is built only there, right after its decision, however the
answers are imported.
*Rest window*, as Paseo has no lock on an agent or on the settings: a move after the sender's last read (only the
settings read follows) and a change of the settings after their last read (only the answer follows) are not seen.

**Test:**

- "blocker: an agent moved to another project while its GET /schedules waited in its project's queue gets the identity
  refusal's 404, not the old project's schedules"
- "blocker: an agent moved to another project while its own GET /schedules lists gets the identity refusal's 404" in
  `test/sb-list-delete.test.ts`
- "GET /schedules: every change after any call of the request, also while it waits in its project's queue: no write or
  answer acts on the state before it, but in the rest window" and "the check: an answer or write after a call outside
  the rest window, or after a read that sees the change, acts on the old state" in `test/sb-wait-interleave.test.ts`
- "the part keeps its module rules"
- "in requests.ts, an answer with Paseo's data comes right after its decision" and
  "every answer built from values says where its values come from: a decision's reads or the request's own write" in
  `test/sb-rules.test.ts`
