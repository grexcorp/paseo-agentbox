# A state not known yet answered as a settled one

**How it is handled:**

The port counts as the part's only once a bind has been tried (`portFor` in `server/switchboard/stage2.ts`), so hooks
and decisions fail closed until then; with keys or a count of thread replies this start refused no bind is ever tried,
so while a listen target is set the port stays unknown (`refused`) and the part does none of the job (TK4).
A change RPC that can answer with that refusal first waits, within its time limit, for the settings applies under way
(`applied` of the RPC's time in `server/switchboard/index.ts`, `settled` in `stage2.ts`), then decides; a new change
RPC that asks `doesTheJob` takes `applied` from the same place.
The job status (`job.status`) and the listener status, which answer from the same state, wait for it too, so right
after a start neither answers the port held by another program or off for a bind still to come.
The client takes a listener answer as settled only by one comparison with the saved document (`listenerFit` in
`client/sb-routes.ts`, MT2): listening counts only on the saved address and port, an answer that differs is read again
as one from before the apply, and a lasting failure ends the reading again only once a second answer says the same.
A refresh of the service list waits past its read's own time limit, and one still without an answer then says so beside
the list from before (`catalogRpc` in `server/plugin.ts`). A tab's own read doesn't wait that long: every answer says
whether a read or a change of the connection still goes on, whoever asked for it (`waiting`), and the tab asks again 3 seconds later until none does. The panel's and the setup's
answers wait 5 seconds and say nothing of it: they are asked for again within a minute, when that read has ended with
its list or its error.

A box list Podman did not give in time while the plugin works on its image is `imageWork` (`server/box-source.ts`, B3),
never no boxes and never a broken Podman; the automatic snapshots get null for it, never "no box in use" (`inUse` in
`server/boxes.ts`, B46).
An answer Podman did not give in time has a value of its own in the setup checklist (`late`, `server/setup-facts.ts`),
never that of a missing image or an incomplete setup; it closes starts all the same (LW2).
What decides the image and could not be read, an own Containerfile or the chosen languages, has one too in the box list
(`TARGET_UNREAD`, `server/box-image.ts`), so no box is called out of date for it (B28).

A queue file that is there and cannot be read is `unreadable`, never an empty queue (`server/queue/store.ts`, Q1), and
a question about room that has no answer is `unknown`, which starts nothing (`noRoom` in `server/queue/rules.ts`, Q5).
Projects Paseo didn't say are `projectUnknown`, never "nothing in the way" or "off" (`stands` and `reasonOf` in
`server/queue/status.ts`, `tryAgain` in `server/queue/planner.ts`, Q19).
What Paseo did not say about a start in time is `unclear`, never "no chat" (`server/queue/start.ts`, Q10 and Q11).

Why a session ended stays with the session (`LiveSession.ended`), and whether *Revoke* came after a session or a start
without one is told from both (`byHand` in `server/sessions.ts`, S11), never from a note kept for whoever is recorded at
that moment: such a note went before a start that was still being prepared was recorded, and the missing one read as
"expired", so the agent got another session by itself.

A git command of the app whose workspace could not be looked up gets `unknown` (`workspaceAt` in `server/app-git.ts`,
BM8), never the null of a folder without a workspace: both run without a session, each with a sentence of its own.

**Covered by:**

- B3: "B319: while the plugin builds its image, a list Podman does not give in time is the last one read, with its time and
  the word of the work; what acts gets none, and without such work it is an error" (`test/boxes-interface.test.ts`)
- B10: "B319: while the box image is worked on and no list was read before, the boxes are being read: no row says that
  there is none or that it can't be known, and no step says that Podman or the image is wrong" (`test/boxes.view.test.ts`)
- B46: "B46 B319: a list of boxes that can't be read is not one without a box in use: a minute later it is asked for again,
  until it is there" (`test/snapshots.test.ts`)
- LW2: "B238: while Podman does not answer in time every start is refused, also after a good check, and hears that Podman
  isn't answering, also when the start's own time ends first; the next start asks anew" (`test/setup-checklist.test.ts`)
- B28: "B28 B76: an own Containerfile that cannot be read just now makes no box out of date, and the log says so once; one
  that was read and is not usable does" (`test/own-files.test.ts`)
- B53: "B53: while the choice can't be read no box is out of date and no image goes, the log says so once, and the build
  dialog's build ends before Podman builds" and "B53: an image without any label lacks every chosen language; a list that says
  nothing of labels, or gives none in time, is not read, and while the plugin works on its image nobody is asked"
  (`test/box-languages-image.test.ts`), "B53: the row says which languages are chosen and names those the box image lacks, and
  never takes an image not read for one that has them all" (`test/box-languages.view.test.ts`)
- SC6: "right after a start with the job here and a listen target, setting the token waits for the first bind and
  stores it", "right after a restart, the settings screen's delete waits for the first bind and deletes"
- the request model (`test/sb-request.model.test.ts`), which sets the token right at each start
- TK4: "TK4: with keys this start refused and a listen target set, the part does no job and opens no port (port held
  by another program)" in `test/sb-job.test.ts`
- SL6: "A-N5, A-N7: right after a start the status waits for the first apply: listening, never off or not known yet"
  (`test/sb-listener-status.test.ts`)
- MT2: "MT2: the checklist, the routes and the reading again judge the listener by one comparison with the saved
  document" (`test/sb-messages-view.test.ts`)
- "Check Again never passes the list from before off as new: it waits for its own read past the 10 s of a tab's read, and
  says so when that gets no answer" (`test/plugin.test.ts`)
- BM8: "the app's git: a list of workspaces that doesn't end or can't be read gives no session, and the answer says so"
  (`test/app-git.test.ts`)
- S11: "S11: Revoke in the panel also holds for a process whose start was still being prepared, whatever had ended its
  session before", "S11: Revoke in the panel also holds for a process that got no session before, as its time was up, and
  whose project was known only after the press" (`test/rejected-sessions.test.ts`)
- Q1 and Q5 (`test/queue-store.test.ts`, `test/queue-rules.test.ts`, `test/queue-store.properties.test.ts`)
- Q19 (`test/queue-status.test.ts`, `test/queue-planner.test.ts`)
- Q10 and Q11 (`test/queue-start.test.ts`, `test/queue-start.properties.test.ts`)
