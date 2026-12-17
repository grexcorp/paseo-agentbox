# Limits

- Only `http` and `mcp` services are listed.
- The plugin reads at most `MAX_CATALOG` services of the catalog (`shared/rpc.ts`, which says what reading that many
  takes of Infisical's [read limit](infisical-api.md); real catalogs hold tens). The count is Infisical's, other kinds
  of services included. A catalog that lists more is not read at all: the panel shows the read's error with the
  count, and once the last list read is a minute old, new sessions fail until the host's identity is granted fewer
  services.
- Two services with an identical host pattern entry (`host:port`, port 443 when omitted) cannot share a
  session. The settings and the panel do not let you switch on the second single service and say why, also when
  another window assigned the first one meanwhile. A service that a whole bundle brings in is left out when it
  shares a host with a service already assigned, also when it joins the bundle later; the bundle and the panel
  name it.
- A session holds at most 50 services, and an assignment at most 50 entries; a whole bundle counts as one.
- Whole bundles are matched by name: after renaming a bundle in Infisical, switch it on again under its new name.
- Assignments with whole bundles need this version or later. Switch bundles off before going back to an older
  version, or its settings check rejects the document.
- Assigned services and bundles that are no longer granted are left out of new sessions and listed in the panel.
- A plugin reload or daemon restart ends all sessions. Paseo then reopens running agents before their next
  prompt with a new session; a running step is not interrupted.
- The plugin sets `http.<address>.sslCAInfo` for Git, not `http.proxySSLCAInfo`. An `https://` proxy therefore
  needs a certificate the agent's system already trusts.
- The host ID is the machine name plus a hash of the Paseo home's path. Two daemons on machines with the same
  name and the same Paseo home path get the same ID, so each one's start revokes the other's sessions as
  leftovers. Give such machines different names.
- Paseo reports an untrusted workspace after creating it (`workspace.create.after`) and does not wait for
  plugins. A launch that comes right with the creation can start before the mark is recorded and get a session.
- The fetched proxy CA is kept in one file. After the proxy URL changes, agents started before keep that path,
  which then holds the new proxy's CA; restart them. The connection test stores the CA it fetched from the
  saved proxy URL, also before the plugin has applied that URL.
- Claude accounts: a limit is seen only after an agent's turn has failed, subagents' limits are not seen on their
  own, the first answer after a move takes longer, and each check starts an idle account's 5-hour window. See
  [Claude accounts](claude-accounts.md#what-is-not-reliable).

## Messages and scheduled runs

- This plugin replaces Switchboard: do not install Switchboard on a host where this plugin runs, and where Switchboard
  was there first, move its job here and remove it after the check ([Moving from Switchboard](switchboard-move.md)).
- Whether Switchboard is on the host is checked once at each start: its settings file
  (`$PASEO_HOME/plugin-settings/switchboard/switchboard.json`) or its own folder (`$PASEO_HOME/plugin-data/switchboard`).
  On a new host without either, the job of messages and scheduled runs is this plugin's from the start. A Switchboard
  installed later is not seen before the next start, and not at all once a change was saved here, since that keeps
  the job here: both plugins would then do it.
- While messages are on with a listen address and port set, the plugin does the job only once that port is its own:
  while another program holds it, none of the job is done, tidying up scheduled runs included, and the *Messages* tab
  says so.
- Right after a start, until that check is done, the job counts as Switchboard's: for that moment no run is tidied up,
  no agent gets a badge and the listener waits.
- A folder the daemon cannot look at (for example below a folder the daemon's user may not enter) counts as
  Switchboard on the host: until the next start, the job stays Switchboard's wherever the messages settings do not
  say where it is, and the log says why.
- A leftover `plugin-data/switchboard` folder, also an empty one, counts as Switchboard: the *Messages* tab then
  offers only *Take Over From Switchboard*, which says that nothing was found to take over, and no *Turn On*. Once
  Switchboard is removed and its keys are no longer needed (they are this plugin's after the takeover), delete the
  folder and restart the daemon.
- Each scheduled run is handled at most once, also across restarts; right before each step (the push, the archive
  of the run, the archive of its workspace) the run is read again, and when anything changed or Paseo does not answer
  in time the step is not taken and the log says why. Paseo has no lock, so two short windows remain: a change made
  after that last read (a schedule switched off, a reply sent to the run) is not seen, and an agent that starts in a
  run's workspace right before the workspace is archived is not seen.
- Paseo's *Archive on finish* of a schedule cannot be read by a plugin. While it is on, Paseo archives every run
  itself, also a report, and no push comes; the *Scheduled runs* tab asks about it once Paseo archived a run before
  this plugin read it.
- A reply waiting behind a running turn of the agent that sent the message reopens that agent if it was archived
  meanwhile.
- A create of an agent schedule whose outcome is unclear (no answer in time) counts toward the project's cap for two
  of the CLI's time limits, then only once Paseo's list shows it. A project can therefore go over its cap until the
  list shows the schedule: when Paseo carries out a create after that time, and when one is under way while the
  plugin restarts.
- Rarely, an agent a message started stays open in the target project: when the plugin stops while it handles the
  message, or when Paseo refuses to archive it (the log says so). Whether it can still reply, its thread record
  decides (invariant SX7); archive it by hand.
