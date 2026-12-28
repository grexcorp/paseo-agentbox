/*
 * Paseo's own fetch, pull and push in box mode (docs/security.md, "Box mode: Paseo's own Git"): the only forms the
 * plugin runs in a project's box, as Paseo 0.23.0 makes them (`checkout-git.js`, `worktree.js`,
 * `worktree-base-ref.js`, `git-quarantined-fetch.js`, `workspace-git-fetch.js` in `@getpaseo/server`). The arguments for the box are built
 * again from the parts taken here, never handed on.
 */

/** A git command of Paseo's the box may run: `background` is Paseo's own fetch, every other kind a user's action. */
export type AppGitForm = {
  /** Git's arguments in the box. */
  readonly argv: readonly string[];
} & (
  | { readonly kind: "pull" | "push" | "fetch" }
  /** Paseo fetches each remote of a repository by a call of its own. */
  | { readonly kind: "background"; readonly remote: string }
);

/** The `-c` pairs Paseo sets; each at most once, and none of them reaches the box. */
const PASEO_PAIRS: ReadonlySet<string> = new Set([
  "core.quotepath=false",
  "core.fsmonitor=false",
  "safe.bareRepository=explicit",
  "maintenance.auto=false",
  "gc.auto=0",
  "fetch.writeCommitGraph=false",
  // Of the background fetch alone. In the box git never asks for a login anyway (`GIT_IN_BOX`, server/app-git.ts).
  "credential.interactive=false",
  "core.askPass=",
]);

const BACKGROUND_FETCH = "--dry-run --porcelain --prune --no-recurse-submodules";

/** Without Paseo's `--porcelain`, which the box's git (2.39) does not know; Paseo gets an empty plan instead. */
const backgroundArgv = (remote: string) => [
  ...["-c", "maintenance.auto=false", "-c", "gc.auto=0"],
  ...["fetch", "--no-write-fetch-head", "--prune", "--no-recurse-submodules", remote],
];

/**
 * A ref or branch name as `git check-ref-format` takes it (it refuses ASCII's blank and control characters, no others),
 * and with no `+` or `-` first.
 */
const refName = (text: string | undefined): text is string =>
  text !== undefined &&
  /^[!-}\P{ASCII}]+$/u.test(text) &&
  !/[\^:?*[\\]|^[-+]|\.\.|@\{|^@$|\/\/|^\/|\/$|\.$|(?:^|\/)\.|\.lock(?:\/|$)/.test(text);

/**
 * A remote's name as git takes it, by the refs it would have (`valid_remote_name` in git's `remote.c`): no address,
 * which needs a `:` or begins with `/`, and no path that leaves the folder. Nor an option, which git alone would let a
 * name be.
 */
const remoteName = (text: string | undefined): text is string =>
  text !== undefined && !text.startsWith("-") && refName(`refs/remotes/${text}/HEAD`);

/** The form of `args`, git's arguments as Paseo gave them; null for anything else. Pure. */
export function appGitForm(args: readonly string[]): AppGitForm | null {
  let at = 0;
  const pairs = new Set<string>();
  while (args[at] === "-c") {
    const pair = args[at + 1];
    if (pair === undefined || !PASEO_PAIRS.has(pair) || pairs.has(pair)) return null;
    pairs.add(pair);
    at += 2;
  }
  const [verb, ...rest] = args.slice(at);
  if (verb === "pull") {
    if (rest.length === 0) return { kind: "pull", argv: ["pull"] };
    return rest.length === 1 && rest[0] === "--rebase" ? { kind: "pull", argv: ["pull", "--rebase"] } : null;
  }
  if (verb === "push") return pushForm(rest);
  if (verb === "fetch") {
    const remote = rest.at(-1);
    if (rest.slice(0, -1).join(" ") !== BACKGROUND_FETCH) return fetchForm(rest);
    return remoteName(remote) ? { kind: "background", remote, argv: backgroundArgv(remote) } : null;
  }
  return null;
}

/** What Paseo's force push may replace on the remote: the commit it saw there, or nothing at all. */
const LEASE = /^--force-with-lease=refs\/heads\/([^:]+):((?:[0-9a-f]{40}|[0-9a-f]{64})?)$/;

/**
 * A push of one commit by its hash to a branch of a remote, or of a branch with its upstream set (`-u`). A force push
 * only with a lease on that same branch.
 */
function pushForm(rest: readonly string[]): AppGitForm | null {
  const [, leased, seen] = LEASE.exec(rest[0] ?? "") ?? [];
  const lease = leased !== undefined;
  const [first, ...others] = lease ? rest.slice(1) : rest;
  const upstream = first === "-u";
  const [remote, target, ...more] = upstream ? others : [first, ...others];
  if (more.length > 0 || !remoteName(remote) || target === undefined) return null;
  const [, prefix, branch] =
    (upstream ? /^(refs\/heads\/)(.*)$/s : /^((?:[0-9a-f]{40}|[0-9a-f]{64}):refs\/heads\/)(.*)$/s).exec(target) ?? [];
  if (!refName(branch)) return null;
  if (lease && leased !== branch) return null;
  const argv = [
    "push",
    ...(lease ? [`--force-with-lease=refs/heads/${branch}:${seen ?? ""}`] : []),
    ...(upstream ? ["-u"] : []),
    remote,
    `${prefix}${branch}`,
  ];
  return { kind: "push", argv };
}

function fetchForm(rest: readonly string[]): AppGitForm | null {
  if (rest[0] === "--prune") {
    const [, all, ...none] = rest;
    return none.length === 0 && remoteName(all) ? { kind: "fetch", argv: ["fetch", "--prune", all] } : null;
  }
  const [remote, spec, force, ...more] = rest;
  if (more.length > 0 || !remoteName(remote) || spec === undefined) return null;
  if (force !== undefined && force !== "--force") return null;
  const forced = spec.startsWith("+");
  const [from, to, ...others] = spec.slice(forced ? 1 : 0).split(":");
  if (others.length > 0 || !refName(from) || !refName(to)) return null;
  // Without the `+` Paseo only brings a branch up to the remote's branch of the same name.
  if (!forced && (from !== to || force !== undefined)) return null;
  return {
    kind: "fetch",
    argv: ["fetch", remote, `${forced ? "+" : ""}${from}:${to}`, ...(force === undefined ? [] : ["--force"])],
  };
}
