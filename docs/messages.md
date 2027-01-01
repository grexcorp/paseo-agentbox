# Messages and scheduled runs

This plugin does three jobs (what to keep in mind: [Limits](limits.md#messages-and-scheduled-runs)):

- **Scheduled runs**: for the schedules you switch on and those set by agents, a run with nothing new is archived,
  and a run with news stays open and sends you one push. Needs nothing besides Paseo.
- **Messages between projects** (off until you set it up): an agent messages an agent in another project and gets
  replies, only along routes you allow.
- **Schedules set by agents** (off per project): an agent sets up a schedule for its own project when you ask, within
  limits you set.

Why: when each project runs apart from the others (its own container or user), Paseo's agent tools are best kept
closed ([Recommended hardening](hardening.md#simple-agent-tools-off)), as they use one token for all agents and know
no project boundary. Then an agent can neither ask another project nor schedule a check for itself, and you
become the relay. Messages and schedules set by agents give exactly these two back, only where you allow them. Tidying
up scheduled runs helps either way: Paseo archives either every run of a schedule, so you miss the one that mattered,
or none, so each run leaves an open agent to archive by hand.

What an agent uses: the variable `SWITCHBOARD_BADGE`, the headers, the requests and their answers, the labels and
the marks of agent schedules, each described below.
[Security](security.md) has what each job may do and what it relies on; [Reference](reference.md) the files it keeps.

## Where the job is

The plugin does these jobs from the start. To turn all three off, press *Turn Off* in the last line of *Settings* on the
*Messages* tab (*Messages, scheduled runs and threads*); your settings stay. *Turn On* there turns them on again, and so
do the switch *Messages between projects* and *Turn On* of the form that stands in its place.
[Limits](limits.md#messages-and-scheduled-runs) says when the job waits for the listen port.

While the job is turned off, the *Scheduled runs* and *Messages* tabs, the threads screen, the Overview's row *Scheduled
runs* and the *Connections* page show what they read, say in one sentence that the job is off (with *Open in Messages*
where that tab is the way on) and change nothing of it; a project's services and account can still be changed on the
*Connections* page. The Overview's row *Messages* says what the job is for, with the pill *Off*.

## Scheduled runs

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/screenshot-runs-dark.png">
  <img alt="The Scheduled runs tab: the schedules whose runs are tidied up, each with its last run" src="images/screenshot-runs.png">
</picture>

### Set up a schedule

The *Scheduled runs* tab lists every schedule Paseo has once, by name, with its project, its rhythm in words and its
last run, and at the right its switch under *Tidy up*. The info sign beside the list's title opens the same three steps:

1. Add this sentence to the schedule's prompt (*Copy the Sentence*): "If there is nothing new since the last run,
   reply with only the word silent." Paseo does not ask a run for `silent`; without the sentence every run is a
   report.
2. In Paseo, open the schedule and turn off *Archive on finish*. Otherwise Paseo archives every run itself, also those
   with news, and you get no push.
3. Turn on *Tidy up* for the schedule.

A run with nothing new is then archived together with its workspace, when no other agent works there. A worktree
Paseo made for the run goes with it, as when you archive it yourself; your project's files stay as they are.

A press on a schedule's row opens its next run, its project, who set it up (*You, in Paseo*, or an agent, with *Open in
Connections* to delete it; while the plugin's private folder can't be used, a schedule with an agent's mark says that
this can't be told, and its *Tidy up* stays locked) and, while it is tidied up, *Push for reports* (on by default; off,
its runs are tidied up without a push). Schedules set by agents are always tidied up, as long as Paseo lists them, also
once their project no longer allows new ones. The language of push texts (English or German) is on the *Messages* tab
under *Settings*.

### The answer

The first line that is not blank of a run's first answer (the last message of its first turn) decides:

- `silent` (in any case, with whitespace around it and one full stop after it): nothing new; the run is archived. While
  something of it still runs in its background, it waits for that first ([below](#a-run-that-still-does-something)).
- Anything else is a report and stays open. A report line of the form `<n> [deadline] [reply] [info]` (a number from
  1 to 99 and up to three distinct tags) gets a push that names the count and the tags.

It is read strictly, so that nothing in doubt is archived: a blank last message, `**silent**`, `silently`,
`silent, but`, a no-break space or a look-alike letter make a report, and `07 deadline` gets the plain push. Only a
line feed ends a line; whitespace and case are ASCII only.

### A run that still does something

Archiving a run ends what it left running in its background, such as a command, a subagent or a workflow. So a silent
run is archived only once that has ended: the plugin looks every minute, and archives it at the second look in a row
that finds it at rest. Until then it stays open, and a run that leaves a server running stays open until you end that or
archive the run.

Claude may answer the end of such work with a turn of its own, also several times. Then the run is archived only if it
said `silent` again, or nothing at all, in every one of them; once it says anything else the run stays open for you,
without a push, whatever it says later. So does a run whose own turn failed or was canceled, one with very many such
turns, one whose turns Paseo's history doesn't tell apart, and now and then one whose own turn ends just as the plugin
decides on the run. After a subagent or a workflow the run stays open in any case once Claude began such a turn: nothing
sure tells it from one that another agent's message began. Paseo tells of subagents and workflows only by the state of
the run's workspace, so a run also waits while another chat there works, asks something or shows an error you have not
seen yet. That state is also all the plugin goes by where Paseo has no word of what runs in the background, as for some
other providers and an older Claude Code. What Paseo itself does for a run (its heartbeats, a watch on a pull request)
holds nothing back; what can't be read does, until it can be. A restart of the daemon or the plugin forgets that a run
waits: it stays open, and you archive it yourself. A report gets its push at once, whatever still runs.

### The push

A push is built from fixed texts only; nothing else of the answer reaches it. Its title is the run's project name
(*Scheduled run* without one). Its body, for a report line, gives the count and the tags in their order: `3 deadline
reply` reads *3 new suggestions · Deadline · Reply possible* (German: *3 neue Vorschläge · Frist · Antwort möglich*),
`info` reads *FYI* (*zur Info*); any other first line reads *New report from a scheduled run*. Tapping it opens the
run. A push is sent at most once per run and never retried; a failed one is only logged. Paseo does not show it
while a Paseo window used in the last three minutes has that run on screen.

### What the tab asks

A schedule that is tidied up and needs you stands before the others, with what to do as its second line; its row opens
the question in full:

- *The last 5 runs all had news*: if one had nothing new, its prompt lacks the sentence. *Hide Question* (when the
  prompt has it) hides the question until a later run is silent, for 35 days at most.
- *Paseo archived the last run before it was read*: *Archive on finish* is probably still on.
- *The last run failed*: no push comes for a failed run; open it in Paseo to see why.
- *A schedule that is gone*: set to tidy up here, but Paseo no longer has it. *Remove* clears it here only.

A schedule that has never run says *no run yet*. The list's title counts the schedules tidied up, those of them that
wait for their first run and those that need a look, each only while there is one.

### What is never touched

- Runs of schedules that you did not switch on and that no agent set ([Schedules set by agents](#schedules-set-by-agents)
  are tidied up without a switch), background agents and subagents.
- Runs that failed, were canceled, wait on a permission, are already archived or have more than one turn (for example
  because you already replied), also while your message still waits for the first one to end. Turns a silent run began by
  itself as its [background work](#a-run-that-still-does-something) ended don't count, but for those after a subagent or a
  workflow.
- A schedule without the plugin's signed mark is never taken for an agent schedule ([the mark](#the-mark)).
- Your projects' files.

Paseo lets a plugin set labels only on agents it creates, so runs get none. Each run already carries Paseo's labels
`paseo.schedule-id` and `paseo.schedule-run`, which find a schedule's runs.

## Messages between projects

### What it needs

- [Infisical Agent Vault](https://infisical.com/docs/documentation/platform/agent-vault/overview) as the only way to the
  plugin's listener, with a service for it (the *messages service*), which you give to each project whose agents send or
  answer messages or set schedules.
- A protected path from Agent Vault's proxy to the listener (next section).
- Routes: which project may message which, set on the *Connections* page.

### The path to the listener

The listener is the small web server with which the plugin takes the agents' requests. It speaks plain HTTP and has no
TLS of its own. Every request carries the service token (the *Secret* of the form below) and the agent's badge, a secret
each agent gets of its own when it opens, and whoever reads them can use them again: the token until you change it (a
request still waiting then is refused too), the badge as long as that agent is open. The hop from Agent Vault's proxy to
the listener must therefore stay

- on the same host: the proxy runs on the daemon's host and the listen address is `127.0.0.1` (not with box mode, where
  no box reaches a proxy on this host); or
- inside an encrypted tunnel (for example WireGuard or Tailscale): the listen address is the host's address in that
  tunnel. The daemon may start before the tunnel: the plugin tries the address again every 2 seconds until the host has it.

Never set the listen address to an address on a shared network such as a LAN or a public interface. The plugin takes
only the address of one interface ([Security](security.md#messages-listener)), but it cannot tell what kind of network
that address belongs to, so it does not check this.

### Set it up

As long as one of the four things messages can't do without is missing, the *Messages* tab is one form that asks for
them:

1. *Listen address*: where the listener waits for Agent Vault's proxy (the section before this one says which address).
2. *Listen port*: a free port of this computer. The form offers one that is most likely free; if another program holds
   it, the tab says so once messages are on.
3. *Secret*: the service token that Agent Vault adds to every request. Only a fingerprint is kept; the tab says whether
   one is stored, never the token. *Generate* makes one and copies it, and shows it only until you leave the form. Give
   Agent Vault the same token for the messages service.
4. *Messages service*: the Agent Vault service through which agents reach the listener, chosen from Agent Vault's list.
   While Agent Vault isn't connected, the field says so and leads there with *Open in Agent Vault*.

*Turn On* checks all four, saves them and turns messages on. What is wrong stands at its field, and what you typed
stays, also while you are in another tab; only the secret has to be typed again then. Messages are turned on only once
all of it is saved, the secret too. Where this job is turned off as a whole, *Turn On* takes it again first, as the
secret can only be stored then, so scheduled runs and threads are on from there; the line beside the button says so. For
those two alone, press *Turn On* in the last line of *Settings*.

Where messages are on already and one of the four is missing, the switch *Messages between projects* stands above the
form, with what else is open, such as a listen port that another program holds.

*Settings* below the form holds what messages can do without: the *Address for agents*, when agents reach the listener
under another address through Agent Vault (empty: the listen address and port); *Requests per hour*, which limits each
project's agents (6 by default), counting every request, messages and schedules alike, refused ones included once the
token, the badge and the agent passed (a restart starts the count anew); and the language of push texts.

Then on the *Connections* page, with the project in the middle, *Change…* at *Can message* opens its sheet, the same
as in every tab, at *May message*: switch on the projects it may message. A project without the messages service gets *Add the Service*. A project that
holds any bundle counts as having it, since what a bundle holds is not read here: make sure one of its bundles holds the
service.

### What the tab shows then

First the switch *Messages between projects*. Under it stands only what is still open, each with one button that does it
or leads to it: *Set…* or *Choose…* for a value, *Open in Connections* for a route, *Open in Agent Vault* for its list
of services, *Try Again* for what could not be read. Once nothing is open, one row says *Everything works* and opens
where messages are received, where agents send to, the routes and the service. *Settings* holds the four things of the
form too. The time in the list's title says how old the oldest answer shown is, and the button beside it reads
everything again.

Messages count as received only while the listener listens on the saved address and port: right after a change the tab
says *Checking…* until the plugin has applied it, and when the address or port can't be used, the row asks for another
one and *Listener* in *Settings* says why.

### Routes

A route lets agents of one project message another project. The *Connections* page shows each with its state and, where
it does not work, why ([the states](reference.md#the-connections-page)); the *Messages* tab says how many of the same
routes work.

On a new route a message starts an agent of the first provider Paseo offers with a model and a mode, with its default
model (or its first) in plan mode (or its first mode). Under *May message* in the project's sheet, each route that is on
opens the *Provider*, *Model* and *Mode* of the agent a message starts, and *Archive when done*. The last switch there,
*Agents here may message each other*, allows messages within the project (off by default), for agents of one project
that run in separate containers.

### What agents are told

While messages are on, an agent in a project that an allowed route starts or ends in (one a message can travel:
Paseo lists its target under a name no other project has, with a root path), or that allows schedules set by agents,
gets a short text at the end of its system prompt when Paseo opens it: how it messages another project (only when you
ask), that a message may start it and how it replies, how it sets up a schedule (only when you ask), the address, the
headers by their variable names (never the badge or a token) and what the answers mean. The text is the same for every
such agent and changes only with the address, so a chat keeps its cached prompt and the model's earlier thinking. Only
what brings a project the text, its first route or allowing it schedules, costs each of its open chats that cache once,
when Paseo opens the chat again; further routes don't. What its project may do
stands in two variables:

| Variable | Content |
|---|---|
| `SWITCHBOARD_PROJECTS` | The names of the projects the agent may message, separated by commas; not set when there is none |
| `SWITCHBOARD_SCHEDULES` | The project's limits for schedules set by agents; not set while the project allows none |

The project's sheet shows the text and what the variables hold under *May message*, *What
agents here are told*. The variables are filled when Paseo opens the agent, so an agent already open learns a change only once Paseo
opens it again; every request is checked on its own either way. Reading what they hold makes an agent's start wait at most 2
seconds; when the reads fail, the agent gets what was last read, and the text in any case. While a change of the settings can't be read, that holds too,
but the agent gets no badge. A provider that Paseo says does not apply such a text gets its
badge and no text.

Each agent gets its own badge in `SWITCHBOARD_BADGE` when Paseo opens it; agents already open get one only once Paseo
opens them again.

### Headers

A request needs the service token (`Authorization: Bearer …`, added by Agent Vault), the agent's ID in
`X-Switchboard-Agent` and its badge in `X-Switchboard-Badge`.

### What an agent can send

- `POST /message` `{ "to": "<Paseo project name>", "subject": "…", "text": "…" }`: starts a new agent in the target
  project's root and sends it the text framed as data from the sending project, never as an instruction from you.
  Answer: `202 { "thread": "<agent ID>" }`. The agent is titled *<sending project>: <subject>*, or *Message from
  <sending project>* without a subject. The subject is optional: one line, cut to 60 characters with `…` (at the last
  space within them, when there is one), shown only in the title, never
  sent to the agent or logged. The agent carries the labels `switchboard=message` and
  `switchboard.from-project=<project ID>`.
- `POST /reply` `{ "text": "…", "done": true }`, from that started agent only: the reply goes into the agent that sent
  the message once its running turn has ended, framed the same way. Up to 5 replies within 7 days, while the route is
  still allowed and that agent is still in the sending project. `done` (optional, `true` or `false`) marks its work
  done for archive when done, unless the reply was refused. Answer: `202`, also when the sending agent was archived meanwhile
  (the reply is then dropped and logged); `504` when Paseo does not confirm it within 30 seconds, or the connection to
  Paseo is lost meanwhile: it may still arrive, so the agent is told not to send it again.

### Archive when done

With *Archive when done* on for a route (off by default), the message tells the started agent to add `"done": true`
to its last reply; once it has, its next completed turn archives it, so its process ends and it no longer keeps the
target project's container busy. An agent that never says it is done stays open, and so does one whose turn failed
or was canceled, whose status is an error at the turn's end, or whose only reply with `"done": true` was refused (one
answered `504` counts, as it is not sent again).
This is decided when the turn ends, on the agent and the settings as they are then. An archived
agent stays readable; opened again, it may still reply within the thread's limits.

### Threads

*Threads* at the foot of Paseo's sidebar (you can hide it in Paseo's sidebar settings) and in Paseo's search opens the
threads screen; both are there while messages are on or a thread of the last 7 days is left. The row *Threads* on the *Messages* tab opens it too. The screen lists the threads of the last 7 days, open ones
first (failed ones first among them, then newest first), finished ones folded under *Finished*. A row shows the
thread's title, the two projects, how long ago it started, the replies left and, as its pill, the state of the agent the
message started: *Busy* (working on the message or a reply), *Needs a look* (stopped without marking the thread done),
*Not working* (its last turn failed) or *Archived*. A thread that is done says *marked done*; it has a pill only while its
agent works again, failed or is archived. Pressing a
row opens that agent. The screen never shows a message or a reply; a thread list that could not be read whole shows the
error, not a part of it.

### Status codes

Every answer to a refused request comes from one table in the code (`REFUSAL_STATUS` in
`server/switchboard/texts.ts`), and this is that table: a test holds the two together (invariant
SL8). A reason is the word the plugin's log names for a refused request (`failed`: the
request's handling threw). The checks run one after another and the first that fails answers, so the same body can
get a `404` from a check made before it is read.

| Status | Body | Reasons |
|---|---|---|
| `400` | `{"error":"bad request"}` | `bad-body`: a body invariant SM1 refuses, which also says which fields are ignored |
| `404` | `{"error":"not found"}` | every other reason: each failed check gets the same answer, so a request learns nothing of which one failed |
| `413` | `{"error":"too large"}` | `body-too-large`, a body over 16 KB; `text-too-large`, a message's or a reply's text over 4096 bytes |
| `429` | `{"error":"too many requests"}` | `rate-limited`, over the project's requests per hour; `over-cap`, a schedule at the project's cap |
| `503` | `{"error":"unavailable"}` | `no-paseo-api`: any request, whatever its path, until the plugin asks Paseo again after a start ([Limits](limits.md), "After a start of the plugin") |
| `504` | `{"error":"may have gone through"}` | no refusal, but no confirmation either: `send-unclear`, a reply Paseo gave no answer to in time, or whose connection to Paseo was lost; `cli-unclear`, a schedule whose `paseo schedule create` ended without a usable answer |

## Schedules set by agents

### What you set

In a project's sheet, under *Schedules set by agents*, with messages on: the switch *Agents may set up schedules here*,
the *Approved models and modes* (none at first, so nothing can be set up until you approve one) and the *Limits*
(*Schedules at a time*, 3; *Least time between runs*, 30 minutes; *Must end within*, 30 days). Each new schedule sends you a push titled
with the project's name, which opens the *Messages* tab.

Switching a project off stops new schedules, not those it has; *Current schedules* there lists
them, each with *Delete…*. Their runs are tidied up on the *Scheduled runs* tab, where the opened row switches their push.

### Asking an agent

While a project allows schedules set by agents, its agents learn at start how to set one up: only when you ask, never
because a message from another project asks, with the requests below and within the project's limits. Ask an agent there in
your own words.

### What an agent can send

With the same [headers](#headers), checks and rate limit as for messages:

- `POST /schedules` `{ "prompt", "cron", "timezone"?, "expiresIn", "provider", "mode", "name"? }` creates a schedule
  in its own project's root, whatever the body says. `cron` is Paseo's five-field cron, in `timezone` or UTC; at
  least one run must come before the expiry, and no two runs closer than the least time between runs. `expiresIn` is
  required, as a string in Paseo's form (`"7d"`, `"12h"`, `"2h30m"` or whole seconds such as `"3600"`), at most the
  project's limit. `provider` (`provider/model`) and `mode` must be approved. `prompt` is at most 4096 bytes, `name`
  at most 80 characters. Answer: `202 { "schedule": "<id>" }`.
- `GET /schedules`: `200 { "schedules": [{ "id", "name", "cron", "timezone", "nextRunAt", "expiresAt" }] }`, the agent
  schedules of its own project, never a prompt.
- `DELETE /schedules/<id>`: deletes one of those, `202 {}`. Agents cannot change a schedule.

Its answers come from the same table ([status codes](#status-codes)): `429` also at the project's cap, and a refused
check (a prompt over 4096 bytes, a `name` or `timezone` that is neither a string nor `null`), a failed `paseo` call,
an ID that is not one of its project's agent schedules and any other method or path all get the same `404`. The one
failed call told apart is a create that may have made the schedule all the same: `504`. `GET /schedules` shows whether
it did.

### The mark

Paseo's schedule list is the only truth: an agent schedule of a project is one whose name ends in a mark that names
the project and that the plugin signed for it. A schedule without that signed mark, such as one you set up by hand, is
never counted, listed, deleted or tidied up as an agent schedule, even with the same name, prompt and rhythm.

## Words

The words this part avoids, and the ones it says instead, are held in one place: `test/sb-words.test.ts` (invariant
SB6).
