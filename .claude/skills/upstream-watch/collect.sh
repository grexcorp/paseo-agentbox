#!/bin/sh
# Collects what changed upstream since the last run, for the upstream-watch skill:
#   Paseo     getpaseo/paseo tags vX.Y.Z (baseline: @getpaseo/plugin in package.json)
#   Infisical Infisical/infisical tags vX.Y.Z (backend and docs of Agent Vault)
#   Infisical-CLI Infisical/cli tags vX.Y.Z (the Agent Vault proxy, packages/agentvault)
# and builds the plugin in a throwaway copy against the newest @getpaseo/plugin and the peers it pins
# (install-specs.mjs; install, typecheck, check:rules when present, tests, build check,
# `npm audit --omit=dev`), each step `GREEN <step>` or `RED <step>`. An upstream that cannot be read
# prints `<UPSTREAM> ERROR` (PASEO, INFISICAL, INFISICAL-CLI); a failure of the copy itself, or
# tests refused for too little memory, prints `BUILD ERROR`. Before the build, the state of the listed chance items (chances.mjs): a line
# `CHANCE <item> ...` for each that moved since the last run, a `WARN` for one not read; and the newest version of each
# tool the boxes' languages pin (pins.mjs): a line `PIN NEWEST <name> ...` for each other than the pinned one, and
# `PLUGIN CHANGED <name> ...` for each of their plugins that starts its server otherwise than Claude Code's official one.
#
# Usage: collect.sh [update]. Monthly runs start each upstream at its tag in state.json; `update` (before
# raising the Paseo version) starts Paseo at the @getpaseo/plugin version in package.json instead.
#
# Runs nothing from the upstream sources it fetches. The exceptions are the newest @getpaseo/plugin
# and the matching @getpaseo/server compiler from npm, installed with --ignore-scripts into the throwaway
# copy and tmp/upstream-watch/compiler, which the plugin's own tests and build check load, as a user's
# Paseo would. Writes only to tmp/upstream-watch/ of the main checkout (git-ignored): the
# bare clones, copy/, compiler/ and run/ (run/chances.json among them). It never writes state.json; the skill does
# that at the end of a run.
#
# Network: github.com, api.github.com (unauthenticated) and registry.npmjs.org, directly, not through
# the Agent Vault proxy (its GitHub service allows only repositories of mygrexit and grexcorp). For the languages' pins
# also go.dev, proxy.golang.org, static.rust-lang.org, builds.dotnet.microsoft.com and api.nuget.org, one request each.
set -u
mode=${1:-monthly}

# Releases out when the watch was set up; docs/infisical-api.md was checked in the same month.
INFISICAL_BASELINE=v0.167.23
CLI_BASELINE=v0.45.19

main=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
skill=$(cd "$(dirname "$0")" && pwd)
work="$main/tmp/upstream-watch"
run="$work/run"
mkdir -p "$work"
rm -rf "$run"
mkdir -p "$run"

state() { # key
  [ -f "$work/state.json" ] || return 0
  node -p "JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'))[process.argv[2]] || ''" "$work/state.json" "$1"
}
paseo_baseline=$(node -p "require(process.argv[1]).devDependencies['@getpaseo/plugin']" "$main/package.json")

# new_tags name url from -> sets $repo, writes $run/<name>-new.txt (stable tags after $from, oldest first)
new_tags() {
  repo="$work/$1.git"
  if [ ! -d "$repo" ]; then
    git clone --quiet --bare --filter=blob:none "$2" "$repo" || return 1
  fi
  git -C "$repo" fetch --quiet --force --tags origin || return 1
  git -C "$repo" tag -l 'v*' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sort -V > "$run/$1-tags.txt"
  grep -qx "$3" "$run/$1-tags.txt" || { echo "ERROR: tag $3 not found in $2"; return 1; }
  sed -n "/^$(printf '%s' "$3" | sed 's/\./\\./g')\$/,\$p" "$run/$1-tags.txt" | sed 1d > "$run/$1-new.txt"
}

# diff_to name from to out paths... (tests left out)
diff_to() {
  r="$work/$1.git"; from=$2; to=$3; out=$4; shift 4
  git -C "$r" diff "$from" "$to" -- "$@" ':(exclude)*.test.ts' ':(exclude)*.spec.ts' ':(exclude)*_test.go' \
    > "$run/$out" || return 1
  printf '  %-24s %6s lines\n' "$out" "$(wc -l < "$run/$out")"
  git -C "$r" diff --stat=160 "$from" "$to" -- "$@" ':(exclude)*.test.ts' ':(exclude)*.spec.ts' \
    ':(exclude)*_test.go' | sed 's/^/    /'
}

# hits any removed diffs... -> changed lines as "file: +line", cut to 220 characters: added or removed
# lines matching $any, and removed lines matching $removed (names too common to follow every addition).
# The patterns are extended regular expressions as awk reads them: no \b, \d or \s (POSIX awk has
# none, only gawk has some; a word end is ([^A-Za-z0-9_]|$)). They reach awk through ENVIRON, not
# -v, which would read each backslash as an escape sequence of a string (\b a backspace, \. a plain
# dot in some awks).
hits() {
  any=$1; removed=$2; shift 2
  HITS_ANY=$any HITS_REMOVED=$removed awk '
    BEGIN { any = ENVIRON["HITS_ANY"]; removed = ENVIRON["HITS_REMOVED"] }
    /^\+\+\+ b\// { file = substr($0, 7); next }
    /^--- / { next }
    /^[+-]/ && ($0 ~ any || (/^-/ && $0 ~ removed)) { print file ": " substr($0, 1, 220) }
  ' "$@"
}

# notes owner/repo newtags out -> tag, date and the lines of each new release note that match $NOTE_RE
NOTE_RE='agent.?vault|universal.?auth|machine.?identit|proxy|plugin|hook|breaking|security|deprecat|remov'
notes() {
  curl -fsS --max-time 30 "https://api.github.com/repos/$1/releases?per_page=100" > "$run/$3.json" \
    || { echo "  WARN: release notes of $1 not read (api.github.com)"; return 0; }
  node -e '
    const fs = require("fs");
    const [file, tagsFile, re] = process.argv.slice(1);
    const tags = new Set(fs.readFileSync(tagsFile, "utf8").split("\n").filter(Boolean));
    const rx = new RegExp(re, "i");
    for (const r of JSON.parse(fs.readFileSync(file, "utf8"))) {
      if (!tags.has(r.tag_name)) continue;
      console.log(`## ${r.tag_name} ${r.published_at}`);
      for (const l of (r.body || "").split("\n")) if (rx.test(l)) console.log(l.slice(0, 300));
    }' "$run/$3.json" "$2" "$NOTE_RE" > "$run/$3.txt"
  printf '  %-24s %6s lines\n' "$3.txt" "$(wc -l < "$run/$3.txt")"
}

# What the plugin uses from Paseo (server/plugin.ts, index.*, shared/, client/, and the CLI that
# server/paseo-cli.ts runs; see SKILL.md step 2), the theme's colour values and their form (client/colors.ts), and
# the project icon (ProjectMark in client/visuals.tsx) and the theme's font sizes (client/type-scale.ts). For the SDK
# entries the plugin imports values from (SHIPPED_PACKAGES in test/plugin.test.ts): a helper that starts a program
# (its known ones by name, any by child_process), a value entry that loads server code, and the entries' map in
# packages/plugin/package.json. And when the scheduler sets a schedule's last run, how a run that failed ends without an
# agent (the target-gone check, the order of workspace and agent creation), what deleting an agent does, and a run's
# agent in `ls` (server/switchboard/schedule-list.ts). And the hooks an archive and a reload of an agent send, in which
# order, and whether they run one after another per agent (the Claude accounts' decisions, AgentChanges). Each
# premise in SKILL.md names the files it rests on, and each is in a diff below (test/upstream-watch.test.ts).
PASEO_ANY='backgroundWork|task_notification|agent_message|lastSettledTurnId|isDaemonBackgroundWorkItem|isPluginSessionIdle|reloadStalePluginSession|canStopPluginSession|canStopRuntime|readAgentBackgroundWork|eligibleUnixSocketPaths|SOCKET_PATH_BYTE_BUDGET|spawnProcess|execCommand|runAcpProvider|terminateProcess|child_process|from "\.\.?/server/|"\.(/[A-Za-z0-9_/-]*)?": \{|"(types|source|default)": "\./|addHook|agent\.open\.before|terminal\.create\.before|command\.run\.before|workspace\.create\.after|agent\.close\.after|agent\.archive\.after|registerSettings|PluginSettings|defineSettings|defineRpc|defineSubscription|PluginSubscriptionContract|setMetadata|reload\(|archive\(|timeline|refetch|agents\.(list|create)|projects\.list|terminals\.list|workspaces\.list|"(pull|push|fetch)"|providers\.snapshot|pageInfo|nextCursor|FETCH_(AGENTS|WORKSPACES)_SORT_KEYS|compareWithCursor|includeArchived|includeBackground|wholeTurns|hasOlder|projectKey|untrusted|purpose|appendSystemPrompt|capabilities|PASEO_HOME|plugin-?data|dataDir|SIGTERM|shutdown|useRpc|useSettings|SettingsState|saveError|useProjects?([^A-Za-z0-9_]|$)|useWorkspace|useHosts|getPaseoClient|hosts\.list|useToast|Settings(Action|Card|Row|Switch|Input)|WorkspaceRowBadge|PluginTheme|PluginSurfaceProps|PluginScreenProps|PluginSidebarItemProps|SidebarRow|addScreen|addSidebarFooterItem|addCommandCenterItem|openScreen|openAgent|PluginHostProps|compact([^A-Za-z0-9_]|$)|PluginWorkspace|PluginServerContext|PluginHookContext|PluginHook(s|Payload|Result|Events)|PluginLaunchWrap|launchWrap|LaunchWrapUnsupported|earlier hook selected|PluginNotificationSend|PluginHandlerContext|PluginRpcContract|PluginWireInput|PluginClientContext|agent\.turn\.after|agent\.turn\.before|outcome|runtimeInfo|registerUsageSource|Usage(Report|Window|Detail|Account|Scope|Source)|runsOutAt|cacheTtlMs|notifications|suppressed|RequiredPlugin|[Rr]equired(Restart|Failure)|addSettingsScreen|openSettings|onNotificationOpen|Switch([^A-Za-z0-9_]|$)|SettingsSelect|secureTextEntry|copyText|ExternalLink|(^|[^A-Za-z0-9_])(Icon|ScrollView)([^A-Za-z0-9_]|$)|scope: "device"|openExternalUrl|groupBy|rootPath|displayName|Modal|TextInput|REQUEST_TIMEOUT|requestTimeout|throwIfAborted|hook\.cancel|ProjectRef|prj_|projectId|hostId|host\.id|reset\(|onLayout|measureLayout|HtmlFrame|aria-|role=|react-native(-web)?"|external|toPluginTheme|deriveBorder|translucentStep|paintHexOver|surface[0-9]|foregroundMuted|status(Success|Warning|Danger)|border:|HexColorSchema|appearance|rgba?\(|hsla?\(|oklch|#[0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]|--cwd|--cron|--timezone|--provider|--mode|--expires-in|archive-on-finish|--name|PASEO_HOST|PASEO_PASSWORD|PASEO_AGENT_ID|PASEO_WORKSPACE_ID|ownerEndpoint|TARGET_AMBIGUOUS|paseo\.schedule-(id|run)|paseo\.parent-agent-id|parentAgentId|pendingPermissions|activeTurnBehavior|assistant_message|rate_limited|deduplicated|longOffset|cron-expression|CronOffset|expiresAt|trimOptionalName|normalizePrompt|callerAgentId|RESERVED_AGENT_LABEL|isReservedAgentLabel|OWNER_POLICY|assertMutableLabels|ProjectIcon|project-icon|fontSize|PluginFontSizes|FONT_SIZE|UI_BASE_FONT_SIZE|lastRunAt|finishRun|agentId: null|ScheduleTargetGoneError|targetGone|assertNewAgentCwdDirectory|createScheduleRunWorkspace|recordRunWorkspace|schedule\.runs|handleDeleteAgentRequest|agentStorage\.remove|emitClosedAgent|archiveAgentUnlocked|persistArchivedRecord|reopenAgentSession|runLifecycleMutation|refreshAgentFromPersistence|unarchiveAgentState|resolveDaemonTools|tools-config|createAgentSession|registerSession|buildLaunchContext|publishAcceptedForegroundStart|settleForegroundStart|resolveRequiredProviderModel|formatProviderModel|slashIndex|ScheduleRow|formatCadence|formatDurationMs|timezoneSuffix|`cron:|`every:|parts\.push|everyMs|nextRunAt|ScheduleStatusSchema|schedule\.(id|name|status)|realpath|assertWithinWorkspace|resolveScopedPath|temporaryPath|getPaseoWorktreesRoot|resolvePaseoWorktreesBaseRoot|deriveWorktreeProjectHash|deriveShortAlphanumericHash|resolveWorktreesRoot|expandTilde|eagerLaunch|lazyTerminalWorker|TERMINAL_WORKER_BUNDLE_NAME|TERMINAL_WORKER_MARKER_ARG|writeTerminalWorkerRecord|terminalWorkerRecordPath|process\.title|APPLICATION_SOCKET_LEASE_MS|"android"|openScopedPaseo|publishPlugin|toDaemonCaller|SYSTEM_PLUGIN_ACCOUNT|DEFAULT_PLUGIN_RPC_PERMISSIONS|publishTurn|paseo: PaseoApi|daemonClient|turnMetrics|turn_completed|lastError'
PASEO_REMOVED='export |handle|workspaces|agents|env|stop'

# Chances (SKILL.md, "Chances"): upstream signals with which own code could go. CHANCE_ITEMS are the listed issues,
# pull requests and discussions (chances.mjs reads each once and prints only movement since the last run);
# CHANCE_ANY the search words, taken in the added lines of the Paseo diffs (paseo-chances.txt). Read like PASEO_ANY.
CHANCE_ITEMS='getpaseo/paseo#14382 getpaseo/paseo#14381 getpaseo/paseo/discussions#14377 getpaseo/paseo#11290 getpaseo/paseo#10925'
CHANCE_ANY='prepareLifecycleCommand|requirePlugin|"git\.[a-z.]+\.(before|after)"|"(provider|process)\.[a-z.]+\.before"|PluginAgentHelper|PluginAccount([^A-Za-z0-9_]|$)|access\.invitation\.before|pickFile|saveFile'

# --- Paseo ---------------------------------------------------------------------------------------
paseo_side() {
  last=$(state paseo); from=${last:-v$paseo_baseline}
  [ "$mode" = update ] && from=v$paseo_baseline
  echo "PASEO baseline v$paseo_baseline (package.json), last checked: ${last:-none}, mode $mode, from $from"
  new_tags paseo https://github.com/getpaseo/paseo.git "$from" || return 1
  if [ ! -s "$run/paseo-new.txt" ]; then echo "PASEO new releases: none"; return 0; fi
  newest=$(tail -n 1 "$run/paseo-new.txt")
  echo "PASEO new releases: $(tr '\n' ' ' < "$run/paseo-new.txt")"
  echo "PASEO range $from..$newest, newest: $newest"
  diff_to paseo "$from" "$newest" paseo-plugin-api.diff packages/plugin/src packages/plugin/package.json || return 1
  diff_to paseo "$from" "$newest" paseo-protocol.diff packages/protocol/src || return 1
  diff_to paseo "$from" "$newest" paseo-host.diff packages/server/src/server/plugins || return 1
  diff_to paseo "$from" "$newest" paseo-ids.diff packages/server/src/server/workspace-registry-model.ts || return 1
  diff_to paseo "$from" "$newest" paseo-lists.diff packages/server/src/server/workspace-directory.ts \
    packages/server/src/server/agent/directory.ts packages/server/src/server/pagination || return 1
  diff_to paseo "$from" "$newest" paseo-app.diff packages/app/package.json packages/app/src/plugins/registry.ts \
    packages/app/src/plugins/evaluate.ts || return 1
  diff_to paseo "$from" "$newest" paseo-project-icon.diff packages/app/src/plugins/react-native/project-icon.tsx \
    packages/app/src/components/project-icon-view.tsx || return 1
  diff_to paseo "$from" "$newest" paseo-theme.diff packages/app/src/plugins/theme.ts packages/app/src/styles/theme.ts \
    packages/app/src/styles/derive-colors.ts packages/app/src/utils/color.ts packages/app/src/plugins/themes || return 1
  diff_to paseo "$from" "$newest" paseo-cli.diff packages/cli/bin packages/cli/src/commands/schedule \
    packages/cli/src/utils packages/server/src/server/owner-ipc.ts packages/server/src/server/pid-lock.ts \
    packages/client/src/node/transport.ts || return 1
  diff_to paseo "$from" "$newest" paseo-scheduler.diff packages/server/src/server/schedule || return 1
  diff_to paseo "$from" "$newest" paseo-caller-labels.diff packages/server/src/server/agent/agent-caller-policy.ts \
    packages/server/src/server/agent/create-agent/intent.ts packages/server/src/server/session.ts || return 1
  diff_to paseo "$from" "$newest" paseo-agent-lifecycle.diff packages/server/src/server/agent/agent-manager.ts \
    packages/server/src/server/agent/timeline-projection.ts packages/server/src/server/agent/timeline \
    packages/server/src/server/agent/agent-run-state.ts packages/server/src/server/agent/agent-prompt.ts \
    packages/server/src/server/agent/background-work     packages/server/src/server/agent/providers/claude/runtime-safety.ts \
    packages/server/src/server/agent/providers/claude/background-work.ts \
    packages/server/src/server/agent/providers/claude/task-notification-tool-call.ts || return 1
  diff_to paseo "$from" "$newest" paseo-receipts.diff packages/server/src/server/creation \
    packages/server/src/server/message-receipts packages/server/src/server/agent/agent-messages \
    packages/server/src/server/receipt-lifecycle.ts \
    packages/client/src/creation || return 1
  diff_to paseo "$from" "$newest" paseo-model-ref.diff packages/server/src/server/agent/mcp-shared.ts \
    packages/server/src/server/agent/create-agent/create.ts || return 1
  diff_to paseo "$from" "$newest" paseo-host-unhooked.diff packages/server/src/utils/run-git-command.ts \
    packages/server/src/utils/git-repository-discovery.ts packages/server/src/server/workspace-git-service.ts \
    packages/server/src/server/workspace-git-fetch.ts packages/server/src/utils/git-quarantined-fetch.ts \
    packages/server/src/utils/checkout-git.ts packages/server/src/utils/worktree-base-ref.ts \
    packages/server/src/server/workspace-service-port-allocator.ts \
    packages/server/src/server/command-run-hook.ts packages/server/src/utils/worktree.ts \
    packages/server/src/terminal/terminal-create-hook.ts packages/server/src/terminal/worker-terminal-manager.ts \
    plugins/worktree-include packages/server/src/executable-resolution packages/server/src/server/agent/provider-registry.ts \
    packages/server/src/server/agent/provider-launch-config.ts packages/server/src/server/config.ts \
    packages/server/src/server/agent/providers/claude/agent.ts \
    packages/server/src/server/agent/providers/codex-app-server-agent.ts || return 1
  diff_to paseo "$from" "$newest" paseo-box-mode-patch.diff \
    packages/server/src/server/workspace-service-port-allocator.ts packages/server/src/server/worktree-bootstrap.ts \
    packages/server/src/server/session/workspace-scripts/workspace-scripts-service.ts \
    packages/server/src/server/session.ts packages/server/src/server/bootstrap.ts \
    packages/server/src/server/command-run-hook.ts packages/server/src/utils/launch-wrap.ts \
    packages/server/src/git-metadata packages/server/src/server/compile-cache.ts || return 1
  diff_to paseo "$from" "$newest" paseo-worktrees.diff packages/server/src/utils/worktree.ts \
    packages/server/src/server/config.ts packages/server/src/utils/path.ts || return 1
  diff_to paseo "$from" "$newest" paseo-explorer.diff packages/server/src/server/file-explorer/service.ts \
    packages/server/src/server/path-utils.ts packages/server/src/server/session/files/workspace-files-session.ts \
    || return 1
  diff_to paseo "$from" "$newest" paseo-terminal-worker.diff packages/server/src/terminal/terminal-worker-process.ts \
    packages/server/src/terminal/terminal-worker-record.ts packages/server/src/terminal/terminal-worker-runtime.ts \
    packages/server/src/terminal/terminal-worker-launch.ts packages/server/src/server/bootstrap.ts || return 1
  diff_to paseo "$from" "$newest" paseo-socket.diff packages/server/src/server/websocket/physical-socket.ts || return 1
  diff_to paseo "$from" "$newest" paseo-attachments.diff packages/server/src/server/file-upload/index.ts \
    packages/server/src/server/agent/prompt-attachments.ts \
    packages/server/src/server/agent/providers/provider-image-output.ts || return 1
  diff_to paseo "$from" "$newest" paseo-terminal-socket.diff \
    packages/server/src/terminal/terminal-worker-socket-path.ts || return 1
  diff_to paseo "$from" "$newest" paseo-providers.diff packages/protocol/src/provider-manifest.ts \
    packages/protocol/src/provider-config.ts packages/server/src/server/agent/provider-registry.ts \
    packages/server/src/server/agent/provider-launch-config.ts plugins/antigravity-provider plugins/fx-provider \
    plugins/goose-provider plugins/hermes-provider plugins/hoplite-provider plugins/muse-provider plugins/mistral-vibe-provider \
    plugins/opencode-go-usage-source plugins/omp-usage-source plugins/codex-usage-source || return 1
  diff_to paseo "$from" "$newest" paseo-app-rights.diff packages/server/src/server/access \
    packages/server/src/server/daemon-state-guard.ts packages/server/src/server/authorization || return 1
  diff_to paseo "$from" "$newest" paseo-start-env.diff packages/server/src/server/agent/providers/claude/agent.ts \
    packages/server/src/server/agent/providers/claude/query.ts \
    packages/server/src/server/agent/provider-launch-config.ts packages/server/src/server/agent/agent-manager.ts \
    packages/server/src/terminal/terminal.ts packages/server/src/terminal/terminal-manager.ts \
    packages/server/src/utils/worktree.ts packages/server/src/server/workspace-service-env.ts \
    packages/server/src/server/workspace-service-port-allocator.ts packages/server/package.json || return 1
  echo "PASEO Agent SDK: $(for tag in "$from" "$newest"; do git -C "$work/paseo.git" show "$tag:packages/server/package.json" \
    | sed -n 's/.*"@anthropic-ai\/claude-agent-sdk": "\([^"]*\)".*/\1/p'; done | tr '\n' ' ')(from, newest)"
  hits "$PASEO_ANY" "$PASEO_REMOVED" "$run"/paseo-*.diff > "$run/paseo-hits.txt"
  printf '  %-24s %6s lines\n' paseo-hits.txt "$(wc -l < "$run/paseo-hits.txt")"
  # Chances: only added lines, each once (a file can be in two diffs); printed only when there is one.
  hits "^[+].*($CHANCE_ANY)" 'a^' "$run"/paseo-*.diff | sort -u > "$run/paseo-chances.txt"
  [ -s "$run/paseo-chances.txt" ] && echo "CHANCE PASEO $(wc -l < "$run/paseo-chances.txt") added lines name a signal (paseo-chances.txt)"
  notes getpaseo/paseo "$run/paseo-new.txt" paseo-notes
}

# The committed plugin, built in a throwaway copy against the newest @getpaseo/plugin. Each step prints
# `GREEN <step>` or `RED <step>` (the tests refused for too little memory `BUILD ERROR`); skipped (except the audit) when the newest version is the one in package.json.
step() { # name file command...
  name=$1; file=$2; shift 2
  if (cd "$copy" && "$@") > "$run/$file" 2>&1; then echo "GREEN $name"
  else
    code=$?
    # The full suite refused for too little memory (REFUSED in scripts/many-tests-guard.mjs): not checked, not red.
    if [ "$name" = tests ] && [ "$code" = 75 ]; then echo "BUILD ERROR: tests not run, too little memory ($file)"
    else echo "RED $name (exit $code, $file)"; fi
    return 1
  fi
}
build() {
  audit
  latest=$(npm view @getpaseo/plugin dist-tags.latest 2>/dev/null) || { echo "PASEO ERROR: npm view @getpaseo/plugin failed (registry.npmjs.org)"; return 0; }
  echo "BUILD @getpaseo/plugin newest on npm: $latest (package.json: $paseo_baseline)"
  if [ "$latest" = "$paseo_baseline" ]; then echo "BUILD skipped, same version"; return 0; fi
  npm view "@getpaseo/plugin@$latest" peerDependencies --json > "$run/sdk-peers.json" 2>/dev/null \
    || { echo "PASEO ERROR: npm view @getpaseo/plugin@$latest peerDependencies failed (registry.npmjs.org)"; return 0; }
  copy="$work/copy"
  rm -rf "$copy"; mkdir -p "$copy"
  git -C "$main" archive HEAD | tar -x -C "$copy" || return 1
  if [ -d "$main/node_modules" ]; then cp -R "$main/node_modules" "$copy/node_modules"
  else (cd "$copy" && npm ci --ignore-scripts --no-audit --no-fund --loglevel=error) || return 1
  fi
  # The packages to install come from install-specs.mjs (one name@version per line, no spaces).
  # --save-exact so the copy's package.json names the new version, which build:check compiles with.
  specs=$(node "$skill/install-specs.mjs" "$latest" "$copy/package.json" "$run/sdk-peers.json") \
    || { echo "BUILD ERROR: install-specs.mjs failed"; rm -rf "$copy"; return 0; }
  step install build-install.txt npm install --save-dev --save-exact --ignore-scripts --no-audit --no-fund \
    --loglevel=error $specs || { rm -rf "$copy"; return 0; }
  step typecheck build-typecheck.txt npx tsc --noEmit || true
  if node -e 'process.exit(require("./package.json").scripts["check:rules"] ? 0 : 1)' 2>/dev/null; then
    step check:rules build-rules.txt npm run check:rules || true
  fi
  step tests build-test.txt npm test || true
  step build:check build-check.txt env PASEO_COMPILER_DIR="$work/compiler/$latest" npm run build:check || true
  rm -rf "$copy"
}

audit() {
  (cd "$main" && npm audit --omit=dev --audit-level=high --json) > "$run/audit.json" 2>/dev/null
  node -e '
    const a = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    if (!a.metadata) { console.log("BUILD ERROR: audit not read: " + JSON.stringify(a.error || a).slice(0, 200)); process.exit(0); }
    const v = a.metadata.vulnerabilities;
    console.log(`${v.high + v.critical ? "RED" : "GREEN"} audit (high ${v.high}, critical ${v.critical}, audit.json)`);' "$run/audit.json"
}

# --- Infisical backend and docs, and the proxy in the CLI -----------------------------------------
# What the plugin uses from Infisical and the proxy (docs/infisical-api.md; see SKILL.md step 2).
INFISICAL_ANY='url: "|clientId: |randomBytes|universal-auth|/revoke|"mine"|totalCount|hostPattern|accessBundles|ServiceNotGranted|ServiceHostConflict|ProjectMembershipNotFound|ValidationFailure|RateLimit|rateLimit|writeLimit|x-agent-vault|X-Agent-Vault|session_invalid|host_not_allowed|tls_required|INFISICAL_AGENT_VAULT_|INFISICAL_DOMAIN|brokered|passthrough|[Pp]oll[A-Z_ ]?[Ii]nterval|deprecat|BREAKING'
INFISICAL_REMOVED='metadata|ttl|label|expiresAt|token|projectId|offset|limit|status|scope|services|revoke|poll|blocked|certificate'
infisical_side() {
  last=$(state infisical); from=${last:-$INFISICAL_BASELINE}
  echo "INFISICAL baseline $INFISICAL_BASELINE, last checked: ${last:-none}"
  new_tags infisical https://github.com/Infisical/infisical.git "$from" || return 1
  if [ ! -s "$run/infisical-new.txt" ]; then echo "INFISICAL new releases: none"; return 0; fi
  newest=$(tail -n 1 "$run/infisical-new.txt")
  echo "INFISICAL new releases: $(wc -l < "$run/infisical-new.txt") ($(head -n 1 "$run/infisical-new.txt") .. $newest)"
  echo "INFISICAL range $from..$newest, newest: $newest"
  R=backend/src/ee/routes/v1/agent-vault-routers
  diff_to infisical "$from" "$newest" infisical-api.diff \
    $R/agent-vault-session-router.ts $R/agent-vault-service-router.ts $R/agent-vault-schemas.ts \
    backend/src/domains/platform/machine-identities/ce/models/universal-auth.ts backend/src/domains/platform/machine-identities/ce/models/client-secret.ts \
    $R/agent-vault-router-fns.ts backend/src/domains/platform/machine-identities/ce/router/universal-auth-router.ts \
    backend/src/ee/services/agent-vault-session/agent-vault-session-service.ts \
    backend/src/ee/services/agent-vault-session/agent-vault-session-types.ts \
    backend/src/server/config/rateLimiter.ts || return 1
  D=docs/documentation/platform/agent-vault
  diff_to infisical "$from" "$newest" infisical-docs.diff \
    $D/sessions.mdx $D/create-a-session.mdx $D/revoke-a-session.mdx $D/proxies.mdx $D/certificate-trust.mdx \
    $D/access-bundles.mdx $D/access-control.mdx $D/how-it-works.mdx \
    $D/databases-and-ssh.mdx $D/ssh.mdx \
    docs/api-reference/endpoints/agent-vault-sessions docs/api-reference/endpoints/agent-vault-services || return 1
  # Docs prose changes wording often: only the names in $INFISICAL_ANY count there.
  { hits "$INFISICAL_ANY" "$INFISICAL_REMOVED" "$run/infisical-api.diff"
    hits "$INFISICAL_ANY" 'a^' "$run/infisical-docs.diff"; } > "$run/infisical-hits.txt"
  printf '  %-24s %6s lines\n' infisical-hits.txt "$(wc -l < "$run/infisical-hits.txt")"
  notes Infisical/infisical "$run/infisical-new.txt" infisical-notes
}

cli_side() {
  last=$(state infisical-cli); from=${last:-$CLI_BASELINE}
  echo "INFISICAL-CLI baseline $CLI_BASELINE, last checked: ${last:-none}"
  new_tags infisical-cli https://github.com/Infisical/cli.git "$from" || return 1
  if [ ! -s "$run/infisical-cli-new.txt" ]; then echo "INFISICAL-CLI new releases: none"; return 0; fi
  newest=$(tail -n 1 "$run/infisical-cli-new.txt")
  echo "INFISICAL-CLI new releases: $(tr '\n' ' ' < "$run/infisical-cli-new.txt")"
  echo "INFISICAL-CLI range $from..$newest, newest: $newest"
  diff_to infisical-cli "$from" "$newest" infisical-cli-proxy.diff \
    packages/agentvault ':(exclude)packages/agentvault/llm_*' ':(exclude)packages/agentvault/mcp_*' \
    ':(exclude)packages/agentvault/skill*' ':(exclude)packages/agentvault/session_log*' \
    'packages/cmd/agent_vault*.go' || return 1
  hits "$INFISICAL_ANY" "$INFISICAL_REMOVED" "$run/infisical-cli-proxy.diff" > "$run/infisical-cli-hits.txt"
  printf '  %-24s %6s lines\n' infisical-cli-hits.txt "$(wc -l < "$run/infisical-cli-hits.txt")"
  notes Infisical/cli "$run/infisical-cli-new.txt" infisical-cli-notes
}

paseo_side || echo "PASEO ERROR: check not possible (see the lines above)"
infisical_side || echo "INFISICAL ERROR: check not possible (see the lines above)"
cli_side || echo "INFISICAL-CLI ERROR: check not possible (see the lines above)"
chances() {
  node "$skill/chances.mjs" "$work/state.json" "$run/chances.json" $CHANCE_ITEMS
}

chances || echo "WARN: chances not checked (see the lines above)"

# The languages of the boxes (server/box-languages.ts): the newest version of each pin and the official plugins, in the
# main checkout, which has tsx.
pins() {
  (cd "$main" && node --import tsx "$skill/pins.mjs")
}

pins || echo "WARN: pins not checked (see the lines above)"
build || echo "BUILD ERROR: check not possible (see the lines above)"
echo "files in $run"
