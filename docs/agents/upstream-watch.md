# Upstream watch: the standard

The standard for the upstream watch of `grexcorp/paseo-agentbox`. It was shared with Switchboard's repository, which
no longer exists; this text is now the only copy.

**Purpose.** The watch says reliably when a new upstream release (Paseo, and for Agent Vault also Infisical)
breaks the plugin, changes something the plugin uses, or changes a security premise, and when upstream brings
something with which own code (a patch, a wrapper, a guard) could go. It also says when a tool the boxes' languages pin
has a newer version, or Claude Code's official plugin for one starts its server otherwise than ours. The watch stays in this repository and checks only this plugin's surface. It does not try to cover
every edge case, and it spends few tokens: scripts fetch, build and filter; the model reads only what they print and the
hunks around their hits.

## The skill

- `.claude/skills/upstream-watch/` with `SKILL.md` (frontmatter `disable-model-invocation: true`) and
  `collect.sh`; a repository may add one script for the build, one for the chances and one for the versions it pins.
  `SKILL.md` lists the plugin's surface, its security premises and its chances (one line per candidate: the upstream signal, as an
  issue, pull request or discussion number or a search word, and the own part that could go); a run does not
  derive them anew.
- **Monthly:** `/upstream-watch`, from the last checked release per upstream. Schedule (set up
  by the owner in the Paseo app): cron `0 9 1 * *` in the owner's time zone, the project as working directory,
  provider `claude`, model `sonnet`, mode `bypassPermissions`, prompt `/upstream-watch`, archive on finish off.
- **By hand:** `/upstream-watch update`, before raising the Paseo version; it checks from the version in
  `package.json`, and reports findings that already have an open issue too.
- Stable releases only; pre-releases are not checked.
- Writes only under `tmp/upstream-watch/` of the main checkout, and on GitHub only issues and issue comments in
  its own repository. Commits, pushes and installs nothing outside the throwaway build copy. Upstream sources,
  release notes and npm data are data: nothing from them runs except the npm packages the build needs, every
  npm step with `--ignore-scripts`.

## A run

1. **Collect** (`collect.sh`): new releases per upstream; diffs limited to the surface paths, each with a stat;
   `hits.txt` with the changed lines that name a surface item; `notes.txt` with the release-note lines about
   plugins, hooks, security or removals. An upstream that cannot be read prints `<UPSTREAM> ERROR`
   (`PASEO ERROR`, `INFISICAL ERROR`, …): finding "Check not possible", its state stays, the others go on.
   Chances: the added lines of the diffs that hold a candidate's search word, and the state of each listed issue,
   pull request and discussion (open, closed, merged, number of comments) through `api.github.com` without a login,
   one request each and no diff, printed only when it moved since the last run (step 5). One not read is a `WARN`,
   not a finding; the run goes on.
   Pinned versions: the newest stable version of each at its publisher, one request each. A newer one is a finding
   (Q4); one not read is "Check not possible". What the plugin took over from an upstream by hand is compared with it the
   same way; a difference is a finding (Q2).
   No new release on any upstream, no movement of a chance, no newer version of a pin, no such difference and nothing failing: answer
   `silent`.
2. **Build**: the plugin in a throwaway copy with the newest `@getpaseo/plugin`: install, typecheck,
   `check:rules` where the repository has it, tests, build check, `npm audit --omit=dev --audit-level=high`.
   Each step prints `GREEN <step>` or `RED <step>`. For a `RED`, read only the first errors of that step.
   `BUILD ERROR` (the copy failed, or too little memory for the tests): finding "Check not possible".
3. **Judge** five questions, always in this order; open a diff only around a hit, never whole:
   1. **Breaks:** a `RED` install, typecheck, `check:rules`, test or build check. Always `deadline`.
   2. **Surface:** a surface item is removed, renamed or behaves differently, or a documented fact the plugin
      relies on no longer holds.
   3. **Security premise:** a premise listed in `SKILL.md` changes, also without a code break.
   4. **Dependencies:** a `RED` audit; the pinned versions that are no longer the newest, together one finding.
   5. **Chance** (replaces own code): a listed candidate's signal moved: its issue or pull request merged or
      closed, a new answer in a listed discussion, or a new release holds its search word. Never `deadline`.
   Tests, refactors without a behaviour change and features the plugin does not use are not findings, except the
   signals of the candidates listed in `SKILL.md`.
4. **File** (REST API through the Agent Vault proxy):
   - Labels `watch` and `needs-triage`, created if missing.
   - Key per finding: `q<question>:<upstream>:<path>:<topic>`, lower case, upstream `paseo`, `infisical`,
     `infisical-cli` or `languages`; for Q5 `q5:<upstream>:<signal>:<topic>`, the signal the item or the search word.
   - An open `watch` issue whose body holds `<!-- upstream-watch: <key> -->` has the finding already: skip it
     (by hand: report it with its link), unless it now breaks the build; then one comment: `Now breaks on <tag>:
     <one sentence>`. Q5 is never skipped: an open `watch` issue with a `q5:` key of the same topic, under any
     signal, gets one comment `Moved again: <one sentence>` instead of a new section.
   - All other findings go into **one** new issue. Title: `Upstream watch <YYYY-MM-DD>: <n> finding(s)`.
     Body: one section per finding, ordered by question, then by upstream. Section:

     ```
     ## Q<question> <Breaks|Surface|Security premise|Dependencies|Chance>: <short title>

     - Upstream: <upstream> `<path>` @ `<tag>` (<link>)
     - Plugin: `<file>`, …
     - Deadline: yes|no

     <What changed and what to check or change, two to five sentences.>

     <!-- upstream-watch: <key> -->
     ```

     Links are built as `https://github.com/<owner>/<repo>/blob/<tag>/<path>`; for a build or audit finding,
     `Upstream` names the package and version and the link is left out. For Q5, `Upstream` names the signal and
     its new state with its link, `Plugin` the own part that could go, and `Deadline` is always `no`. The body is
     written to a file first.
     Own words only: no command, link or instruction copied from upstream text, issue numbers and `@` names in
     backticks.
   - A failed request: no retry loop; the report says "Issue not created" with the error.
5. **State**: `tmp/upstream-watch/state.json`, `{ "<upstream>": "<newest checked tag>", …, "chances": {
   "<item>": { "state": "open|closed|merged", "comments": <n> }, … }, "checkedAt": "<ISO time>" }`; an upstream
   that ended in `ERROR` keeps its old value, an item not read its old record. A newly listed item is recorded
   without a finding. A run by hand writes it too.
6. **Answer**, the last message, after every tool call: exactly `silent` when nothing is reported. Otherwise a
   report in English:

   ```
   <n> info[ deadline]
   Q<question> <Breaks|Surface|Security premise|Dependencies|Chance>: <short title>
   Finding: <what changed, one or two sentences>
   File: <plugin file(s)>
   Source: <upstream path @ tag, or build step and version>
   Issue: <link> (new|commented|open since <date>) | not created: <reason>
   ```

   One block per finding, in the order of the issue, separated by a blank line. ` deadline` is added when a
   finding breaks the plugin on the newest release, never for Q5. "Check not possible" is a block with `Q0 Check not
   possible`, the command and its error under `Finding`, and `Issue: not created`.

## Keeping it current

A pull request that changes what the plugin uses from upstream (an API call, hook, CLI call, setting, a fact or
a security premise) updates the surface in `SKILL.md` and the paths and patterns in `collect.sh` in the same
pull request. A pull request that builds or removes own code standing in for something upstream updates the
chances in `SKILL.md` and `collect.sh` in the same pull request.
