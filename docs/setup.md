# Setup

## Before you start and install

You need Paseo 0.21.0 or later with plugins switched on (`"pluginsEnabled": true` in the daemon's
`config.json`), an Infisical Agent Vault project (Agent Vault is a preview feature) with a running proxy, and
access bundles that hold the services you want to hand out. Install the plugin on the daemon host:

```bash
paseo plugin install npm:paseo-agentbox
```

Or install *Agentbox* from the plugin store in Paseo.

Coming from `paseo-infisical-agent-vault` (*Agent Vault for Infisical*, up to 1.5.0): Agentbox is a new plugin, so
remove the old one first, move or delete its data folder `plugin-data/agent-vault`, then install Agentbox and enter
the settings again. The [changelog](../CHANGELOG.md#renamed) has the steps and commands, box mode included.

Do not mark the plugin `required` in Paseo; it is not required. Since Paseo 0.21, a required plugin that stops
unexpectedly stops the whole daemon, and with it every agent on the host.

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
   automatically. The plugin offers exactly the `http` and `mcp` services in these bundles.
4. **Note the project ID and the proxy address.** The project ID is under *Settings → General → Project ID*
   (and in the address bar: `…/projects/agent-vault/<project id>/…`). Under *Infrastructure → Proxies*, check
   that your proxy is *Healthy*. Infisical does not show the proxy's address; it is the host the proxy runs on,
   port 17323 unless you changed it, such as `http://agent-vault.internal:17323`.
5. **Connect Paseo.** In Paseo open *Settings*, pick the host, then *Plugins → Agentbox*:
   - Under *Infisical*, enter the Infisical URL (`https://app.infisical.com`, `https://eu.infisical.com`, or your
     own instance) and the project ID. Under *Proxy*, enter the proxy URL. Click *Save*.
   - Under *Machine identity*, paste the client ID and secret and click *Store*. Save the Infisical URL first:
     the plugin logs in with the stored credentials right away, at the URL then saved, which the form shows. To
     move the host to another Infisical, change the URL first, then store that instance's credentials. The
     plugin then tests the connection: it
     checks the settings, the credentials, the login, the project, the granted services and the proxy, fetches
     a one-minute test session and revokes it right away. The first failing step is marked with what to do.
   - Once *Status* at the top says *Connected*, click *Edit* next to a project under *Projects* and switch on its
     access bundles, or open a bundle with *Choose* to pick single services. The *Agent Vault* panel of a
     workspace has the same switches. The next agent or terminal you start in that project can use them.
   - Once connected, the setup sections fold away behind *Setup → Connection settings*; *More* opens them again.

The proxy's CA certificate is fetched from the proxy, so there is nothing to enter for it. Read
[Security](security.md) before you rely on the per-project assignment.

## When the test fails

| Message | Cause | Fix |
|---|---|---|
| *Set the Agent Vault project ID.* (or another field) | A required setting is empty | Fill it in under *Infisical* or *Proxy* and save |
| *Cannot read the client secret file … (ENOENT)* or *(EACCES)* | The file does not exist, or the daemon user may not read it | Store the credentials under *Machine identity*, or fix the path or the file's owner and mode |
| *The client secret file … is empty* | The file holds no value | Store the credentials again |
| *The stored client ID and secret do not belong together; store them again* | A save of the credentials was cut off (the daemon or plugin ended during it), so one file is new and the other old | Store the credentials again |
| *Infisical is not reachable at … (ENOTFOUND)* | Wrong Infisical URL, or no network from the daemon host | Check the URL; cloud projects are on `app.infisical.com` (US) or `eu.infisical.com` (EU) |
| *Login to Infisical failed: Invalid credentials* | Wrong client ID or secret, a revoked or expired secret, or the identity lives on another Infisical instance | Create a new client secret (step 2) and store it |
| *… temporarily locked …* | Infisical locked the login after repeated failures (by default 3 within 30 seconds, for 5 minutes) | Wait for the lockout to end, then test once with corrected credentials |
| *… Not tried again with the same credentials for a minute …* | The same credentials were refused less than a minute ago; the plugin does not retry them, to stay clear of the lockout | Store corrected credentials, or wait a minute |
| *Infisical refused GET /api/v1/agent-vault/services: You are not a member of this project …* | Wrong project ID, or the identity is not a member of the Agent Vault project | Check the project ID (step 4) and add the identity with the role Member (step 1) |
| *The identity has no services* | No access bundle is granted to the identity, or the bundles hold no `http` or `mcp` service | Grant a bundle (step 3) |
| *The proxy is not reachable at … (ECONNREFUSED)* or *did not answer in time* | Wrong host or port, the proxy is down, or a firewall is in the way | Check the address and that the proxy is *Healthy* |
| *The proxy at … answered HTTP 404 for /_agent-vault/ca* | The address points at something other than the Agent Vault proxy, such as Infisical itself | Enter the proxy's address |
| *The daemon host does not trust the TLS certificate of the proxy …* | An `https://` proxy with a certificate from a private CA | Give the proxy a certificate the host trusts, or start the daemon with `NODE_EXTRA_CA_CERTS` |
| *The test session was fetched but could not be revoked* | Infisical did not accept the revocation in time | Nothing to do: the test session expires after one minute |
| *Files you manage* instead of the form | *Advanced* names credential files, so the form stays out of it | Clear both paths under *Advanced* to use the form |
| *… belongs to another user* | The plugin's folder was created by another user, such as an earlier daemon run as root | Give the folder to the daemon user, or delete it and store the credentials again |

Problems that only show up at a launch are listed in the workspace panel: services that are no longer granted,
two services that cover the same host, and *Agent Vault did not answer within 10 s* when Infisical is slow (the
launch then starts without services, unless the settings say to refuse it).

## Box overview (optional)

The *Boxes* tab shows each project of the host with its box: the box named like the last folder of the
project's path (`/srv/projects/shop` has the box `shop`), its state, whether its image is current, its preview
address and its role, next to the project's Agent Vault services and Claude account. The same program can also
create, rebuild, stop, start and delete boxes for the tab, and change a box's profile and memory
([Actions](#actions)).

The plugin does not know how your boxes are made. It reads them from a program you name in the daemon's
environment, never in the plugin's settings (see [Security](security.md#box-overview-and-actions)). With systemd, add the
variable to the daemon's unit and restart the daemon:

```ini
[Service]
Environment=AGENTBOX_BOX_COMMAND=/usr/local/bin/box
```

In box mode a variable of the unit does not reach the daemon, whose environment the starter sets anew: give the
program to box mode's starter as `--box-command /usr/local/bin/box` instead
([Box mode: the box command](#box-mode-the-box-command)).

Without the variable the plugin uses its own Podman way instead ([Built-in boxes](#built-in-boxes-no-box-command)).
When the program fails, or without the variable and without Podman, the tab says *No box overview on this host* and
still shows the projects; the daemon log says why it failed (nothing when there is just no Podman).

**How the program is called.** Each time the tab asks (when it opens, every minute while it is open, every 2
seconds while one of its actions runs, and on *Refresh*), the daemon runs, at the same time:

- `<program> ls --json` and `<program> profiles --json` ([Profiles](#profiles)), each with exactly these two
  arguments and no shell, in the folder `/`, as the daemon user;
- with only `PATH`, `LANG`, `XDG_RUNTIME_DIR` and `DBUS_SESSION_BUS_ADDRESS` from the daemon's environment
  (those that are set), so rootless Podman works and nothing else is passed on;
- each for at most 5 seconds: then the program's process group (the program and what it started in it) is
  killed; after a normal end nothing is killed;
- reading at most 1 MiB from each standard output (more counts as a failure, and the process group is killed
  then, as at an error of the run after it started); the error output is not read. Each has to exit with 0.

The path in the variable has to be absolute.

**What rights it needs.** The file and every folder above it (also where a symlink points) have to belong to root
or the daemon user, and group and others must not be able to write them; `/tmp`-like folders (root's, with the
sticky bit) count as safe above it. Every folder of the `PATH` it gets, where it finds `podman` and the
interpreter of a `#!/usr/bin/env` script, has to pass too, and there a sticky folder such as `/tmp` does not count as
safe; a folder that is not there yet passes when nobody else could make it (such as `~/.local/bin`), and an empty or
relative `PATH` entry or a symlink that points nowhere or to no folder is refused. The interpreter file itself, and a
program the box command starts by absolute path, are not checked. The exact rule is invariant B26. A program `root:root` with
mode `0755` in `/usr/local/bin` passes. One that fails is not started: the tab says *No box overview on this host*,
an action fails, and the daemon log names the path and why, such as
`box command: /opt/box/bin is writable by group or others`. After a fix (such as `chmod go-w`), the next read
works again, without a restart.

**What it prints.** A JSON array with one object per box:

| Field | Value |
|---|---|
| `name` | The box name: lower-case letters, digits and hyphens, starting with a letter or digit, at most 63 characters |
| `state` | 1 to 16 lower-case letters, such as `running` or `exited` |
| `imageCurrent` | `true` or `false`: whether the box runs the newest image |
| `preview` | An `https://` address without user name or password, at most 2048 characters, or `null`; also `http://127.0.0.1:<port>/` with a [preview port](#built-in-boxes-no-box-command) and nothing after the `/`, no other `http` address (the preview base is the built-in boxes' alone) |
| `role` | At most 64 characters of [plain text](reference.md#plain-text), or `null`; an empty role counts as `null` |
| `profile` | Optional: the box's profile, a name of the profile list ([Profiles](#profiles)), or `null` for Standard |
| `memory` | Optional: the box's memory, `"4g"`, `"8g"` or `"10g"`, or `null` for Standard (6 GB) |

```json
[
  { "name": "shop", "state": "running", "imageCurrent": true, "preview": "https://shop.example.com/", "role": "web", "profile": "lean", "memory": "8g" },
  { "name": "worker", "state": "exited", "imageCurrent": false, "preview": null, "role": null, "profile": null, "memory": null }
]
```

Further fields are ignored. An entry with a missing or invalid value is skipped as a whole, so are all entries of
a name that appears more than once and every entry after the first 1000; the tab says how many were skipped.
Only `profile` and `memory` never skip an entry: missing (older box commands print neither), invalid or unknown,
they read as `null` (Standard), and so does `"6g"`. Output that is not a JSON array counts as a failure.

Two projects whose folders end in the same name get no box, since which one it belongs to cannot be told; that
box is listed under *Other boxes*, as are the boxes that no project's folder names.

### Profiles

`profiles --json` prints the profiles a box can be given, without Standard, as a JSON array:

| Field | Value |
|---|---|
| `name` | The profile name: lower-case letters, digits and hyphens, starting with a letter or digit, at most 32 characters |
| `title` | 1 to 40 characters of [plain text](reference.md#plain-text), not only spaces: what the tab shows to choose it |
| `about` | 0 to 200 characters of [plain text](reference.md#plain-text): one line about it |

```json
[
  { "name": "lean", "title": "Lean", "about": "Fewer tools, faster start." },
  { "name": "web", "title": "Web", "about": "Browsers and tools for web projects." }
]
```

Further fields are ignored. An array of more than 50 entries is refused as a whole, before any entry is read; an
invalid entry is skipped, so are all entries of a name that appears more than once. The run has the same limits
as the box list. When it fails (an exit other than 0, a timeout, more than 1 MiB, output that is not a JSON array,
more than 50 entries, or a box command that does not know `profiles`), the tab offers no profile or memory
change, the box list still shows, and the daemon log gets one line with the reason, never the output.

### Actions

For the buttons of the tab, the daemon runs the same program with one of these argument lists, again without a
shell, in `/`, with the same few variables:

| Arguments | What the program does |
|---|---|
| `new NAME` | Creates the box `NAME` |
| `renew NAME` | Sets the box up again from the current image. The project folder (files, Git repository, work not committed), the box's home (chat histories, settings), the preview port and the role stay; whatever was installed elsewhere in the box is gone |
| `stop NAME` | Stops the box |
| `start NAME` | Starts the box |
| `rm NAME` | Removes only the box's container; its data stays, and opening the project from Paseo builds the box again |
| `rm NAME --data` | Removes the container, the project folder (all files, also work not pushed), the box's home and its preview port. The project in Paseo, the plugin's bundles and the remote repository stay |
| `profile NAME PROFILE` | Gives the box the profile `PROFILE` and sets it up again, like `renew` |
| `profile NAME -` | Gives the box Standard and sets it up again |
| `memory NAME SIZE` | Gives the box `SIZE` of memory (`4g`, `6g`, `8g` or `10g`) and sets it up again |
| `memory NAME -` | Gives the box Standard memory (6 GB) and sets it up again |

`NAME` always matches the box name pattern above, `PROFILE` the profile name pattern of [Profiles](#profiles), so
it is never `-` or an option. The plugin never runs `rm none` (with or without `--data`), `profile none` or
`memory none`: the shared box serves other projects.

The exit code tells the plugin how it went:

| Exit | Meaning |
|---|---|
| 0 | Done |
| 1, with `is in use` in the output (standard or error output) | Refused, because a chat or terminal runs in the box; `renew`, `stop`, `rm`, `profile` and `memory` should refuse then |
| 1 otherwise | Refused for another reason, such as a box with a role (`profile` and `memory`) or no container |
| 2 | Wrong arguments; the daemon log names it as a bug |

Any other exit, a signal, or a program that cannot start counts as failed. `new`, `renew`, `profile` and `memory`
may take up to 15 minutes, the others 2 minutes; then the program's process group is killed. After a normal end
nothing is killed, so the containers Podman started keep running. Of each output the plugin reads at most 64 KiB,
only to look for `is in use`, and drops the rest; nothing of it is shown or logged.

Each action runs as a job, since Paseo gives up on a plugin call after 30 seconds: the button gets its answer at
once, and the tab follows the job in the box list. A box has at most one job at a time, and at most 4 run at
once. A finished job shows for 10 minutes, or until the next job for that box; at most 50 finished jobs are
kept, the oldest go first. The daemon log gets one line per
finished job, with the action, the box and how it went.

### Built-in boxes (no box command)

Without `AGENTBOX_BOX_COMMAND` the plugin runs rootless Podman itself for the tab: `podman`, found on the
daemon's `PATH` (with the variables above), never named by a setting, through the same check of its rights as a box
command (the file and every `PATH` folder, see [What rights it needs](#box-overview-optional)), without a shell, in
`/`, with the same time and output limits. The tab looks the same: the same states, sections, jobs and messages.

Without a box starter (`AGENTBOX_BOX_STARTER`) every agent, terminal and worktree command of a project then
starts in the project's box, behind the plugin's own starter: a small program the plugin writes into its
[data folder](reference.md#files-the-plugin-keeps) and starts with the daemon's Node. It starts a stopped box, runs
the command there as the box's user in the start's folder, passes the session's variables, the host's time zone
(`TZ`, the daemon's or else `/etc/localtime`'s) and the Switchboard badge (none while the daemon's own environment
holds one) by name only, and ends the session in the box when Paseo ends it. The first start of a project without its box creates it, as *Create Box*
does, and waits for it (a few minutes); a terminal shows that the box is being created. A start without
a project goes into the shared box `none`, made the same way on its first start but without a project folder: its
working folder is the box's home. A start from a folder outside the project's folder starts nothing and says why in
one sentence; so do a box that does not start and a creation that fails (the Boxes tab shows the job).
Without Podman on the daemon's `PATH`, with a Podman that runs as root or one older than 4.2.0, the
[setup checklist](#setup-checklist) closes every start (invariants LW2, LW3, OS1 to OS7, B33). With it, the *Boxes* tab
shows the Stage 1 boundary along with the box list: the own starter, the plugin and Paseo belong to the same user
(invariant LW4). Other plugins with a wrapper of their own: [below](#hardened-starter-optional).

Built-in boxes are tested on Linux with rootless Podman only; other systems (macOS, Windows, Podman Desktop) are
untested.

It needs Podman 4.2.0 or later: the image build passes `--pull=newer`, which `podman build` takes from that
version on; an older Podman refuses it and every build fails.

- **Which containers are boxes.** Only a container with the label `paseo-agentbox.box=NAME` whose one name is
  `paseo-agentbox-NAME`; the box is called `NAME` and matches a project by its last folder, as above. Every other
  container is left alone and counted as skipped. The exact Podman calls: invariant B27.
- **The box image.** The plugin brings its own Containerfile: a Node base system (`node:22-bookworm-slim` from Docker
  Hub) with Git, Claude Code and Codex, running as the box user `1000:1000`. A line *Box image* above the list says
  whether the image of this plugin version is built; its button *Build Image…* (or *Build Again…*) asks first, saying
  what the build does and how long it takes, and only then builds. The build runs as a job of at most 30 minutes
  (usually 10 to 20): the plugin writes the Containerfile into `box-image/` of its
  [data folder](reference.md#files-the-plugin-keeps) and runs `podman build --no-cache --pull=newer` there, with the variables
  above only, so the base system and the tools come from the internet directly (an HTTP proxy in the daemon's
  environment is not passed on). One build runs at a time; boxes and agents keep running meanwhile. A failed build
  shows one fixed reason (failed, took too long, stopped, could not start); Podman's output is not shown or logged.
  No registry and no image from CI: the image is built on this computer only. A build again leaves the earlier
  image behind without a name; `podman image prune` removes it. The exact calls: invariant B28.
- **Up to date** means the box runs the image of this plugin version: its name is
  `localhost/paseo-agentbox-box:<plugin version>`, so after an update of the plugin every box shows *Update
  available* until it is set up again from the new image. With an own Containerfile (below) it is the own image of
  its text now.
- **Agents in the box:** Claude Code and Codex are tested; other providers are untested. Claude Code's own sandbox
  does not start in a box and Codex's is unchecked there ([Limits](limits.md#inside-a-built-in-box)).
- **Stop** and **Start** run Podman's `stop` and `start` on the box's container, as jobs with the limits of
  [Actions](#actions). Podman's exit 0 is done, any other exit shows as refused; nothing Podman prints is
  shown or logged. While an agent, terminal or command runs in the box, *Stop*, *Set Up Again* and *Delete* answer
  "is in use", and a start while one of them runs is refused (invariant B32).
- **Create Box** makes the box for one Paseo project, the one in whose row you press it, named by its project id;
  the box is called like the project's last folder. *New Box…* with a name of your own is refused here ("Here a box is
  made only for a project"): add the folder as a project in Paseo first. A project folder reached through a link,
  one whose last folder is not the box name, or one whose path holds `:` or `,` fails as *no project folder*. What
  it sets up, once, as agentbox does:
  - **Folders.** The box image has to be built first; without it nothing changes and the job ends refused. The
    project folder may not be your home, Paseo's home or the plugin's data folder, nor lie above one, nor inside
    Paseo's home, the data folder or a hidden folder of your home (`~/.config`, `~/.claude`, …), links resolved;
    `~/code/shop` is fine. The box's
    home is `boxes/<name>/home` in the plugin's [data folder](reference.md#files-the-plugin-keeps). The home and the
    project folder, each while it is still yours, are given to the box's user with `podman unshare chown -R -P -h 1001:1001` (user 1000 in the
    box): the project's files become the box's, and you read them but no longer write them. After that the plugin
    never changes owners or rights there. The box gives its home and `~/.claude` mode 711 and `~/.claude/projects`
    and the project's transcripts folder 755 itself, with one `podman exec` right after its start.
  - **Fixed options:** `--init --pull=never --http-proxy=false --userns=nomap --user 1000:1000 --cap-drop=all
    --security-opt no-new-privileges --memory 6g --pids-limit 4096`, then `--security-opt seccomp=<data
    folder>/box-seccomp.json`, the plugin's profile that blocks new namespaces, written there before each start
    ([Security](security.md#box-seccomp)), the label and name above, from the image of this plugin version; nothing
    from a setting or a name.
  - **Mounts.** The project folder on its own path (the folder itself, never one above it), Paseo's worktrees folder
    of the project on its own path (see *Worktrees* below), the home as `/home/node`,
    and read-only on the same path Paseo's `uploads` folder (`$PASEO_HOME/uploads`, else `~/.paseo/uploads`) and the
    proxy's CA file launches get, each only when it is there when the box is made. `paseo.json` gets no mount of its
    own.
  - **Preview.** One port per box from 47100 to 47199, published only on `127.0.0.1` with the same port inside the
    box, and `PREVIEW_URL=<base>:<port>` in the box. The base is `http://127.0.0.1` unless the daemon's environment
    sets `AGENTBOX_PREVIEW_BASE` (in box mode the starter's `--preview-base`, never a setting in the app), for a
    phone or another computer: `http://` or `https://` and a host name or IPv4 address in lower case, with no port,
    path or user. The base names an address at which the host itself forwards the port (a reverse proxy, say): the
    port stays published on `127.0.0.1` alone. A base the plugin does not take leaves the default, with one line in
    the daemon log at the start. A box made before the base changed keeps its `PREVIEW_URL` until *Set Up Again*.
    The base is the built-in boxes' alone: a box command's list is checked at `http://127.0.0.1` as before.
    The box keeps its port until *Delete Box* with its chats; all 100 taken, a new box fails as *could not start*.
    The container carries the port as the label `paseo-agentbox.preview-port`, and the tab shows `<base>:<port>/`
    as the box's preview address and opens it while the box runs: the one `http` address it opens
    ([Security](security.md)).
  - **Chat history.** A link `~/.claude/projects/<folder name>` in your home points at the box's transcripts folder,
    so Paseo shows the history. Where something else is already there (your own history of the folder from before),
    it stays, no link is made, and the daemon log says so. Rewinding a conversation fails in a built-in box outside
    box mode: Paseo writes its fork file there as you and is refused (EACCES), as on agentbox. In box mode it works
    ([Box mode: built-in boxes](#box-mode-built-in-boxes)).
  - **Worktrees.** Paseo puts a project's worktrees in `<base>/<hash>`: the base is `worktrees.root` of Paseo's
    `config.json` (relative to Paseo's home), else `$PASEO_HOME/worktrees`, and the hash is Paseo's of the project
    folder (Paseo 0.21.6, `getPaseoWorktreesRoot` in `dist/server/utils/worktree.js` of `@getpaseo/server`). The box
    mounts exactly that folder, never the base or one above it, and the plugin makes it when it is not there. It is
    not mounted, with a line in the daemon log, when it (or the nearest folder above it that is there) is reached
    through a link, holds the project folder or one of your home, Paseo's home or the plugin's data folder, lies in
    the data folder or (outside Paseo's home) in a hidden folder directly in your home, or Paseo's `config.json` is
    not a JSON object. Its owner is not changed: it stays yours, and so do the worktrees Paseo makes in it, which
    the box's user cannot write. As the project's Git belongs to the box's user, Paseo cannot make a worktree here
    anyway; worktrees in a built-in box work in [box mode](#box-mode-built-in-boxes).
    Agents, terminals and worktree setup and teardown commands start in the box only in the project folder and this
    folder; a start anywhere else is refused. A project whose Git repository root lies above the project folder gets
    its worktrees from Paseo in another folder, and starts there are refused. Changing `worktrees.root` reaches a box
    with *Set Up Again*, after a restart of the daemon. A box made before this plugin version mounts no worktrees
    folder until *Set Up Again*. Each start in a worktree makes the chat history link for its working folder, as for
    the project folder, so Paseo shows, resumes and rewinds its chats too (rewinding outside box mode fails as above).
    A worktree Paseo removes leaves its link in `~/.claude/projects`: it still points only into the box's home and
    goes with *Delete Box* with the chats.
  - **Git identity.** Your `user.name` and `user.email`, each read with `git config --global --get`, go into the
    box's `~/.gitconfig`, and nothing else of your Git configuration. A value that is not set gets no entry and a
    log line.
- **Delete Box** removes the box's container (`podman rm --force`). With *Also delete the box's chats and settings*
  it also removes its home (`podman unshare rm -rf`), every history link into that home (the project folder's and
  the worktrees') and its record, which frees the preview port.
  The project folder and its files always stay, unlike a box command's `rm --data`.
- **Set Up Again** first builds the box image anew, as the image line's build (one already under way is joined),
  then replaces the box's container with one from the new image: the same project folder, home and preview port,
  and Paseo's `uploads` folder, the CA file and Paseo's worktrees folder of the project as they are now. It reads
  your Git `user.name` and `user.email`
  again and sets them inside the box with `git config --global` (a value that is not set is removed there; one Git
  cannot read, or an empty one or one with control characters, is left as the box has it); the rest of the box's Git configuration stays. It changes no owner and no rights, and the history link stays, with two exceptions for a
  box whose creation failed after the box ran: the step inside the box that lets Paseo read the chat history runs
  then, unless it ran once, and a missing history link is made (a file or folder in its place stays). A build that
  fails ends it as *build failed* and leaves the box as it was. The whole job may take the build's 30 minutes and a
  set up's 15. Programs installed by hand inside the box are gone afterwards; the files in the home stay. The exact
  calls: invariant B30.
- **No profile and memory** block: the built-in way has no profiles.

Without `podman` on the `PATH` the tab says *No box overview on this host*, with no log line. With
`AGENTBOX_BOX_COMMAND` set, Podman is never run this way and the box command answers as before.

## Setup checklist

The *Boxes* tab opens with the checklist *Setup*, under its summary line: one line per check, each with a light (green, yellow, red), one
sentence and a link to its topic of [Recommended hardening](hardening.md#standard). It only reads; it never changes
the host. The lines: Paseo can wrap starts (every enabled provider applies the launch wrap), Podman rootless (4.2.0
or later), the box image (with the build button), Infisical, the Agent Vault proxy, Paseo's agent tools off (with a
starter or in built-in mode), the daemon user without admin group, the Git identity, and box mode (with the button
*Set Up Box Mode…*, [Box mode: set up from the app](#box-mode-set-up-from-the-app)). Podman, the image and the
Git identity have a line in built-in mode only: with a starter or a box command the box is the host's. A provider counts in
these lines while Paseo may start it: enabled and its program found (Paseo lists claude, codex, copilot, opencode and
pi as enabled until told otherwise, installed or not; one it reports `unavailable` counts as off). Right after the
daemon starts, Paseo still looks for its providers' programs: while a provider that would get the agent tools is still
loading, a start waits up to 5 seconds for Paseo to find it, then is refused.

A red line closes every start, so Paseo opens nothing and says "Agentbox: setup is not complete. Open Setup to see
what is missing.", for: Paseo can wrap starts, always; Podman and the image (missing and not buildable), in built-in
mode; Paseo's agent tools, whenever a provider is behind a wrap. Each start reads these lines anew (Podman and the
image at most every 30 seconds while they close nothing; the tab reads them anew each time). Infisical and the proxy
close starts only with *Block on failure* on, through that setting as before, and their line says so only where it
refuses a start that needs a session: Infisical's last read failed, or the proxy URL is missing while Infisical is set
up. The start then fails with the reason Infisical gave. A connection not set up at all, or a proxy CA not fetched,
lets starts go on without a session or without the CA. The admin group and the Git identity are yellow at most and
close nothing; box mode closes nothing either. On a host with a starter and a box command, Podman, the image and the Git identity have no line, so the
checklist closes nothing there while Paseo can wrap and its agent tools are off.

The checklist is folded away while every line is green. *Copy Report* copies the lines as fixed words only (no token,
path or host name), for a bug report.

## Support

The plugin is provided as is, without support. Issues are for bugs only: add the report that *Copy Report* in the
checklist *Setup* (the *Boxes* tab) copies. It is tested on Linux with rootless Podman, and with Claude Code and Codex;
other systems and other agents are untested.

## Hardened starter (optional)

On a host that puts every agent into a box with a starter of its own, name that starter in the daemon's
environment, never in the plugin's settings (see [Security](security.md#hardened-starter)):

```ini
[Service]
Environment=AGENTBOX_BOX_STARTER=/usr/local/bin/box-enter
```

The value is an absolute path. With it, the plugin starts every agent (each open, also to read the history), every
terminal (also the scripts and services of `paseo.json`, which Paseo starts as terminals, and a terminal without a
command, where Paseo starts the daemon's shell), every worktree setup and teardown command of `paseo.json`, and, with
Paseo patched for box mode ([Box mode: a Paseo patched for it](#box-mode-a-paseo-patched-for-it)), every
`portScript` with the service's name, the workspace ID, the branch and the folder as its arguments, as:

```text
<starter> --wrap -- <command> <args>...
```

`<starter>` is the file the variable names, as the program check resolved it (a symlink's target). That is the whole
contract. The starter gets no variable names and no project from the plugin: it keeps its own list of variables and
takes the project from the working folder (`PASEO_AGENT_CWD`, or the working directory). Paseo starts it without a
shell and hands it the daemon's whole environment, so its own list of variables is a must. The command after `--` may
be the starter itself (when Paseo's provider command is the starter too). The box command (`AGENTBOX_BOX_COMMAND`)
is independent of it: either, both or neither may be set.

Before each start the starter goes through the program check (invariant B26), with the daemon's `PATH`; a starter it
refuses starts nothing, and the daemon log says why (invariant LW2). When the *Boxes* tab says *Hardened* and when it
shows the Stage 1 boundary: invariant LW4. In box mode set the variable in the unit of box mode's starter
(`box-mode/paseo-daemon.sh`): it passes it on to the daemon's clean environment, an absolute path only, and checks the
starter before the daemon starts, so the tab can say *Hardened* there too (invariant BM15).

Behind the wrap, every agent that opens to work gets instructions for its box appended to its system prompt, when its
provider applies appended texts (Claude Code and Codex do): the proxy and its CA, Git without credentials, the
session's services by name, the preview, files the user attaches, and what does not work in a box. They name
variables, never their values (invariants AI1 to AI3, `server/agent-instructions.ts`). The preview part names
`PREVIEW_URL` and leaves the port to the host, so a starter that gives a box a preview sets that variable.

**Other plugins with a wrapper of their own.** Paseo lets one plugin wrap a start: the first plugin, by plugin ID, that
sets a wrap owns it, and a later plugin that sets a different one fails the start. With a starter named, and in
built-in mode, a plugin with its own wrapper therefore stops agents, terminals and worktree commands in either order;
turn it off on this host. What Agent Vault refuses, where the tab shows it, and that a plugin without a wrap changes
nothing: invariant LW5.

## Paseo CLI

Paseo gives plugins no API for its schedules, so the parts of the plugin that list, create and delete them (the
Switchboard part) call Paseo's own CLI. The daemon runs it as `paseo`, as its `PATH` finds it; no setting names
another program. Each call runs:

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
| `HOME` | The CLI's default home, `~/.paseo`, when `PASEO_HOME` is not set. |
| `PASEO_HOME` | The daemon's home: the CLI finds the running daemon there and signs in with the local credential the daemon writes there at each start. |

**What rights it needs.** The daemon looks `paseo` up on its `PATH` itself, takes the first file of that name it
may run, and starts that file by its path. It needs the same rights as the box command
([Box overview](#box-overview-optional)), and so does every folder of the `PATH` it gets, also after it, where the
`node` it runs with is looked up, by the same rule as the box command's `PATH`. The `node` file itself is not
checked. A run whose `paseo` fails is not started: the schedules screens say the call
failed, and the daemon log names the path and why, such as `paseo cli: /opt/paseo/bin is writable by group or others`.
After a fix (such as `chmod go-w`, or taking the folder out of the daemon's `PATH`), the next run works again,
without a restart.

In box mode the starter gives the daemon a `PATH` of its own: box mode's `bin` (the git wrapper and the `npm` shim),
the folder of `node`, the folder of the `paseo` it was given (`--paseo`), `/usr/bin` and `/bin`. So the plugin finds
the same `paseo` the daemon runs, also where npm's prefix is not node's.

Left out on purpose: `PASEO_HOST` (it would send the CLI to another daemon, and next to `PASEO_HOME` the CLI
refuses to run), `PASEO_PASSWORD` (the local credential is enough for the local daemon, so the password stays in
the daemon), `PASEO_AGENT_ID` and `PASEO_WORKSPACE_ID` (the CLI would act for an agent or in a workspace), and
everything else, this plugin's variables and proxy settings too.


### Built-in boxes: own Containerfile and agent rules

The admin of the host can add packages and the agents' rules to every built-in box, with three variables in the
daemon's environment (`Environment=` in its unit, like `AGENTBOX_BOX_COMMAND`; never a plugin setting, which any
connected app may change, see [Security](security.md#own-files)). Each is optional; without them nothing changes.

| Variable | What it names | In the box |
| --- | --- | --- |
| `AGENTBOX_BOX_CONTAINERFILE` | a Containerfile built on the plugin's image | the image every box starts from |
| `AGENTBOX_BOX_CLAUDE_SETTINGS` | Claude Code's managed settings, a JSON object | `/etc/claude-code/managed-settings.json`, read-only |
| `AGENTBOX_BOX_CODEX_REQUIREMENTS` | Codex's `requirements.toml` (rules users can't override) | `/etc/codex/requirements.toml`, read-only |

- **The files.** Each an absolute path to a regular file of at most 64 KiB, reached without links, that only root or
  you can change, nor any folder above it (the rule of the program check); not in Paseo's home or the plugin's data
  folder. Outside box mode the box reads a rules file itself, so it has to be readable by others (`chmod o+r`; the
  folders above it may stay closed). Otherwise *Create Box* and *Set Up Again* start no box and fail with a fixed reason (*own Containerfile not
  usable*, *agent rules not usable*); the daemon log names the variable, the path and why, never the file's text.
  Claude Code's file must be a JSON object: Claude Code does not start with one it cannot read. Codex's file is not
  checked. Codex's `/etc/codex/managed_config.toml` is not offered: a user can change those defaults during a run.
- **The Containerfile** must begin with these two lines (blank lines and comments before them are fine):

  ```Dockerfile
  ARG BOX_IMAGE
  FROM ${BOX_IMAGE}
  USER 0:0
  RUN apt-get update && apt-get install -y --no-install-recommends jq && rm -rf /var/lib/apt/lists/*
  USER 1000:1000
  ```

  Each image build (*Build Image…* and *Set Up Again*) builds the plugin's image first, then this one on it with
  `--build-arg=BOX_IMAGE=<the plugin's image>` and `--pull=missing` (the plugin's image is only on this computer),
  both within the build's 30 minutes. The plugin copies only the text to
  `box-image/own/` in its data folder and builds there, so `COPY` and `ADD` reach no file of yours. The image is
  `localhost/paseo-agentbox-box-own:<plugin version>-<first 12 characters of the text's sha256>`; boxes start from it
  and are *Up to date* only on it, so a changed Containerfile shows every box as *Update available*. A failed own
  build shows *own build failed*; Podman's output is not shown or logged. The *Box image* line says that this
  computer's additions are built in; the build dialog says it too.
- **Changes** reach a box with *Set Up Again*: the Containerfile through the new image; a rules file outside box mode
  at once when written in place (the box mounts the file itself; an editor that saves through a new file needs *Set
  Up Again* too), in box mode with the next copy (*Create Box*, *Set Up Again*).
- The exact calls and rules: invariants B28 and B29.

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
| `no-preview` (a file, empty) | nothing: the box has no preview (no port published, no `PREVIEW_URL`, no link in the tab) |

- **Rules text.** Put a box's text in its `CLAUDE.md`, never as `claudeMd` in its settings: a key of a later file
  replaces the same key of the rules for every box.
- **What the settings do.** What a box may do is the settings' work, not the plugin's: turn the image's plugins off
  (`enabledPlugins`), allow only Claude's own hooks and permission rules (`allowManagedHooksOnly`,
  `allowManagedPermissionRulesOnly`), so hooks and `Bash(*)` allowances in the box's home and project do not work,
  and name a hook from `/etc/claude-code/hooks`.
- **Codex.** Codex reads one `requirements.toml` and no drop-in folder for it, so a box gets Codex's skills only; its
  requirements stay those for every box.
- **The folder** has to be one no box can change: an absolute path reached without links, root's or yours alone to
  change, with every folder above it (the rule of the program check), not in Paseo's home, the plugin's data folder, a
  data root or the box homes' folder. Everything in it is a file or a folder that only root or you can change; at
  most 256 entries and 1 MiB of files per box. Outside box mode the box reads the parts itself, so they have to be
  readable by others (`chmod -R o+rX`). Any other entry in a subfolder, or settings that are no JSON object, start no
  box: *Create Box* and *Set Up Again* fail with *agent rules not usable*; the daemon log names the path and why.
- **Changes** reach a box with *Set Up Again* (outside box mode, a file changed in place at once).
- The exact calls and rules: invariant B35.
### In your terminal, in box mode

In box mode the daemon runs as the boxes' user (`box-mode/paseo-daemon.sh`, and
[Limits](limits.md#box-mode-what-the-kernel-must-offer)), and `PASEO_HOME` belongs to that user. The plugin's own calls
above do not change: they run inside the daemon, as that user already. Your own `paseo` in a terminal of the host,
though, cannot read the local credential in `PASEO_HOME` any more. Run it through the wrapper the plugin ships,
`box-mode/paseo-cli.sh`, and `paseo ls`, `paseo send` and the other commands work as before:

[Box mode's setup](#box-mode-set-up-and-back) copies the wrapper with its second half and `checks.sh` into a folder
of yours (`~/.local/lib/paseo-box/box-mode`, never where the plugin is installed: that is in `PASEO_HOME`, which the
boxes' user may write, and the wrapper's second half runs as you) and links it as `~/.local/bin/paseo`; that folder
must come before Paseo's own `paseo` on your `PATH`. Going back removes both.

The wrapper enters your rootless user namespace (`podman unshare`) and starts the first `paseo` on your `PATH` that
is not itself, as the owner of `PASEO_HOME` there, with `setpriv --no-new-privs` and no other groups. Every argument
reaches `paseo` unchanged, read by no shell. `paseo` gets a clean environment: `PASEO_HOME` (yours, or Paseo's
default `~/.paseo`), `PATH` (the folder of your `node`, `/usr/bin` and `/bin`), and of yours only `TERM`,
`COLORTERM`, `NO_COLOR`, `LANG`, `LC_ALL` and `TZ`. A token you have exported does not reach it: the boxes' user,
the daemon's, could read it there. `paseo`, `node` and every folder on the way to them must be readable for the
boxes' user, as for the daemon.

It prints one sentence, exits 78 and runs nothing when:

- its folder, `paseo-cli-ns.sh` or `checks.sh` (the checks it shares with box mode's starter) is not yours, or group or
  others may write it;
- `PASEO_HOST` is set (Paseo's CLI refuses it next to `PASEO_HOME`; for another daemon run `paseo` itself);
- the command starts the daemon (`start`, `onboard`, `daemon start`, `daemon run`, and `paseo` alone or with a first
  `--relay` or `--no-relay`, which Paseo runs as `onboard`): in box mode the daemon starts
  only through box mode's own service, with its mounts;
- it finds no other `paseo`, no `node` or no `setpriv` on your `PATH`;
- `PASEO_HOME` is no absolute path, no folder reached without links, belongs to you (no box mode on this host: run
  `paseo` itself), or to no user of your namespace.

## Box mode: a Paseo patched for it

Paseo runs `worktree.servicePorts.portScript` from a project's `paseo.json` without asking any plugin, and in box mode
a box can write that file. So box mode runs only a Paseo whose port allocator runs a port script only behind a plugin's
wrap and refuses it without one ([Security](security.md#box-mode-what-a-project-names)). The plugin ships
the patch as `box-mode/apply-patch.mjs`:

1. Install Paseo as your own user, so that only you (or root) can change it: the starter refuses a Paseo whose port
   allocator or the CLI's program, or any folder above them, group or others may write.
2. Patch it, after every install and every update of Paseo:
   `node <plugin>/box-mode/apply-patch.mjs <the folder of @getpaseo/server>`. That folder lies beside or inside the
   folder of `@getpaseo/cli`, for a global npm install `$(npm root -g)/@getpaseo/server`. `--check` only reports.
3. Restart the daemon through box mode's starter.

The patch changes five files of `@getpaseo/server` (the allocator, and four that hand it the hook) and writes nothing
unless every anchor fits exactly and the allocator is the only file of the package's code that names `portScript`. It
fits Paseo 0.19.0 to 0.22.x. At each start the starter checks the allocator node loads for the CLI against
`box-mode/allocator-sha256.txt`, and who may change it and the CLI's program; otherwise it prints one sentence, exits 78 and
starts nothing (invariant BM14). Paseo's update button cannot update a Paseo the daemon cannot change: without box
mode's updater it shows npm's error, and you update Paseo yourself (steps 2 and 3). With it, the button works
([Box mode: Paseo's update button](#box-mode-paseos-update-button)).

A port script runs only behind the plugin's wrap, which the [hardened starter](#hardened-starter-optional) gives
(`AGENTBOX_BOX_STARTER` in the environment of box mode's starter, which passes it on). Without it every port
script is refused in box mode, with the error shown in the app.

## Box mode: Paseo's update button

Paseo's update button runs `npm -g ls @getpaseo/cli` and `npm install -g @getpaseo/cli@latest`, and in box mode the
daemon cannot change Paseo's install. The plugin ships an updater that runs as you and does the update for it
(`box-mode/paseo-updater.mjs`), with a user unit and its socket (`box-mode/paseo-box-updater.service` and
`paseo-box-updater.socket`):

[Box mode's setup](#box-mode-set-up-and-back) takes these steps for you; by hand they are:

1. Copy `paseo-updater.mjs`, `apply-patch.mjs` and `allocator-sha256.txt` from the plugin's `box-mode/` folder into
   one folder of your own, as for the CLI wrapper above (`podman unshare cp <the three files>
   ~/.local/lib/paseo-box/`): never use them where the plugin is installed, in `PASEO_HOME`, which the boxes' user may
   write, while the updater runs as you. Copy them again after each update of the plugin.
2. Copy the two unit files into `~/.config/systemd/user/` and fill in the paths: `@NODE@` your `node` (absolute; the
   updater runs the `npm` beside it), `@LIB@` the folder of step 1, `@PREFIX@` the npm prefix of Paseo's install
   (`npm prefix -g`), `@SOCKET@` the socket, in a folder of yours that the boxes' user may pass and no one else may
   write, as for the Podman socket (for example `~/.local/share/paseo-box/update.sock`).
3. `systemctl --user daemon-reload && systemctl --user enable --now paseo-box-updater.socket`.
4. Start box mode's starter with `--update-socket <socket>` as well.

The starter checks the socket as it checks the Podman socket, gives it mode 600 and hands it to the boxes' user, and
names it to the daemon's `npm`, which is the shim `box-mode/bin/npm`, first in the daemon's `PATH`. The shim sends
only Paseo's two update calls to the updater, as one line each (through `box-mode/update-client.mjs`); every other
`npm` runs the real npm unchanged. The
updater asks the registry for the exact version, installs it into a stage beside the install, patches it, checks the
patched allocator against `allocator-sha256.txt`, and only then swaps it in with one rename. Paseo restarts its worker
on the new version. Anything else changes nothing, and the app shows the reason in one sentence. What it refuses and
its limits: [Limits](limits.md#boxes-what-paseo-runs-on-the-host); what the daemon can and cannot do through it:
[Security](security.md#box-mode-paseos-update-button).

The updater refuses to start (exit 78, in the unit's journal) when its own files, the install or a folder above them
can be changed by anyone but root and you, and when it is not started by its socket unit. A stage left by a stop in
between is removed at its next start. systemd keeps the socket while the updater restarts; after a restart of the
socket unit, restart the daemon, as for the Podman socket. `--allow-nightly` in the unit's `ExecStart` lets it take
nightlies; `--registry <url>` takes another registry.

## Box mode: Podman over its socket

In box mode the daemon runs as the boxes' user, which cannot run your rootless Podman itself. It reaches Podman over
the API socket of your own Podman service instead, and so does every program it starts: terminals, agents, the box
command and a starter.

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

It prints one sentence, exits 78 and starts nothing, and leaves the socket as it is, when the socket is no absolute
path, no socket, a link, in a data root, in a folder others may write or below one that is neither root's nor yours
alone, when it belongs to neither you nor the boxes' user, or when the boxes' user cannot reach it.

**The contract for a box command and a starter.** The plugin does not pass `CONTAINER_HOST` on to them: the box
command gets only the variables [Box overview](#box-overview-optional) lists. Only the plugin's own Podman calls get
it ([Box mode: built-in boxes](#box-mode-built-in-boxes)). In box mode a box command, and a starter a terminal
or an agent runs through, sets `CONTAINER_HOST=unix://<socket>` itself, with the same path the starter was given.
Through the socket, `podman exec` with input and with a terminal works, so does `podman start` of a stopped box.
`podman unshare` does not work over the socket. Files of a box the daemon owns already and changes directly; what
must belong to you is done by a short helper container over the socket (`podman run --rm`: uid 0 in the container is
you).

## Box mode: the daemon's temporary folder

At each start the starter makes `/tmp/pb-<your uid>-<the boxes' uid>` as the boxes' user, mode 700, and sets it as
the daemon's `TMPDIR`. Paseo's terminal worker puts its socket in `PASEO_HOME` and, when that path is too long for a
socket (107 bytes; with `~/.paseo` already at a user name of about five letters), in `$TMPDIR/paseo-<uid>`. Without
its own `TMPDIR` the daemon fell back to `/tmp/paseo-<uid>`, with the uid it sees in your namespace: when your own uid
is the same number (often 1001, the second user of a machine), a Paseo of yours may have made that folder first, and
every terminal and port script of the daemon failed ("... is owned by uid 0, not 1001").

When a folder of that name is not the boxes' user's with mode 700 (invariant BM31), the starter leaves it as it is,
gives the daemon a new folder from `mktemp` instead and says so in its log. The folder stays after the daemon stops;
`/tmp` is emptied at the next boot.

`TMPDIR` is a path of the host. Built-in boxes get only the variables they name; a starter of your own that passes
the daemon's whole environment into a box should leave `TMPDIR` out.

## Box mode: built-in boxes

Without a box command, the [built-in boxes](#built-in-boxes-no-box-command) work in box mode too, with these
differences. Start box mode's starter with one more data root for the boxes' homes and name it:

```bash
paseo-daemon.sh --home <PASEO_HOME> --root <projects> --root <box homes> --box-homes <box homes> ...
```

The starter refuses (exit 78, one sentence, nothing started) a `--box-homes` that is not also a `--root`, is given
twice, lies in or above `PASEO_HOME` (the daemon's `HOME` in box mode), or lies in or above another data root. It passes the folder on to the daemon as
`AGENTBOX_BOX_HOMES`; by that variable the plugin knows it runs in box mode. Without `--box-homes` the plugin does
not know it and *Create Box* fails, as the daemon cannot run Podman itself.

- **Podman.** The plugin's own Podman calls, and its own starter's, get `CONTAINER_HOST` from the daemon's
  environment, only in box mode and only as `unix://` with an absolute path, so the box list, the actions, the image
  build and every start go over the socket
  ([Box mode: Podman over its socket](#box-mode-podman-over-its-socket)). With it they get the daemon's `HOME`
  (Paseo's home), below which rootless Podman looks for its configuration. Outside box mode they get neither.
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
  when the CA file lies in a data root or the box homes' folder (a box could have changed it), and when the socket's
  folder is `PASEO_HOME`, a data root or the box homes' folder or lies in one.
- **Preview base.** The [preview](#built-in-boxes-no-box-command)'s base reaches the daemon only as the starter's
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

## Box mode: the box command

In box mode the starter (`box-mode/paseo-daemon.sh`) starts the daemon with an environment of its own, so the
[box command](#box-overview-optional) reaches it only as the starter's argument `--box-command <program>`, which the
starter passes on as `AGENTBOX_BOX_COMMAND`; a variable of that name in the unit reaches nothing. The program runs
as the boxes' user and drives every box, so the starter checks it before the daemon starts: an absolute path to a file
reached without links, root's or yours, closed to group and others, and every folder above it too, and the boxes' user
must be able to run it. Otherwise it prints one sentence, exits 78 and starts nothing (invariant BM20). The plugin
checks it again before each call, as outside box mode.

## Box mode: set up from the app

The checklist's line *Box mode* shows whether the daemon runs in box mode and, while it does not, whether this host can
take it, without a step on the command line:

- **Green** in box mode. The way back is `off` ([below](#box-mode-set-up-and-back)); the line links to it through
  [Recommended hardening](hardening.md#simple-box-mode).
- **Red** while the kernel lacks a feature box mode needs: `setpriv` from util-linux 2.40 or later, Landlock, Landlock
  ABI 2, user namespaces or `nosymfollow` (Linux 5.10). The sentence names the first one missing; there is no button
  ([Limits](limits.md#box-mode-what-the-kernel-must-offer)).
- **Yellow with *Set Up Box Mode…*** while everything the setup needs is there. The button asks first (what box mode
  is, that Paseo restarts, the systemd user service the setup stops and turns off, the one it passes as `--old-unit`,
  how to go back), then starts `box-mode/setup.sh on`. While it runs the line says so; when
  it failed, the line says so and offers the button again.
- **Yellow without a button** while a value the setup needs is missing; the sentence names it. So too while a
  provider Paseo can start has an ID the setup does not take (letters, digits and `. _ -` only); the line names that
  provider. Turn it off in Paseo, or the setup would leave it without the wrap. So too while `AGENTBOX_BOX_COMMAND`
  names a box command the program check refuses (not an absolute path), also with a box starter set; the line names
  that value. The setup never leaves the box command out, which would run the built-in boxes instead.

The button's request carries nothing. Every argument comes from the daemon's environment, which you write into the
daemon's unit, and from the daemon's own process, never from the plugin's settings:

| `setup.sh on` gets | From |
| --- | --- |
| `setup.sh` itself | the plugin's folder as Paseo's `config.json` names it (`plugins.agentbox.path`), the folder Paseo loaded the plugin from |
| `--home` | the daemon's `PASEO_HOME`, else Paseo's default `~/.paseo` |
| `--root` | `AGENTBOX_BOX_MODE_ROOTS`, absolute paths separated by `:`; the box homes' folder is added when it is not among them |
| `--box-homes` | `AGENTBOX_BOX_MODE_BOX_HOMES` |
| `--paseo` | `paseo` on the daemon's `PATH` |
| `--old-unit` | the daemon's systemd user unit, read from `/proc/self/cgroup`, only when its main process is the daemon, or above it with only the daemon's own program (Node) between them: a daemon started from a shell inside another service (such as tmux) lies in that service's cgroup. A unit that runs more than the daemon (a Node process manager such as pm2 passes this check) is refused by `setup.sh` itself ([below](#box-mode-set-up-and-back)) |
| `--box-starter` | `AGENTBOX_BOX_STARTER`, only when set: without it (the [built-in boxes](#box-mode-built-in-boxes)) the plugin's own starter wraps every start. With `AGENTBOX_BOX_COMMAND` it must be set, as nothing else wraps a box command's starts: the line stays yellow without a button and names it |
| `--box-command`, `--box-containerfile`, `--box-claude-settings`, `--box-codex-requirements`, `--box-project-rules` | `AGENTBOX_BOX_COMMAND`, the [own files' variables](#built-in-boxes-own-containerfile-and-agent-rules) and `AGENTBOX_BOX_PROJECT_RULES` ([rules per box](#built-in-boxes-rules-per-box)), only when set. A box command the program check refuses gives no `--box-command` and no setup: the line stays yellow without a button and names it |
| `--preview-base` | `AGENTBOX_PREVIEW_BASE`, only when set to a base the plugin takes (the [preview](#built-in-boxes-no-box-command)'s rule), so box mode keeps the base the daemon has now |
| `--provider` | each provider Paseo can start (enabled and not `unavailable`, as the checklist counts them), so none runs in box mode without the wrap: it would see `PASEO_HOME` with every project's chats |

For example, in the daemon's unit (for built-in boxes; with a box starter add
`Environment=AGENTBOX_BOX_STARTER=/usr/local/bin/box-enter`):

```ini
[Service]
Environment=AGENTBOX_BOX_MODE_ROOTS=/srv/projects:/srv/worktrees
Environment=AGENTBOX_BOX_MODE_BOX_HOMES=/srv/box-homes
```

The setup runs in a systemd user unit of its own, `agentbox-box-mode-setup.service`
(`systemd-run --user`, with the daemon's `PATH`), so stopping the daemon's unit does not end it; `systemd-run` must be
on the daemon's `PATH` and `XDG_RUNTIME_DIR` set. The unit's fixed name keeps a second setup from starting beside the
first. Its output goes to your user journal: `journalctl --user -u agentbox-box-mode-setup` says why a setup
failed. The setup's own checks and refusals stay as below; the checklist shows only what it can know beforehand.

## Box mode: set up and back

`box-mode/setup.sh`, in the plugin's folder, moves the Paseo of this host into box mode and back, as you, without
root and without other steps. It needs:

- Paseo installed as you with `npm install -g` (`<prefix>/lib/node_modules/@getpaseo/cli`), only you or root able to
  change it or a folder above it, and the plugin installed;
- the daemon run today by a systemd user unit of yours (`--old-unit`; Paseo ships none);
- with a box starter, the way into the box (`--box-starter`, the [hardened starter](#hardened-starter-optional), such
  as `box-enter`); without it (the [built-in boxes](#box-mode-built-in-boxes)) the plugin's own starter wraps every
  start, the daemon's unit names no box starter (`AGENTBOX_BOX_STARTER` is not set at all) and no provider's command
  is wrapped, only Paseo's agent tools are turned off;
- the data roots (`--root`, with the [box homes' folder](#box-mode-built-in-boxes) among them as `--box-homes`),
  already the boxes' user's;
- `~/.local/bin` before Paseo's `paseo` on your `PATH`;
- `worktrees.root` in Paseo's `config.json`, a folder outside `PASEO_HOME`, so the worktrees stay where `off` leaves
  them; in a data root, so built-in boxes mount it ([Box mode: built-in boxes](#box-mode-built-in-boxes)).

```bash
<plugin>/box-mode/setup.sh on --home ~/.paseo --root ~/projects --root ~/box-homes --box-homes ~/box-homes \
  --paseo "$(command -v paseo)" --old-unit paseo.service [--box-starter /usr/local/bin/box-enter] \
  [--box-command /usr/local/bin/box] [--preview-base https://host.example] [--provider claude --provider codex]
~/.local/lib/paseo-box/box-mode/setup.sh off
```

`off` runs from the copy `on` makes in `~/.local/lib/paseo-box`: after `on` the plugin's folder lies in `PASEO_HOME`,
which the boxes' user owns, and `setup.sh` refuses to run from a folder anyone but root or you may change (before
`on`, a plugin folder the group may write is refused with the `chmod` that fixes it). An `on` run from the plugin's
folder reads nothing more from `setup.sh` once it has started: the shell has read the whole file before the first step,
so the boxes' user cannot change what still runs after `PASEO_HOME` is handed over. After `off` the plugin's folder
in `PASEO_HOME` is the one `on` copied, and `on` runs from it again. **A plugin folder box mode handed over**, in the
`PASEO_HOME` `off` moved aside, may hold anything the boxes' user wrote there: `setup.sh` refuses to run from it,
saying to install the plugin anew (a new install lies in a folder of its own), and refuses as well while a folder
above the plugin that the boxes' user had is not yours alone to change, naming it.

Every path must be absolute and of letters, digits and `. _ / @ + -` only, the old unit's name of letters, digits and
`@ . _ : -`. **`on` checks first** and changes nothing
when a check fails; it prints one sentence and exits 78. It refuses when the kernel lacks a feature box mode needs
([Limits](limits.md#box-mode-what-the-kernel-must-offer)); when `systemctl`, `podman` or `node` is missing or the old
unit is not there; when the old unit runs more than Paseo's daemon, naming the first other process: a process manager
like pm2 with apps of its own (`on` would stop them with the daemon, and `off` start that unit as the daemon's), or a
process that left the daemon, such as a tmux server started in one of its terminals, which you end (a process in the
unit's cgroup counts as the daemon's when it, or a process above it in that cgroup, runs a file of Paseo's CLI or
server, or is the supervisor `PASEO_HOME/paseo.pid` names, or is Paseo's terminal worker: it runs detached from the
daemon, from its copy in `PASEO_HOME/terminal-worker/`, and counts as the daemon's only while its record there,
`PASEO_HOME/terminal-worker/<pid>.json`, names it, the record id on its command line and that copy); when `~/.local/bin/paseo` is there and is not box mode's CLI link; when Paseo is no global npm install of yours or others may change it; when a data root is no
folder reached without links, is yours or belongs to no user of your namespace, or the data roots have different
owners; when the boxes' user may rename a data root or a folder on the way to it (in a sticky folder such as `/tmp`
only its own entries); when `PASEO_HOME` is not yours, not reached without links, or lies in a data root, also
through a second path such as a bind mount (it compares device and inode), or a data root lies in `PASEO_HOME`; when
`PASEO_HOME` is a mount point or you cannot write the folder above it (`off` moves it aside there); when a file or
folder in `PASEO_HOME` is not yours to read (or a folder to pass), naming it (`on` copies it whole only after the
old unit stopped); when the file
system of `~/.local/lib/paseo-box` has no room for a copy of `PASEO_HOME`; when the folder of `node` or of `paseo`, or one above it, is not root's or yours alone to write (they go on the
daemon's `PATH`, and the plugin's program check would refuse every start: GitHub's runners keep `node` below `/opt`,
which others may write); when the boxes' user cannot read `paseo`,
`node`, Paseo's server, the box starter or the box command (without a box starter: the `podman` the daemon finds), or
pass a folder on the way (in CI a home folder of mode 750 needed `chmod o+x`); when `--box-command` is given without
`--box-starter` (nothing would wrap its starts); when, without `--box-starter`, no folder of the `PATH` the daemon
gets in box mode (box mode's `bin/`, the folders of `node` and `paseo`, `/usr/bin`, `/bin`) holds `podman`, naming
that `PATH` and where your `podman` lies, such as `/usr/local/bin` (the plugin would wrap no start, and the setup
checklist would refuse every start until `off`: so `on` refuses rather than warns);
when `--preview-base` is a base the plugin does not take (the starter's own check, run beforehand; `on` writes it
into the starter's arguments); when a folder above `~/.local/share/paseo-box` or `~/.local/lib/paseo-box` is not root's or
yours alone or the boxes' user cannot pass it; when `~/.local/bin` does not come before Paseo's `paseo` on your
`PATH`; when it cannot read Paseo's config or a credential file the plugin's settings name; and when Paseo's config
sets no `worktrees.root`, or that folder lies in `PASEO_HOME`, also through a link on the way or a second path such
as a bind mount (it resolves every link and compares device and inode; `~` is `PASEO_HOME`, the daemon's `HOME` in
box mode, and a relative path lies in it too): without it Paseo makes worktrees in `PASEO_HOME`, which `off` moves
aside.

**Then `on`**, in this order:

1. copies `box-mode/`, the program check (`server/program-check.ts`) and the preview base's rule
   (`shared/preview-base.ts`) into `~/.local/lib/paseo-box`, yours and closed to group and others: the starter runs
   them as you, and the plugin's own copies lie in `PASEO_HOME`;
2. links the [CLI wrapper](#in-your-terminal-in-box-mode) as `~/.local/bin/paseo`;
3. [patches Paseo](#box-mode-a-paseo-patched-for-it), keeping the five files as they were, unless it is patched
   already;
4. writes the user units into `~/.config/systemd/user`: `paseo-box-daemon.service` (the starter, with the daemon's
   arguments and, with `--box-starter`, `AGENTBOX_BOX_STARTER`), `paseo-box-podman.socket` and `.service` (your Podman service on
   `~/.local/share/paseo-box/podman.sock`) and `paseo-box-updater.socket` and `.service`
   ([update button](#box-mode-paseos-update-button), on `update.sock` there);
5. stops the old unit, and disables it if it was enabled; this ends every process in it, Paseo's terminal worker
   too, so the terminals of the old daemon end with it (box mode's daemon starts no old terminal again);
6. copies the whole `PASEO_HOME` as it is into `~/.local/lib/paseo-box/state/home`, for `off`;
7. changes Paseo's `config.json`: each provider's command (`agents.providers.<id>.command`; `claude` and `codex`
   unless `--provider` names others) becomes `<box starter> --wrap -- <the command before, or the provider's id>`
   (without `--box-starter` it stays as it is: the plugin's own starter wraps every start),
   `agents.providers.<id>.paseoTools.enabled` becomes `false`, so its agents get none of Paseo's agent tools
   (`list_agents`, `get_agent_activity`, `send_agent_prompt` and the others reach every agent on the host), and
   `agents.providers.<id>.paseoTools.disabledTools` gets `start_workspace_script` and `create_workspace`, so
   agents start no services and take no folder over as a workspace should the tools be turned on again (in the app
   all of it still works); and copies the credential files the plugin's settings name (client ID, client secret, CA) into `PASEO_HOME/box-mode-credentials`
   (mode 0600) and names the copies there: the daemon, as the boxes' user, cannot read your files (a file in
   `PASEO_HOME` already stays where it is);
8. hands `PASEO_HOME` to the boxes' user (`podman unshare chown -R`); `PASEO_HOME` is also the daemon's `HOME` in
   box mode, its own;
9. enables and starts the sockets and the daemon's unit, and waits ten seconds for it to stay up.

At each start the starter refuses, with one sentence, while a provider behind the wrap has Paseo's agent tools on: one
whose command is `<program> --wrap ...`, or that extends such a provider without a command of its own, and whose
`paseoTools.enabled` is not `false`, and one in Paseo's old command form (`{ "mode": "replace", "argv": [...] }`),
whose `paseoTools` Paseo drops (invariant BM26). A host set up before setup turned the tools off refuses too: run
`off`, install the plugin anew and run `on` from that install.

What it keeps for `off` lies in `~/.local/lib/paseo-box/state`, yours. Run again, `on` says box
mode is set up already and changes nothing; after an update of the plugin, run `off`, install the plugin anew and run
`on` from that install to take its new files (the update was written by the boxes' user, so its folder is refused).
**A step that fails**, or a signal that ends `on`, prints which, and `on` goes back by itself as `off` does: the old
unit runs again. Going back runs only the copy in `~/.local/lib/paseo-box`, never the plugin's folder, which the
boxes' user may have changed by then.

**`off`** stops, disables and removes the new units, hands `PASEO_HOME` back to you (with what the daemon made there),
puts Paseo's five files back as they were before the patch, removes the CLI link and the copies, and starts the old
unit (enabled again if it was). The five files go back only while all five are as `on` patched them: after an update
of Paseo (patched anew by the update) `off` refuses and changes nothing, saying to install Paseo anew; a Paseo
installed anew, not patched, keeps its files.

**`off` trusts nothing the daemon wrote in `PASEO_HOME` while box mode was on.** The boxes' user could have changed
anything there, a provider's command, a plugin's code, an agent's MCP servers, a schedule, and the old daemon would
run it as you. So right after handing it back, `off` moves `PASEO_HOME` as box mode left it aside whole, beside it, as
`<PASEO_HOME>-box-mode-<date>-<random>` (closed to everyone but you; nothing loads or runs from it), and puts the copy
`on` made in its place. `PASEO_HOME` is then as it was before `on`, plugins included; what changed in box mode is
lost there, also what you changed. It names the folder aside: the chats of box mode, and worktrees Paseo made in
`PASEO_HOME` (`on` refuses a `worktrees.root` there, but the boxes' user can change the config in box mode), are only
there; copy nothing of it back unchecked. When the folder aside holds `box-mode-credentials`, the clear-text copies
of the credential files `on` made, `off` says so too: delete the folder aside once nothing in it is needed. It notes
each folder there in `~/.local/lib/paseo-box/handed` (yours, kept after `off`; it gives each folder its owner's
rights first, in case the boxes' user closed one). Run again, it says box mode is not set up and changes nothing. The
data roots and the box homes stay as they are.
