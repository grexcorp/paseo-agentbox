# Messages settings document

Code: `shared/switchboard/settings.ts`, `server/switchboard/texts.ts`

The settings document `messages` is Switchboard's settings document, moved into this plugin with its values,
defaults and helpers unchanged, plus `activeIn` (which plugin does the job; not set by default, MT6) and
`messagesService`. The Switchboard part registers it (`createSwitchboard`, see "Switchboard part" below). In
`test/sb-settings.test.ts`, `test/sb-texts.test.ts` and `test/sb-words.test.ts`; the property tests run with their own
seed (see below).

### SB1

An empty document parses to Switchboard's defaults with `activeIn: null` (where the job is not set, MT6) and no messages
service, and a document Switchboard saved parses unchanged, but for an approval it holds twice (the third exception
below).
Single values stay lenient as in Switchboard (a value that does not parse counts as off or nothing; in
`silentConfirmed`, any value or key that does not parse, or a value that is not a record, also an array of any length,
makes it empty), and every document Switchboard's schema takes is read the same way, with three exceptions: the caps of
SB2; project keys, which are 1 to 128 characters (`projectRecord`, as Paseo's project IDs; Switchboard took 0 to 200),
so another key refuses the document; and a project's approvals for schedules set by agents, each read once where it is
first given (a later copy, also one that differs only by whitespace, is left out; the cap counts them as written), so no
document holds one twice.
Two entries are one approval exactly when the schema reads them the same (`approvalKey`).
`activeIn` and `messagesService` are strict, so a bad value refuses the document; `activeIn` is `agent-vault` (the job
is here), `not-here` (it is not: Switchboard's where it is on the host, else nobody's) or not set, and the value earlier
builds wrote for a job not here is refused.
The document holds no token, secret, hash or badge.

**Test:**

- "an empty document gives Switchboard's defaults, where the job is not set (the part decides it by the host, MT6) and
  no messages service"
- "a document Switchboard saved parses unchanged, with where the job is not set (the copy sets it, MT6)"
- "single values stay lenient as in Switchboard: a value that does not parse counts as off or nothing"
- "silentConfirmed is empty by default; a value that does not parse counts as nothing confirmed and keeps the document
  valid"
- "a silentConfirmed that is an array is read as empty, as Switchboard reads it, whatever its length and without reading
  an item"
- "records by project take Paseo project IDs of 1 to 128 characters; another key refuses the document"
- "a document Switchboard takes is read here the same way, unless it is past a cap or has a project key Paseo never
  makes, with each approval once" (against Switchboard's schema, copied in `test/switchboard/original-settings.ts`)
- "a project's approvals are read trimmed and once each: [A,A,B,B], and entries that differ only by whitespace, give one
  approval each, first given first"
- "approvalKey reads an approval as the schema does: two entries are one approval exactly when the schema reads them the
  same"
- "activeIn takes only not-here, agent-vault or null (not set), not the old switchboard; messagesService a service name
  or null"
- "the messages document holds no secret: no token, no hash, no badge"

### SB2

Past a cap the whole document is refused before any item is read: 500 schedules, pairs and schedules confirmed silent,
50 approved providers of a project, 1000 projects (`projectRecord`) in each record by project.
A cap is never inside a `.catch` (a list inside a lenient entry is capped with `cappedListIn`): Switchboard counted a
project's rules with too many approved entries, and too many schedules confirmed silent, as off; here they refuse the
document.

**Test:**

- "a messages document past a cap is refused as a whole before any item of it is read"
- "a huge messages document is refused at the cost of listing its keys: 200k pairs, 200k projects, 200k confirmed", and
  in `test/caps.test.ts` "the settings documents cap their lists and records only through shared/capped.ts, which checks
  the cap first" with "the caps source check sees a list, record or cap written by hand in any of the usual forms"

### SB3

`pairRule` fails closed: an empty project, two rules for one pair, a rule with an empty provider, model or mode or a
provider with `/`, and a pair within one project whose switch is not exactly `true` allow nothing; otherwise the one
rule of the pair allows it.

**Test:**

- "pairRule fails closed: two rules for one pair, an empty field, a provider with / or one's own project without its
  switch allow nothing"
- "pairRule: the one complete rule of a pair allows it; within one project only with the project's switch on"

### SB4

`agentOrigin` takes only a plain `http` or `https` origin as written (a host and a port at most, in ASCII letters,
digits and `.-_~:[]`, and one `/` at most; no user, password, path, query or fragment, not even an empty `?` or `#`, and
nothing the URL parser would drop, map or decode: a tab, line break or control character, an invisible or non-ASCII
letter, a percent escape, a dot segment, a backslash) and gives its origin in the parser's normal form (lower case, a
default port dropped, an IPv4 address dotted); anything else is null.
Switchboard took what the URL parser read as a plain origin.

**Test:**

- "agentOrigin takes only a plain http or https origin as written: no user, path, query or fragment"
- "agentOrigin refuses what is not an address"

### SB5

A log line that describes an error carries its code, or else its class name, when that is a plain word, and nothing of
its message.
Building it never throws, also when reading the code or the name throws.

**Test:**

- "no log line carries anything of an error's message, whatever it throws"
- "a log line is built even for an error whose code or name cannot be read, and carries nothing of what reading it
  threw"

### SB6

The part's shipped code (`server/switchboard/`, `shared/switchboard/`, `client/sb-*`) and its pages (docs/messages.md,
docs/switchboard-move.md) keep Switchboard's words where they still hold: no project key, workspace for a project,
effect or gate for a write, badge secret or installation ID for the secret, marker (but in the framing sentence agents
already receive), reply framing, approved pair, deleted or recorded schedule, or tag for a mark.
Each rule also finds its own example and leaves a fitting phrase alone.
The texts of the part that live in the Connections tab's files (`client/connections-texts.ts`) are outside this check.

**Test:**

- "the Switchboard part says "project", not "project key""
- "the Switchboard part says "project", not "workspace (for a project)""
- "the Switchboard part says "write", not "effect""
- "the Switchboard part says "write", not "gate""
- "the Switchboard part says "secret", not "badge secret""
- "the Switchboard part says "secret", not "installation ID""
- "the Switchboard part says "mark, framing, run record", not "marker""
- "the Switchboard part says "framing", not "reply framing""
- "the Switchboard part says "approved provider and mode", not "approved pair, pair (for provider and mode)""
- "the Switchboard part says "agent schedule", not "deleted schedule""
- "the Switchboard part says "agent schedule", not "recorded schedule""
- "the Switchboard part says "mark", not "tag"", and "the part's files and pages are there to be read"
  (`test/sb-words.test.ts`)

### RW1

The writes of the Connections tab (`setRoute`, `removeRoute`, `setRouteDetails`, `setSameProject`,
`setAgentScheduleRules`, `withoutProject` in `shared/switchboard/settings.ts`) are safe on any document: refused (while
the job is not this plugin's, with the code `NOT_HERE`, which the app words by its phase, MT1; past a cap, with an
incomplete agent, a limit out of range, an approval the change adds a second time as the schema reads it (`approvalKey`)
or a project ID the document cannot keep), each gives the same document back with one sentence, or `NOT_HERE`; else a
document that reads back as written (it parses to itself) and is within every cap, changed only in what belongs to its
route or project, never with a second rule for a pair, and the same document again for a change already made.
No state the schema takes is one the writes cannot leave: `setAgentScheduleRules` checks only what the change adds for
copies (before against after, never the whole list), so from every document the schema takes, approvals given twice or
with whitespace around them too (SB1), the sheet's *Remove* of each approval (`unapproving`) and its switch off are
taken.
In `test/sb-route-writes.test.ts`, over generated documents.

**Test:**

- "RW1: every write of the Connections tab is safe on any document: refused, it gives the same document back with one
  sentence; else one that reads back as written, within every cap, changed only in what belongs to its route or project"
- "RW1: from every document the schema takes, approvals given twice or with whitespace around them too, the sheet's
  Remove of each approval and its switch off are taken"
- "RW1: the write refuses only an approval the change adds twice: one written with whitespace around it is the same, and
  rules holding one twice can still be changed and are saved with it once"

### RW2

Each write does what it says: a route set has one rule starting the agent given, archive when done off; a route removed
has no rule left, a doubled one neither; a route's details change its one rule; messages within a project on set its
switch and its rule within, off clear both; a project's rules for schedules set by agents are changed as saved, no entry
written for the defaults; a removed project's settings (its routes from and to it, its switch within it, its rules) go
in one save, and nothing else does.

**Test:**

- "RW2: each write does what it says on a document it can change"
- "setRoute adds one rule starting the agent given, keeps a route already set as it is, and refuses past the cap, an
  incomplete agent or an ID it can't keep"
- "removeRoute removes every rule of the route, a doubled one too; setRouteDetails changes the one rule of a route and
  refuses a doubled or gone one"
- "setSameProject: on sets the switch and, without one, the rule within the project; off clears both, so no route within
  it is left that can't work"
- "setAgentScheduleRules changes the project's rules as saved, writes no entry for the defaults, and refuses a limit out
  of range, an approval twice or past the cap"
- "withoutProject removes the project's routes from and to it, its switch within it and its rules for agent schedules,
  in one save, and nothing else"
