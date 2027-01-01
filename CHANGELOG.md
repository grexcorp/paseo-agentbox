# Changelog

## 1.2.0

It needs **Paseo 0.23.0 or later**, as 1.1.0 does.

### Before you update

- **Each open chat reads its prompt without the cache once** after the update, as what agents are told about their box is
  now the same text for every agent. After that a changed service or route no longer costs a chat its cache; only a
  project's first message route, or allowing it schedules, still does once
  ([Messages](docs/messages.md#what-agents-are-told)).
- **Close open terminals first.** A shell left in a box from before the update keeps the box in use, so its update waits:
  press *Force Update…* once there, which ends what runs in the box.
- **Going back to 1.1.0** works, but it doesn't know the languages below: their images then stay on the disk until you remove
  them, and the first changed setting of the boxes forgets the choice ([Setup](docs/setup.md#box-languages), under *Old
  box images*).

### New

- **Languages for the boxes.** *Languages* in the settings of the *Boxes* tab brings the tools and the language server of
  TypeScript and JavaScript, Python, Go, Rust or C# into the boxes, and Claude Code looks code up through it instead of only
  searching the text. In a small test of ours, tasks that ask for every place where something is used cost 28 % less that
  way and took about 7 seconds longer; the answers were right either way. Codex gets the tools only. Nothing is chosen at
  first; all five take about 4 GB of disk space, once for all boxes ([Setup](docs/setup.md#box-languages)).
- **Force Update…** ends what holds up a box's update and updates it. A box that waits now says what it waits for: the
  programs still running in it, each with its start time.
- **Renew Session in the project's sheet,** right where its services are chosen. It reads the service list from Infisical
  anew first.

### Better

- **A service added to a project reaches resting agents by itself,** once no other agent of their workspace works, and an
  agent at work once its turn has ended. Before, only the next start got it.
- **The Boxes tab keeps showing the boxes while their image is built,** instead of *Box state unknown*.
- **"Ran out of memory" says when it was first seen,** so an old incident no longer looks new.

### Fixed

- **A Claude chat of a box could not go on once Paseo had closed it,** after a restart or reload of Paseo or an hour at rest:
  every message was refused with "EACCES: permission denied", as newer versions of Claude Code close the folder of their
  chats at each start. The box opens it again now, also for chats closed before this update, and is started for that when it
  stands still. In the rare case that the message is still refused, send it again ([Limits](docs/limits.md)). Box mode was not
  affected.
- **A restart of Paseo left the shells of open terminals running in the boxes,** so such a box counted as in use and its
  update waited for good. Those of terminals opened from this version on end with the restart.
- **A box whose preview port another program took** could not come up again without losing its sign-in and chats. *Set Up
  Again…* and *Create Box* now give it the next free port, say the new address and keep the rest.
- **A failed build of your own Containerfile left its layers on the disk,** and so did a good one with several stages. Neither
  does now. What earlier ones left goes with `podman image prune`, which also removes your own images without a name.
- **A scheduled run that answered "silent"** was archived while something of it still ran in the background, and one that had
  reported something could be archived because its last turn was silent.
- **Connections offer *Undo*** also when a change was saved but the answer got lost.
- **A chat no longer stays on "Waits for a Claude account"** once the gateway or every account is gone: it says *Needs you*
  and can be closed.
- **A Git address holds with and without `.git`,** whichever you entered.
- **Revoke holds for an agent that was just starting.** Pressed in that moment, it could be undone by the plugin itself,
  which gave the agent a new session.
- **Reopen Now** on a Claude account reopens only the agents its row counts.
- **Automatic snapshots** no longer skip a round when the list of boxes could not be read.

Update with `paseo plugin update agentbox`; in box mode run
`~/.local/lib/paseo-box/box-mode/setup.sh update` instead ([what it does](docs/setup.md#box-mode-update)). Your boxes then
show *Update available*, as each version has its own box image, and go on as they are until you update them.

## 1.2.0-rc.2

What has changed since 1.2.0-rc.1 (below, with what else comes with 1.2.0), found by its test on a real host. It needs
**Paseo 0.23.0 or later** too.

### Before you update

- **A chat's cache:** a project's first message route, or allowing it schedules, still costs each of its open chats the cache
  once; further routes don't ([Messages](docs/messages.md#what-agents-are-told)).

### Fixed

- **A Claude chat of a box could not go on once Paseo had closed it,** after a restart or reload of Paseo or an hour at rest:
  every message was refused with "EACCES: permission denied", as newer versions of Claude Code close the folder of their
  chats at each start. The box opens it again now, also for chats closed before this update, and is started for that when it
  stands still. In the rare case that the message is still refused, send it again ([Limits](docs/limits.md)). Box mode was not
  affected.
- **A restart of Paseo left the shells of open terminals running in the boxes,** so such a box counted as in use and its
  update waited for good. They now end with the restart, with the programs started in them.
- **Force Update… could say that a box no longer waits although it did,** when it was pressed just as the plugin tried the
  box again by itself. The press counts now: it ends what that try finds, and nothing if the update goes through without it.
- **`setup.sh update` names the right button** at its end: *Update…* in the *Boxes* tab, not *Set Up Again*.

Install it with `paseo plugin update agentbox --version 1.2.0-rc.2`; in box mode run
`~/.local/lib/paseo-box/box-mode/setup.sh update --version 1.2.0-rc.2` instead
([what it does](docs/setup.md#box-mode-update)). Your boxes then show *Update available* and go on as they are until you
update them.

## 1.2.0-rc.1

A prerelease to try what comes with 1.2.0. It needs **Paseo 0.23.0 or later**, as 1.1.0 does.

### Before you update

- **Each open chat reads its prompt without the cache once** after the update, as what agents are told about their box is
  now the same text for every agent. After that a changed service or route no longer costs a chat its cache.
- **Going back to 1.1.0** works, but it doesn't know the languages below: their images then stay on the disk until you remove
  them, and the first changed setting of the boxes forgets the choice ([Setup](docs/setup.md#box-languages), under *Old
  box images*).

### New

- **Languages for the boxes.** *Languages* in the settings of the *Boxes* tab brings the tools and the language server of
  TypeScript and JavaScript, Python, Go, Rust or C# into the boxes, and Claude Code looks code up through it instead of only
  searching the text. In a small test of ours, tasks that ask for every place where something is used cost 28 % less that
  way and took about 7 seconds longer; the answers were right either way. Codex gets the tools only. Nothing is chosen at
  first; all five take about 4 GB of disk space, once for all boxes ([Setup](docs/setup.md#box-languages)).
- **Force Update…** ends what holds up a box's update and updates it. A box that waits now says what it waits for: the
  programs still running in it, each with its start time.
- **Renew Session in the project's sheet,** right where its services are chosen. It reads the service list from Infisical
  anew first.

### Better

- **A service added to a project reaches resting agents by itself,** an agent at work once its turn has ended. Before, only
  the next start got it.
- **The Boxes tab keeps showing the boxes while their image is built,** instead of *Box state unknown*.
- **"Ran out of memory" says when it was first seen,** so an old incident no longer looks new.

### Fixed

- **A box whose preview port another program took** could not come up again without losing its sign-in and chats. *Set Up
  Again…* and *Create Box* now give it the next free port, say the new address and keep the rest.
- **A failed build of your own Containerfile left its layers on the disk,** and so did a good one with several stages. Neither
  does now. What earlier ones left goes with `podman image prune`, which also removes your own images without a name.
- **A scheduled run that answered "silent"** was archived while something of it still ran in the background, and one that had
  reported something could be archived because its last turn was silent.
- **Connections offer *Undo*** also when a change was saved but the answer got lost.
- **A chat no longer stays on "Waits for a Claude account"** once the gateway or every account is gone: it says *Needs you*
  and can be closed.
- **A Git address holds with and without `.git`,** whichever you entered.
- **Revoke holds for an agent that was just starting.** Pressed in that moment, it could be undone by the plugin itself,
  which gave the agent a new session.
- **Reopen Now** on a Claude account reopens only the agents its row counts.
- **Automatic snapshots** no longer skip a round when the list of boxes could not be read.

Install it with `paseo plugin update agentbox --version 1.2.0-rc.1`; in box mode run
`~/.local/lib/paseo-box/box-mode/setup.sh update --version 1.2.0-rc.1` instead
([what it does](docs/setup.md#box-mode-update)). Your boxes then show *Update available* and go on as they are until you
update them.

## 1.1.0

It needs **Paseo 0.23.0 or later**: update Paseo first, then the plugin. Don't go back to an earlier Paseo afterwards, as
0.23.0 moves your workspaces and chats into a file older ones don't read ([Limits](docs/limits.md)).

### Before you update

- **Boxes stop by themselves now:** a box without an agent, a terminal or a service for 24 hours is stopped, with
  whatever still runs in it, such as a server left in the background, and the next agent or terminal starts it again. Its
  files, chats and preview addresses stay. *Stop idle boxes* at the end of the *Boxes* tab sets other hours or *Off*,
  *Keep Running* leaves one box out. If you changed any setting of the boxes since 1.0.2, *Stop idle boxes* stays as it
  was: *Off*, unless you chose hours.
- **A proxy or gateway at `localhost` is refused,** as no box reaches it: the form says so at the field. **If your proxy
  stands there, services stop working, and if your gateway does, the Claude accounts, until you enter an address the
  boxes reach** ([Setup](docs/setup.md#in-infisical-and-paseo)). Without the proxy a start goes on without services, or
  is refused if you chose *Refuse the start*.
- **A project with a whole bundle gets the SSH servers in it too,** which were left out until now. If it shouldn't, switch
  them off in the project's sheet.

### New

- **Box mode is set up from the app.** *Box mode* at the end of the *Boxes* tab leads through it in five steps, shows what
  each one found on your computer, copies the commands with your folders in them, and leads back the same way
  ([Setup](docs/setup.md#box-mode-set-up-from-the-app)).
- **A setup that says what to do next.** What keeps agents from starting comes first, and a refused start names that step
  where only one is left. *Turn Off…* turns off Paseo's agent tools, *Enter Name…* takes the name for commits, the command
  that installs Podman can be copied, *Messages* offers a port and makes its secret, and the form for Agent Vault says
  where Infisical has each value. An address of Infisical, pasted, fills in the URL and the project ID. *Not Needed* puts
  Agent Vault away.
- **Sign in and take back.** A new box shows how to sign in to Claude Code and Codex. *Create Box…* says that the project's
  files will belong to the box, and *Take Project Back…* makes them yours again
  ([Setup](docs/setup.md#take-a-project-back)).
- **The *Queue* tab** starts one chat after another in a project, as soon as the computer has the memory and the Claude
  account has room. A new entry waits for the one above it until you press *Merged* or *Done* there, or doesn't wait if
  you say so. It needs box mode and Claude accounts with a gateway, only you can fill it, and it is off until you turn it
  on ([Reference](docs/reference.md#the-queue-tab)).
- **An agent gets another Claude account without a reload of its chat.** *Reopen Now*, or a switch at a limit, takes about
  2 seconds, and the chat stays open. Behind a gateway a conversation now stays cached for an hour, as with a login of your
  own, so going on after a pause uses up far less of the limits. The gateway has to pass on the header `anthropic-beta`
  ([Claude accounts](docs/claude-accounts.md#built-in-boxes)).
- **SSH services of Agent Vault** can be assigned to a project like any other service. An agent runs commands on the server
  with `infisical agent-vault connect <name>` and never sees the password or key. The box needs Infisical's CLI and
  `ssh`, which the plugin's image doesn't have, and an `https://` proxy an address of its own for it
  ([Setup](docs/setup.md#ssh-services)).
- **One sheet per project.** A press on a project in *Boxes*, *Agent Vault* or *Claude accounts*, or *Change…* on the
  *Connections* page, opens the same sheet: its box, its Claude account, its services, whom it may message and the
  schedules its agents may set up.
- **Connections can be changed on their own page.** A cross or a switch takes or gives one connection, and *Undo* takes
  the last change back.
- **Files of a box:** upload whole folders, several at once, and download several files together. An upload goes on after
  the connection was lost, at the same part, for about an hour; the page has to stay open. The *Box files* tab shows the
  files in a workspace, beside Paseo's own *Files* and *Changes* ([Reference](docs/reference.md#the-files-of-a-box)).
- **At a glance.** The *Overview* begins with the *Connections* page and with what this computer and its boxes use, live.

### Better

- **The settings page fits Paseo 0.23.0.** With several hosts connected the rows had no space at their sides and the
  last tabs were cut off. Every tab is in sight at any width now, each host is one row at first and opens with a press,
  and Paseo's search finds every tab.
- **Resources says *Not connected*** for a host that is off, instead of *Connecting…* without end.
- **Agents that wait for a Claude account** go on at once when you change what they wait for, and take the next account
  when the one they wait for is refused. Every switch of an account is listed, and an account is checked as soon as you
  list it.
- **Preview on Other Devices…** says what its command does, who can then open the preview and how to end it.
- **A compressed archive says what it leaves out,** such as sockets.
- **Box mode is ready for Paseo's next release,** which keeps compiled code in a folder the boxes' user can write: neither
  the daemon nor `paseo` runs any from there ([Security](docs/security.md#box-mode-the-daemons-module-search)).
- **The docs were read through** for what was missing, wrong or hard to follow.

### Fixed

- **With Paseo 0.23.0 messages between agents and the schedules they set up work again,** and in box mode so do *Push*,
  *Fetch*, *Sync*, *Pull* with rebase and the removal of a worktree with a submodule.
- **An agent that started without services gets them** once its project has some, and the panel says so while it can't.
  After *Revoke* it stays without.
- **A box made before Agent Vault was connected** reached no service, and nothing said so. The *Boxes* tab and the
  *Overview* now name such boxes; *Set Up Again…* gives them the proxy's certificate.
- **Agents no longer wait in vain for the answer to a message.** It comes by itself, and their instructions say so now.
- **Creating, setting up again, updating or deleting a box** that is cut off at any step no longer leaves it stuck.
- **Stored credentials:** what a cut-off *Store* leaves is deleted, and replacing a pair your settings name through a link
  ends the sessions of the old one. Credential files on a network drive that doesn't answer no longer hold up everything
  else.
- **Update All** goes on with the boxes that are left when Paseo restarted in the middle and an agent started first.
- **Box mode: Fetch and Push** work with every remote name Git allows, such as `me@fork`.
- **The documented command for files with hard links** wrote to a name an agent could have left a link at. Use the new one
  ([Setup](docs/setup.md#box-mode-hand-over-the-folders)).

A message to a huge old chat may still show *No response to send_agent_message_request after 150000ms*. It arrives all the
same, so don't send it again ([why](docs/limits.md#huge-old-chats)).

Update with `paseo plugin update agentbox`; in box mode run
`~/.local/lib/paseo-box/box-mode/setup.sh update` instead ([what it does](docs/setup.md#box-mode-update)). Your boxes then
show *Update available*, as each version has its own box image, and go on as they are until you update them.

## 1.1.0-rc.3

What has changed since 1.1.0-rc.2 (below, with what else comes with 1.1.0). It needs **Paseo 0.23.0 or later** too.

**Boxes stop by themselves now:** a box without an agent, a terminal or a service for 24 hours is stopped, with whatever
still runs in it, such as a server left in the background, and the next agent or terminal starts it again. Its files,
chats and preview addresses stay. *Stop idle boxes* at the end of the *Boxes* tab sets other hours or *Off*, *Keep
Running* leaves one box out. If you changed any setting of the boxes since 1.0.2, *Stop idle boxes* stays as it was:
*Off*, unless you chose hours.

### New

- **Box mode is set up from the app.** *Box mode* at the end of the *Boxes* tab leads through it in five steps, shows what
  each one found on your computer, copies the commands with your folders in them, and leads back the same way
  ([Setup](docs/setup.md#box-mode-set-up-from-the-app)).
- **A setup that says what to do next.** What keeps agents from starting comes first, and a refused start names that
  step where only one is left. *Turn Off…* turns off Paseo's agent tools, *Enter Name…* takes the name for commits, the
  command that installs Podman can be copied, *Messages* offers a port and makes its secret, and the form for Agent
  Vault says where Infisical has each value. An address of Infisical, pasted, fills in the URL and the project ID. *Not
  Needed* puts Agent Vault away.
- **Sign in and take back.** A new box shows how to sign in to Claude Code and Codex. *Create Box…* says that the project's
  files will belong to the box, and *Take Project Back…* makes them yours again
  ([Setup](docs/setup.md#take-a-project-back)).
- **An agent gets another Claude account without a reload of its chat.** *Reopen Now*, or a switch at a limit, takes about
  2 seconds, and the chat stays open. Behind a gateway a conversation now stays cached for an hour, as with a login of your
  own, so going on after a pause uses up far less of the limits. The gateway has to pass on the header `anthropic-beta`
  ([Claude accounts](docs/claude-accounts.md#built-in-boxes)).
- **At a glance.** The *Overview* begins with the *Connections* page and with what this computer and its boxes use, live.
- **An upload goes on after the connection was lost,** at the same part, for about an hour. The page has to stay open
  ([Limits](docs/limits.md#files-of-a-box)).

### Better

- **A proxy or gateway at `localhost` is refused,** as no box reaches it: the form says so at the field. **If your proxy
  stands there, services stop working, and if your gateway does, the Claude accounts and the queue, until you enter an
  address the boxes reach** ([Setup](docs/setup.md#in-infisical-and-paseo)). Without the proxy a start goes on without
  services, or is refused if you chose *Refuse the start*.
- **With several hosts,** each is one row at first and opens with a press. Paseo's search finds every tab.
- **A Claude account is checked as soon as you list it,** not up to 10 minutes later.
- **The docs were read through** for what was missing, wrong or hard to follow.

### Fixed

- **An agent that started without services gets them** once its project has some, and the panel says so while it can't.
  After *Revoke* it stays without.
- **A box made before Agent Vault was connected** reached no service, and nothing said so. The *Boxes* tab and the
  *Overview* now name such boxes; *Set Up Again…* gives them the proxy's certificate.
- **Agents no longer wait in vain for the answer to a message.** It comes by itself, and their instructions say so now.
- **The documented command for files with hard links** wrote to a name an agent could have left a link at. Use the new one
  ([Setup](docs/setup.md#box-mode-hand-over-the-folders)).

Install it with `paseo plugin update agentbox --version 1.1.0-rc.3`; in box mode run
`~/.local/lib/paseo-box/box-mode/setup.sh update --version 1.1.0-rc.3` instead
([what it does](docs/setup.md#box-mode-update)). Your boxes then show *Update available* and go on as they are until you
update them.

## 1.1.0-rc.2

What has changed since 1.1.0-rc.1 (below, with what else comes with 1.1.0). It needs **Paseo 0.23.0 or later** too.

### New

- **SSH services of Agent Vault** can be assigned to a project like any other service. An agent runs commands on the server
  with `infisical agent-vault connect <name>` and never sees the password or key. The box needs Infisical's CLI and
  `ssh`, which the plugin's image doesn't have, and an `https://` proxy an address of its own for it
  ([Setup](docs/setup.md#ssh-services)). **A project with a whole bundle gets the SSH servers in it too,** which were left
  out until now: if it shouldn't, switch them off in the project's sheet.
- **Upload whole folders into a box,** several at once: *Upload Folder…* in *Files*, or drag them onto the list
  ([Reference](docs/reference.md#the-files-of-a-box)).
- **The *Box files* tab** shows the files of the project's box in a workspace, beside Paseo's own *Files* and *Changes*
  ([Reference](docs/reference.md#the-box-files-tab)).

### Better

- **Box mode is ready for Paseo's next release,** which keeps compiled code in a folder the boxes' user can write: neither
  the daemon nor `paseo` runs any from there ([Security](docs/security.md#box-mode-the-daemons-module-search)).

Install it with `paseo plugin update agentbox --version 1.1.0-rc.2`; in box mode run
`~/.local/lib/paseo-box/box-mode/setup.sh update --version 1.1.0-rc.2` instead
([what it does](docs/setup.md#box-mode-update)). Your boxes then show *Update available* and go on as they are until you
update them.

## 1.1.0-rc.1

A prerelease to try what comes with 1.1.0. It needs **Paseo 0.23.0 or later**: update Paseo first, then the plugin. Don't
go back to an earlier Paseo afterwards, as 0.23.0 moves your workspaces and chats into a file older ones don't read
([Limits](docs/limits.md)).

### New

- **The *Queue* tab** starts one chat after another in a project, as soon as the computer has the memory and the Claude
  account has room. A new entry waits for the one above it until you press *Merged* or *Done* there, or doesn't wait if
  you say so. It needs box mode and Claude accounts with a gateway, only you can fill it, and it is off until you turn it
  on ([Reference](docs/reference.md#the-queue-tab)).
- **One sheet per project.** A press on a project in *Boxes*, *Agent Vault* or *Claude accounts*, or *Change…* on the
  *Connections* page, opens the same sheet: its box, its Claude account, its services, whom it may message and the
  schedules its agents may set up.
- **Connections can be changed on their own page.** A cross or a switch takes or gives one connection, and *Undo* takes
  the last change back.
- **Download several files of a box at once.** Files you select in *Files* come to your computer together.

### Better

- **The settings page fits Paseo 0.23.0.** With several hosts connected the rows had no space at their sides and the
  last tabs were cut off. Every tab is in sight at any width now.
- **Resources says *Not connected*** for a host that is off, instead of *Connecting…* without end.
- **Agents that wait for a Claude account** go on at once when you change what they wait for, and take the next account
  when the one they wait for is refused. Every switch of an account is listed.
- **Preview on Other Devices…** says what its command does, who can then open the preview and how to end it.
- **A compressed archive says what it leaves out,** such as sockets.

### Fixed

- **With Paseo 0.23.0 messages between agents and the schedules they set up work again,** and in box mode so do *Push*,
  *Fetch*, *Sync*, *Pull* with rebase and the removal of a worktree with a submodule.
- **Creating, setting up again, updating or deleting a box** that is cut off at any step no longer leaves it stuck.
- **Stored credentials:** what a cut-off *Store* leaves is deleted, and replacing a pair your settings name through a link
  ends the sessions of the old one. Credential files on a network drive that doesn't answer no longer hold up everything
  else.
- **Update All** goes on with the boxes that are left when Paseo restarted in the middle and an agent started first.
- **Box mode: Fetch and Push** work with every remote name Git allows, such as `me@fork`.

A message to a huge old chat may still show *No response to send_agent_message_request after 150000ms*. It arrives all the
same, so don't send it again ([why](docs/limits.md#huge-old-chats)).

Install it with `paseo plugin update agentbox --version 1.1.0-rc.1`; in box mode run
`~/.local/lib/paseo-box/box-mode/setup.sh update --version 1.1.0-rc.1` instead
([what it does](docs/setup.md#box-mode-update)). Your boxes then show *Update available* and go on as they are until you
update them.

## 1.0.2

### New in the Boxes tab

- **Files of a box.** *Files* in the opened row of a running box opens its project folder, its worktrees and its home:
  upload, download, move, compress, rename and delete ([Reference](docs/reference.md#the-files-of-a-box)).
- **Snapshots.** A box can keep copies of its folders and chats, one an hour while something works in it, and bring back
  what you pick. Off until you turn it on ([Reference](docs/reference.md#the-snapshots-of-a-box)).
- **Memory per box.** You choose how much memory a box may use, for all or for one, also while it runs. Without a choice
  it stays at 6 GB. When memory ran out in a box, its row says so.
- **Restart and Force Stop.** An opened row has *Restart* beside *Stop*; where something still runs, *Force Stop…* and
  *Force Restart…* say what ends and what stays.
- **Stop idle boxes.** A box nothing runs in can be stopped after 1 to 24 hours; the next start brings it back. Off until
  you turn it on.
- **The *Resources* screen** shows live what each connected host and its running boxes use.
- **What listens at a preview.** An opened row says whether something listens at the box's preview address, and what to
  change if not. New boxes get preview ports from 27500 on, which the system hands to no other program, and take the
  next one when one is taken. Boxes that are there keep theirs.

### Claude accounts

- **You choose which Claude account comes next at a limit.** *Set Order…* under *At the limit* in the *Claude accounts*
  tab puts up to 10 accounts in order, for all projects or, in the row of a project with an account of its own, for that
  one alone. Without an order the
  plugin goes on choosing the account that lasts longest ([Automatic switching](docs/claude-accounts.md#automatic-switching)).
- **A project stays on the account it was moved to,** also without an order and once the first account has room again.
  Until now an agent went back by itself. The project's row says where it is and has a button that sends it back.
- **An agent goes on to the next account at once** when the one it was moved to is full too, and is never moved back
  within 30 minutes to one it just left.

If you go back to an earlier version and change the Claude accounts there, the order is lost; the accounts and the other
choices stay.

### Fixed

- **An agent keeps its services** when one is added, and gets a session that works at every start of its process. A chat
  that goes on with a process from before the plugin was loaded says so.
- **No box can list the files attached in Paseo,** outside box mode too. An agent opens only what it was given.
- **A box in use no longer holds up the updates of the others.**
- **A creation or deletion of a box that was cut off** no longer leaves a box in which no chat starts.
- **Box mode finds a way on and back** where the host changed since it was set up, or power was lost in the middle. It
  says that plugins from a Git source are not installed or updated there.
- **What the tabs say is up to date** after *Check Again* and after a save in another open app.
- **Box mode: the app's Git keeps to the project it runs in.** It reads no other project and none of the system's
  programs, reaches no network and no other process, signs no commit, and shows a changed submodule by its commits
  ([Security](docs/security.md#box-mode-paseos-own-git)). For this box mode now needs `setpriv` from util-linux 2.41 or
  later (`setpriv --version` shows yours) and a computer with x86_64 or arm64.
- **A box gets no mount of its own for a worktrees folder inside its project folder.** A box that has one starts nothing
  until you choose *Set Up Again…* in its row; its files and chats stay.

We recommend this update to everyone, above all in box mode. Update with `paseo plugin update agentbox`; in box mode run
`~/.local/lib/paseo-box/box-mode/setup.sh update` instead ([what it does](docs/setup.md#box-mode-update)). Your boxes then
show *Update available*, as each version has its own box image, and go on as they are until you update them.

## 1.0.1

- **Nothing is downloaded for the box image before you confirm it.** A box image that was already on the computer counted
  as your agreement to build new ones, so creating a box could download software without asking. Now only the dialog of
  *Build Image…* or *Set Up Box Mode…* counts, and your confirmation is saved. Until then *Update…*, *Update All…* and
  *Set Up Again…* open that dialog first ([Setup](docs/setup.md#image-build-allowed)).
- **The overview says more about box mode and updates:** how box mode patches Paseo and how to undo it, and which update
  actions load Agentbox and Paseo's CLI from npm.
- **Security holes can be reported privately**, through
  [GitHub's form](https://github.com/grexcorp/paseo-agentbox/security/advisories/new).

Update with `paseo plugin update agentbox`; in box mode run `~/.local/lib/paseo-box/box-mode/setup.sh update` instead
([what it does](docs/setup.md#box-mode-update)). Your boxes then show *Update available*, as each version has its own box
image, and go on as they are until you update them.

## 1.0.0

The first stable version of *Agentbox*, a [Paseo](https://paseo.sh) plugin. Coding agents install packages, run code and
use your accounts. Agentbox gives each project a box of its own for that, and lets its agents use services without
handing out the tokens.

### What it does

- **A box per project.** A project's agents, terminals and setup commands run in a container of their own, with rootless
  Podman, apart from your other projects. The *Boxes* tab names what is still missing on your computer and creates,
  starts, stops, updates and deletes the boxes.
- **Services without tokens in the box.** A proxy outside the box, Infisical Agent Vault, adds the real token on the way
  out. You choose per project which services its agents may use.
- **Boxes that stay up to date.** Update one box or all of them with a press, or let them update themselves every week
  (off unless you turn it on). A box in use waits, so no running agent is cut off.
- **Box mode, optional.** Without it, an agent can leave something in its project that Paseo then runs on your computer,
  outside the box. Box mode closes that way ([which setup fits you](docs/guide/which-setup.md)).
- **Messages between projects.** Off until you turn them on: an agent asks an agent of another project, only along
  routes you allow.
- **Scheduled runs that tidy up.** For the schedules you switch on and those agents set up, a run with nothing new is
  archived and a run with news sends you a push.
- **Several Claude accounts.** See how much of each account's limits is used, choose an account per project, and let
  agents move on when one is at its limit. This needs a gateway of your own.
- **The *Connections* page** shows for each project its box, its services, its Claude account and whom it may message.

### Get started

Run `paseo plugin install npm:paseo-agentbox` on the computer Paseo runs on, then open *Settings → Plugins → Agentbox* and
the tab *Boxes*: its *Setup* leads you through the rest. You need Paseo 0.22.4 or later, its app too, Claude Code or Codex,
and rootless Podman 4.2.0 or later on Linux ([all requirements](docs/setup.md#before-you-start-and-install)).

### Good to know

- **A project's files belong to its box** once the box is made: you no longer write them yourself, and files only their
  owner may read, such as an `.env`, are closed to you
  ([how to take a project back](docs/setup.md#take-a-project-back)). In box mode the same holds, but there you hand the
  folders over yourself, before the first box ([how](docs/setup.md#box-mode-hand-over-the-folders)).
- **A box is not a virtual machine:** it shares your computer's kernel. What separates projects, and what does not, stands
  in [Security](docs/security.md). The plugin has had no independent security audit.
- **Coming from *Agent Vault for Infisical*** (`paseo-infisical-agent-vault`): this is another plugin, which takes over
  no settings ([the steps](docs/setup.md#coming-from-the-old-plugin)).
- **License:** [MITNC-1.0](LICENSE), with terms like MIT's for everyone except Anthropic; not an open source license as
  the OSI defines it. Parts from Podman and Paseo stay under Apache-2.0 ([notices](THIRD_PARTY_NOTICES)).

### Changed since 1.0.0-rc.2

- **The daemon log says why Podman failed.** When the box list, an image build or an action of a box fails, its line has
  Podman's own reason beside the exit code, and for a build the step it failed at. For your own Containerfile the step and
  the exit code are all, as the output may hold a secret.
- **Old box images also go when Podman was busy.** With an own Containerfile, proxy CA or agent rules in box mode, short
  helper containers could stay behind that never started and kept an old image of over 1 GB. The plugin now removes its
  own ones that are older than an hour whenever it cleans up old images.
- **Nothing starts outside a box when Podman disappears.** When Podman was removed or updated while the plugin ran, an
  agent, terminal or command could start on the host for up to 30 seconds. Now each such start is refused at once.
- **A busy computer is no longer called an incomplete setup.** When Podman doesn't answer in time, for example during an
  image build, a start now says that Podman isn't answering right now and to try again in a minute. The next try asks
  Podman anew.

### Coming from a prerelease

- **Update** with `paseo plugin update agentbox`, also if you installed it with `@next`. In box mode run
  `~/.local/lib/paseo-box/box-mode/setup.sh update` instead, which also renews box mode's files
  ([what it does](docs/setup.md#box-mode-update)); it restarts Paseo, so running agents and terminals end.
- **Your boxes then show *Update available*,** as each version of the plugin has its own box image. *Update All…* builds it
  once and renews them; until then they go on as they are.
- **Helper containers a prerelease left behind** in box mode are not recognized; remove them once by hand.
  `podman ps --all --no-trunc --filter status=created --filter status=initialized` lists containers that never started:
  the plugin's have an image `localhost/paseo-agentbox-box` and a command that begins with `-c`. Remove each with
  `podman rm <id>`; the old images then go with the next clean-up.

## 1.0.0-rc.2

The second prerelease: boxes can be updated from the app, one or all, and by themselves every week.

- **Update one box, or all of them at once.** *Update…* in a box's row renews everything in it, and *Update All…* at
  the head of the list does it for every box from one new image. Your work is never cut off: a box in use waits, also over a
  restart of Paseo, and is updated once nothing runs in it. The *Boxes* tab says how far it is, what waits and why an
  update failed.
- **Boxes can update themselves every week.** Set *Update boxes automatically* in the *Boxes* tab to *Weekly*: every
  Sunday night one new image is downloaded and built, and all boxes are updated from it. It is off unless you turn it on.
- **Set Up Again keeps your old box until the new one runs.** If the new one can't start, for example because a preview
  port is taken, the old one comes back as it was, and the tab still says why. A box you had stopped stays stopped.
- **You can work in a box while its new image is built.** Set Up Again closes the box only for the seconds of the swap, and
  an agent or terminal you start then waits for the new box. If something runs in the box when the image is ready, the
  box stays as it is and the tab says it is still in use.
- **Update available is right after every build.** A box shows it when it doesn't run the newest box image, not only after an
  update of the plugin.
- **Update available also when Claude Code or Codex has a new version.** Once you agreed to the image build, the plugin asks
  npm (`registry.npmjs.org`) before each build and at most once a day besides, and sends only the names of the two packages.
- **Old box images are removed** once no box uses them, so builds no longer fill the disk.
- **A new box image is ready when its build is done.** Its first box no longer blocks Podman for minutes, and other
  boxes' actions no longer fail as timed out because of it.
- **Box mode works when another user of the host owns Podman's folder in `/tmp`.** Podman now gets the daemon's own
  temporary folder; before, the *Boxes* tab could not read the boxes there.

### Good to know

- **Your boxes show *Update available* after this update,** as each version of the plugin has its own box image. *Update
  All…* builds it once and renews them; until then they go on as they are.

## 1.0.0-rc.1

The first version of *Agentbox*, as a prerelease to try out: a [Paseo](https://paseo.sh) plugin that gives each project
a box of its own for its coding agents, and services without handing out the tokens.

### What it does

- **A box per project.** A project's agents, terminals and setup commands run in a container of their own, with rootless
  Podman. The *Boxes* tab names what is still missing on your computer and creates, starts, stops and deletes the boxes.
- **Services without tokens in the box.** A proxy outside the box, Infisical Agent Vault, adds the real token on the way
  out. You choose per project which services its agents may use.
- **Box mode, optional.** It also shuts Paseo itself off from what your projects bring along
  ([which setup fits you](docs/guide/which-setup.md)).
- **Messages between projects.** Off until you turn them on: an agent asks an agent of another project, only along
  routes you allow.
- **Scheduled runs that tidy up.** For the schedules you switch on and those agents set up, a run with nothing new is
  archived and a run with news sends you a push.
- **Several Claude accounts.** See how much of each account's limits is used, choose an account per project, and let
  agents move on when one is at its limit. This needs a gateway of your own.
- **The *Connections* page** shows for each project its box, its services, its Claude account and whom it may message.

### Good to know

- **Install the prerelease** with `paseo plugin install npm:paseo-agentbox@next`. Without `@next` you don't get it.
- **What you need:** Paseo 0.22.4 or later, its app too, and rootless Podman on Linux. The rest of the list is in
  [Setup](docs/setup.md#before-you-start-and-install).
- **A project's files belong to its box** once the box is made: you no longer write them yourself, and files only their
  owner may read, such as an `.env`, are closed to you
  ([how to take a project back](docs/setup.md#take-a-project-back)). In box mode the same holds, but there you hand the
  folders over yourself, before the first box ([how](docs/setup.md#box-mode-hand-over-the-folders)).
- **Preview addresses:** a box has one, and you can set up to five in the *Boxes* tab. The number holds for new boxes,
  and for a box you already have after *Set Up Again*.
- **A proxy CA file of your own** may hold only certificates, comment lines that begin with `#` and empty lines. With
  other text in it, such as the output of `openssl x509 -text`, a box gets no CA, and the daemon log says so. The CA the
  plugin fetches from the proxy itself is not affected.
- **Boxes from a test version before this one** need *Set Up Again* once if you set a proxy CA file of your own: until
  then they can read everything in that file, not only its certificates. Files such a box got through hard links stay
  shared with it even after that ([how to find them](docs/security.md#box-overview-and-actions)).
- **Coming from *Agent Vault for Infisical*** (`paseo-infisical-agent-vault`): this is another plugin, which takes over
  no settings ([the steps](docs/setup.md#coming-from-the-old-plugin)).
- **License:** [MITNC-1.0](LICENSE), with terms like MIT's for everyone except Anthropic; not an open source license as
  the OSI defines it. Parts from Podman and Paseo stay under Apache-2.0 ([notices](THIRD_PARTY_NOTICES)).
