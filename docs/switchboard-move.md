# Moving from Switchboard

This plugin replaces the Switchboard plugin ([Messages and scheduled runs](messages.md)). On a host where Switchboard
runs, its job moves here in a few steps on the *Messages* tab, without a gap for your agents and with a way back. On
a host without Switchboard there is nothing to move: the plugin does the job from the start.

## What holds during the move

- **Never both at once.** Only one plugin does the job at a time; otherwise runs would get two pushes and agents two
  sets of instructions. The listen port is the lock: this plugin does the job only once Switchboard's port is its
  own ([Limits](limits.md#messages-and-scheduled-runs); how it waits: invariant TK4).
- **Nothing in Switchboard changes.** The takeover only reads Switchboard's settings file and keys; it writes,
  renames and deletes nothing of Switchboard's ([Security](security.md#taking-over-from-switchboard)).
- **Agents keep working.** The secret, the variable `SWITCHBOARD_BADGE`, the headers and the address for agents stay
  the same, so badges, open threads (their replies and archive when done), agent schedules and the record of each
  handled run keep counting. No agent needs a restart; one that opens during the move gets the same badge from
  either plugin. Neither plugin knows how many replies the other sent on a thread, so a thread open during the move
  can get up to 5 replies beyond its limit from this plugin, plus whatever Switchboard allowed
  ([Security](security.md#messages-listener)).
- **Installing and switching are separate.** After this plugin is installed or updated, the job stays with
  Switchboard, so the update can go live while Switchboard keeps working, and you switch later at a quiet moment.

## The steps

1. **Install or update this plugin.** Every tab of the job says *Switchboard still does this job* and changes nothing.
2. **Copy.** On the *Messages* tab, press *Take Over From Switchboard*. It reads Switchboard's settings (the schedules
   it tidies up and their push, the routes, each project's rules, the listener and the push language) and its keys
   (the secret and the hash of the service token), and shows what it copied: schedules, routes, projects with
   schedules set by agents, settings for receiving. Look them over in *Scheduled runs* and *Connections*.
   Switchboard keeps working until you switch; *Copy Again* copies anew (after a switch back too, see [The way
   back](#the-way-back)). If the copy
   could not be saved (the app was closed, or saving failed), the tab says *The copy was not saved* and offers *Copy
   Again*.
3. **Switch.** Press *Switch to Agent Vault*. With messages on and a listen address and port set, the tab says
   *Waiting for Switchboard to stop*: Switchboard still holds the port, and this plugin does nothing of the job yet.
4. **Turn Switchboard off** in Paseo's plugin list: deactivate it, do not remove it. Removing it deletes its
   settings, which are your way back. Its stop closes its listener, and this plugin takes over at its next try of
   the port (invariant TK4). A request that comes in that moment gets an error from Agent
   Vault's proxy; the agent can send it again.
5. **Check.** The *Messages* tab says *Agent Vault does this job* and its checklist is done; a message along a route
   arrives, and a silent run is archived.

Without messages between projects (no listen port), there is no lock: *Switch to Agent Vault* takes effect at once.
Turn Switchboard off right before it, so that the two never work at the same time. A run that ends in between stays
open without a push; nothing is archived wrongly.

## The way back

*Switch Back to Switchboard* (under *More* of the *Messages* tab's card once the job is here, or while the tab waits
for Switchboard) gives the job back: this plugin frees the port and does none of the job. Then turn Switchboard on
again in Paseo's plugin list; it uses its own files, which nothing changed. What you changed here since the copy is
not in Switchboard: the tab names it (the schedules, routes and project rules, then and now), so you can make those
changes there again. You can switch again later; *Switch to Agent Vault* stays offered, and so does *Copy Again*,
which takes Switchboard's keys over anew and replaces every setting here with Switchboard's, not only the changes
the tab names. While the tab names such changes, *Copy Again* asks first and does that only once you confirm;
*Cancel* changes nothing.

When this plugin cannot use its keys (*Agent Vault can't use its keys*), it does none of the job; switch back, then
take Switchboard's keys over again with *Copy Again* ([Reference](reference.md#files-the-plugin-keeps)).

Going back to an older version of this plugin (before Switchboard moved in) also works: it ignores the messages
settings, and Switchboard does the job once you turn it on again. It takes back everything else of the newer version
too, so the way back on the tab is the usual one.

## Removing Switchboard

Keep Switchboard installed, turned off, until you are sure you do not need the way back, for example for a week.
Removing it deletes its settings for good. Its folder `$PASEO_HOME/plugin-data/switchboard` (its secret and token hash)
stays after that; this plugin has its own copy, so delete the folder by hand once you no longer need it. A leftover
folder only matters on a host where the job was never switched here ([Limits](limits.md#messages-and-scheduled-runs)).
Once Switchboard is removed, the way back is only a new install of it with empty settings, which is why removing comes
last.
