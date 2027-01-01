# Recommended hardening

The plugin is no sandbox: it runs inside the Paseo daemon, as the daemon user ([Security](security.md#separation)).
This page says what you get for free, what is simple to add, and what a fully hardened host looks like, in three
steps. Each step and each topic has a fixed anchor (such as `#simple-host-identity`) that stays when a heading is
reworded, so other pages and checklists can point to it.

<a id="standard"></a>

## Standard: what the plugin does on its own

Nothing to set up. Each item links to the page that explains it.

<a id="standard-program-check"></a>

### Every program checked before it starts

Before each run the plugin checks who can change the program it starts: `podman`
([Security](security.md#box-check)) and `paseo`, both of which it looks up on the daemon's `PATH` itself
([Security](security.md#paseo-cli-check)), and every folder of the `PATH` each of them gets, where `paseo` finds
its `node`. A program another user could swap is not started.

**To put it right.** The daemon log names the folder or the program and why, such as `paseo cli: /home/<user>/.local is
writable by group or others`. Take that right away with `chmod go-w <folder>`; the next check passes, without a restart.
So that new folders stay closed: [umask 002](setup.md#umask-002).

<a id="standard-no-program-from-settings"></a>

### No program named by a setting

`podman` and `paseo` come only from the daemon's `PATH`; no setting a
connected app can change names a program ([Podman](security.md#box-start),
[Paseo CLI](security.md#paseo-cli-start)).

<a id="standard-environment-allowlist"></a>

### Only the variables a program needs

`podman` and `paseo` get a short list of the daemon's variables, never a token, credential path or proxy
variable of this plugin ([Podman](security.md#box-start), [Paseo CLI](security.md#paseo-cli-start)).

<a id="standard-no-shell"></a>

### No shell

`podman` and `paseo` run without a shell, in the folder `/`, with arguments only from the plugin's own builders
([Podman](security.md#box-arguments), [Paseo CLI](security.md#paseo-cli-arguments)). Where the plugin runs a shell, its
script is a fixed text of the plugin's; the one shell that reads your own files is the
[login shell](security.md#login-shell) the setup asks for its `PATH`, before box mode is set up.

<a id="standard-output-kept-out"></a>

### A program's output stays out of logs and answers

What Podman prints for a box action and what the Paseo CLI prints reaches no answer ([Podman](security.md#box-output),
[Paseo CLI](security.md#paseo-cli-arguments)); only why a box action failed goes into the daemon log. Three things of a
box do reach the app: Git's own words when the app pulls or pushes in box mode, what the [*Files*
screen](security.md#box-files) shows and downloads, and the numbers and worktree names of a box's
[snapshots](security.md#box-snapshots).

<a id="standard-one-log-line-per-value"></a>

### One log line per value

A value from outside cannot add a line to the daemon log that looks like the plugin's
([Security](security.md#log-lines)).

<a id="standard-typed-name"></a>

### The typed name before deleting data

*Delete Box and Chats* unlocks only once the box name is typed; it guards against slips, not against anyone
([Security](security.md#box-delete)).

<a id="standard-claude-accounts"></a>

### No Claude token in the plugin

([Security](security.md#claude-accounts))

<a id="standard-messages-listener"></a>

### The messages listener on one chosen address

([Security](security.md#messages-listener))

<a id="standard-paseo-git"></a>

### Paseo's own Git

In box mode every `git` Paseo starts runs through the plugin's git wrapper, under Landlock: nothing a box writes into a
repository's configuration runs on the host, and Git reads and writes only the repository of the folder it runs in,
never another project, a box home or `PASEO_HOME`. Fetch, pull and push from the app run in the project's box instead
([Security](security.md#box-mode-paseos-own-git)). Outside box mode, [Paseo's own Git on the host](#hardened-paseo-git)
says what a hardened host does.

The topics from here on are what the plugin needs of the host before it starts anything. *Setup* in the *Boxes* tab
checks each; a step whose button is *Show How* leads to its topic here. While a check that closes starts is red, every
start answers that setup is not complete, where to look and, where only one step closes starts, which
([Setup](setup.md#setup-checklist)); while only the [first build of the box image](#standard-box-image) is open, it
names *Build Image* instead; while Podman only doesn't answer in time, it says that.

<a id="standard-paseo-wrap"></a>

### Paseo applies the launch wrap

Every start goes behind the plugin's wrap (the plugin's own starter), and only a provider
whose entry in Paseo's provider list says it applies a launch wrap does so. The checklist reads that list rather than a
version number; a provider that cannot apply the wrap closes every start until Paseo is updated or the provider is
turned off ([Limits](limits.md#paseo-version-checked)).

**To put it right.** By what the step asks for:

- *Update Paseo*: one of its enabled providers cannot apply the wrap. Update Paseo, or turn that provider off.
- *Install Claude Code or Codex*: on this computer, so that `claude` or `codex` is on the daemon's `PATH`, also when
  agents run in boxes. Then refresh Paseo's providers or restart the daemon ([Setup](setup.md#setup-checklist)).
- *Turn off Paseo's other providers*: box mode runs only Claude and Codex. Its setup turned the others off, so one was
  turned on again since, or another plugin brings it along: turn it off, or remove that plugin.

A provider goes off under *Providers* in the host's settings in Paseo, or in the daemon's `config.json`, then with a
restart of the daemon:

```json
{ "agents": { "providers": { "pi": { "enabled": false } } } }
```

<a id="standard-rootless-podman"></a>

### Rootless Podman

Built-in boxes run in rootless Podman, 4.2.0 or later, found on the daemon's `PATH`
([Setup](setup.md#built-in-boxes)). A host where Podman is missing, runs as root or is older closes every start rather
than running agents outside a box.

**To put it right.** Install Podman and pasta from your system's packages (on Debian 13 or later and Ubuntu 26.04 or
later: `sudo apt install podman passt`; the step's *Copy Command* has it for the systems it knows), so that `podman` is
on the daemon's `PATH`. The checklist does not check pasta, which has a [least release](setup.md#built-in-boxes) of its
own. `podman --version` says which version it is, and run as the daemon's user, `podman info --format
'{{.Host.Security.Rootless}}'` answers `true` where it runs without root: a daemon that runs as root itself gets no
rootless Podman, so give it [a user of its own](#simple-own-user-or-vm).

<a id="standard-box-image"></a>

### The box image

Built-in boxes start from the image of the plugin's Containerfile, built on this host: by *Build Image…*, by *Set Up
Again*, or by the first box that needs it, the last two only after you agreed to builds once
([Setup](setup.md#image-build-allowed)). A missing image closes every start until then, and while it cannot be built.

**To put it right.** Press *Build Image…* in the *Boxes* tab. The image can be built once Podman is as above and, where the daemon's environment names an own
Containerfile, once the daemon can use that file ([own
Containerfile](setup.md#built-in-boxes-own-containerfile-and-agent-rules)). With [languages](setup.md#box-languages) chosen, the
boxes' settings and this computer's rules for Claude have to be readable too; trouble with them closes no start by itself.
The daemon log says what is in the way.

<a id="standard-infisical-connection"></a>

### The connection to Infisical

The plugin reads its services from Infisical with the host's machine identity ([Setup](setup.md#in-infisical-and-paseo)).
With *When no session can be fetched* set to *Refuse the start*, a failed read of the services closes every start that
needs a session, as each such launch would fail anyway. A connection that is not set up lets starts go on without a session.

<a id="standard-token-proxy"></a>

### Service tokens stay outside the boxes

Agents get a session token for the Agent Vault proxy, never a service's own credentials. The proxy's address and its CA
must be known; with *Refuse the start* chosen as above, a missing proxy URL closes every start that needs a session. A
CA that cannot be fetched lets starts go on without it.

<a id="standard-git-identity"></a>

### The Git identity of built-in boxes

A built-in box gets the Git name and e-mail chosen in the plugin, or else the daemon user's Git `user.name` and
`user.email`, these two values only, never the file ([Setup](setup.md#built-in-boxes)). Without them commits in the box carry no author; *Setup* names it as a step and
closes nothing.

**To put it right.** Press *Enter Name…* in the *Setup*. The two are kept in the plugin's settings, and your Git
configuration stays as it is: commits made in Paseo itself, not in a box, still take their author from there. To set them
for both, run as the daemon's user:

```bash
git config --global user.name "Your Name"
git config --global user.email you@example.com
```

In box mode the daemon's two values are the host user's, set at each start of the daemon
([Setup](setup.md#box-mode-the-git-identity)): run the commands as yourself on the host, then restart the daemon.

A box made before gets them with *Set Up Again*.

<a id="simple"></a>

## Simple: little effort, large gain

<a id="simple-own-user-or-vm"></a>

### An own user or an own VM for Paseo

Run the Paseo daemon as a user of its own, with no `sudo` and no other job, or in a VM of its own. Every agent the
daemon starts outside a box, and every program Paseo runs on the host
([Limits](limits.md#boxes-what-paseo-runs-on-the-host)), can then change only that user's files and read none that are
closed to others, such as your keys. What listens on this computer stays reachable for them.

<a id="simple-agent-tools-off"></a>

### Paseo's agent tools off

Paseo's agent tools let an agent talk to the daemon, with one token for all agents and no project boundary. While a
provider whose agents start in boxes has them on, every start is refused ([Setup](setup.md#setup-checklist)).

**To put it right.** Press *Turn Off…* in the *Setup* of the Boxes tab and confirm: it turns off that one switch of Paseo's
for every agent of the host, without a restart. Or turn off *Enable tools* in the host's settings in Paseo yourself, or set
it in the daemon's `config.json` and restart the daemon:

```json
{ "daemon": { "tools": { "enabled": false } } }
```

In box mode there is no button: its starter asks each provider's own switch (`paseoTools.enabled`), which the setup of box
mode turned off, so turn it off there again. Agents lose Paseo's tools for other agents, schedules, change requests and the
browser. [Messages and scheduled runs](messages.md) gives back the two things agents lose (asking another project, scheduling
a check), only where you allow them.

<a id="simple-box-mode"></a>

### Box mode

In box mode the daemon runs as the boxes' user in a namespace of its own: it reads and saves the boxes' files without
following a link a box put there, and no Git config or port script a box wrote runs as you
([Security](security.md#box-mode-the-boundary-between-daemon-and-boxes)). The kernel must offer [what box mode
needs](limits.md#box-mode-what-the-kernel-must-offer). *Box mode*, a row at the end of the *Boxes* tab, opens a screen
that leads through it: it copies the commands that name your folders in Paseo's service and give them to the boxes'
user, starts the setup, and copies the one that turns on the network guard; you run what it copies in a terminal on this
computer ([Box mode: set up from the app](setup.md#box-mode-set-up-from-the-app)). The way back stands on the same
screen, under *Go back* ([Box mode: set up and back](setup.md#box-mode-set-up-and-back), `off`). One step needs root
once: box mode's network guard, which keeps every box from the host's addresses ([Box mode: the network
guard](setup.md#box-mode-the-network-guard)); nothing starts until it runs.

**To put it right**, by what the step or the screen asks for. Before the daemon runs in box mode:

- *Get this computer ready for box mode*, with *Copy Command*: run the command in a terminal on this computer, then
  press *Set Up Box Mode…*. Without a command to copy, your login shell's `PATH` could not be read (the daemon log says
  why, [Limits](limits.md#box-mode-what-the-kernel-must-offer) in which cases): put `%h/.local/lib/paseo-box/cli` first in `Environment=PATH=...` of the daemon's unit and restart it
  ([which `PATH` counts](setup.md#box-mode-which-path-counts)).
- *Set up box mode again*: opened, the step says why or where to look. Put that right, then try again.
- *Undo box mode's setup*: run the command it copies, then try again. When it fails, it says what it could not put back.
- *Start Paseo in box mode*: `systemctl --user start paseo-box-daemon.service` starts the daemon box mode's setup made;
  stop the one that runs now first. To go back instead: `~/.local/lib/paseo-box/box-mode/setup.sh off`.

Once it runs in box mode:

- *Turn on box mode's network guard*: `sudo ~/.local/lib/paseo-box/box-mode/net-guard.sh on --user <you>`, where `<you>`
  is the user box mode was set up as.
- *Name a folder for the boxes' homes*, or change it: start the daemon with `--box-homes <folder>`, an absolute path that
  is one of its `--root` folders and lies neither in nor above another ([Box mode: built-in
  boxes](setup.md#box-mode-built-in-boxes)).

<a id="simple-host-identity"></a>

### Harden the host identity

The machine identity can open sessions for every service granted to it, in a bundle or by itself. Whoever holds its client
secret can do the same from anywhere Infisical accepts the login. Keep that reach small:

- **Trusted IPs.** Open the identity, then *Authentication → Universal Auth* and edit it. Set *Client Secret
  Trusted IPs* and *Access Token Trusted IPs* to the address the daemon host reaches Infisical from (a single IP
  or a small range) instead of `0.0.0.0/0`. A copied secret then does not work from anywhere else.
- **Least-privilege bundles.** Grant the host identity only the bundles and services its projects need, and prefer small
  bundles of related services over one bundle with everything. Give each host its own identity, so revoking one
  host does not touch the others. Keep read-only and writing services for the same API in separate bundles, so a
  project that only reads does not get write access along with them.
- **Short-lived, rotated secrets.** Give client secrets a TTL (such as 90 days) when you create them. To
  rotate, create a new secret, click *Replace* under *Credentials* in the plugin settings and store it,
  wait for *Connected*, then revoke the old secret in Infisical. Replacing revokes the host's sessions:
  running agents get another once they rest, terminals once you reopen them.
- **Lockout.** Keep Universal Auth's lockout after failed logins switched on; the plugin takes care not to trigger it
  itself ([When the test fails](setup.md#when-the-test-fails)).

<a id="simple-paseo-json-services"></a>

### No services from `paseo.json`

A project's `paseo.json` can name services. Their `servicePorts.portScript` runs in the project's box, but on
the host while the plugin is off ([Limits](limits.md#boxes-what-paseo-runs-on-the-host)). An agent can
write that file, and can start the service itself through Paseo's tool `start_workspace_script`. Do not start such
services from Paseo. Box mode closes this: its Paseo is patched to run a port script only behind the plugin's wrap
and to refuse it otherwise ([Security](security.md#box-mode-what-a-project-names)).

<a id="simple-host-address"></a>

### The daemon on loopback or a Unix socket

Rootless Podman's network (pasta) relays a box's connections from the host's own network: without a rule on the host, a
box reaches every service of the host that listens on more than loopback, at any address of the host, also one of an
interface that is down. In box mode, its network guard closes that for every built-in box
([Box mode: the network guard](setup.md#box-mode-the-network-guard)). Without it, keep the daemon on loopback (Paseo's default, `127.0.0.1:6767`) or put it on a Unix socket
(`daemon.listen` in Paseo's `config.json`, or `PASEO_LISTEN`, such as `/run/paseo/paseo.sock`), and do the same for
every other service of the host that boxes need not reach. A listener of the plugin that has to be reachable from
outside (such as the messages listener on a private network) is reachable from every box too, and then relies on its
own check alone.

<a id="hardened-host"></a>

## What a hardened host looks like

**As is, no support.** This step describes a host; it is no product, no package and no setup the plugin checks.
Follow it on your own judgement.

<a id="hardened-own-vm-network"></a>

### An own VM in an own network

The daemon and its boxes run in a VM of their own, in a network of its own that does not reach your home or office
network. A box that breaks out reaches that VM, not your other machines.

<a id="hardened-firewall"></a>

### A firewall

The VM lets out only what the agents and the daemon need (Infisical, the token gateway, Git hosts, package
mirrors) and lets in only the way you reach Paseo (such as a VPN), nothing else.

<a id="hardened-host-address"></a>

### The host's addresses blocked for the boxes

In box mode, its network guard does this with an nftables rule ([what it drops and
why](setup.md#box-mode-the-network-guard)). Without box mode, write such a rule for the daemon user yourself, for the same
addresses, Tailscale's service addresses included (only there, DNS on port 53 stays open): a rule on `169.254.1.2` alone is not enough, since the packets the host
sees come from pasta in the host's own network and name the host's real address. Then try from inside a box that a service
of the host no longer answers.

<a id="hardened-token-gateway"></a>

### A token gateway

Agents get only a placeholder or a short-lived session, and a gateway outside the box puts the real token in on the way
out: Infisical Agent Vault for services, a gateway such as the one in [Claude accounts](claude-accounts.md) for Claude.
So no token of these lies in a box. A session that leaks still works for whoever reaches the proxy, until it is revoked
or ends, and the Claude gateway serves whoever reaches it ([Security](security.md#claude-accounts)): keep both away from
other networks.

<a id="hardened-paseo-git"></a>

### Paseo's own Git on the host

Paseo runs Git as the daemon user, on the host, in every project and worktree folder
and there it runs the commands the repository's configuration names, which the agent in the box writes: a way around the
box that Git's own checks do not close ([Limits](limits.md#boxes-what-paseo-runs-on-the-host)).

A hardened host puts a root-owned Git lock early on the daemon's `PATH`: a `git` that refuses to run under the
project and box folders (such as `/srv/projects` on `server-a`) and passes every other call to the real Git. Paseo
then shows those projects as plain folders, without its Git view and without worktrees through Paseo; Git work
happens inside the boxes. In box mode the plugin's git wrapper does this job and keeps the Git view
([above](#standard-paseo-git)); the lock is for a daemon outside box mode.
