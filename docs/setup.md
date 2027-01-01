# Setup

## Before you start and install

You need:

- **Paseo 0.23.0 or later**, its app too, with plugins switched on (`"pluginsEnabled": true` in the daemon's
  `config.json`, `~/.paseo/config.json` by default; restart the daemon after you change it). An older Paseo doesn't load
  the plugin, as it can't let a plugin work while no app is connected ([when it
  checks](limits.md#paseo-version-checked)).
- **Rootless Podman** 4.2.0 or later on the daemon host, with a recent pasta, its network helper from the package
  `passt` ([which one](#built-in-boxes)). Without it no agent, terminal or command starts.
- **Claude Code or Codex** on the daemon host too, though the agents run in boxes ([why](#setup-checklist)).
- **Paseo's agent tools off** (*Turn Off…* in the plugin's *Setup*, or *Enable tools* in the host's settings in Paseo).
  They are on until you turn them off, and nothing starts while they are ([why](hardening.md#paseos-agent-tools-off)); box mode turns them off itself.
- **For services without tokens in a box:** an Infisical Agent Vault project (Agent Vault is a preview feature) with a
  running [proxy](https://infisical.com/docs/documentation/platform/agent-vault/proxies), and access bundles that hold
  the [services](https://infisical.com/docs/documentation/platform/agent-vault/services) you want to hand out.

In a terminal on the daemon host, as the user Paseo's daemon runs as, install the plugin:

```bash
paseo plugin install npm:paseo-agentbox
```

Or install *Agentbox* from the plugin store in Paseo, once it is listed there. Then open *Settings → Plugins → Agentbox*
in Paseo: *Setup* in the *Boxes* tab names what is still missing.

Do not mark the plugin `required` in Paseo; it is not required. Since Paseo 0.21, a required plugin that stops
unexpectedly stops the whole daemon, and with it every agent on the host.

## Coming from the old plugin

Agentbox takes the place of *Agent Vault for Infisical* (package `paseo-infisical-agent-vault`). Paseo treats it as
another plugin, so it takes over no settings, and the two should not run side by side. What is new: every agent,
terminal and command now runs in a box, so [more must be there](#before-you-start-and-install); a project's files belong
to its box; and a program of your own that managed boxes (`AGENT_VAULT_BOX_COMMAND`) is no longer used.

1. **Write down what is set**, in *Settings → Plugins → Agent Vault*: the Infisical URL, project ID and proxy URL, what
   you changed in its other settings, the services of each project, and your Claude accounts with their gateway. Keep
   the client ID and secret at hand; Paseo does not show the secret, but Infisical can make a new one.
2. **Remove the old plugin** on the daemon host. Its sessions end with it:

   ```bash
   paseo plugin remove agent-vault
   ```

3. **Install Agentbox** ([above](#before-you-start-and-install)).
4. **Set it up anew:** [connect Agent Vault](#in-infisical-and-paseo) with the same values. The machine identity and its
   bundles in Infisical stay as they are. Only the address of a proxy or gateway may need a change: a box does not reach
   `localhost` (the forms refuse it), in box mode no address of this computer. Then choose the services per project,
   enter the [Claude accounts](claude-accounts.md), and press *Create Box* for each project ([Boxes](#boxes)). In each
   box you [sign in](#sign-in-in-a-box) once.
5. **Delete what is left**, once everything works: the old plugin's folder `$PASEO_HOME/plugin-data/agent-vault`
   (`~/.paseo/plugin-data/agent-vault` by default) still holds the client ID and secret.

Chats from before stay on the computer, but an agent in a box does not have them: it begins with a home of its own.
Outside box mode Paseo then does not show the history of that project's new Claude chats either ([Chat
history](#built-in-boxes)).

## In Infisical and Paseo

The labels below follow Infisical's web app as of December 2026. Agent Vault is in preview, so some of them may
have moved since.

1. **Create a machine identity for this host.** In Infisical open the Agent Vault project (*Home → Agent
   Vault →* your project), then *Access Control → Machine Identities → Add Machine Identity*. On the tab
   *Create New*, enter a name such as `paseo-<host>`, keep the role **Member** and click *Create*. The identity
   gets Universal Auth right away, with a lockout after 3 failed logins.
   An identity that already exists works too (tab *Assign Existing*), as long as it uses Universal Auth and has
   the role Member in this project. An organization role alone is not enough.
2. **Create a client secret.** Open the identity, then *Authentication → Universal Auth*. Copy the
   *Client ID*. Under *Client Secrets* click *Add Client Secret*, enter a description (TTL and number of uses can
   stay empty) and click *Create*. Infisical shows the secret **only once**, so copy it now.
3. **Grant the access bundles.** Under *Access Bundles*, open the menu of each bundle whose services Paseo should
   hand out, choose *Manage Access*, find the identity under *No Access* and click *Grant Access*. Changes save
   automatically. The plugin offers exactly the `http`, `mcp` and `ssh` services in these bundles
   (for `ssh` see [SSH services](#ssh-services)), and a service you grant the identity by itself: in Infisical's new UI
   open it under *All resources → Services* and then *Direct access*.
4. **Note the project ID and the proxy address.** The project ID is under *Settings → General → Project ID* (and in the
   address bar: `…/projects/agent-vault/<project id>/…`; the form in Paseo takes that whole address too). Under *Infrastructure → Proxies*, check that your proxy is
   *Healthy*. Infisical does not show the proxy's address; it is the host the proxy runs on, port 17323 unless you
   changed it, such as `http://agent-vault.internal:17323`. The boxes must reach it: `localhost` never works from a box,
   so the form refuses it, and in box mode with its network guard no address of this computer does, so run the proxy on
   another machine then; the connection test says so.
5. **Connect Paseo.** In Paseo open *Settings*, pick the host, then *Plugins → Agentbox* and the tab *Agent Vault*:
   - Under *Connect Agent Vault*, fill in the five values: the *Infisical URL* (`https://app.infisical.com` stands
     there already; `https://eu.infisical.com` or your own instance work too), the *Project ID*, the *Client ID* and
     *Client secret*, and the *Proxy URL*. *Details* under each says where its value stands. The address of any page of
     the project, pasted into *Project ID*, fills in the URL and the ID. The last row names what is still missing.
   - Click *Connect*. The plugin first tests the values as you typed them and saves nothing yet: it logs in, reads the
     project's services, asks the proxy, then fetches a one-minute test session and revokes it right away. When a value
     is wrong, the reason stands in red under it. Correct it and click *Try Again*; the other values stay.
   - Once every step works, the client ID and secret go into files only the daemon user can read, then the settings are
     saved, and the form makes room for *Status*, *Projects* and *Settings*.
   - Under *Projects*, click a project and switch on its services, or under them a whole bundle. The *Agent Vault* panel of
     a workspace has the same switches. The next agent or terminal you start in
     that project can use them. A box that was there before you connected needs *Set Up Again* once, so that it gets the
     proxy's certificate.

*More settings* under the form holds what rarely needs a change: the session lifetime, the Git addresses, a proxy CA
file of your own, what a launch does when no session can be fetched, whether the proxy is also the general one, whether
Infisical gets the project's name, and the paths of [credential files you manage
yourself](reference.md#files-the-plugin-keeps). While such a path is set, the form asks for no client ID and secret.

**Later.** *Status* says whether the connection works. When it does not, its one button leads on: *Change Address* or
*Change Project ID* opens the value that is wrong, *Change Credentials* asks for new ones, *Try Again* is for a service
that is down. The
settings are under *Settings*; a press on a row opens it. New credentials (*Credentials → Replace*) are tested before they
take the place of the stored ones, or of credential files you manage yourself. To move the host to another Infisical,
change the URL under *Connection* first, then the credentials: they are tested, and used, at the URL saved by then. The
stored ones are not sent to the new address. To
use credential files of your own instead of stored ones, delete those first; the form then takes the paths under *More
settings*. *Test* checks the saved settings again.

The proxy's CA certificate is fetched from the proxy, so there is nothing to enter for it. Read
[Security](security.md) before you rely on the per-project assignment.

## When the test fails

While you connect, the words stand under the value that is wrong. Once connected, they stand in the *Status* row; a
click on it shows the message the daemon got.

| The tab says | Cause | Fix |
|---|---|---|
| *No Infisical answers at …* | Wrong Infisical URL, or no network from the daemon host | Check the URL; cloud projects are on `app.infisical.com` (US) or `eu.infisical.com` (EU) |
| *Infisical doesn't answer right now* | The address worked before, so Infisical or the network is down | Wait, then *Try Again* |
| *This host doesn't trust the certificate at …* | Your own Infisical or an `https://` proxy shows a certificate from a private CA, an expired one or one for another name | For your own Infisical: give it a certificate the host trusts, or start the daemon with `NODE_EXTRA_CA_CERTS` set to the CA's file. An `https://` proxy needs a certificate the boxes trust too, which that variable does not reach ([Limits](limits.md)) |
| *Infisical refused this ID and secret; repeated failures lock it for minutes* | Wrong client ID or secret, a revoked or expired secret, or an identity on another Infisical instance; or Infisical locked the login after repeated failures (by default 3 within 30 seconds, for 5 minutes) | Create a new client secret (step 2) and enter it. When the login is locked, wait for the lockout to end, then test once. The plugin does not send the same refused credentials again for a minute, to stay clear of the lockout |
| *This client ID and secret are for another Infisical address* | The Infisical URL was changed since they were entered, and the plugin sends them to no other address | Enter both again, or change the URL back |
| *This is no client ID* or *client secret* | It holds a space or a line break | Copy it again |
| *No Agent Vault project with this ID that the identity is a member of* | Wrong project ID, or the identity is not a member of the Agent Vault project | Check the project ID (step 4) and add the identity with the role Member (step 1) |
| *This identity has no services* | Neither an access bundle nor a single service is granted to the identity, or none of them is an `http`, `mcp` or `ssh` service | Grant a bundle or a service (step 3) |
| *This identity has more than 1000 services* | The plugin reads no list that is longer ([Limits](limits.md)) | Grant it fewer bundles or services (step 3) |
| *The service list can't be read* | Infisical, or a gateway before it, answered with something other than the list; an HTTP status stands beside it | *Try Again* runs the connection test, which goes step by step and names the one that fails |
| *No Agent Vault proxy answers at …* | Wrong host or port, the proxy is down, or a firewall is in the way; or the address points at something else, such as Infisical itself (HTTP 404 for `/_agent-vault/ca`) | Check the address and that the proxy is *Healthy* |
| *The last check of the proxy failed* | The daemon asks the proxy for its CA every few hours, and the last time it got none; the services are still there | Check that the proxy is *Healthy*, then *Test* |
| *Only the test session failed* | Infisical gave no session for the identity's first service, or did not accept its end in time | *Try Again*; if it stays, check what is granted to the identity. A test session left over expires after one minute |
| *Infisical asks to wait after too many requests* | A rate limit | Wait a minute, then *Try Again* |
| *The daemon can't read the files with the client ID and secret* | A file does not exist, is empty, or the daemon user may not read it; it holds something other than an Infisical client ID or client secret; or a save of the credentials was cut off | Fix the path or the file's owner and mode, or store the credentials again under *Credentials* |
| *Files you manage* instead of the fields | The settings name credential files, so the app stores none | Clear both paths under *More settings*; once connected, *Replace* under *Credentials* puts new ones in their place |
| *… belongs to another user* | The plugin's folder was created by another user, such as an earlier daemon run as root | Give the folder to the daemon user, or delete it and store the credentials again |
| *The plugin didn't answer* | The daemon restarts, or the app has lost it | *Try Again* once the app shows the host again |

Problems that only show up at a launch are listed in the workspace panel: services that are no longer granted,
two services that cover the same host, and *Agent Vault did not answer within 10 s* when Infisical is slow (the
launch then starts without services, unless the settings say to refuse it).

## Boxes

The *Boxes* tab shows each project of the host with its box: the box named like the last folder of the project's path
(`/srv/projects/shop` has the box `shop`), its state, whether its image is current and its preview addresses, next to
the project's Agent Vault services and Claude account. A box name is at most 63 lower-case letters, digits and hyphens
and begins with a letter or digit: in a project whose folder has another name (`MyShop`, `my_shop`, `example.com`) or is
called `none`, nothing starts until you rename the folder. The tab's buttons create, update, set up again, stop, start
and delete boxes, and open the [files of a box](reference.md#the-files-of-a-box). The boxes are the plugin's own, run
with rootless Podman ([Built-in boxes](#built-in-boxes)). Without `podman` on the daemon's `PATH` the tab still shows
the projects, each with *Box state unknown*, and above them its [setup](#setup-checklist) says *Install Podman* (with no
log line); when Podman fails, the setup says so and the daemon log says why.

Of two projects whose folders end in the same name only one can have the box of that name: the one whose agent, terminal
or command starts first gets it, and starts of the other are refused. The tab shows neither of them a box, since it
cannot tell whose it is, and lists that box under *Other boxes*, as the boxes that no project's folder names. So give
each project's folder a name of its own. The tab keeps at most the first 1000 boxes and says how many it skipped.

**How Podman is called.** Each time the tab asks (when it opens, every minute while it is open, every 2 seconds while
one of its actions runs, an update goes on or the box image is worked on, but not while all that is left only waits, and when you
press *Updated …* at the head of its boxes), the daemon lists the boxes with `podman`, found on the daemon's `PATH`,
never named by a setting:

- with fixed arguments and no shell, in the folder `/`, as the daemon user;
- with only `PATH`, `LANG`, `XDG_RUNTIME_DIR` and `DBUS_SESSION_BUS_ADDRESS` from the daemon's environment
  (those that are set; in box mode also `CONTAINER_HOST`, `HOME` and `TMPDIR`), so rootless Podman works and nothing else is passed on;
- for at most 5 seconds: then the process group (Podman and what it started in it) is killed; after a normal end
  nothing is killed. While the plugin builds the box image, makes it ready or removes old ones, Podman can take longer: the
  tab then shows the last boxes it read, or that it is reading them, and says *Working on the box image*;
- reading at most 1 MiB of its standard output (more counts as a failure, and the process group is killed then, as at
  an error of the run after it started); of the error output only the end is read, for
  the daemon log. It has to exit with 0.

When Podman fails, the daemon log gives its exit code and its own reason, such as `box list: exit 125: no space left on
device`; a list that keeps failing for the same reason says it once.

While someone looks at the [*Resources* screen](reference.md#the-resources-screen) or the *Overview*, the list is read every 15 seconds
too, and once more after a box action or when a box is gone. With it `podman container inspect`, run in the same way, says
where the kernel counts what each running box uses. When a box stops in that moment Podman ends with an error, and what it
says of the others counts all the same.

**What rights it needs.** Only root and the daemon user may be able to change `podman` and the folders of the `PATH` it
gets ([the rule](security.md#box-check)). A `podman` `root:root` with mode `0755` in `/usr/bin` passes. One
that fails is not started: the tab's setup says *Make a program safe to start*, an action fails, and the daemon log
names the path and why, such as `box list: /opt/podman/bin is writable by group or others`. After a fix (such as `chmod go-w`),
the next read works again, without a restart.

<a id="umask-002"></a>

**umask 002.** Debian gives each new user the umask 002 (with `USERGROUPS_ENAB yes` in `/etc/login.defs`, through
`pam_umask`), so `npm -g` with the prefix `~/.local` and the daemon make their folders with mode 775, writable by the
user's group. The program check then refuses every program the plugin starts, since every folder of the `PATH` counts:
the daemon log says, for example, `paseo cli: /home/<user>/.local is writable by group or others`, and the
[setup](#setup-checklist) says *Make a program safe to start*. Fix each folder the log names with `chmod go-w <folder>`;
so that new folders stay that way, set `UMask=0022` in the `[Service]` section of the daemon's systemd unit (as box
mode's `paseo-box-updater.service` does), then `systemctl --user daemon-reload` and restart the daemon.

**Jobs.** Each action runs as a job, since Paseo gives up on a plugin call after 30 seconds: the button gets its answer
at once, and the tab follows the job in the box list. A box has at most one job at a time, and at most 4 run at once. A
finished job shows for 10 minutes, or until the next job for that box; at most 50 finished jobs are kept, the oldest go
first. A job may take this long before Podman's process group is killed:

- *Stop*, *Start* and *Delete Box*: 2 minutes;
- *Restart*: 4 minutes;
- *Take Project Back*, also after a *Delete Box* that takes the project back: 15 minutes;
- *Create Box* and *Set Up Again*: 15 minutes, and 30 more for the image build before it (*Create Box* builds only an
  image that is not there yet).

After a normal end nothing is killed, so the containers Podman started keep running. Of each output the plugin reads at
most 64 KiB and drops the rest; none of it is shown, and only why Podman refused is logged. The daemon log gets one line
per finished job, with the action, the box and how it went; a job Podman refused names the step, its exit code and
Podman's reason there, and the step in the tab. The plugin never deletes the shared box `none`, which serves the starts
without a project.

### Built-in boxes

The plugin runs rootless Podman itself for the tab, through the check of its rights above, without a shell, in `/`,
with the limits above.

Every agent, terminal and worktree command of a project starts in the project's box, behind the plugin's own starter: a
small program the plugin writes into its [data folder](reference.md#files-the-plugin-keeps) and starts with the daemon's
Node. It starts a stopped box, runs the command there as the box's user in the start's folder, passes the session's
variables, what Paseo sets for the start ([Security](security.md#the-own-starter)), the host's time zone (`TZ`, the
daemon's or else `/etc/localtime`'s) and the badge for [messages between projects](messages.md) (none while the daemon's
own environment holds one) by name only, and ends the session in the box when Paseo ends it. The first start of a
project without its box creates it, as *Create Box* does (the box image too, when it is not built yet), and waits for it
(a few minutes, up to the build's limit and a creation's when it builds the image); a terminal shows that the box is
being created. Before you agreed to the image build ([below](#image-build-allowed)), while the image is missing, it
creates and builds nothing: the start is refused and names *Build Image*. A start without a project goes into the shared
box `none`, made the same way on its first start but without a project folder: its working folder is the box's home. In
box mode the plugin creates `none` at its start, so it may build the image then, once you agreed, and a start in a
workspace that belongs to no project is refused. When an image build failed, neither the plugin on its own nor a start
without a project builds again: such a start is refused with a sentence that says so. Press *Build Image…* in the setup
of the *Boxes* tab, which says why the build failed; creating a project's box or a restart of the plugin builds again
too. A start from a folder outside the project's folder and its worktrees folder (*Worktrees* below) starts nothing and
says why in one sentence; so do a box that does not start and a creation that fails (the Boxes tab shows the job).
Without Podman on the daemon's `PATH`, with a Podman that runs as root or one older than 4.2.0, the [setup
checklist](#setup-checklist) closes every start (invariants LW2, LW3, OS1 to OS7, OS9, B33). With it, the last row of
the setup in the *Boxes* tab says *Stage 1*, which is how far this protects: the plugin, its starter and Paseo belong to
the same user, so whoever gets that user's rights gets past the boxes (invariant LW4). Other plugins with a wrapper of
their own: [below](#other-plugins-with-a-wrapper-of-their-own).

Built-in boxes are tested on Linux with rootless Podman only; other systems (macOS, Windows, Podman Desktop) are
untested.

It needs Podman 4.2.0 or later: the image build passes `--pull=newer`, which `podman build` takes from that
version on; an older Podman refuses it and every build fails.
It needs pasta (the package `passt`) of a release after 9 April 2025: a built-in box always runs on pasta with
`--map-guest-addr none` (invariant BM36), which older releases refuse. Then *Create Box* and *Set Up Again* fail
with the reason "pasta too old" and the release it needs, and a start that waits for its box says the same in one
sentence; the setup checklist does not check pasta.

**What ends with a session.** The end of an agent, a terminal or a worktree command (setup, teardown, a port script),
and a restart of Paseo's service, ends everything it started in the box, background commands too. A dev server that is
to stay belongs in `paseo.json` as a service. Only a process that detached itself and hides its environment may run on
(invariant OS4), and over a restart of Paseo also a terminal's program that ignores both HUP and TERM.

**The network over a restart of Paseo.** The boxes keep their network when Paseo restarts. Where the daemon runs in a
systemd user unit, the plugin starts them through `systemd-run --user --scope`, so a restart of the unit does not end
pasta; without `systemd-run` on the daemon's `PATH` no box is made or started there, with a sentence that says so. A
daemon in no user unit, or on a host without systemd, needs none. For a daemon in a system unit (`User=`), run
`loginctl enable-linger <user>` once: Podman then keeps pasta in a scope of its own. A box that lost its network all the
same (its pasta ended) starts no new agent or terminal: the start says so, and the *Boxes* tab shows *No network* from
then on. Press *Restart* there; the plugin never restarts it itself, as other agents may run in it
(invariant OS9).

- **Which containers are boxes.** Only a container with the label `paseo-agentbox.box=NAME` whose one name is
  `paseo-agentbox-NAME`; the box is called `NAME` and matches a project by its last folder, as above. Every other
  container is left alone; one with the label that is no such box counts as skipped, but for an old one *Set Up Again* put aside. The exact Podman calls: invariant B27.
- **The box image.** The plugin brings its own Containerfile: a Node base system (`node:22-bookworm-slim` from Docker
  Hub) with Git, Claude Code and Codex, running as the box user `1000:1000`. While the image of this plugin version is
  not built, the [setup](#setup-checklist) has the step *Build the box image*; once it is, its opened last row says so and
  keeps the button. *Build Image…* asks first, saying
  what the build does, how long it takes and what it downloads from where, and only then builds. The build runs as a job of at most 30 minutes
  (usually 1 to 20, by the connection and the computer): the plugin writes the Containerfile into `box-image/` of its
  [data folder](reference.md#files-the-plugin-keeps) and runs `podman build --no-cache --pull=newer` there, with the variables
  above only, so the base system and the tools come from the internet directly (an HTTP proxy in the daemon's
  environment is not passed on). One build runs at a time; boxes and agents keep running meanwhile. A failed build
  shows one fixed reason (failed, took too long, stopped, could not start); the daemon log says why.
  No registry and no image from CI: the image is built on this computer only. A build ends with
  a first, throwaway container of the new image: Podman then rewrites the owners of the image's files once, which takes some
  minutes and as much disk space again, and answers nothing else meanwhile, so an action on a box waits, and an agent, terminal or command
  started then may take that long or fail; those that run already go on.
- <a id="box-languages"></a>**Languages.** The image itself has Node, but no compiler and no language server. *Languages* in the
  tab's settings adds them for TypeScript and JavaScript, Python, Go, Rust and C#, as you tick them; none is ticked at first.
  The dialog that builds the image first offers the same choice, *Set Up Box Mode…* too, so one build does.
  - **What a box gets.** The language's tools and its language server: Debian's `python3` with `venv`, Go, Rust with Cargo,
    Clippy, rustfmt and Debian's `gcc`, or the .NET SDK. Claude Code in the box gets a plugin for each language, which comes
    with the image and starts its server, from the first chat on and without the internet, and the
    [LSP Enforcement Kit](https://github.com/nesaminua/claude-code-lsp-enforcement-kit), which has it ask the server before
    it searches the text. Codex gets the tools, not the language servers. The versions are Agentbox's and change with a
    new version of it.
  - **When.** The choice is one for all boxes. Saving it builds nothing: every box shows *Update available*, and the next build
    makes an image of its own with them, `localhost/paseo-agentbox-box-languages:<plugin version>-<first 12 characters of its
    Containerfile's sha256>`, on the plugin's, within the same 30 minutes. A new box, or the first start of a project
    without one, builds it first when it is not there yet.
  - **What it takes.** Podman loads them with every new image, from the servers the dialog names ([which
    ones](security.md#box-languages)). All five add about 2 GB to the image and take about twice that on the disk, once for
    all boxes; the dialog says it for each. A language server also needs memory for each chat ([Limits](limits.md#box-languages)).
  - **When the build fails at them**, the setup says so, the boxes stay as they are, and the daemon log names the step and
    why.
  - **While the boxes' settings can't be read**, nothing is built, no box shows *Update available* and no old image goes. A
    new box, *Set Up Again* and every update (their dialogs say so, or what it hangs on) then take the image last built or last
    used for a new box, so after a changed choice maybe one with other languages; the next *Update…* once they can be read
    puts that right. Where there is none, they fail with *chosen languages not
    read*. *Build Image…* builds again once you reload or reset the settings at the end of the tab.
  - With an own Containerfile, or Claude's settings of the host's admin: [below](#built-in-boxes-own-containerfile-and-agent-rules).
- **Old box images go by themselves** after a build, a *Set Up Again* and a *Delete*, also those of earlier plugin versions,
  once no container uses them. The present one stays, and so does every image that is not the plugin's or that you gave a name of your
  own. Images an earlier plugin version left behind without a name are not recognized, also those of its failed builds and of an
  own Containerfile with several stages. This version's builds leave one only when the plugin's own image fails after its
  first step, about 0.1 GB for each try. `podman image prune` removes both, and with them your own images without a name.
  A build cut off, at its 30 minutes or as Paseo stops, can also leave its unfinished container: `podman ps --all --external`
  lists it with the command `buildah`, `podman rm --force <id>` removes it. After a step back to version 1.1.0, which knows no [languages](#box-languages), the images with them stay: once
  every box was updated there, `podman rmi $(podman images --quiet localhost/paseo-agentbox-box-languages)` removes them, and the
  first change of a boxes' setting there forgets the choice. If a box says there that a container of its name is already
  there, press *Set Up Again…*: its creation was cut off before the step back. The exact calls: invariant B28.
- <a id="image-build-allowed"></a>**The first build on a host waits for you,** as it downloads software: until you agree
  once, nothing is built. While the image is missing, no agent, terminal or command starts then, and *Create Box…* opens the
  build dialog; so do *Update…*, *Update All…* and *Set Up Again…*, also while an image is there. You agree by
  confirming *Build Image…*, or *Set Up Box Mode…* in the app, whose dialog names the downloads too. From then on
  the plugin builds a missing image by itself, also a new version's after an update. Nothing else counts as
  agreed, also not a box image that is there. `setup.sh on` in a terminal does not either: it asks nothing and names no download, so press
  *Build Image…* once after it. The agreement is a file in the [data folder](reference.md#files-the-plugin-keeps);
  delete it to be asked again (invariant B38).
- **A box is up to date** when it runs the present image of this plugin version,
  `localhost/paseo-agentbox-box:<plugin version>`: after an update of the plugin and after each new build every other box
  shows *Update available* until it is [updated](#update-boxes). With [languages](#box-languages) it is the image with those
  chosen now, and with an own Containerfile (below) the own image of its text now.
- <a id="newer-tools"></a>**Newer tools:** every box also shows *Update available* once npm has a newer Claude Code or
  Codex than when the image was built, and *Update* then builds a new image, however young the present one is. For this the daemon
  asks `registry.npmjs.org` before each build and at most once a day, only after you agreed to the image build
  ([what it sends](security.md#box-overview-and-actions)). Without an answer, for example where the daemon has no direct way to
  the internet, the tab stays as it is. An own Containerfile that sets an older version gives no lasting hint, as npm's
  newest version at the build is what counts (invariant B42).
- **Agents in the box:** Claude Code and Codex are tested; other providers are untested. The host needs their programs
  too ([Setup checklist](#setup-checklist)). Claude Code's own sandbox
  does not start in a box and Codex's is unchecked there ([Limits](limits.md#inside-a-built-in-box)).
- **Stop**, **Start** and **Restart** run Podman's `stop` and `start` on the box's container, as [jobs](#boxes). Podman's exit 0 is
  done, any other exit shows as refused, and the daemon log says why. While an agent, terminal or command
  runs in the box, *Stop*, *Restart*, *Set Up Again* and *Delete* answer that the box is still in use, and a start while *Stop* or
  *Delete* runs is refused. While *Set Up Again* builds the image the box stays free to use; only while it then swaps the
  container, while *Restart* runs or while an [idle box](#idle-boxes) is stopped, a start waits, two minutes at most. Whatever runs in the box by then, also a program you started with `podman exec`
  or a part of a file that is just going up or down on the *Files* screen,
  keeps the box as it is: *Set Up Again* answers that it is still in use, with the image built (invariant B32).
- **Force Stop** and **Force Restart** end what runs in the box, also an agent in the middle of its work. The row offers
  them after *Stop* or *Restart* found the box in use, and a dialog asks first. The programs are asked to end and get five
  seconds for it, then the box stops. Files, chats and the preview addresses stay (invariant B47). *Force Update* does the same
  for a box whose [update](#update-boxes) waits.
- <a id="idle-boxes"></a>**Stopped when idle:** a box is stopped once no agent, terminal, service of `paseo.json` or command of
  Paseo's was in it for 24 hours. *Stop idle boxes* at the end of the tab sets another number of hours, or *Off*. The next agent or
  terminal starts it again, which takes a moment. The fetch Paseo runs by itself does not count. Files, chats and the
  preview addresses stay. What still runs in the box ends: a program that detached from its session and hides its
  environment, and one you started with `podman exec`. An open chat counts while its agent's process
  runs. Paseo ends the process of a resting chat after an hour, unless it still has work planned or running, or Paseo's
  setting `agents.idleRuntimeCleanup` is off.
  The time begins anew when the plugin starts, such as after a restart of Paseo. For a box that should stay up, for
  example for its preview, press *Keep Running* under *More* in [the project's sheet](reference.md#a-projects-sheet). The exact rules: invariant B48.
- **Create Box** makes the box for the project in whose row you press it; the box is called like the project's last
  folder. For another folder, add it as a project in Paseo first. A project folder reached through a link, one whose
  last folder is not the box name, one whose path holds `:` or `,`, or one that is, holds or lies in another box's
  folder fails as *no project folder*. When a box of the same name was deleted without its files and chats for another
  project, *Create Box* fails, its row says that these are not this project's, and none of them are handed over
  (invariant B29). A project folder Claude names like another box's project folder (`/code/a-b` and `/code/a/b`: Claude
  keeps both folders' chats under `-code-a-b`) fails too, and its row says that each would see the other's chats; rename
  one of the folders. What it sets up, once:
  - **Folders.** When the box image is not built yet (with languages the one with them, with an own Containerfile the own
    image of its text now), once you agreed to builds *Create Box* builds it first, as *Set Up Again* does (a build under
    way is joined; each image from the plugin's on, also when only the last one is missing); a build that fails ends the job with its reason, and nothing of the box is made. The
    project folder may not be, hold or lie in a folder that is not for a box, such as your home itself or `~/.config`
    ([which ones](security.md#built-in-create)); `~/code/shop` is fine. The box's
    home is `boxes/<name>/home` in the plugin's [data folder](reference.md#files-the-plugin-keeps). The home and the
    project folder, each while it is still yours, are given to the box's user with `podman unshare chown -R -P -h 1001:1001` (user 1000 in the
    box): the project's files become the box's, with the rights they had. You no longer write them, and you read only what
    everyone may read: a file or folder only its owner may read, such as an `.env` with mode 600, is closed to you from
    then on (`podman unshare cat <file>` shows it all the same, and the box's [*Files* screen](reference.md#the-files-of-a-box) downloads it). Before that, each file that shares
    its content with one elsewhere through a hard link (pnpm's packages, a local `git clone`) becomes a copy of its own, which
    takes disk space and, with very many files, a few minutes; if one cannot (no space, a folder of yours whose mode locks
    you out), no box is made and the daemon log names it. A folder of another user that you cannot read, such as a rootless
    database's, is not checked, and the log names it (invariant B37). After that the plugin
    never changes owners or rights there until you [take the project back](#take-a-project-back), but for the rights of what you
    [restore from a snapshot](#snapshots). *Create Box…* says so first while the files are not the box's yet; the first
    start of an agent makes the box without asking, and the project's sheet then says whose the files are. The box gives its home and `~/.claude` mode 711 and `~/.claude/projects`
    and the project's transcripts folder 755 itself, with one `podman exec` right after its start. Claude Code closes
    `~/.claude/projects` again each time it starts: the plugin opens that folder and the project's chats in it the same way while a
    session runs, and once more when you go on with a closed chat.
    Files of yours with a group of another program or team (`docker`, `www-data`) get your own group first, as Podman can't
    give them otherwise. What belongs to another user of the computer stays theirs, and the box can't write it.
  - **Fixed options:** `--init --network=pasta:--map-guest-addr,none,--map-host-loopback,none --pull=never
    --http-proxy=false --userns=nomap --user 1000:1000 --cap-drop=all
    --security-opt no-new-privileges --pids-limit 4096`, then `--security-opt seccomp=<data
    folder>/box-seccomp.json`, the plugin's profile that blocks new namespaces, written there each time a box is made or
    set up again ([Security](security.md#box-seccomp)), the label and name above, from the image of this plugin version; nothing
    from a setting or a name. Only `--memory` between them comes from a setting (*Memory* below).
  - **Mounts.** The project folder on its own path (the folder itself, never one above it), Paseo's worktrees folder
    of the project on its own path (see *Worktrees* below), the home as `/home/node`,
    and read-only on the same path Paseo's `uploads` folder (`$PASEO_HOME/uploads`, else `~/.paseo/uploads`) and the
    certificates of the proxy's CA file launches get (of a file set by hand a copy, written anew at each *Create Box* and *Set Up Again*;
    one with other content gives none, invariant B29), when there is one as the box is made. No box can list
    `uploads` ([Limits](limits.md#attachments), also for the one exception); in its place a link or another user's folder is not mounted, and the log says so.
    `paseo.json` gets no mount of its own.
  - **Preview.** One port per box from 27500 to 27599, published only on `127.0.0.1` with the same port inside the
    box, and `PREVIEW_URL=<base>:<port>` in the box. A box from before these ports keeps the one it has, from 47100 to
    47199, also at *Set Up Again* and an update; only *Delete Box* with its chats and a new box, or a taken port, give it one of the new
    ports. While another program holds the box's port, *Create Box* and *Set Up Again* give the box the next free one,
    after ten tries none; one that ran before says its new address then. The base is `http://127.0.0.1` unless the daemon's environment
    sets `AGENTBOX_PREVIEW_BASE` (in box mode the starter's `--preview-base`, never a setting in the app), for a
    phone or another computer: `http://` or `https://` and a host name or IPv4 address in lower case, with no port,
    path or user. The base names an address at which the host itself forwards the port (a reverse proxy, say): the
    port stays published on `127.0.0.1` alone. A base the plugin does not take leaves the default, with one line in
    the daemon log at the start. A box made before the base changed keeps its `PREVIEW_URL` until *Set Up Again*.
    Nothing else changes a box's port until *Delete Box* with its chats: while another program holds it, *Start*, an
    agent that starts the box and an update fail, name the port and leave the box as it was. All 100 taken by boxes, a new box fails as *could not start*.
    The container carries the port as the label `paseo-agentbox.preview-port`, and the tab shows `<base>:<port>/`
    as the box's preview address and opens it while the box runs; it opens no other `http` address than
    those of its boxes' previews ([Security](security.md)).
    While the box runs, the row *Box* of the project's sheet also says what listens at that port in the box (*Server*). The preview surely
    shows a server that listens on the box's preview port on every address (`0.0.0.0`); one that listens there on the
    box's `127.0.0.1` alone it may not reach, and the row calls that *Listens on localhost only*. Where nothing listens
    at the first address, the row names the other ports on which something does (invariant B49).
  - **More previews.** With [*Preview addresses per box*](reference.md#the-boxes-setting) a box gets more than one
    address, to have several pages open at once. The daemon checks the number and reads it when it makes a container: at
    *Create Box*, at *Set Up Again* and at the start of a box that is missing. The first address stays `PREVIEW_URL`;
    with more than one `PREVIEW_URLS` holds all of them, separated by spaces, `PREVIEW_URL` first. The further ports are
    four of 27100 to 27499 that follow from the box's port (27500 has 27100 to 27103), so no two boxes share one, the
    same ones come back when the number goes down and up, and *Delete Box* with its chats frees them with it. All of the
    above holds for each; what forwards to `AGENTBOX_PREVIEW_BASE` has to forward 27100 to 27599, and the port of each
    older box. Where another program holds one of them, the box gets others as with its first port: all of them change
    together, and an update leaves the box as it was, with the previews it had (invariants B27, B30 and B39).
  - **Previews over Tailscale.** To open previews on your phone or another computer in your tailnet, set
    `AGENTBOX_PREVIEW_BASE` to `https://` and the host's full name there, such as `https://server-a.example.ts.net`, and
    restart the daemon, which reads it at its start. The row *Box* of each project's sheet then has *Preview on Other Devices…*: its
    dialog copies one [`tailscale serve`](https://tailscale.com/docs/reference/tailscale-cli/serve) for each of the
    box's addresses and shows what ends them:

    ```sh
    tailscale serve --bg --https=27500 http://127.0.0.1:27500
    ```

    Run it in a terminal on the host, with `sudo` in front of each `tailscale` where your user is not Tailscale's
    operator. In a tailnet not set up for HTTPS yet, it says where you turn that on; run it again if the preview doesn't
    open afterwards. A box made before the change opens at the new address too, but names the old one in its own
    `PREVIEW_URL` until *Set Up Again…*. A development server may refuse a host name it doesn't know: allow the name in
    its settings. The plugin never runs the command, as it opens no port to the outside by itself. From then on who may reach
    the host in your tailnet can open the preview, also after a restart of the host; `tailscale serve --https=27500 off`
    ends it. After *Delete Box* with its chats a new box can get the same port, so end it then too.
  - **Memory.** A box may use up to 6 GB of memory, and as much swap again where the host has some, or what
    [*Memory per box*](reference.md#the-boxes-setting) or its own *Memory…* says; what such a limit is and is not stands
    in [Limits](limits.md). A box that runs gets a new number within seconds, without a restart. One that uses more than
    four fifths of a lower number, what Linux swapped out of it included, keeps the one it has, which the project's sheet says under *More*, and
    gets the lower one by itself once it uses less. That takes Podman 4.4.0 or later; with an older one the number holds from *Set Up Again* on (invariant B44).
    Podman before 5.1 starts a box again with the number it was made with; the one chosen follows about half a minute later.
    When a box runs out of memory, Linux ends a program in it, often a build or a test, of which the agent only sees
    `Killed`. The box's [row](reference.md#the-boxes-tab) says so.
  - **Services of `paseo.json`.** A service gets `HOST`, `PASEO_PORT`, `PASEO_URL` and each service's
    `PASEO_SERVICE_<NAME>_PORT` and `_URL`, and the port Paseo shows for it answers on the host's `127.0.0.1` while it
    runs, whether it listens on `HOST` or on every address in the box. Its `port` may be any free one from 1024, also
    the box's own preview ports, where it must listen on `HOST`; at a port below 1024, a taken one or another preview
    port (27100 to 27599, or what an older box has) it does not start, so keep `servicePorts.range` and what a
    `portScript` gives clear of them. While it does not listen yet, Paseo already shows it as healthy. Such a port is not reached at
    `AGENTBOX_PREVIEW_BASE` (invariant OS12).
  - **Chat history.** A link `~/.claude/projects/<folder name>` in your home points at the box's transcripts folder, so
    Paseo shows the history. Where something else is already there (your own history of the folder from before), it
    stays, no link is made, and the daemon log says so. Rewinding a conversation fails in a built-in box outside box
    mode: Paseo writes its fork file there as you and is refused (EACCES). In box mode it works ([Box mode: built-in
    boxes](#box-mode-built-in-boxes)).
  - **Worktrees.** Paseo puts a project's worktrees in `<base>/<hash>`: the base is `worktrees.root` of Paseo's
    `config.json` (relative to Paseo's home), else `$PASEO_HOME/worktrees`, and the hash is Paseo's of the project
    folder. The box mounts exactly that folder, never the base or one above it, and the plugin makes it when it is not
    there. It is not mounted, with a line in the daemon log, when it (or the nearest folder above it that is there) is
    reached through a link, holds the project folder or one of your home, Paseo's home or the plugin's data folder, lies
    in the data folder or (outside Paseo's home) in a hidden folder directly in your home, is, holds or lies in another
    box's folder, or Paseo's `config.json` is not a JSON object. One in the project folder gets no mount of its own, as
    the box has it with the project folder; a box made with such a mount before 1.0.2 starts nothing until you choose
    *Set Up Again…* under *More* in the project's sheet. Its owner is not changed: it stays yours, and so do the
    worktrees Paseo makes in it, which the box's user cannot write. As the project's Git belongs to the box's user,
    Paseo cannot make a worktree here anyway; worktrees in a built-in box work in [box mode](#box-mode-built-in-boxes).
    Agents, terminals and worktree setup and teardown commands start in the box only in the project folder and this
    folder; a start anywhere else is refused. A project whose Git repository root lies above the project folder gets its
    worktrees from Paseo in another folder, and starts there are refused. Changing `worktrees.root` reaches a box with
    *Set Up Again*, after a restart of the daemon. Each start in a worktree makes the chat history link for its working
    folder, as for the project folder, so Paseo shows, resumes and rewinds its chats too (rewinding outside box mode
    fails as above). A worktree Paseo removes leaves its link in `~/.claude/projects`: it still points only into the
    box's home and goes with *Delete Box* with the chats.
  - **Git identity.** The Git name and e-mail chosen in the plugin (*Enter Name…* in the *Setup*, or *Git name and e-mail*
    at the end of the tab) go into the box's `~/.gitconfig`. One that isn't chosen comes from your `user.name` and
    `user.email`, each read with `git config --global --get`; the plugin never writes those, and nothing else of your Git
    configuration goes into the box. A value that is not set gets no entry and a
    log line. A box made on a home that was kept keeps the name it had there until *Set Up Again*. In box mode they are the daemon's own values, which its starter takes from yours; one you no longer
    set stays ([Box mode: the Git identity](#box-mode-the-git-identity)).
- **Delete Box** removes the box's container (`podman rm --force`), also an old one of this box *Set Up Again* put aside. With *Also delete the box's chats and settings* it
  also removes its [snapshots](#snapshots) (`podman volume rm`), its home (`podman unshare rm -rf`), every history link into that home (the project folder's and the
  worktrees') and its record, which frees the preview ports. The project folder and its files always stay, and stay the
  box's unless you switch on *Also take the project back* ([Take a project back](#take-a-project-back)).
- **Set Up Again** first builds the box image anew, as *Build Image…* does (one already under way is joined; none
  [while the boxes' settings can't be read](#box-languages)),
  then replaces the box's container with one from the new image: the same project folder, home and preview port (the next free one while another program holds it),
  and Paseo's `uploads` folder, the CA file and Paseo's worktrees folder of the project as they are now. It reads
  the Git name and e-mail chosen in the plugin, or else your Git `user.name` and `user.email`,
  again and sets them inside the box with `git config --global` (a value that is not set, in box mode not set for the daemon, is removed there; one Git
  cannot read, or an empty one or one with control characters, is left as the box has it, as are both while the plugin's settings can't be read); the rest of the box's Git configuration stays. It changes no owner and no rights, and the history link stays, with two exceptions for a
  box whose creation failed after the box ran: the step inside the box that lets Paseo read the chat history runs
  then, unless it ran once, and a missing history link is made (a file or folder in its place stays). A build that
  fails ends it as *build failed* and leaves the box as it was. The old container goes only once the new one runs: until
  then it is stopped and put aside as `paseo-agentbox-<name>.old`, and when the new one does not start it comes back, as
  it was before, running or stopped, also after Paseo itself ended midway. Where another project's container has that name,
  the plugin never touches it: *Set Up Again* of a box with a container ends with *Podman refused to set the old box
  aside*, the box as it was, and the log names the container; once you know it isn't needed, remove it with
  `podman rm <its name>`. A box that was stopped is stopped again
  afterwards. The whole job may take the build's 30 minutes and a
  set up's 15. Programs installed by hand inside the box are gone afterwards; the files in the home stay. The exact
  calls: invariant B30.

- <a id="update-boxes"></a>**Update** renews everything in a box at once: base system, Git, Claude Code, Codex, the chosen
  [languages](#box-languages) and your own Containerfile. It does what *Set Up Again* does, with two differences. It builds a new image only when the one
  that is there is a day old or npm has [newer tools](#newer-tools). And a box in use isn't refused: it waits, and is
  updated by itself once nothing runs in it. *Update All…* at the head of the list builds one new image, then updates
  every box the same way, two at a time, the shared box and boxes without a project too. While it goes on, a row above
  the list says how far it is, and the tab's other buttons work as always. That row also ends the waiting of several
  boxes you updated one by one. No update ends by itself what runs: a box waits as long as an agent, a
  terminal, a service or another program runs in it, also over a restart of Paseo. The opened row names the programs that
  hold it and since when they run, so a forgotten one shows. An open terminal holds it until you
  close it. *Force Update…* there updates the box all the same: a dialog names what ends, also an agent in the middle of
  its work, and nothing ends before the new image is ready. If Paseo or the plugin restarts before that, the force is gone and
  the box waits again. *Stop Waiting* ends the waiting of one box, or in the row above the list that of all; those boxes stay as
  they are. An update never takes the proxy's CA from a box: while the plugin has none to give, a box that has it stays
  as it is and waits, and the row *Box* of the project's sheet says so. *Set Up Again* goes on without it. A box whose
  update failed goes on with its old container and isn't tried again by itself. It says *Update failed* until an update
  succeeds; while it waits again, only the opened row says so. If the image can't be built, the row above the list says
  why once, and the boxes left stay as they were. A box the plugin has no record of, or whose project folder is gone,
  can't be updated: the row *Box* of the project's sheet says so, and *Update All* passes it over and names it. When an
  *Update All* only waits for boxes in use, you can start a new one. It takes them over; if its image can't be built,
  they go on waiting for the last one. The exact rules: invariant B40.

- <a id="weekly-update"></a>**Every week by itself:** set *Update boxes automatically* at the end of the tab to *Weekly*
  (it is *Off* unless you do). Then *Update All* runs every Sunday at 3:00 in the time zone of the computer Paseo runs on,
  so each week a new image is downloaded and built. Under the setting stand the last run and the next one, in your own
  time zone. If Paseo was off then, one run follows, 10 minutes after its next start at the earliest. One that
  fails is not tried again before the next week; one whose time comes while an *Update All* builds or updates boxes is
  skipped. A box that is always in use holds up no other: it waits on and gets the newest image once it is free. It waits for your
  [agreement to the first build](#image-build-allowed). The exact rules: invariant B41.
- <a id="snapshots"></a>**Snapshots:** set *Snapshots of the boxes* at the end of the tab to *Hourly* (it is *Off*
  unless you do), and each box in which agents work gets a copy of its project folder, worktrees and chats every hour,
  up to the space you choose. *Snapshots* in the row *Box* of the project's sheet shows them, takes one at any time,
  also with the setting off, and restores one ([The snapshots of a box](reference.md#the-snapshots-of-a-box)). They lie
  in the Podman volume `paseo-agentbox-<box>.snapshots`, and what works on them is a container of the same name that
  Podman removes once it is done. The exact rules: invariant B46.

**Instructions for the agents.** Every agent that opens to work in a box gets instructions for its box appended to its
system prompt, when its provider applies appended texts (Claude Code and Codex do): the proxy and its CA, Git without
credentials, SSH services, the preview, files the user attaches, and what does not work in a box.
They are the same at every open and name variables, never their values (invariants AI1 to AI3, `server/agent-instructions.ts`).

### Sign in in a box

A box begins without your logins, and [its project's sheet](reference.md#a-projects-sheet) says so in the row *Sign in*, with
the commands to copy. Open a terminal of the project in Paseo (it runs in the project's box) and sign in
once; the login lies in the box's home and stays there with *Set Up Again*:

- **Claude Code:** start `claude` and type `/login`.
- **Codex:** `codex login --device-auth`, which shows a code to enter in a browser. A login that waits for the browser
  on the box's own `localhost` does not work, as your browser does not reach it.

Claude needs no login in the box while it runs through [a gateway of yours](claude-accounts.md#built-in-boxes).

### Take a project back

Outside box mode the plugin gives a project's files to its box, and they stay the box's until you take them back: not
with *Delete Box* alone, and not when you remove the plugin. To own them again:

- Switch on *Also take the project back* in the dialog of *Delete Box…*, or
- once the box is deleted, choose *Take Project Back…* in the row *Box* of the project's sheet.

Only what the box's user owns in the project folder becomes yours; what another user has there stays theirs, and the
box's kept home, with its logins and chats, stays the box's. It takes up to a few minutes with very many files. If it
stops midway, the row says that some of the files may still belong to a box: choose it again and it goes on, or *Create
Box…*, which first takes everything back and then gives it to the new box. It waits for nothing: while the box is still
there, or something still changes the files, it ends and says so (invariant B52).

Know before you do it:

- The next start of an agent, a terminal or a command in the project makes a box again and gives it the files again.
- What agents changed stays, also Git hooks and settings in the project. In the box they ran there; now they run as
  you. Look at them before you use Git in the project yourself.
- Files whose rights lock out their owner, such as a folder of mode 000 an agent made, are now yours with those rights,
  and *Create Box* ends at them until you change that (`chmod -R u+rwX`).

Without the app, or for a project Paseo doesn't list any more, run in a terminal on the computer Paseo runs on, as the
user Podman runs as, once the box is deleted:

```bash
podman unshare chown -R -P -h --from=1001 0:0 /path/to/the/project
```

`0:0` is you, as rootless Podman counts, and `1001` the box's user.

Not in box mode: there you gave the folders to the boxes' user yourself, and `off` gives only `PASEO_HOME` back
([Box mode: hand over the folders](#box-mode-hand-over-the-folders)).

### SSH services

An SSH service of Agent Vault lets an agent run commands on a server without its password or key. Assign it to a project
like any other service. The agent reaches it with `infisical agent-vault connect <name>`; its instructions say how. Two
things have to be there:

1. **An address of the proxy without TLS in front of it.** With an `http://` proxy URL there is nothing to do. With an
   `https://` one, make the proxy's own port (17323 unless you changed it) reachable from the boxes too, and enter it
   under *Agent Vault → Settings → Behavior → Proxy address for SSH*, such as `192.0.2.10:17323`. `connect` sends the
   token only over the proxy's own TLS; another program that uses this port as a plain proxy would send it in clear text,
   so open it in a private network only. With the network guard, no address of this computer works.
2. **Infisical's CLI (0.45.6 or later) and `ssh` in the box.** The plugin's box image has neither. For built-in boxes add
   them with an [own Containerfile](#built-in-boxes-own-containerfile-and-agent-rules); the version and the checksum come
   from [the CLI's releases](https://github.com/Infisical/cli/releases) (`checksums.txt`, the line of
   `cli_<version>_linux_amd64.tar.gz`, on ARM `arm64`):

   ```Dockerfile
   ARG BOX_IMAGE
   FROM ${BOX_IMAGE}
   USER 0:0
   RUN apt-get update && apt-get install -y --no-install-recommends openssh-client && rm -rf /var/lib/apt/lists/*
   RUN curl -fsSL -o /tmp/cli.tar.gz https://github.com/Infisical/cli/releases/download/v<version>/cli_<version>_linux_amd64.tar.gz \
    && echo "<checksum>  /tmp/cli.tar.gz" | sha256sum -c - \
    && tar -xzf /tmp/cli.tar.gz -C /usr/local/bin infisical \
    && rm /tmp/cli.tar.gz
   USER 1000:1000
   ```

What such a service can't do, and how to use it without losing output, stands in [Limits](limits.md#ssh-services).

### Built-in boxes: own Containerfile and agent rules

The admin of the host can add packages and the agents' rules to every built-in box, with three variables in the
daemon's environment (`Environment=` in its unit; never a plugin setting, which any
connected app may change, see [Security](security.md#own-files)). Each is optional; without them nothing changes.

| Variable | What it names | In the box |
| --- | --- | --- |
| `AGENTBOX_BOX_CONTAINERFILE` | a Containerfile built on the plugin's image, with the chosen languages | the image every box starts from |
| `AGENTBOX_BOX_CLAUDE_SETTINGS` | Claude Code's managed settings, a JSON object | `/etc/claude-code/managed-settings.json`, read-only |
| `AGENTBOX_BOX_CODEX_REQUIREMENTS` | Codex's `requirements.toml` (rules users can't override) | `/etc/codex/requirements.toml`, read-only |

- **The files.** Each an absolute path to a regular file of at most 64 KiB, reached without links, that only root or you
  can change, nor any folder above it (the rule of the program check); not in a folder a box or the daemon writes
  ([which](security.md#own-files)). Outside box mode the box reads a rules file itself, so it has to be readable by
  others (`chmod o+r`; the folders above it may stay closed). Otherwise *Create Box* and *Set Up Again* start no box and
  fail with a fixed reason (*own Containerfile not usable*, *agent rules not usable*); the daemon log names the
  variable, the path and why, never the file's text. Outside box mode a stopped box doesn't start either while a rules file is
  not there, as it mounts the file itself; running boxes go on. Claude Code's file must be a JSON object: Claude Code does not
  start with one it cannot read. Codex's file is not checked. Codex's `/etc/codex/managed_config.toml` is not offered: a
  user can change those defaults during a run.
- **When its build fails**, the daemon log names the step (its number and instruction, not its text) and the exit code,
  but not the reason, as Podman's output cannot be told apart for sure from what your commands print, which may hold a
  secret. To see it, run the build by hand; a common reason is a full disk.
- **The Containerfile** must begin with the first two lines of this example (blank lines and comments before them are
  fine); what follows is yours:

  ```Dockerfile
  ARG BOX_IMAGE
  FROM ${BOX_IMAGE}
  USER 0:0
  RUN apt-get update && apt-get install -y --no-install-recommends jq && rm -rf /var/lib/apt/lists/*
  USER 1000:1000
  ```

  Each image build, whatever starts it, builds the plugin's image first, then with [languages](#box-languages) the one with
  them, then this one on the last with `--build-arg=BOX_IMAGE=<that image>` and `--pull=missing` (it is only on this
  computer), all within the build's 30 minutes. The plugin copies only the text to `box-image/own/` in its data folder and builds
  there, so `COPY` and `ADD` reach no file of yours. The image is `localhost/paseo-agentbox-box-own:<plugin
  version>-<first 12 characters of the text's sha256>` (with languages the sha256 is over the name of the image with them
  too); boxes start from it and are up to date only on it, so a changed
  Containerfile shows every box as *Update available*. A failed own build shows *own build failed*; the daemon log says why. The
  *Box image* line says that this computer's additions are built in; the build dialog says it too.
- **Your Containerfile and the languages.** They are in `BOX_IMAGE`. When the last stage of yours is built on another base,
  the boxes lack them: *Languages* and its dialog then say *Not in the box image* and which, by the label
  `paseo-agentbox.languages` of the finished image. End with `FROM ${BOX_IMAGE}` and copy from the other stages what you
  need. A Go or Rust you install yourself stays beside the chosen one, which lies in `/opt/go` or `/opt/rust` with links in
  `/usr/local/bin`: a plain `ln -s` onto such a name, `go` or `cargo` for example, fails your build, so use `ln -sf`, or
  don't tick that language.
- **Claude Code's settings and the languages.** The image with languages has settings for Claude Code of its own,
  `/etc/claude-code/managed-settings.d/10-agentbox-languages.json`, which Claude Code reads after your
  `managed-settings.json`. Yours still win, as the build leaves out what these keys of theirs decide:

  | In your `managed-settings.json` | Left out of the image |
  | --- | --- |
  | `enabledPlugins`: `typescript-lsp@paseo-agentbox`, `pyright-lsp@…`, `gopls-lsp@…`, `rust-analyzer-lsp@…` or `csharp-lsp@…`, on or off | the plugin of that language; its tools stay |
  | `enabledPlugins`: Claude Code's official one, such as `gopls-lsp@claude-plugins-official`, set to `false` | the same; set to `true` it changes nothing |
  | `enabledPlugins`: any key that begins with `lsp-enforcement-kit@`, on or off | the LSP Enforcement Kit |
  | `env`: `LSP_KIT_MANAGED_DIR` | that variable, which tells the kit, or one of your own, of the languages' plugins |

  The build reads the file `AGENTBOX_BOX_CLAUDE_SETTINGS` names, not one your Containerfile writes into the image. So
  `"lsp-enforcement-kit@paseo-agentbox": false` there keeps the kit out of every box. With `strictKnownMarketplaces` in
  yours, allow the image's folder too ([Limits](limits.md#box-languages)).
- **Changes** reach a box with *Set Up Again*: the Containerfile through the new image; a rules file outside box mode
  at once when written in place (the box mounts the file itself; an editor that saves through a new file needs *Set
  Up Again* too), in box mode with the next copy (*Create Box*, *Set Up Again*). What your Claude settings say of the
  languages' plugins, the kit and its variable counts from the next image build on, as the image's own file is read
  after yours: a change there that leaves out something else by the table above shows every box as *Update available*, any
  other changes no box. To get a plugin or the kit back into the image, remove its key: `true` instead of `false` does that
  only at the official plugin's name. Without a build, the box's [own file](#built-in-boxes-rules-per-box) decides, which
  Claude Code reads after the image's.
- **Leave `CMD` as it is.** One that starts further programs keeps the box *in use* for *Set Up Again* all the time; then
  use *Delete Box*, which keeps the files and chats, and *Create Box*.
- The exact calls and rules: invariants B28, B29 and B53.

### Built-in boxes: rules per box

Boxes can be kept differently strict (a box that only reads beside one that sends), with a folder of rules per box
that adds to the rules for every box above and never replaces them. The daemon's environment names the folder,
`AGENTBOX_BOX_PROJECT_RULES` (in box mode `--box-project-rules`, see [Box mode](#box-mode-built-in-boxes)); without
it nothing changes. In it, one subfolder per box, named as the box; a box without one gets only the rules for every box.
Each part of a box's subfolder is optional, and the box gets it read-only:

| In the subfolder | In the box |
| --- | --- |
| `managed-settings.json` (a JSON object) | `/etc/claude-code/managed-settings.d/50-<box>.json`: Claude Code merges it after `managed-settings.json` |
| `CLAUDE.md` | `/etc/claude-code/CLAUDE.md`, Claude Code's rules text of its admin |
| `.claude/` (skills, subagents) | `/etc/claude-code/.claude` |
| `hooks/`, `bin/` | `/etc/claude-code/hooks`, `/etc/claude-code/bin`, for the settings to name |
| `codex-skills/` | `/etc/codex/skills`, Codex's skills of its system layer |
| `no-preview` (a file, empty) | nothing: the box has no preview (no port published, no `PREVIEW_URL` or `PREVIEW_URLS`, no link in the tab), and a service of `paseo.json` runs without being reachable from outside the box |

- **Rules text.** Put a box's text in its `CLAUDE.md`, never as `claudeMd` in its settings: a key of a later file
  replaces the same key of the rules for every box.
- **What the settings do.** What a box may do is the settings' work, not the plugin's: turn the image's plugins off
  (`enabledPlugins`), allow only Claude's own hooks and permission rules (`allowManagedHooksOnly`,
  `allowManagedPermissionRulesOnly`), so hooks and `Bash(*)` allowances in the box's home and project do not work,
  and name a hook from `/etc/claude-code/hooks`.
- **With [languages](#box-languages)**, `"gopls-lsp@paseo-agentbox": false` in `enabledPlugins` takes Go's language server
  away from Claude in that box and leaves the tools; the other languages' names stand
  [above](#built-in-boxes-own-containerfile-and-agent-rules). Then turn the kit off too, `"lsp-enforcement-kit@paseo-agentbox":
  false`, as it would refuse searches for want of that server ([Limits](limits.md#box-languages)). `allowManagedHooksOnly`
  leaves the image's plugins and kit on ([Security](security.md#box-languages)).
- **Codex.** Codex reads one `requirements.toml` and no drop-in folder for it, so a box gets Codex's skills only; its
  requirements stay those for every box.
- **The folder** has to be one no box can change: an absolute path reached without links, root's or yours alone to
  change, with every folder above it (the rule of the program check), not in Paseo's home, the plugin's data folder, a
  data root or the box homes' folder. Everything in it is a file or a folder that only root or you can change; at
  most 256 entries and 1 MiB of files per box, `managed-settings.json` at most 64 KiB of it. Outside box mode the box reads the parts itself, so they have to be
  readable by others (`chmod -R o+rX`). Any other entry in a subfolder, or settings that are no JSON object, start no
  box: *Create Box* and *Set Up Again* fail with *agent rules not usable*; the daemon log names the path and why.
- **Changes** reach a box with *Set Up Again* (outside box mode, a file changed in place at once).
- The exact calls and rules: invariant B35.

### Other plugins with a wrapper of their own

Paseo lets one plugin wrap a start ([how](limits.md#boxes-what-paseo-runs-on-the-host)). A plugin with its own wrapper
therefore stops agents, terminals and worktree commands in either order; turn it off on this host. What Agentbox
refuses, where the tab shows it, and that a plugin without a wrap changes nothing: invariant LW5.

## Setup checklist

The *Boxes* tab says in its section *Setup* what is left to do on this host, one row per step (*Setup · 2 steps left*),
each with its light, why it matters and at most one button that does it or leads to it: *Show How* opens the step's
topic of [Recommended hardening](hardening.md#standard), whose paragraph *To put it right* has the commands. The steps
come in the order they matter: first those without which no agent starts, then what does not work, then what is worth
doing. Once an answer says that one of the first two is open, the section stands above the projects and the first of
these steps with a button has the green one; else it stands below them. A read that fails moves nothing. Agent Vault is
optional: while nothing of it is entered, *Connect Agent Vault* is only worth doing, and *Not Needed* in the opened step
puts it away for this computer, on every device; the *Agent Vault* tab connects it all the same. What asks for
nothing is one last row (*Everything is set up*, or *Everything else is set up* while steps are left; where a check that
only hardens this host is not fine, *Everything needed is set up*), which opens every other check with its sentence and,
where it is not fine, its word, the stage the boxes stand at (invariant LW4), and the buttons for what can be done all
the same.

Behind the steps stand the plugin's checks, each with a light (green, yellow, red). They only read; what
changes something on this computer is a button that asks first: *Build Image…*, and *Turn Off…*,
which turns off Paseo's agent tools for every agent of this host and nothing else in Paseo's settings. *Enter Name…* and
*Not Needed* change only the plugin's own settings. The checks: Paseo can wrap starts (every enabled provider applies the launch wrap), Podman rootless (4.2.0 or later), the
box image (with the build button), Infisical, the Agent Vault proxy, Paseo's agent tools off, the daemon user without
admin group, the Git identity, and box mode (its row opens a screen of its own, [Box mode: set up from the
app](#box-mode-set-up-from-the-app)). Without Podman its step copies the command that installs it, on Debian from 13,
Ubuntu from 26.04, Fedora from 42 and Arch, whose packages have a recent enough pasta; elsewhere it leads to [Standard: rootless Podman](hardening.md#standard-rootless-podman). The admin group, and box mode that is merely off, never become a step: they only
make this host harder to break into. A provider counts in these checks while Paseo may start it: enabled and its program
found (Paseo lists its providers as enabled until told otherwise, installed or not, [these
too](limits.md#boxes-what-paseo-runs-on-the-host); one it reports `unavailable` counts as off).

**Install Claude Code or Codex on the host too.** Paseo looks for each provider's program (`claude`, `codex`) on the
daemon's `PATH` and offers no agent of a provider without it, also when the agent runs in a box. The host's program does
not run the agent of a built-in box, the image's own does; what Paseo runs with the host's is in
[Limits](limits.md#boxes-what-paseo-runs-on-the-host). For a provider with a `command` of its own in Paseo's config
Paseo looks for that command's first word instead; in box mode that is the guard the setup puts there. While no provider
counts as on, the check "Paseo can wrap starts" is red and the setup says *Install Claude Code or Codex*; this closes no
start, so terminals and commands go on. Paseo keeps what it found: after the install, refresh its providers or restart
the daemon, or the step stays until Paseo looks again by itself.

Right after the daemon starts, Paseo still looks for its providers' programs: while a provider that would get the
agent tools is still loading, a start waits up to 5 seconds for Paseo to find it, then is refused. In box mode the check "Paseo can wrap
starts" is red too while a provider other than Claude and Codex counts as on ([Box mode: set up and back](#box-mode-set-up-and-back)). In box
mode the check *Box mode* is red while its [network guard](#box-mode-the-network-guard) is off or its state
cannot be read, and while the [box homes' folder](#box-mode-built-in-boxes) is missing or can't be used.

A check whose program the [program check](#boxes) refused (Podman for Podman and the box image, Git for the Git
identity; `setpriv`, `systemctl`, `systemd-run` or `paseo` for box mode) says so rather than "no answer", with the fix
behind *Show How ↗* (for box mode, which asks for no step then, in the opened last row) and in the report: most often a
folder of the daemon's `PATH` group or others can write ([umask 002](#umask-002)). Neither the tab nor the report names
the folder; the daemon log does.

A red check closes every start, so Paseo opens nothing and says "Agentbox: setup is not complete, so nothing starts.
Open the Boxes tab in Agentbox's settings to see what is missing.", with the step's name where only one closes starts
("Do this first: Turn off Paseo's agent tools."), and its step says *Agents can't start until then*. These checks close
starts:

- *Paseo can wrap starts*, but not while the only reason is that no provider counts as on;
- *Podman* and the *box image*: missing and not buildable, or missing before you agreed to its [first
  build](#image-build-allowed) (while that alone closes, the start names *Build Image* instead);
- *Paseo's agent tools off*, whenever a provider is behind a wrap;
- *Box mode*, in box mode while its [network guard](#box-mode-the-network-guard) is off or its state cannot be read.

Each start reads these checks anew (Podman and the image at most every 30 seconds while they close nothing; the tab
reads them anew each time). While all that closes is that Podman did not answer in time, most often because the computer
is busy, the start says so instead and to try again in a minute. Infisical and the proxy close starts only with *When no
session can be fetched* set to *Refuse the start*, and their step says so only where it refuses a start that needs a
session: Infisical's last read failed, or the proxy URL is missing while Infisical is set up. The start then fails with
the reason Infisical gave. A connection not set up at all, or a proxy CA not fetched, lets starts go on without a
session or without the CA. The admin group and the Git identity close nothing and are yellow at most (the Git identity
red only while the program check refuses Git); box mode closes nothing otherwise.

*Copy Report* at the right end of the section's head copies every check as fixed words only (no token, path or host
name), for a bug report.

## Support

The plugin is provided as is, without support. Issues are for bugs only: add the report that *Copy Report* in the
section *Setup* (the *Boxes* tab) copies. What is tested: [Built-in boxes](#built-in-boxes).

## Paseo CLI

Paseo gives plugins no API for its schedules, so the parts of the plugin that list, create and delete them (the
Switchboard part, which does the [messages and scheduled runs](messages.md)) call Paseo's own CLI. The daemon runs it as
`paseo`, as its `PATH` finds it; no setting names another program. Each call runs:

- with one of three argument lists: `schedule ls --json`; `schedule delete <id> --json`, the ID of letters,
  digits, `_` and `-`, starting with a letter or digit; or `schedule create --cwd <folder> --cron <cron>
  [--timezone <zone>] --provider <provider> --mode <mode> --expires-in <seconds>s --no-archive-on-finish --name
  <name> --json -- <prompt>`, where no value but the prompt may start with `-`, and the prompt comes last, after
  `--`;
- without a shell, in the folder `/`, as the daemon user, in a process group of its own;
- for at most 30 seconds; when the call ends, also earlier, everything in its process group is killed; reading at
  most 1 MiB of each output (more counts as a failure);
- with only these variables of the daemon's environment, those that are set:

| Variable | Why |
|---|---|
| `PATH` | To find `paseo`, and the `node` it runs with. |
| `HOME` | The CLI's default home, `~/.paseo`, when `PASEO_HOME` is not set. In box mode (also one the plugin refuses) always `/nonexistent`, not the daemon's (invariant PC2). |
| `NODE_DISABLE_COMPILE_CACHE` | Not the daemon's: `1` in box mode (also one the plugin refuses), so the CLI runs no compiled code from `PASEO_HOME` (invariant BM37). |
| `PASEO_HOME` | The daemon's home: the CLI finds the running daemon there, and the socket by which the daemon lets its own user in without a password (`paseo.pid` names it). |

**What rights it needs.** The daemon looks `paseo` up on its `PATH` itself, takes the first file of that name it
may run, and starts that file by its path. It needs the same rights as `podman`, and so does every folder of the `PATH` it
gets ([what is checked, and what not](security.md#paseo-cli-check)). A run whose `paseo` fails is not started: the schedules screens say the call
failed, and the daemon log names the path and why, such as `paseo cli: /opt/paseo/bin is writable by group or others`.
After a fix (such as `chmod go-w`, or taking the folder out of the daemon's `PATH`), the next run works again,
without a restart.

In box mode the starter gives the daemon a `PATH` of its own: box mode's `bin` (the git wrapper and the `npm` shim),
the folder of `node`, the folder of the `paseo` it was given (`--paseo`), `/usr/bin` and `/bin`. So the plugin finds
the same `paseo` the daemon runs, also where npm's prefix is not node's.

Left out on purpose: `PASEO_HOST` (it would send the CLI to another daemon, and next to `PASEO_HOME` the CLI
refuses to run), `PASEO_PASSWORD` (the local daemon lets its own user in without it, so the password stays in
the daemon), `PASEO_AGENT_ID` and `PASEO_WORKSPACE_ID` (the CLI would act for an agent or in a workspace), and
everything else, this plugin's variables and proxy settings too.

### In your terminal, in box mode

In box mode the daemon runs as the boxes' user (`box-mode/paseo-daemon.sh`, and
[Limits](limits.md#box-mode-what-the-kernel-must-offer)), and `PASEO_HOME` belongs to that user. The plugin's own calls
above do not change: they run inside the daemon, as that user already. Your own `paseo` in a terminal of the host,
though, reaches neither the daemon's socket nor the file in `PASEO_HOME` that names it. Run it through the wrapper the plugin ships,
`box-mode/paseo-cli.sh`, and `paseo ls`, `paseo send` and the other commands work as before.

[Box mode's setup](#box-mode-set-up-and-back) copies the wrapper with its second half and `checks.sh` into a folder
of yours (`~/.local/lib/paseo-box/box-mode`, never where the plugin is installed: that is in `PASEO_HOME`, which the
boxes' user may write, and the wrapper's second half runs as you) and links it as `paseo` in a folder with nothing else in it, `~/.local/lib/paseo-box/cli`. That folder
must come before every other `paseo` on your `PATH`; put this line into your shell's profile before the setup (the
folder need not be there yet):

```sh
export PATH="$HOME/.local/lib/paseo-box/cli:$PATH"
```

Going back removes the copies, the link and the folder (a file you put there meanwhile stays, and the folder with it). `~/.local/bin/paseo` stays as it is: with npm's prefix `~/.local` it is
npm's link to Paseo itself. Only a link to the wrapper there, which an older version of the setup made, is removed, by
`on` and by `off`.

The wrapper enters your rootless user namespace (`podman unshare`) and starts the first `paseo` on your `PATH` that
is not itself, as the owner of `PASEO_HOME` there, with `setpriv --no-new-privs` and no other groups. Every argument
reaches `paseo` unchanged, read by no shell. `paseo` gets a clean environment: `HOME=/nonexistent`,
`NODE_DISABLE_COMPILE_CACHE=1`, `PASEO_HOME` (yours, or Paseo's default `~/.paseo`), `PATH` (the folder of your `node`, `/usr/bin` and `/bin`), and of yours only `TERM`,
`COLORTERM`, `NO_COLOR`, `LANG`, `LC_ALL` and `TZ`. A token you have exported does not reach it: the boxes' user,
the daemon's, could read it there. `paseo`, `node` and every folder on the way to them must be readable for the
boxes' user, as for the daemon.

It prints one sentence, exits 78 and runs nothing when:

- its folder, `paseo-cli-ns.sh` or `checks.sh` (the checks it shares with box mode's starter) is not yours, or group or
  others may write it;
- `PASEO_HOST` is set (Paseo's CLI refuses it next to `PASEO_HOME`; for another daemon run
  `paseo` by its own path, with `NODE_DISABLE_COMPILE_CACHE=1`: without the variable a newer Paseo runs compiled code from `PASEO_HOME` as
  you, [Security](security.md#box-mode-the-daemons-module-search));
- the command starts the daemon (`start`, `onboard`, `daemon start`, `daemon run`, and `paseo` alone or with a first
  `--relay` or `--no-relay`, which Paseo runs as `onboard`): in box mode the daemon starts
  only through box mode's own service, with its mounts;
- it finds no other `paseo`, no `node` or no `setpriv` on your `PATH`;
- `PASEO_HOME` is no absolute path, no folder reached without links, belongs to you (no box mode on this host: run
  `paseo` itself), or to no user of your namespace.

## Box mode: a Paseo patched for it

Paseo asks the plugins for a wrap before it runs `worktree.servicePorts.portScript` from a project's `paseo.json`, but
runs it on the host when none gives one, and in box mode a box can write that file. So box mode runs only a Paseo
patched to refuse a port script without a plugin's wrap ([Security](security.md#box-mode-what-a-project-names)). [Box
mode's setup](#box-mode-set-up-and-back) does all of this for you; by hand it is for a Paseo you installed or updated
yourself. The plugin ships the patch as `box-mode/apply-patch.mjs` (`<plugin>` is the folder the plugin is installed in,
which `paseo plugin ls` names):

1. Install Paseo as your own user, so that only you (or root) can change it: the starter refuses a Paseo whose port
   allocator, any other file of a package node loads for it, or any folder above them, group or others may write.
2. Patch it, after every install and every update of Paseo:
   `node <plugin>/box-mode/apply-patch.mjs <the folder of @getpaseo/server>`. For a global npm install that folder is
   `$(npm root -g)/@getpaseo/cli/node_modules/@getpaseo/server`. `--check` only reports.
3. Restart the daemon through box mode's starter.

The patch changes Paseo's terminal hook, its one step before a worktree command or a port script
(`prepareLifecycleCommand`), the allocator by one line, which git folder Paseo takes for a project's when it reads one
without git ([Security](security.md#box-mode-paseos-own-git)), and where Paseo starts its terminal worker from
(`node apply-patch.mjs --files` names the files): only from the copy the starter makes as you in the folder its
`--worker-copies` names (setup: `~/.local/lib/paseo-box/terminal-worker`), never from Paseo's own copy in `PASEO_HOME`
([Security](security.md#box-mode-the-daemons-module-search)). It writes nothing unless every anchor fits exactly, the
allocator runs the port script only through that step and behind the wrap (with purpose `port`, as Paseo does since
getpaseo/paseo#14382), and each place it closes is the only one of its kind in the package's code (the allocator names
`portScript`, one terminal manager, two runs of a worktree command). It writes the allocator last, and the allocator's
line carries a digest of the patch, so its sha256 stands for the whole patch. Every Paseo the plugin
runs on has that step (from 0.23.0, `FLOOR` in `box-mode/paseo-updater.mjs`). At each start the starter checks the allocator node loads for the CLI against
`box-mode/allocator-sha256.txt`, and who may change every file and folder of every package node loads for the CLI and
the server (the CLI itself, the server, `@getpaseo/plugin` and every package they name; no links in them); otherwise it
prints one sentence, exits 78 and starts nothing (invariant BM14). Paseo's update button cannot update a Paseo the
daemon cannot change: without box
mode's updater it shows npm's error, and you update Paseo yourself (steps 2 and 3). With it, the button works
([Box mode: Paseo's update button](#box-mode-paseos-update-button)).

A port script, a terminal and a `worktree.setup` or `worktree.teardown` command run only behind the plugin's wrap,
which the plugin's own starter gives in built-in mode ([Box mode: built-in boxes](#box-mode-built-in-boxes)). Without
it, Agentbox turned off for example, each is refused in box mode, with the error shown in the app
([Security](security.md#box-mode-what-a-project-names)).

A Paseo patched by an older version of the patch does not take the new one ("already patched"), and the starter
refuses it, as its allocator's sha256 is no longer on the allowlist: install Paseo anew
(`npm install -g @getpaseo/cli`), then patch it (step 2) or run `setup.sh on`. With box mode on,
[`setup.sh update`](#paseo-installed-anew) patches it.

## Box mode: Paseo's update button

Paseo's update button runs `npm -g ls @getpaseo/cli` and `npm install -g @getpaseo/cli@latest` (from a nightly
`@nightly`, which the updater refuses), and in box mode the daemon cannot change Paseo's install. The plugin ships an
updater that runs as you and does the update for it (`box-mode/paseo-updater.mjs`), with a user unit and its socket
(`box-mode/paseo-box-updater.service` and `paseo-box-updater.socket`).

[Box mode's setup](#box-mode-set-up-and-back) takes these steps for you; by hand they are:

1. Copy `paseo-updater.mjs`, `apply-patch.mjs`, `allocator-sha256.txt` and `worker-copy.mjs` from the plugin's
   `box-mode/` folder into one folder of your own, in a terminal as you (`podman unshare cp <the four files>
   ~/.local/lib/paseo-box/box-mode/`): never use them where the plugin is installed, in `PASEO_HOME`, which the boxes'
   user may write, while the updater runs as you. Copy them again after each update of the plugin.
2. Copy the two unit files into `~/.config/systemd/user/` and fill in the paths: `@NODE@` your `node` (absolute; the
   updater runs the `npm` beside it), `@LIB@` the folder of step 1, `@PREFIX@` the npm prefix of Paseo's install
   (`npm prefix -g`), `@COPIES@` the folder of the terminal worker's copies the starter gets as `--worker-copies`
   (the updater makes the copy of a new Paseo there), `@SOCKET@` the socket, in a folder of yours that the
   boxes' user may pass and no one else may write, as for the Podman socket (for example `~/.local/share/paseo-box/update.sock`).
3. `systemctl --user daemon-reload && systemctl --user enable --now paseo-box-updater.socket`.
4. Start box mode's starter with `--update-socket <socket>` as well.

The starter checks the socket as it checks the Podman socket, gives it mode 600 and hands it to the boxes' user, and
names it to the daemon's `npm`, which is the shim `box-mode/bin/npm`, first in the daemon's `PATH`. The shim sends
only Paseo's two update calls to the updater, as one line each (through `box-mode/update-client.mjs`); every other
`npm` runs the real npm unchanged. The
updater asks the registry for the exact version, installs it into a stage beside the install, patches it, checks the
patched allocator against `allocator-sha256.txt`, and only then swaps it in with one rename. Paseo restarts its worker
on the new version. Anything else changes nothing, and the app shows the reason in one sentence. The one exception: when
the new version's terminal worker cannot be copied, the new version stays installed, and the sentence says that terminals
start again after a restart of the daemon. What it refuses and
its limits: [Limits](limits.md#boxes-what-paseo-runs-on-the-host); what the daemon can and cannot do through it:
[Security](security.md#box-mode-paseos-update-button).

The updater refuses to start (exit 78, in the unit's journal) when its own files, the install or a folder above them
can be changed by anyone but root and you, and when it is not started by its socket unit. A stage left by a stop in
between is removed at its next start. systemd keeps the socket while the updater restarts; after a restart of the
socket unit, restart the daemon, as for the Podman socket. `--allow-nightly` at the end of the unit's `ExecStart` lets
it take nightlies; `--registry <url>` takes another registry. Set either in a drop-in, which an
[update](#box-mode-update) keeps: `systemctl --user edit paseo-box-updater.service`, there `[Service]`, an empty
`ExecStart=` and the changed one. A change in the unit itself makes `setup.sh update` refuse.

## Box mode: plugins from a Git source

In box mode Paseo installs and updates no plugin from a Git source (`github:owner/repo`, an address of a repository, or
one of Paseo's directory that names a Git commit): its Git has no way to the network there and writes no folder
of the daemon's ([Security](security.md#box-mode-paseos-own-git)). The plugin store shows "Git command failed" with a
sentence that says so; *Retry* changes nothing.

- **Install it from npm** where the plugin has a package (`npm:<package>`). That works unless the package itself
  depends on something from Git.
- **One that is installed already** runs on but stays at its version, also when an update closes a security hole. Look
  at its repository yourself, or remove the plugin and install its npm package. Paseo
  deletes the plugin's settings with it, so note them first.

## Box mode: Podman over its socket

In box mode the daemon runs as the boxes' user, which cannot run your rootless Podman itself. It reaches Podman over the
API socket of your own Podman service instead, and so does every program it starts on the host, such as the plugin's own
starter.

**The service.** Run `podman system service --time=0 unix://<socket>` as your user, for example as a user unit, and
start box mode's starter with `--podman-socket <socket>`. The socket must lie in no data root (every box mounts one
and runs as the boxes' user). Its folder must be yours, and group and others must not be able to write it; every
folder above it must be root's or yours, closed to group and others unless sticky (as `/tmp`). The boxes' user must
be able to pass every folder on the way, as it does for `node` and `paseo`. Podman's own `podman.socket` unit does not
fit: its socket lies in `$XDG_RUNTIME_DIR` (`/run/user/<uid>`, mode 700), which the boxes' user cannot pass. A
folder of your own works, such as `~/.local/share/paseo-box/podman.sock` with `~/.local/share/paseo-box` mode 755,
and a home, `~/.local` and `~/.local/share` the boxes' user may pass (`chmod o+x ~ ~/.local ~/.local/share`: the
last two are often mode 700, as the XDG specification asks).

**What the starter does with it.** At each start, inside your namespace and before the daemon runs, it gives the
socket mode 600 and hands it to the boxes' user (the same as `chmod 600` and then `podman unshare chown <uid>`), so
no other user of your namespace can open it. From then on your own `podman --remote` cannot use that socket either;
your local `podman` works as before. It sets `CONTAINER_HOST=unix://<socket>` in the daemon's environment, so every
`podman` the daemon starts talks to the service (Podman runs remote when the variable is set). Restart the daemon
after you restart the service: a new socket is your own again until the starter hands it over.
A service unit of your own needs `KillMode=process`, as `box-mode/paseo-box-podman.service` has it: with systemd's
default a restart of the service ends pasta too, and every running box loses its network until you restart it.

It prints one sentence, exits 78 and starts nothing, and leaves the socket as it is, when the socket is no absolute
path, no socket, a link, in a data root, in a folder others may write or below one that is neither root's nor yours
alone, when it belongs to neither you nor the boxes' user, or when the boxes' user cannot reach it.

**Podman over the socket.** The plugin's own Podman calls get `CONTAINER_HOST`
([Box mode: built-in boxes](#box-mode-built-in-boxes)), and so does every program the daemon starts, so a terminal of
the app can enter its box. Through the socket, `podman exec` with input and with a terminal works, so does `podman start` of a stopped box.
`podman unshare` does not work over the socket. Files of a box the daemon owns already and changes directly; what
must belong to you is done by a short helper container over the socket (`podman run --rm`: uid 0 in the container is
you).

## Box mode: the daemon's temporary folder

At each start the starter makes `/tmp/pb-<12 hex digits>` as the boxes' user, mode 700, and sets it as the daemon's
`TMPDIR`. The name comes from your user, the boxes' user and `PASEO_HOME`, so each daemon has a folder of its own, the
same at every start. Paseo's terminal worker puts its socket in `PASEO_HOME` and, when that path is too long for a
socket (107 bytes; with `~/.paseo` already at a user name of about five letters), in `$TMPDIR/paseo-<uid>`. Without
its own `TMPDIR` the daemon fell back to `/tmp/paseo-<uid>`, with the uid it sees in your namespace: when your own uid
is the same number (often 1001, the second user of a machine), a Paseo of yours may have made that folder first, and
every terminal and port script of the daemon failed ("... is owned by uid 0, not 1001").

When a folder of that name is not the boxes' user's with mode 700 (invariant BM31), the starter leaves it as it is,
gives the daemon a new folder from `mktemp` instead and says so in its log. The folder stays after the daemon stops;
`/tmp` is emptied at the next boot.

The plugin's Podman calls get this `TMPDIR` too. The daemon has no `XDG_RUNTIME_DIR`, and without either Podman takes
`/tmp/storage-run-<uid>`, again with the uid the daemon sees: when another user of the host owns that folder, every
call fails with exit 1 ("... exists and it is not writeable only by the current user").

`TMPDIR` is a path of the host. Built-in boxes get only the variables they name, so it does not reach them.

## Box mode: built-in boxes

The [built-in boxes](#built-in-boxes) work in box mode too, with these
differences. Box mode's starter needs one more data root for the boxes' homes, named with `--box-homes`:

```bash
paseo-daemon.sh --home <PASEO_HOME> --root <projects> --root <box homes> --box-homes <box homes> ...
```

The starter refuses (exit 78, one sentence, nothing started) to start without `--box-homes`, and a `--box-homes` that
is not also a `--root`, is given twice, lies in or above `PASEO_HOME` (the daemon's `HOME` in box mode), or lies in or
above another data root. It passes the folder on to the daemon as `AGENTBOX_BOX_HOMES`. The plugin reads box mode
once, at its start, from the daemon's environment (`server/host-profile.ts`, invariant BM34): a daemon with box mode's
data roots but no box homes' folder, or with one that is no absolute path or is, lies in or above another data root
(one not started by this starter), is box mode the plugin refuses. It logs one sentence, the setup checklist's box
mode line is red, and nothing starts in a built-in box and no box is created until the daemon is started with a good
`--box-homes`; the boxes there can still be stopped, and deleted without their chats and settings.

- **Podman.** The plugin's own Podman calls, and its own starter's, get `CONTAINER_HOST` from the daemon's
  environment, only in box mode and only as `unix://` with an absolute path, so the box list, the actions, the image
  build and every start go over the socket
  ([Box mode: Podman over its socket](#box-mode-podman-over-its-socket)). With it they get the daemon's `HOME`
  (Paseo's home), below which rootless Podman looks for its configuration, and its `TMPDIR`
  ([Box mode: the daemon's temporary folder](#box-mode-the-daemons-temporary-folder)). Outside box mode they get none
  of the three.
- **The project folder** must lie in a data root (not be one), and not in the box homes' folder; else *Create Box*
  fails as *no project folder*. The other rules for the folder stay.
- **Worktrees.** Paseo's worktrees folder of a project is mounted only under the rules of the data roots: it lies in
  a data root (so the daemon follows no link there, `nosymfollow`), not in Paseo's home and not in, at or above the
  box homes' folder. Paseo's default, `$PASEO_HOME/worktrees`, lies in Paseo's home: set `worktrees.root` in Paseo's
  `config.json` to a folder in a data root, such as a data root of its own. Otherwise the box mounts no worktrees
  folder (a line in the daemon log) and starts in a worktree are refused.
- **The box's home** is `<box homes>/<name>`, not in the plugin's data folder: of `PASEO_HOME` boxes mount only
  Paseo's two attachment folders (below). The daemon makes it itself (mode 700) and, with *Also delete the box's chats and settings*, removes
  it itself, following no link; the starter mounts the data roots so that the daemon follows no link there at all.
  No `podman unshare` runs, which does not work over the socket and is not needed: the daemon is the boxes' user, so
  what it makes is the box's already, and the project folder's owner stays as it is. The record with the preview
  port stays in the plugin's data folder.
- **Seccomp profile.** As outside box mode, the plugin writes the box's
  [seccomp profile](security.md#box-seccomp) into its data folder in `PASEO_HOME` before each `podman run`; the
  Podman service reads it there through the socket. It is not mounted into the box.
- **No rights step.** The daemon reads the box's transcripts as their owner: the box's `podman exec` that sets the
  rights (above) does not run.
- **Git.** Paseo's git (the [git wrapper](security.md#box-mode-paseos-own-git)) may write in the data roots but not
  in the box homes' folder.
- **Chat history.** The link `~/.claude/projects/<folder name>` lies in the daemon's `HOME` (`PASEO_HOME` in box
  mode) and points into the box's home, as outside box mode. Rewinding a conversation works there (invariant
  BM19).
- **The proxy's CA** reaches the box as a copy that belongs to you: at *Create Box* and at *Set Up Again*, before
  the box runs, a short helper container over the socket (`podman run --rm`, uid 0 in it is you, no network, from
  the plugin's image) writes the CA the launches get now into `proxy-ca/proxy-ca.pem` in the folder of the Podman
  socket (folder 755, file 644; the starter has checked that folder: yours, no data root, closed to others). The box
  mounts that copy read-only on the path the launches' variables name, so the CA the plugin fetched from the proxy
  works although it lies in `PASEO_HOME`. A CA that changes later reaches a box with *Set Up Again*. A helper that
  fails ends the job refused (at *Set Up Again* with the box left as it was). No CA, with a line in the daemon log,
  when the CA file lies in a data root or the box homes' folder (a box could have changed it), when it holds no
  certificate or a block that is none, such as a private key (text between the certificates is passed over, invariant B29), and when the socket's
  folder is `PASEO_HOME`, a data root or the box homes' folder or lies in one.
- **Preview base.** The [preview](#built-in-boxes)'s base reaches the daemon only as the starter's
  argument `--preview-base <base>`, which it passes on as `AGENTBOX_PREVIEW_BASE`. The starter checks it with the
  plugin's own rule before the daemon starts; one it does not take, or one given twice, is one sentence, exit 78,
  nothing started. The port stays published on `127.0.0.1` alone: the base names an address at which the host
  forwards it.
- **Own Containerfile and agent rules** ([above](#built-in-boxes-own-containerfile-and-agent-rules)) reach the daemon
  only as the starter's arguments `--box-containerfile`, `--box-claude-settings` and `--box-codex-requirements` (also
  `setup.sh on`'s), which it passes on as the three variables; one in the unit's environment reaches nothing. The
  starter checks each as you before the daemon starts: an absolute path to a file reached without links, yours or
  root's alone to change with every folder above it (so never the boxes' user's), not in `PASEO_HOME` and not in a
  data root (the box homes' folder is one), each given at most once; otherwise one sentence, exit 78, nothing
  started. The daemon, the boxes' user, need not read them: a helper container as above reads each as you, with only
  that file mounted read-only. The rules files reach the box as copies next to the CA's
  (`proxy-ca/claude-managed-settings.json`, `proxy-ca/codex-requirements.toml`), which the box mounts read-only.
- **Rules per box** ([above](#built-in-boxes-rules-per-box)) reach the daemon only as the starter's argument
  `--box-project-rules <folder>` (also `setup.sh on`'s). The starter checks the folder as you, as it checks the files
  above (the folder itself not writable by group or others, sticky or not), and everything in it: only files and
  folders, readable by you, root's or yours alone to change (so never the boxes' user's); otherwise one sentence, exit
  78, nothing started. At *Create Box* and *Set Up Again* a helper container as you checks the box's subfolder again
  and lists it, and a second one copies it into `proxy-ca/project-rules/<box>.<random>`, which the box mounts
  read-only; once the box runs on the new copy, its older copies go.
- **Attachments.** Paseo's server hands an agent a file you attach in the app as a path in
  `<PASEO_HOME>/uploads`, and an image for Codex (for pi and omp too, with a model without image input) as a path in
  `<PASEO_HOME>/paseo-attachments`. Each box mounts these two folders read-only on their own paths, so the agent finds
  them; the plugin keeps both at mode `0300`, so a box opens a file only by the path its prompt names and lists nothing
  (invariant BM28, [Security](security.md#box-mode-the-boundary-between-daemon-and-boxes)). When the box's row in the
  tab says files attached in the app don't reach it, choose *Set Up Again*: the box was set up before it mounted the
  folders, or a folder was made anew since. The daemon log says when a folder is not mounted and why. Limits:
  [Limits](limits.md#boxes-what-paseo-runs-on-the-host).

## Box mode: the Git identity

In box mode the daemon runs as the boxes' user, with `PASEO_HOME` as its `HOME`, so it does not read your
`~/.gitconfig`. At each start box mode's starter reads your `user.name` and `user.email` with
`git config --global --get` and sets them in the daemon's own `PASEO_HOME/.gitconfig`; nothing else of your Git
configuration goes there, and the other entries of that file stay. Commits from the app carry them, and *Create Box* and
*Set Up Again* give them to a [built-in box](#built-in-boxes) as outside box mode. An identity in a project's own
`.git/config` still wins.

- **After a change on the host**, restart the daemon (`systemctl --user restart paseo-box-daemon`), then use *Set Up
  Again* for each box that is there: a box keeps its values until then.
- **A value that is not set on the host**, is empty or holds a control character changes nothing: the daemon keeps the
  one it has.
- **A value that cannot be read or written** (`PASEO_HOME/.gitconfig` is a link to a file of yours, for example) does
  not hold up the start: the journal of the daemon's unit has one sentence that names the key, not the value.

## Box mode: set up from the app

*Box mode*, a row at the end of the *Boxes* tab, opens a screen that leads through the whole setup. It says first what box
mode brings, what it costs and what it needs, then five steps, of which only the next one can be pressed. How far you are
is read from this computer each time and kept nowhere: after a cut, a restart or on another device you stand at the same
step. The plugin runs nothing with `sudo` and hands over no folder: such commands you copy and run in a terminal on this
computer, not in one of Paseo's, as that ends when Paseo restarts. After each one press *Check Again*.

1. **Name the folders:** *Choose Folders…* asks for the folders that hold your projects, one for new worktrees and one for
   the boxes' homes, filled in from what Paseo knows. The command it copies makes them, sets the worktrees folder in
   Paseo's config, writes them into Paseo's service (`zz-agentbox-box-mode.conf` beside its unit, read after your own `override.conf`) and restarts Paseo. What
   you type is not sent and not saved. Your home folder itself, a hidden folder in it and Paseo's own are refused, as
   whatever is named goes to the boxes' user in the next step; so is a project that holds no other, as its box needs a folder above it,
   and a choice that leaves out a folder the boxes have already.
2. **Give the folders to the boxes:** *Give Folders…* copies the command that hands them over
   ([what it does](#box-mode-hand-over-the-folders)). Stop what runs in them first. A folder of another user, or one a link
   leads to, can't be given: the step names it and asks for another. While it can't be read whose they are, the step says so
   and offers to look again or to choose others, and no setup.

   Both commands look at the folders themselves before they do anything: one that is your home, Paseo's or a hidden one by
   whatever path, that a link leads to, or that is another user's, ends them with a sentence.
3. **Get this computer ready:** only where your login shell's `PATH` lacks box mode's `paseo`: [the CLI wrapper's
   folder](#in-your-terminal-in-box-mode) has to come before every other `paseo`. *Copy Command* copies the command that adds
   the line to your shell's profile ([which `PATH` counts](#box-mode-which-path-counts)).
4. **Set up box mode:** *Set Up Box Mode…* asks first (that it runs only Claude and Codex and turns every other provider
   off in Paseo's config, that Paseo restarts, the systemd user service the setup stops and turns off, the one it passes as
   `--old-unit`, what the [box image](#image-build-allowed) downloads, how to go back) and offers the boxes'
   [languages](#box-languages) until you agreed to image builds once, then starts `box-mode/setup.sh on`.
   A request that did not start it says so under its row. When it doesn't finish, the step says how it ended, opened also
   with the setup's own words, which the copied report leaves out:
   - *refused*: a check failed and nothing was changed; the button stays, and *Choose Folders…* is there too.
   - *put back*: a step failed, and Paseo runs as before; the button stays.
   - *stopped halfway*: a step failed and could not be put back, or the setup was killed. Red, and *Turn Off…* copies
     `~/.local/lib/paseo-box/box-mode/setup.sh off`. It stays so over a restart, and `on` refuses until then. A setup
     killed before it had changed anything but its own notes is no such case: the next one begins anew.
   - no reason to read: the step names the journal (see below) and claims nothing else; the button stays.
   - *set up already*, but this daemon runs outside it: a second setup would change nothing. *Show How ↗* says how to
     start the right daemon ([Hardening](hardening.md#simple-box-mode)).
5. **Turn on the network guard:** the one command with `sudo` ([Box mode: the network
   guard](#box-mode-the-network-guard)). Until it runs nothing starts.

In place of the steps stands what is in the way:

- **This host can't run it** while the kernel lacks [a feature box mode
  needs](limits.md#box-mode-what-the-kernel-must-offer). The sentence names the first one missing.
- **It can't be set up from here:** something in how Paseo runs here is in the way, and the sentence names it: the daemon
  runs in no systemd user service of its own; `XDG_RUNTIME_DIR` isn't set for it; `systemd-run` or `paseo` isn't on its
  `PATH`; `nft` (the package nftables) isn't on this computer; a link leads to
  your home folder or to `PASEO_HOME`, which `setup.sh` doesn't take; Paseo's config names no folder of this plugin with its setup;
  a program it needs isn't safe to start ([program check](hardening.md#standard-program-check)); or a value in the service
  can't be used: one of the own files' variables or `AGENTBOX_BOX_PROJECT_RULES` names something that is not an absolute path a box can
  mount (the check the plugin makes of them outside box mode), or `AGENTBOX_PREVIEW_BASE` a base the plugin does not take.
  The setup never leaves such a value out, or box mode would run without it and nothing would say so.

**Go back**, folded away at the end of the screen, leads the other way: *Turn Off…* copies `setup.sh off`
([what it keeps](#box-mode-set-up-and-back)). Once that has ended, the network guard, the folders and their lines in the
service follow there: the guard while its files are there, the folders while one is the boxes' user's, and the service's
lines once none is any more, as they name the folders to take back. Turning the guard off removes box mode's last files,
`off` among them, so it is offered only then.

The check *Box mode* of the setup says the same in one sentence; what asks for something, such as a setup that stopped
halfway or files older than the plugin, is a step of the setup too, which opens this screen.

The request of *Set Up Box Mode…* carries nothing. Every argument comes from the daemon's environment, which the first
step or you write into the daemon's unit, and from the daemon's own process, never from the plugin's settings:

| `setup.sh on` gets | From |
| --- | --- |
| `setup.sh` itself | the plugin's folder as Paseo's `config.json` names it (`plugins.agentbox.path`), the folder Paseo loaded the plugin from |
| `--home` | the daemon's `PASEO_HOME`, else Paseo's default `~/.paseo` |
| `--root` | `AGENTBOX_BOX_MODE_ROOTS`, absolute paths separated by `:`; the box homes' folder is added when it is not among them |
| `--box-homes` | `AGENTBOX_BOX_MODE_BOX_HOMES` |
| `--paseo` | `paseo` on the daemon's `PATH` |
| `--old-unit` | the daemon's systemd user unit, read from `/proc/self/cgroup`, only when its main process is the daemon, or above it with only the daemon's own program (Node) between them: a daemon started from a shell inside another service (such as tmux) lies in that service's cgroup. A unit that runs more than the daemon (a Node process manager such as pm2 passes this check) is refused by `setup.sh` itself ([below](#box-mode-set-up-and-back)) |
| `--box-containerfile`, `--box-claude-settings`, `--box-codex-requirements`, `--box-project-rules` | the [own files' variables](#built-in-boxes-own-containerfile-and-agent-rules) and `AGENTBOX_BOX_PROJECT_RULES` ([rules per box](#built-in-boxes-rules-per-box)): not set, the argument is left out; set to a path a box can't mount, the setup does not start |
| `--preview-base` | `AGENTBOX_PREVIEW_BASE`, so box mode keeps the base the daemon has now: not set, the argument is left out; set to a base the plugin does not take (the [preview](#built-in-boxes)'s rule), the setup does not start |
| `--provider` | `claude` and `codex`, the providers box mode runs; the setup turns every other provider off |
| `--cli-path` | the `PATH` of your login shell ([below](#box-mode-which-path-counts)); could it not be read, the argument is left out |

The first step writes lines such as these into the daemon's unit:

```ini
[Service]
Environment=AGENTBOX_BOX_MODE_ROOTS=/srv/projects:/srv/worktrees
Environment=AGENTBOX_BOX_MODE_BOX_HOMES=/srv/box-homes
```

<a id="box-mode-which-path-counts"></a>

**Which `PATH` counts for box mode's `paseo`.** The one of your login shell, as that is where you type `paseo`: the
daemon starts the shell your user has in the system's user list as a login shell and reads its `PATH`, only while
nothing else is missing, and `setup.sh on` judges the same `PATH` by the same rule (`--cli-path`). Only this question
is asked of it: `podman`, `node`, `systemctl` and `paseo` come from the daemon's `PATH`. Which shells it can read, and
when it does not, stands in [Limits](limits.md#box-mode-what-the-kernel-must-offer), and what keeps this safe in
[Security](security.md#login-shell). Where it cannot, the daemon log says why, and the daemon's own `PATH` counts: then
`%h/.local/lib/paseo-box/cli` must come before the folder of every other `paseo` in the unit's `Environment=PATH=...`.

The setup runs in a systemd user unit of its own, `agentbox-box-mode-setup.service`
(`systemd-run --user`, with the daemon's `PATH`), so stopping the daemon's unit does not end it; `systemd-run` must be
on the daemon's `PATH` and `XDG_RUNTIME_DIR` set. The unit's fixed name keeps a second setup from starting beside the
first. Its output goes to your user journal: `journalctl --user -u agentbox-box-mode-setup` says why a setup
failed. How it ended also stands in the unit's own runtime folder
(`$XDG_RUNTIME_DIR/agentbox-box-mode-setup/result`, yours alone, gone at the next start of the setup or of the
computer), where the checklist reads it. The setup's own checks and refusals stay as below; the checklist shows only what it can know beforehand.

## Box mode: hand over the folders

Box mode's setup takes only folders that belong to the boxes' user, and refuses yours. The [screen *Box
mode*](#box-mode-set-up-from-the-app) copies one command for all of it; here it is by hand. You hand over the folder
with your projects, the one for worktrees where it lies elsewhere, and one for the boxes' homes, here `~/projects` and
`~/box-homes`, with everything in them. As in a project with a box, you then no longer write there, and read only what
everyone may read. Stop what runs in these folders first. Run the commands in a terminal on this computer, as you. Where
your worktrees' folder lies outside `~/projects`, name it in step 2, in step 3 and in the command that takes the folders
back too.

1. Make the folder for the boxes' homes:

   ```bash
   mkdir -p ~/box-homes
   ```

2. Give each file that shares its content with another one through a hard link a copy of its own. pnpm's packages and a
   local `git clone` have such links, and step 3 would hand over the other one too, also where it lies outside these
   folders. This takes disk space:

   ```bash
   env PATH=/usr/bin:/bin find ~/projects -type f -links +1 \
     -execdir sh -c 'for f; do t=$(mktemp -- "$f.XXXXXX") && { cp -PT --preserve=all --remove-destination -- "$f" "$t" && mv -fT -- "$t" "$f" || rm -f -- "$t"; }; done' sh {} +
   ```

   Afterwards `find ~/projects -type f -links +1` must print nothing. `mktemp` gives each copy a new name: under a fixed one
   an agent could have left a link that leads the copy into another file of yours. `-execdir` and `cp -PT` follow none put
   there meanwhile; `find` refuses `-execdir` with a relative folder in the `PATH`, hence the short one.

3. Hand them over:

   ```bash
   podman unshare chown -R -P -h 1001:1001 ~/projects ~/box-homes
   ```

To take them back, go back with [`off`](#box-mode-set-up-and-back), delete the boxes that are left on the *Boxes* tab, then
run `podman unshare chown -R -P -h 0:0 ~/projects ~/box-homes` (the screen's *Go back* copies it), or choose *Take Project Back…* project by project. `off` itself gives back only `PASEO_HOME`.

## Box mode: set up and back

`box-mode/setup.sh`, in the plugin's folder, moves the Paseo of this host into box mode and back, as you, without root.
After `on` one step follows that needs root once: [the network guard](#box-mode-the-network-guard); nothing starts until
it runs. In box mode only Claude and Codex run, each with box mode's guard before its command; every other provider is
turned off, and so are Paseo's agent tools. The setup needs:

- Paseo installed as you with `npm install -g` (`<prefix>/lib/node_modules/@getpaseo/cli`), only you or root able to
  change it or a folder above it, and the plugin installed;
- the daemon run today by a systemd user unit of yours (`--old-unit`; Paseo ships none);
- `podman` on the `PATH` the daemon gets in box mode: every start goes into the [built-in
  boxes](#box-mode-built-in-boxes) with it;
- what the [kernel must offer](limits.md#box-mode-what-the-kernel-must-offer), and the `git` named there: `on` does not
  check its version first; with an older one the daemon does not start in box mode, and `on` puts everything back;
- the data roots (`--root`, with the [box homes' folder](#box-mode-built-in-boxes) among them as `--box-homes`), already
  the boxes' user's ([hand them over](#box-mode-hand-over-the-folders) first);
- `~/.local/lib/paseo-box/cli`, the [CLI wrapper's folder](#in-your-terminal-in-box-mode), on your `PATH`, before
  Paseo's `paseo` and any other;
- `worktrees.root` in Paseo's `config.json`, a folder outside `PASEO_HOME`, so the worktrees stay where `off` leaves
  them; in a data root, so built-in boxes mount it ([Box mode: built-in boxes](#box-mode-built-in-boxes)).

Run it in a terminal on this computer, as you, outside Paseo. `<plugin>` is the plugin's folder, `paseo.service` your
unit of the daemon. The parts in square brackets are optional: type them without the brackets.

```bash
<plugin>/box-mode/setup.sh on --home ~/.paseo --root ~/projects --root ~/box-homes --box-homes ~/box-homes \
  --paseo "$(command -v paseo)" --old-unit paseo.service \
  [--preview-base https://host.example] [--provider claude --provider codex]
~/.local/lib/paseo-box/box-mode/setup.sh update
~/.local/lib/paseo-box/box-mode/setup.sh off
```

After an `on` in a terminal, press *Build Image…* in the *Boxes* tab once: no agent starts before you agreed to what the
[box image](#image-build-allowed) downloads, unless you did before.

`update` brings box mode and the plugin to a new version ([Box mode: update](#box-mode-update)).

`off` runs from the copy `on` makes in `~/.local/lib/paseo-box`: after `on` the plugin's folder lies in `PASEO_HOME`,
which the boxes' user owns, and `setup.sh` refuses to run while anyone but root or you may change a file or folder
of what it copies into `~/.local/lib/paseo-box` (the whole `box-mode/` folder, the plugin's `server/program-check.ts`,
`server/cli-path.mjs`,
`shared/preview-base.ts`, `shared/paseo-config.mjs`, `server/worktrees-hash.mjs`, `shared/exact-version.mjs` and
`shared/box-record.ts` with their folders and the plugin's folder), or one is a link (its copy would lead out of
LIB), naming the first one, before it reads any of them: it runs and reads its files from there, and the copies are
trusted later (before `on`, the refusal names the `chmod` that fixes it; one of these files missing is refused as
missing). `on` also refuses when the plugin's `package.json`, whose version it notes for `update`, is missing, a link,
anyone else's to change or without a version. An `on` run from the plugin's
folder reads nothing more from `setup.sh` once it has started: the shell has read the whole file before the first step,
so the boxes' user cannot change what still runs after `PASEO_HOME` is handed over. After `off` the plugin's folder
in `PASEO_HOME` is the one `on` copied, and `on` runs from it again. **A plugin folder box mode handed over**, in the
`PASEO_HOME` `off` moved aside, may hold anything the boxes' user wrote there: `setup.sh` refuses to run from it,
saying to install the plugin anew (a new install lies in a folder of its own), and refuses as well while a folder
above the plugin that the boxes' user had is not yours alone to change, naming it.

Every path must be absolute and of letters, digits and `. _ / @ + -` only, the old unit's name of letters, digits and
`@ . _ : -`. **`on` checks first** and changes nothing
when a check fails; it prints one sentence and exits 78. It refuses when the kernel lacks a feature box mode needs
([Limits](limits.md#box-mode-what-the-kernel-must-offer)); when `systemctl`, `podman` or `node` is missing, the shell does
not reach your systemd (`systemctl --user`, as after `sudo` or `su`), or the old unit is not there; when the old unit runs more than Paseo's daemon, naming the first other process: a process manager
like pm2 with apps of its own (`on` would stop them with the daemon, and `off` start that unit as the daemon's), or a
process that left the daemon, such as a tmux server started in one of its terminals, which you end (a process in the
unit's cgroup counts as the daemon's when it, or a process above it in that cgroup, runs a file of Paseo's CLI or
server, or is the supervisor `PASEO_HOME/paseo.pid` names, or is Paseo's terminal worker: it runs detached from the
daemon, from its copy in `PASEO_HOME/terminal-worker/`, and counts as the daemon's only while its record there,
`PASEO_HOME/terminal-worker/<pid>.json`, names it, the record id on its command line and that copy); when `~/.local/lib/paseo-box/cli/paseo` is there and is not box mode's CLI link; when Paseo is no global npm install of yours or others may change it; when a data root is no
folder reached without links, is yours or belongs to no user of your namespace, or the data roots have different
owners; when the boxes' user may rename a data root or a folder on the way to it (in a sticky folder such as `/tmp`
only its own entries); when `PASEO_HOME` is not yours, not reached without links, or lies in a data root, also
through a second path such as a bind mount (it compares device and inode), or a data root lies in `PASEO_HOME`; when
`PASEO_HOME` is a mount point or you cannot write the folder above it (`off` moves it aside there); when root of your
user namespace (`podman unshare`) cannot read a file or folder in `PASEO_HOME` (or pass a folder), or the namespace
does not know its owner or group, naming it (`on` copies it whole, with every owner, only after the old unit stopped;
the home of a built-in box, which is the box's user's, is no obstacle); when the file
system of `~/.local/lib/paseo-box` has no room for a copy of `PASEO_HOME` and 32 MiB to spare, or the one `PASEO_HOME`
lies on has none for a second copy, where that is another file system or mount (a bind mount too): `off` needs it
there; when the folder of `node` or of `paseo`, or one above it, is not root's or yours alone to write (they go on the
daemon's `PATH`, and the plugin's program check would refuse every start: GitHub's runners keep `node` below `/opt`,
which others may write); when the boxes' user cannot read `paseo`,
`node`, Paseo's server or the `podman` the daemon finds, or
pass a folder on the way (in CI a home folder of mode 750 needed `chmod o+x`); when no folder of the `PATH` the daemon
gets in box mode (box mode's `bin/`, the folders of `node` and `paseo`, `/usr/bin`, `/bin`) holds `podman`, naming
that `PATH` and where your `podman` lies, such as `/usr/local/bin` (the plugin would wrap no start, and the setup
checklist would refuse every start until `off`: so `on` refuses rather than warns);
when the plugin's folder, its `server/` or `shared/`, or a file or folder in them is not root's or yours alone to
change, or a link there (`on` builds the own starter's module `server/own-starter.ts` from them and runs it as you,
step 8), or the plugin's own starter and neutral start file cannot be built with the esbuild of Paseo's server, or the
build reads a file (also a module beside or above the plugin's folder) that, or whose folder, is not root's or yours
alone to change;
when `--preview-base` is a base the plugin does not take (the starter's own check, run beforehand; `on` writes it
into the starter's arguments); when a folder above `~/.local/share/paseo-box` or `~/.local/lib/paseo-box` is not root's or
yours alone or the boxes' user cannot pass it; when `~/.local/lib/paseo-box/cli` is not on your `PATH` or comes after another
`paseo` there, Paseo's own or a script of yours, naming the line for your shell's profile (`--cli-path <a PATH>` has it judge that `PATH` instead of its own; the setup from the app passes your login shell's); when it cannot read Paseo's config or a credential file the plugin's settings name; and when Paseo's config
sets no `worktrees.root`, or that folder lies in `PASEO_HOME`, also through a link on the way or a second path such
as a bind mount (it resolves every link and compares device and inode; `~` is `PASEO_HOME`, the daemon's `HOME` in
box mode, and a relative path lies in it too): without it Paseo makes worktrees in `PASEO_HOME`, which `off` moves
aside.

**Then `on`**, in this order:

1. copies `box-mode/`, the program check (`server/program-check.ts`), the rule for the CLI wrapper's folder in a `PATH`
   (`server/cli-path.mjs`), the preview base's rule
   (`shared/preview-base.ts`), Paseo's config reader (`shared/paseo-config.mjs`), the name of a project's worktrees folder
   (`server/worktrees-hash.mjs`), the order of versions
   (`shared/exact-version.mjs`) and the form of a box's record
   (`shared/box-record.ts`) into `~/.local/lib/paseo-box`, yours and closed to group and others: the starter runs
   them as you, and the plugin's own copies lie in `PASEO_HOME`;
2. links the [CLI wrapper](#in-your-terminal-in-box-mode) as `~/.local/lib/paseo-box/cli/paseo`, and removes
   its link in `~/.local/bin` from an older version;
3. [patches Paseo](#box-mode-a-paseo-patched-for-it), keeping the files it changes as they were, unless it is patched
   already;
4. writes the user units into `~/.config/systemd/user`: `paseo-box-daemon.service` (the starter, with the daemon's
   arguments), `paseo-box-podman.socket` and `.service` (your Podman service on
   `~/.local/share/paseo-box/podman.sock`) and `paseo-box-updater.socket` and `.service`
   ([update button](#box-mode-paseos-update-button), on `update.sock` there);
5. stops the old unit, and disables it if it was enabled; this ends every process in it, Paseo's terminal worker
   too, so the terminals of the old daemon end with it (box mode's daemon starts no old terminal again);
6. stops the running built-in boxes, removes those an `off` of an older version left and notes which there are, then copies the whole `PASEO_HOME` as it is into
   `~/.local/lib/paseo-box/state/home`, for `off`, through `podman unshare`, so each file keeps its owner, the homes of
   boxes made outside box mode too;
7. changes Paseo's `config.json`. Box mode runs only Claude and Codex (invariant BM33): every other provider gets
   `agents.providers.<id>.enabled` `false` (each Paseo brings itself: copilot, opencode, pi, omp and those of its
   built-in plugins; each the config names, its own ones too; and `claude` or `codex` when `--provider` names only the
   other), so Paseo never asks it; a `--provider` other than `claude` and `codex` stops the setup before it changes
   anything. For `claude` and `codex` (both unless `--provider` names one) `agents.providers.<id>.command` gets box
   mode's guard `~/.local/lib/paseo-box/box-mode/no-host-start` (links resolved) before the command the provider runs
   (its own, else Paseo's default as `DEFAULT_COMMANDS` in `shared/paseo-config.mjs`, Paseo's config reader that the
   plugin and box mode's scripts share, names it, also for Paseo's old forms `{ "mode": "default" }` and `{ "mode":
   "append" }`; a command, or in the old form `{ "mode": "replace", "argv": [...] }` its `argv`, that is no list of
   words, and any other form, stop the setup before it changes anything). Paseo runs that command without any plugin
   hook to list a draft agent's slash commands or controls, its models and version, a Codex thread to archive or import,
   and the provider's update; the guard then runs it in the neutral box `none` (which the plugin creates at its start in
   box mode) and nothing on the host, and behind the plugin's hook the own starter takes it off (invariant BM12,
   [Security](security.md#box-mode-what-a-project-names)). Also `agents.providers.<id>.paseoTools.enabled` becomes
   `false`, so its agents get none of Paseo's agent tools (`list_agents`, `get_agent_activity`, `send_agent_prompt` and
   the others reach every agent on the host), and `agents.providers.<id>.paseoTools.disabledTools` gets
   `start_workspace_script` and `create_workspace`, so agents start no services and take no folder over as a workspace
   should the tools be turned on again (in the app all of it still works); and copies the credential files the plugin's
   settings name (client ID, client secret, CA) into `PASEO_HOME/box-mode-credentials` (mode 0600) and names the copies
   there: the daemon, as the boxes' user, cannot read your files (a file in `PASEO_HOME` already stays where it is);
8. writes the plugin's own starter (`own-starter.mjs`) and its neutral start file (`neutral-start.sh`) into the
   plugin's data folder `PASEO_HOME/plugin-data/agentbox` (mode 0600, the folder 0700), with the daemon's `node` and
   the `podman` its `PATH` finds (`box-mode/neutral-start.sh`; the text is the plugin's own: it builds
   `box-mode/neutral-start.mjs` with `server/own-starter.ts` with the esbuild of Paseo's server and runs that). Box
   mode's guard runs every start without the plugin's hook through that file and starts nothing without it, and Paseo
   reads its first model list before the plugin is up; the plugin writes both again at its start. Until the plugin has
   created the neutral box `none` (at its start), a start through the file waits while the plugin's creation of `none`
   runs, and otherwise ends with the own starter's sentence that the box could not start; it never starts anything on
   the host. Then Paseo's next look at the providers finds them;
9. looks for box homes an earlier box mode left ("Boxes made in box mode" below), then hands `PASEO_HOME` to the boxes' user (`podman unshare chown -R`), these two files with it, as the plugin's own;
   `PASEO_HOME` is also the daemon's `HOME` in box mode, its own;
10. enables and starts the sockets and the daemon's unit, and waits ten seconds for it to stay up.

At each start the starter refuses, with one sentence, while a provider behind the guard has Paseo's agent tools on: one
whose command starts with box mode's guard `no-host-start`, as step 7 writes it, or that extends such a provider
without a command of its own, and whose `paseoTools.enabled` is not `false`, and one in Paseo's old command form (`{ "mode": "replace", "argv": [...] }`),
whose `paseoTools` Paseo drops (invariant BM26). It refuses too while a provider other than `claude` and `codex` is on
(named in `config.json`, or on by Paseo's default without an entry) or `claude` or `codex` is on without the guard as
its command's first word; the sentence names the provider and how to turn it off (invariant BM33). A host set up
before setup turned the tools or the other providers off refuses too: run `off`, install the plugin anew and run `on`
from that install. Paseo's usage sources still call some programs by name on the daemon's `PATH`
([Limits](limits.md#boxes-what-paseo-runs-on-the-host)).

What it keeps for `off` lies in `~/.local/lib/paseo-box/state`, yours. Run again, `on` says box
mode is set up already and changes nothing; a new version comes with [`update`](#box-mode-update). One of `on`, `off`
and `update` runs at a time.
**A step that fails**, or a signal that ends `on`, prints which, and `on` goes back by itself as `off` does: the old
unit runs again. Going back runs only the copy in `~/.local/lib/paseo-box`, never the plugin's folder, which the
boxes' user may have changed by then.

**Boxes made outside box mode** survive the move with their logins and chats, in the copy for `off`. Press *Set Up
Again* once for each such box on the *Boxes* tab after the move (the tab names it; also for the shared box `none`),
before you start anything in it: the plugin stops the box, copies its old home into the `--box-homes` folder and
makes the box anew on that copy, with box mode's network, the same project and the same preview port, or the next free one where that is taken. *Create Box* after
*Delete Box* without its chats does the same. The copy needs as much free space there as the old home takes, and counts
in the job's time; sockets and pipes in the home are left out. When it fails (no space, a file that cannot be read, time
up), nothing of it stays (what a stop of Paseo leaves goes with the next try) and the old box is back as it was. The old home stays where it was,
`PASEO_HOME/plugin-data/agentbox/boxes/<name>/home`, and takes its space until *Delete Box* with its chats and settings
removes both homes; a line in the daemon log names each box whose home was taken over. A home of its name that lies in
the `--box-homes` folder already, from an earlier box mode, is never replaced: the box `none` gets that one, and for a
project's box *Create Box* asks about it first (see below); put aside, the new box begins empty, without
the home from outside box mode too. Until then a
start in the box still uses its old home, and `off` puts what is written there aside; while the `--box-homes` folder
holds a home of its name from an earlier box mode, it does not start (see below). After `off` its old home is back as it was, the box's
user's. A box that still exists starts with it again; one deleted or made anew in box mode is made anew at the next
start in its project, with the old home.

**Boxes made in box mode**, the shared one too, are removed by `off`, so they hold no name and no preview port; their
homes, with logins and chats, stay in the `--box-homes` folder. The next `on` makes the shared box `none` anew on its
home. It gives no other home back, as setup does not know for certain which project it belongs to: it names them, and
you say so once per box. In a project of such a name the button on the *Boxes* tab is *Create Box…*: it names the folder
and when it last changed, and asks whether it is this project's. *Yes, use them in the new box* makes the box on it,
with its login and chats, which every agent of this project can then read. *No, start with an empty box* renames it to
`<name>.old-<date>` beside it and the box begins empty; the plugin never deletes a renamed home. Until you choose,
nothing starts in that project's box. Where a box of that name is still there, the row has no *Create Box…*: delete the
box first, without its chats. While two of your projects have the same folder name, neither shows a button: rename the
folder of one of them, or the old home itself with `podman unshare mv -T -- <box homes>/<name> <box
homes>/<name>.old-<date>` (with the dot, which no box name holds). The plugin takes only a real folder, no link, and
only while Podman has no container of the box. What `off` moved aside with `PASEO_HOME`, Paseo's own list of chats too,
does not come back ([Limits](limits.md#boxes-what-paseo-runs-on-the-host)). A box mode set up by an older version kept
no list of the boxes from before it, and its `off` left all boxes: then `off` or the next `on` removes only those
recorded in the folder moved aside alone, and names the others. Where one of those is in the way, delete it on the
*Boxes* tab without its chats, then press *Create Box*; for the shared box `none` press *Set Up Again* instead.

**`off`** stops, disables and removes the new units, stops the running built-in boxes (each from before box mode
starts again at its next use) and removes those made in box mode, hands `PASEO_HOME` back to you (with what the daemon made there),
puts Paseo's patched files back as they were before the patch, removes the CLI link and the copies (the terminal
worker's too), and starts the old
unit (enabled again if it was, also where its file was a link, which its `disable` took away; where systemd does not
enable it again, `off` says so and starts it all the same). The files go back only while all of them are as `on` or `update` patched them: after an update
of Paseo (patched anew by the update) `off` refuses and changes nothing, saying to install Paseo anew; a Paseo
installed anew, not patched, keeps its files. `off` refuses, before it changes anything, in a shell that does not reach
your systemd (`systemctl --user`, as after `sudo` or `su`), and while the old unit's file is not there any more. While the
[network guard](#box-mode-the-network-guard) is on, its script alone stays in `~/.local/lib/paseo-box/box-mode`, and
`off` names the `sudo` command that ends the guard.

**`off` trusts nothing the daemon wrote in `PASEO_HOME` while box mode was on.** The boxes' user could have changed
anything there, a provider's command, a plugin's code, an agent's MCP servers, a schedule, and the old daemon would
run it as you. So right after handing it back, `off` moves `PASEO_HOME` as box mode left it aside whole, beside it, as
`<PASEO_HOME>-box-mode-<date>-<random>` (closed to everyone but you; nothing loads or runs from it), and puts the copy
`on` made in its place. `PASEO_HOME` is then as it was before `on`, plugins included (only a built-in box that is gone gets a note, so its next start makes it); what changed in box mode is
lost there, also what you changed (the own starter and the neutral start file `on` wrote in step 8 go aside with the
rest of the plugin's data folder). It names the folder aside: the chats of box mode, and worktrees Paseo made in
`PASEO_HOME` (`on` refuses a `worktrees.root` there, but the boxes' user can change the config in box mode), are only
there; copy nothing of it back unchecked. When the folder aside holds `box-mode-credentials`, the clear-text copies
of the credential files `on` made, `off` says so too: delete the folder aside once nothing in it is needed. It notes
each folder there in `~/.local/lib/paseo-box/handed` (yours, kept after `off`; it gives each folder its owner's
rights first, in case the boxes' user closed one). Run again, it says box mode is not set up and changes nothing. The
data roots and the box homes stay as they are.

**`off` cut off is run again.** After Ctrl+C, a kill or a crash at any step, run `off` again: it goes on, puts
`PASEO_HOME` back whole and names the folder aside. Until then `on` and `update` refuse and name `off`. When `PASEO_HOME` lies on another file system than
`~/.local/lib/paseo-box`, `off` first copies it whole into a folder beside it (`<PASEO_HOME>-box-mode-back-<random>`)
and then puts it in place by a rename. That takes as much free space there as `PASEO_HOME` had before box mode; without
it `off` refuses with both sizes, before it changes anything, and box mode runs on; `on` looks for that space too. When the folder
`PASEO_HOME` lies in is not there, `off` refuses. Cut off after `PASEO_HOME` was back, the next `off` keeps the copy it came
from in `~/.local/lib/paseo-box/kept` and names it: delete it once you see that `PASEO_HOME` is complete.

A box you made with the old daemon after `on` was cut off stays when you run `off`; where its home went aside with
`PASEO_HOME`, `off` names the box and what to do.

Before you run `off`, connect the disk `PASEO_HOME` lies on, and do not start the old daemon by hand between a cut off
`off` and the next one. `off` does not notice a missing disk whose empty mount point is the folder `PASEO_HOME` lies in:
it puts the copy there, and once the disk is connected again, that copy is hidden and the disk holds `PASEO_HOME` as box
mode left it, or, after a cut, only the folders beside it. Do not start the old daemon on it then: look at both first.

## Box mode: update

```bash
~/.local/lib/paseo-box/box-mode/setup.sh update [--version <x.y.z>]
```

One command, as you, without root, brings box mode's files on the host and the plugin to a new version. Projects,
chats, settings, boxes and their homes stay. The daemon starts anew, so running agents and terminals end; the boxes run
on. Updating the plugin in the app alone leaves the host's files at the old version, as they run as you and the app
runs as the boxes' user: run `update` after it too. The setup in the *Boxes* tab says when they are older than the plugin
(*Update box mode's files*, with the command to copy; agents start all the same). It compares the version `on` and
`update` note in `~/.local/lib/paseo-box/state/version`, which the starter reads at each start and hands to the daemon
as `BOX_MODE_FILES_VERSION`. A box mode whose starter hands on none, as one set up before it did, counts as older.

- **The version:** npm's `latest`, or the one after `--version`, also a prerelease. For a plugin installed from
  Paseo's plugin directory it is the one the directory offers now, and `--version` is refused, as Paseo takes no other
  there. Never one older than the host's files.
- **First the checks,** while the daemon runs on: the download from npm (no script of it runs), what `on` checks of the
  host, the Paseo the new version needs, the providers in Paseo's config, a Paseo patched anew where the new version
  has another patch, and Paseo's own preview of the plugin's update.
  A check that fails is one sentence, exit 78, "nothing was changed".
- **Then the change:** the daemon stops, the files, the units and where needed Paseo are swapped, the daemon starts, and
  Paseo updates the plugin. Drop-ins of the units stay.
- **A step that fails,** the plugin's too, or a signal, puts the host's files, the units and Paseo back, and the old
  daemon runs. The plugin itself is Paseo's: it may have the new version already, the message says so, and the next
  `update` goes on from there. After a power loss the next `update` or `off` puts everything back first.
- <a id="paseo-installed-anew"></a>**Paseo installed anew by hand** (`npm install -g @getpaseo/cli`) while box mode is on
  is not patched, so the daemon does not start with it: run `update`. It fetches the same Paseo once more, patches that
  and puts it in place, also when the daemon does not run, no newer version of the plugin is there or the plugin comes
  from a Git source or a folder. The plugin stays as it is then. When the Paseo is one this version's patch does not
  fit, `update` says so: run it with `--version` and a newer version of the plugin, also while the daemon does not run.
  This needs npm's registry; without it, patch Paseo with the copy on the host
  (`node ~/.local/lib/paseo-box/box-mode/apply-patch.mjs <Paseo's server folder>`) and start `paseo-box-daemon.service`.
- When the network guard's script changed, `update` ends with the `sudo` command that loads it. When a new image comes
  with the version, the *Boxes* tab offers [*Update…*](#update-boxes).

`off` still goes back to before `on`, also to the plugin of that time.

**What `update` refuses,** naming this way (but for the patch of a [Paseo installed anew](#paseo-installed-anew)): a plugin from a Git source or a folder, and a box mode set up by a version
that did not note `on`'s arguments. There run `off`, install the new version and run `on` from that install. This loses
Paseo's own list of chats, its projects and settings from box mode, which lie only in the folder `off` moves aside, and
the programs installed in the boxes. The boxes' homes, with their logins and chats, stay: the shared box gets its own
back, and *Create Box…* asks for each project's ([Box mode: set up and back](#box-mode-set-up-and-back)). `update` needs
`mv --exchange` (GNU coreutils 9.5 or later), as Paseo's update button does.

## Box mode: the network guard

Rootless Podman's network, pasta, relays every connection of a box from the host's own network, as your user. A box
therefore reaches each address of the host where something listens: the daemon on `0.0.0.0` or on a tailnet address,
a preview port, sshd, also the address of an interface that is down (such as `docker0`). On a
host with Tailscale it also reaches Tailscale's service addresses, `100.100.100.100` and `fd7a:115c:a1e0::53`: beside
DNS, the host's web client answers there, which tells the device's name and tailnet without a login. The guard closes both with nftables
rules on the host, which need root once (invariant BM36; the rest of box mode needs no root):

```bash
sudo ~/.local/lib/paseo-box/box-mode/net-guard.sh on --user <you>
```

`<you>` is the user box mode's setup ran as, who runs box mode's Podman. `on` writes the rule to
`/etc/paseo-box/net-guard.nft` and the system unit `paseo-box-net-guard.service`, which loads it now and at every boot
before any user's services start; a drop-in for `nftables.service` loads it again after each start and reload of
`nftables.service`, whose own ruleset may flush every table. The rule drops every new connection a process of that user
opens to an address of the host other than loopback (`fib daddr type local`, IPv4 and IPv6), and to Tailscale's service
addresses except DNS (TCP and UDP port 53), also on a host without Tailscale, which may come later. Run again, it
replaces the loaded rule in one step, so the host is never without it, also for another user; if that fails, it says so
and the old rule stays. The same command with `check` in place of `on --user <you>` says whether it is on (with `sudo`
also whether the table is loaded), and with `off` it removes the unit, the drop-in, the rule and the file: the way back.
Box mode's setup names the command at its end while the guard is off, and the check *Box mode* of the [setup
checklist](#setup-checklist) is red and closes every start until it runs, and while its rule names another user than the
one whose namespace the daemon runs in. What Paseo starts without its launch hooks (its model and command lists, version
checks, an ACP probe), which runs in the neutral box `none` behind box mode's guard before Claude's and Codex's command,
is closed too until then: the plugin's starter asks the same check before every start in box mode and ends with one
sentence that names the guard and the command above.

**What it costs**: [Limits](limits.md#box-mode-what-the-network-guard-costs). In short, the rule matches your user's
processes, so your own programs reach this host only over loopback and at Tailscale's service addresses only DNS, and
boxes reach no service on this host's own LAN or tailnet address.

Boxes made by an older version, which still mapped an address to the host, keep their old network until they are made
anew. The guard covers their way to the host's other addresses, but not loopback: where Podman's pasta maps a box's
gateway to the host's loopback (older Podman releases, or `--map-gw` in `containers.conf`), such a box still reaches a
daemon on `127.0.0.1`. Press *Set Up Again…* for each of those boxes, the shared one too.

It needs `nft` (the package `nftables`) and systemd. The daemon cannot read nftables rules (that takes
`CAP_NET_ADMIN`) nor ask systemd over the system bus from its user namespace, so the checklist trusts the unit's
runtime folder `/run/paseo-box-net-guard` (there exactly while the unit is active) and the uid in the rule's file:
after `nft flush ruleset` by hand, or after `systemctl stop nftables` (which stops the guard too; a later start
loads its rule again but does not start the guard's unit, so the check stays red), run
`sudo systemctl restart paseo-box-net-guard.service`.
