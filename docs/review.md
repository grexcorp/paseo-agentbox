# Reviewing this repository

Every change is reviewed before it is merged, as the next section says. Before a release, an outside review
(a person or a review tool) gets the prompt below; the rules after it decide what happens with its findings.
Both have rules that make review rounds end.

## Review of every change

Agents run exactly the reviews that the review rule of their global rules gives (which reviews, when, at which
level); this file sets up no reviews of its own. Without those rules, a review comes to the diff fresh, without
having worked on the change, and checks it against the rules in this repository (CONTRIBUTING.md,
docs/invariants/) and against what the change set out to do; a change to docs or texts only needs green CI.

A diff does not show the case nobody thought of. So the review also gets the table "Wenn es schiefgeht" (in the ticket,
or in `tmp/<topic>/`; [docs/agents/issue-tracker.md](agents/issue-tracker.md), "When a step goes wrong"), checks each
cell against the code, and names each step of the code that has no row.

Every finding gets one of three weights, in this review and in the outside review:

- blocker: a user could meet it, or data or secrets are at risk (the outside review's prompt below lists the
  cases). It is fixed before the merge, and its class may get a module that makes it
  impossible or, failing that, a check of its own ([CONTRIBUTING.md](../CONTRIBUTING.md), "Fixing a bug"). Security and data-loss findings are always blockers.
- fix: it can be shown (a test that fails on the current code, a line of the spec the change misses, or a rule it
  breaks) but no user could meet it. It is fixed as an instance; it brings no new check and no change of structure.
- drop: everything else (smells, style, maybes). The reviewer names it once in the report. It is kept nowhere,
  not in the pull request and not in a notes file, and starts no further round.

What follows from the weights:

- Each fix starts with a test that fails.
- A blocker or a fix that is not fixed in its pull request becomes a ticket for the maintainer to decide on.
  Nothing else is written down: a point without a ticket is not open.
- The review of a change is one review. The counter-check belongs to the outside review before a release.
- After the review comes one check of the fixes and what they touch, not of the whole change again. Then the
  review is over: a blocker still open goes to the maintainer before any further fix, a fix still open becomes a
  ticket, and the final message names both.
- A fix that brings a new failure is reverted, not patched on top; then start that fix again.
- When the check of the fixes finds the same place wrong again, the approach is what is wrong. What goes to the
  maintainer then proposes another one (a simpler rule, the data left out, a list of what is allowed instead of what is
  refused), not another patch.

## Outside review before a release

Before a release the whole repository is reviewed with the prompt below, one area at a time, each by a reviewer of its
own who gets the prompt with the area named above it: security and secrets; data loss; sessions and starts; boxes; box
mode; messages and scheduled runs; Claude accounts; screens. One pass over everything stays too shallow. Then it is
counter-checked: a second review by a reviewer who has not seen the first review's findings.

### Prompt

```
Review this repository (a Paseo plugin that runs every agent, terminal and command in a rootless Podman box
and hands out short-lived Infisical Agent Vault sessions to agents). Do not change any file; report only.

Read first: README.md, docs/guide/ and docs/ (setup, security, hardening, reference, limits, claude-accounts, messages), CONTRIBUTING.md, docs/classes/ (one file per known class), docs/invariants/ (one file per area, listed in docs/invariants.md).
The session core (server/sessions.ts, server/agent-starts.ts, server/agent-reopen.ts, server/proxy-session.ts,
server/plugin.ts, server/host-lock.ts, server/leftovers.ts,
server/connection.ts, server/stop.ts, server/data-dir.ts) is built so that these classes cannot occur by
structure.
Every start runs behind the plugin's own starter (server/launches.ts, server/own-starter.ts, server/setup-checklist.ts;
invariants LW2 to LW6 and OS1 to OS12). In box mode (box-mode/, the invariants with BM) the daemon itself runs in the
host user's rootless namespace.
The box overview and actions (behind one interface, server/boxes.ts: server/box-command.ts,
server/box-source.ts, server/box-actions.ts, server/podman-boxes.ts, server/built-in-boxes.ts; with
shared/boxes.ts, shared/box-actions.ts and client/boxes-view.ts) run rootless Podman from the daemon's PATH, show the boxes it lists and create,
rebuild, stop, start and delete boxes with it. The Files screen (server/box-files.ts, server/box-files.mjs, shared/box-files.ts,
client/box-files-screen.tsx, client/box-files-view.ts, client/box-files-transfer.ts; invariant B43) lists, uploads, downloads, renames, moves,
compresses and deletes files of a running box through one program in the box. The Snapshots screen (server/snapshots.ts,
server/box-snapshots.mjs, shared/box-snapshots.ts, client/snapshots-screen.tsx, client/snapshots-view.ts; invariant B46) takes and
restores copies of a box's folders through one program in a throwaway container with the box's image and user. The Boxes
tab's own groups (shared/box-groups.ts, client/box-groups-dialogs.ts) only sort its rows into sections,
saved in a settings document of their own; they are display only.
The Resources screen (server/box-resources.ts, server/box-cgroup.ts, shared/resources.ts; client/resources-*.ts*,
client/use-figure.tsx) shows, live, what the host and each running box use of memory and processor. The daemon measures only
when an app asks, takes the numbers from the kernel's files of a box's control group, whose path Podman names, and
answers with box names, numbers and whether memory ran out in a box lately (server/box-ran-out.ts, invariants B44 and
B45); it changes nothing. Its lines are drawn in the frame of the
Connections page (client/connections-frame.tsx).
The Connections page, a screen of Paseo's main window (client/connections-page.tsx, its list
client/connections-picks.tsx, its picture client/connections-picture.tsx with the curves in
client/connections-frame.tsx; without React
client/connections-model.ts, client/connections-focus.ts, client/connections-list.ts,
client/connections-place.ts; client/connections-spots.ts, which measures;
client/sb-routes.ts, the one wording of a route's state, shared with
the Messages tab, client/sb-route-reads.ts, the one home of a route's two reads, shared with the
Messages tab, client/sb-job-reads.ts, the one read of where the job is, shared with every tab of the
messages job, client/order-view.ts, what every tab says of the account a project has now (from the accounts' settings and
status), client/box-list.ts, the one place the box list is requested, shared with the Boxes
tab, and client/service-list.ts, the one read of the service list, shared with the settings tabs)
reads what the client already has and shows names; the curves are drawn in Paseo's HtmlFrame, which
gets numbers and colours only. It writes in one place, client/connections-changing.tsx: a cross, or a switch in a choice
of projects, gives or takes one connection of one project, decided in client/connections-change.ts (choice:
client/connections-choice.ts) with the sheet's own functions, and taken back by client/connections-undo.ts only where
nothing changed it since (N18). *Change…* at a project opens its sheet
(client/project-sheet.tsx), which every tab opens and which changes its services (in the Agent Vault tab's
editor) and its Claude account. While the job of messages is here, two rows of that sheet
(client/project-messages.tsx, their view client/connections-sheet-view.ts, their reads
client/connections-sheet-reads.ts) change the project's
routes, messages within it, its rules for schedules set by agents and its service list through the
named functions in shared/switchboard/settings.ts and shared/assignment.ts (addSingleService), and
delete one of its agent schedules. Every device setting (the Overview's
intro, the Boxes tab's folded sections, the hosts with *Threads* in the sidebar) is written by one helper, useDeviceSetting in
client/settings-store.ts with withDeviceValue in client/nav.tsx, which sets one key on the document
as stored and keeps the rest as it is.
The screens of the messages job (client/sb-runs-view.ts and client/sb-runs-screen.tsx for the
Scheduled runs tab, client/sb-messages-view.ts, client/sb-messages-edits.ts, client/sb-messages-reads.ts and
client/sb-messages-screen.tsx for the Messages tab, client/sb-threads-view.ts and
client/sb-threads-screen.tsx for the threads screen, and their tiles in client/overview.tsx) read
through the part's RPCs and say where the job is from one table (`phaseView` in client/sb-phase.ts,
which alone words a phase of the job); while the job is here, they change the messages document only through the
named functions in shared/switchboard/settings.ts, on the document as saved by then, and store the service token
through its RPC.
The runner of Paseo's CLI (server/paseo-cli.ts) is the one place that starts `paseo`, for the
schedules: it builds the three argument lists itself and hands the CLI's parsed JSON to its caller.
The Switchboard part (server/switchboard/, shared/switchboard/) is Switchboard's code moved into
this plugin; it changes something in Paseo only while the job is this plugin's (`activeIn`
not `"not-here"`: `jobAssigned`, invariant MT6); what it does while the job is turned off is listed in invariant
SC2. Its stage 1
(server/switchboard/run-decision.ts, stage1.ts, writes.ts) archives silent runs of enabled schedules
and sends one push for a report. Its stage 2 (server/switchboard/stage2.ts, listener.ts, requests.ts,
request-decision.ts, writes.ts, thread-state.ts) gives agents a badge at their open and runs an HTTP
listener whose requests are identified by the service token and the badge; it starts an agent for a message
between projects, sends its replies back and archives it when done. Its stage 3 (server/switchboard/cron.ts,
schedule-request.ts, request-decision.ts, agent-schedules.ts, writes.ts) creates, lists and deletes the schedules
an agent asks for through that listener, each in the agent's own project and named with a mark signed for it; the
settings screen lists them and deletes one. The listen port is the lock against any other program that holds it
(invariant TK4).
The Claude accounts part (server/claude-accounts.ts, server/claude-probe.ts, server/claude-store.ts,
server/claude-usage.ts, shared/claude-model.ts, shared/claude-settings.ts) checks each account's usage
through a gateway and chooses the account each agent gets; it holds no token.

Report a finding only if you can show it: a script or a test (node --import tsx, using
test/mock-infisical.ts and test/harness.ts like the existing tests) that fails on the current code.
Without a reproduction, list it separately under "unproven", at most 5.

Severity:
- blocker: an agent gets access it should not have, a session stays active after revoke/stop/
  connection change/credential change without the log saying so, a token or secret leaves the
  process (logs, errors, RPC answers, settings), or the plugin hangs or crashes.
  For the boxes: a start runs on the host outside its box, or a box reaches a file, a secret or a service of the host
  or of another box that docs/security.md says it cannot. For the box
  overview and actions: the daemon runs a program other than the `podman` on its PATH (through `systemd-run` only as
  invariant OS9 says), or with
  arguments other than its fixed ones (invariants B27 to B30 and B47) built from what the plan builder
  (shared/box-actions.ts) gives (action, name, data only for `rm`, force only for `stop` and `restart`), with a box name outside the box
  name pattern, or `rm` of `none`; Podman gets environment variables beyond the allowlist in
  docs/setup.md; its output reaches a log (other than why a call failed, as invariant LG4 says), an error, an RPC answer or a job
  (other than the checked fields of the box list, of the Files screen the checked entries, sizes, dates and file
  parts it asked for, invariant B43, of a box's snapshots their numbers and the names of the worktrees, invariant B46, and of what keeps a
  box from its update the programs' names, cut and cleaned, their starts and their number, never their words, invariant B40), or is shown as anything but plain text; or a preview link that is not https
  (other than `<base>:<port>/` with a port from 27100 to 27599 or 47100 to 47199 and the preview base, `http://127.0.0.1`
  unless the daemon's `AGENTBOX_PREVIEW_BASE` names another) can be opened. Any value
  of the groups (a group ID or name, a key, a membership) that reaches the box action path (an action request, the argv, Podman or its jobs).
  For the files of a box (B43): the daemon itself opens, writes or removes a file of a box, a name, a path or data of a
  request reaches an argument or a log line, a request reaches outside the box or runs as another user than the box's, a link
  is followed, the program in the box starts anything but `tar` with its fixed words, a file is replaced or deleted without the dialog that names it, or a downloaded file is shown or opened by the app.
  For the snapshots of a box (B46): the daemon itself opens, writes or removes a file of a box or of a snapshot, the
  container has more than the box's own folders, a network or a right, a request reaches an argument in another form than a snapshot's id or a folder's name
  (`snapshotGroup`), a name of a file reaches a log line, a file is overwritten or removed that is in no snapshot, a project sees or restores another's, or they take more than the limit.
  For the Connections page (the project's sheet it opens is the one every tab opens: its rows Box and More are the
  Boxes tab's own facts and actions, with the preview addresses, the box's last error and the project folder, and are
  held by that tab's rules, B51, not by what follows): it shows an address, a port, a token, a folder path, a credential
  file or the text of a
  failed read (also in the other rows of a project's sheet; its services, the Agent Vault tab's own editor, names the
  hosts and ports of the services, and no other address), makes a request other than the box list and the two reads
  of a route's state (`agentbox.sb.pair-notes` and `agentbox.sb.listener.status`, through
  client/sb-route-reads.ts), where the job is (`agentbox.sb.job.status`, through
  client/sb-job-reads.ts) and the sheet's (`agentbox.sb.lists`, `agentbox.sb.agent-schedules`,
  `agentbox.sb.instructions` and `agentbox.sb.agent-schedules.delete`,
  through client/connections-sheet-reads.ts, `agentbox.catalog`, through
  client/service-list.ts, `agentbox.status` for the sheet's box, in client/project-sheet.tsx, `agentbox.logins`, in client/sign-in.ts, `agentbox.renew`,
  when *Renew Session* is pressed, for the sheet's own project, in client/session-in-use.ts, and `agentbox.status` once before a
  service is taken from a project, for how many agents work there, in client/connections-changing.tsx), decides where the
  job of messages is other than by `phaseView` (client/sb-phase.ts), changes anything but a project's
  routes, messages within it, its rules for schedules set by agents and what is left of one Paseo no longer lists
  through `setRoute`, `removeRoute`, `setRouteDetails`, `setSameProject`, `setAgentScheduleRules` and
  `withoutProject`, its services through `addSingleService`, the Agent Vault tab's editor
  (`ProjectServicesEditor`) and, for one service or bundle changed on the page itself, `changeProjectServices`, and its
  Claude account through `setProjectAccount` and, when pressed, its session through `agentbox.renew`, takes one of the page's changes back other than by
  client/connections-undo.ts (N18), offers a change of the messages document
  while the job is turned off, shows a route as on that the daemon refuses, removes a route with settings of its own without asking, deletes
  anything but one agent schedule through `agentbox.sb.agent-schedules.delete`, or changes a box other than from those
  two rows.
  For the screens of the messages job (Scheduled runs, Messages, the threads screen and their
  tiles): one shows a prompt, a run's answer, a message, a reply, the service token or a badge (also
  behind More), offers or makes a change while the job is not this plugin's (MT6), decides where the
  job is other than through client/sb-phase.ts, writes the messages document other than through the
  functions of shared/switchboard/settings.ts on the document as saved, or shows a thread list read only
  in part.
  For the Paseo CLI (server/paseo-cli.ts): the daemon starts a program other than `paseo` from its
  PATH, or through a shell, or with arguments other than `schedule ls --json`, `schedule delete ID
  --json` (an ID of `SCHEDULE_ID`) and Switchboard's `schedule create` shape; an option value other
  than the prompt is empty or starts with `-`, or the prompt is not the last argument after `--`; the
  CLI gets a variable beyond `PATH`, `HOME` and `PASEO_HOME`; a run starts after the plugin's stop
  has begun, or something in its process group outlives its time limit or the stop's begin; or its output
  (other than the parsed JSON a successful run hands its caller, and Paseo's error code in its fixed
  shape) reaches a log, an error, an RPC answer or a notification.
  For the Switchboard part's stage 1: a run is archived that is not a silent run of an enabled
  schedule (a report, a blank or look-alike answer, a run with more than one turn but those it
  began by itself as its background work ended (SR12), a run of which something still runs in its
  background, a pending permission, a failed or canceled turn, one of its own too, a background agent or subagent, a schedule not enabled or
  only enabled by a mark that does not verify), or a workspace another open agent is in; anything is
  archived, marked or pushed while the job is not this plugin's (MT6), or a run is handled twice (also
  one Switchboard marked); a push carries anything of a run's answer beyond the count and the tags,
  or is retried; a log line carries a run's answer or an error's message; or its `agent.turn.after`
  handler rejects, so another handler of the hook may not run.
  For the Switchboard part's stage 2: a request counts as sent by another agent than the one whose
  full ID and badge passed with the service token, or by an archived agent or one without a project;
  a badge, the service token, its hash or the secret leaves the process (logs, errors, RPC answers,
  agent instructions); a refusal answers other than its reason's status in docs/messages.md "Status
  codes" (invariant SL8), or two refusals of one status answer differently; the listener binds `0.0.0.0` or
  `::`, listens while the job is not this plugin's (invariant MT6), stage 2 is off or the
  settings are invalid or unread, or after the plugin's stop has begun; an agent gets a badge in any
  of those cases or at a history open; or the part's `agent.open.before` drops or replaces a variable
  or text the request already held (the vault's session variables too) other than its own
  (`SWITCHBOARD_BADGE`, `SWITCHBOARD_PROJECTS`, `SWITCHBOARD_SCHEDULES`), keeps a badge already there instead of the agent's own (invariant SL1), or makes a start wait longer
  than the instructions' time limit; a message's text reaches its agent other than framed as data
  between nonce delimiters, or a message, reply or subject reaches a log, error, answer or push; a
  thread takes a sixth reply, a reply after 7 days, from an agent other than its record's holder or
  while its pair is not allowed, also with an older record put back into the agent's metadata
  (the part itself sending a sixth reply on one thread is a blocker without exception, invariant
  SN4); the turn handler's reads together run past `turnAfterMs`; or the part acts while another
  program holds the listen port, or while keys this start refused leave the listen port unknown, as
  invariant TK4 states it.
  For the Switchboard part's stage 3: a schedule is created, listed or deleted in another project
  than the requesting agent's own; a schedule without a mark that verifies for its project is counted,
  listed or deleted (also from the settings screen); a create gets past the project's switch, the
  rate limit, the cap, the minimum interval between runs, the maximum expiry or the approved
  providers and modes; a prompt reaches the CLI other than as its last argument after `--`, or
  reaches a list, a log line, an error, an answer or a push; or a schedule is created or deleted
  while the job is not this plugin's (MT6).
  For the Claude accounts: a check goes anywhere but the gateway address in the settings, follows a
  redirect or carries anything but the placeholder token; anything of a Claude answer other than its
  status and the headers docs/claude-accounts.md lists, or any text of an agent, is kept or shown; a
  request ID or a token reaches the plugin's logs, files, notifications or RPC answers;
  CLAUDE_GATEWAY_ACCOUNT gets a name that is not in the list, or is set where invariant C3
  says it is not; automatic switching moves an agent while it is off, or to an
  account that may not be chosen automatically, is not in the order that holds for its project or is at its limit for the
  agent's model, or back within 30 minutes to one it was moved off.
- minor: everything else.

For each finding say which known class it belongs to, or that it is a new class, and why the
existing structure did not prevent it. Order by severity. Keep it short.
```

### What happens with the findings

- The prompt's minor findings are weighed as above: fix with a reproduction, drop without one.
- Run every reproduction before acting on it. A finding without one is not fixed and not kept.
- Blockers are fixed before the release, each with its reproduction as a regression test.
- Fixes that are not blockers become tickets for the next patch release and do not hold up the current one. Fix
  them right away only when the fix is small and nothing is released yet; no further review round follows such
  fixes.
- Classify every blocker as described in [CONTRIBUTING.md](../CONTRIBUTING.md). A blocker in a known class means
  the structure has a gap: find the gap, not only the instance. A fix in a known class stays a fix of the instance.
- A round with no blockers ends the review.
- The root fix of a bug class is a pull request of its own, reviewed as every change is (above); it does not
  count as a round of the pull request in which the class showed up.
