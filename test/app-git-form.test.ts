// The forms of Paseo's own fetch, pull and push that box mode runs in a project's box (server/app-git-form.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fc from "fast-check";
import { appGitForm } from "../server/app-git-form";
import { propertyOptions } from "./property";
import { tempDir } from "./temp-dir";

/** The pairs Paseo 0.23.0 puts before every git command (INJECTED_GIT_CONFIG_ENTRIES). */
const INJECTED = ["-c", "core.quotepath=false", "-c", "core.fsmonitor=false", "-c", "safe.bareRepository=explicit"];
const QUIET = ["-c", "maintenance.auto=false", "-c", "gc.auto=0", "-c", "fetch.writeCommitGraph=false"];
/** What it puts before its own fetch besides (NON_INTERACTIVE_FETCH_CONFIG): that one never asks for a login. */
const SILENT = ["-c", "credential.interactive=false", "-c", "core.askPass="];
const BACKGROUND = ["fetch", "--dry-run", "--porcelain", "--prune", "--no-recurse-submodules", "origin"];
const OID = "0123456789abcdef0123456789abcdef01234567";
const LEASE = "--force-with-lease=refs/heads/topic/a:";

const CLICKS: readonly (readonly [string, readonly string[]])[] = [
  ["pull", ["pull"]],
  ["pull", ["pull", "--rebase"]],
  ["push", ["push", "fork", `${OID}:refs/heads/topic/a`]],
  ["push", ["push", "fork", `${OID}${OID.slice(0, 24)}:refs/heads/topic/a`]],
  ["push", ["push", `${LEASE}${OID}`, "fork", `${OID}:refs/heads/topic/a`]],
  ["push", ["push", LEASE, "fork", `${OID}:refs/heads/topic/a`]],
  ["push", ["push", "-u", "origin", "refs/heads/topic"]],
  ["push", ["push", `${LEASE}${OID}`, "-u", "origin", "refs/heads/topic/a"]],
  ["fetch", ["fetch", "--prune", "origin"]],
  ["fetch", ["fetch", "--prune", "fork"]],
  ["fetch", ["fetch", "origin", "+refs/heads/a:refs/remotes/origin/a"]],
  ["fetch", ["fetch", "origin", "+refs/pull/7/head:refs/heads/pr-7", "--force"]],
  ["fetch", ["fetch", "origin", "topic:topic"]],
];

test("app git form: each form Paseo uses is taken and built again without Paseo's pairs", () => {
  for (const [kind, args] of CLICKS)
    assert.deepEqual(appGitForm([...INJECTED, ...args]), { kind, argv: args }, args.join(" "));
});

test("app git form: the background fetch becomes a plain fetch without maintenance, as the box's older git takes it", () => {
  for (const remote of ["origin", "fork"])
    assert.deepEqual(appGitForm([...INJECTED, ...QUIET, ...SILENT, ...BACKGROUND.slice(0, -1), remote]), {
      kind: "background",
      remote,
      argv: [
        ...["-c", "maintenance.auto=false", "-c", "gc.auto=0"],
        ...["fetch", "--no-write-fetch-head", "--prune", "--no-recurse-submodules", remote],
      ],
    });
});

test("app git form: a remote may have any name git gives one, and none that is an option, an address or a path out of the folder", () => {
  const repo = tempDir("av-app-git-form-");
  const git = (...args: string[]) => spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  assert.equal(git("init", "-q").status, 0);
  const forms = (name: string) => [
    ["fetch", "--prune", name],
    ["fetch", name, "a:a"],
    ["push", "-u", name, "refs/heads/a"],
    [...BACKGROUND.slice(0, -1), name],
  ];
  const names = ["origin", "a.b_c-d", "team/fork", "a.", "me@fork", "@", "a+b", "+a", "büro", "x=y", "#1", "a'b$c"];
  // Blanks and control characters outside ASCII, which git takes in a branch's name too.
  const wide = ["a\u00a0b", "a\u3000b", "a\u0085b", "\ufeffa"];
  for (const name of wide) assert.ok(appGitForm(["fetch", "origin", `${name}:${name}`]), JSON.stringify(name));
  for (const name of [...names, ...wide]) {
    const added = git("remote", "add", "--", name, "https://git.example.com/a.git");
    assert.equal(added.status, 0, added.stderr);
    for (const args of forms(name)) assert.ok(appGitForm(args)?.argv.includes(name), args.join(" "));
  }
  const refused = [
    "",
    "a b",
    "a..b",
    "a/",
    "/a",
    "a//b",
    ".",
    "..",
    "./a",
    "../a",
    "a/../b",
    "~/a",
    "a~b",
    "a\\b",
    "a\nb",
  ];
  const addresses = [
    "https://git.example.com/a",
    "git@git.example.com:a",
    "host:a",
    "ext::sh",
    "file:///srv/a",
    "/srv/a",
  ];
  for (const name of [...refused, ...addresses]) {
    assert.notEqual(git("remote", "add", "--", name, "https://git.example.com/a.git").status, 0, name);
    for (const args of forms(name)) assert.equal(appGitForm(args), null, JSON.stringify(args));
  }
  // Git gives a remote this name too, but as an argument it is an option.
  for (const name of ["-a", "--all", "--upload-pack=x"])
    for (const args of forms(name)) assert.equal(appGitForm(args), null, args.join(" "));
});

test("app git form: every other command, option, config pair, remote or ref is refused", () => {
  for (const args of [
    [],
    ["clone", "https://git.example.com/a"],
    ["ls-remote", "origin"],
    ["pull", "origin"],
    ["pull", "--rebase=merges"],
    ["pull", "--rebase", "origin"],
    ["pull", "--rebase", "--autostash"],
    ["push"],
    ["push", "origin"],
    ["push", "origin", "topic"],
    ["push", "--force", "origin", `${OID}:refs/heads/a`],
    ["push", "--force-with-lease", "origin", `${OID}:refs/heads/a`],
    ["push", "--force-with-lease=refs/heads/a", "origin", `${OID}:refs/heads/a`],
    ["push", "--force-with-lease=refs/heads/b:", "origin", `${OID}:refs/heads/a`],
    ["push", "--force-with-lease=refs/heads/a:main", "origin", `${OID}:refs/heads/a`],
    ["push", LEASE, LEASE, "origin", `${OID}:refs/heads/topic/a`],
    ["push", "origin", LEASE, `${OID}:refs/heads/topic/a`],
    ["push", "-u", "origin", "topic"],
    ["push", LEASE, "-u", "origin", "topic/a"],
    ["push", LEASE],
    ["push", "origin", "HEAD:refs/heads/a"],
    ["push", "-u", "origin", "HEAD:refs/heads/a"],
    ["push", "origin", ":refs/heads/a"],
    ["push", "origin", `${OID}:refs/tags/a`],
    ["push", "origin", `+${OID}:refs/heads/a`],
    ["push", "origin", `${OID.slice(1)}:refs/heads/a`],
    ["push", "origin", "main:refs/heads/a"],
    ["push", "-u", "origin", "+topic"],
    ["push", "-u", "origin", "refs/heads/+a"],
    ["push", "-u", "origin", ":topic"],
    ["push", "-u", "origin", "refs/heads/a", "refs/heads/b"],
    ["push", "-u", "https://git.example.com/a", "refs/heads/topic"],
    ["push", "-u", "ext::sh", "refs/heads/topic"],
    ["push", "-u", "../other", "refs/heads/topic"],
    ["push", "-u", "/srv/other", "refs/heads/topic"],
    ["push", "-u", "--exec=x", "refs/heads/topic"],
    ["fetch"],
    ["fetch", "origin"],
    ["fetch", "--prune"],
    ["fetch", "--prune", "--all"],
    ["fetch", "--prune", "origin", "main"],
    ["fetch", "--prune", "https://git.example.com/a"],
    ["fetch", "--prune", "../other"],
    ["fetch", "--upload-pack=x", "origin", "a:a"],
    ["fetch", "origin", "a:b"],
    ["fetch", "origin", "a:a", "--force"],
    ["fetch", "origin", "+a:b", "--prune"],
    ["fetch", "origin", "+a"],
    ["fetch", "origin", "+a:b:c"],
    ["fetch", "origin", "+--x:b"],
    [...BACKGROUND, "main"],
    BACKGROUND.slice(0, -1),
    [...BACKGROUND.slice(0, -1), "../other"],
    [...BACKGROUND.slice(0, -1), "--all"],
    ["-c", "core.sshCommand=x", "pull"],
    ["-c", "core.askPass=x", "pull"],
    ["-c", "credential.interactive=true", "pull"],
    ["-c", "core.quotepath=false", "-c", "core.quotepath=false", "pull"],
    ["-c", "pull"],
    ["-C", "/srv/other", "pull"],
    ["push", "-u", "origin", "refs/heads/a\nb"],
    ["push", "-u", "origin", "refs/heads/a..b"],
    ["push", "-u", "origin", "refs/heads/a.lock"],
  ])
    assert.equal(appGitForm(args), null, JSON.stringify(args));
});

test("app git form: of random arguments only a listed form gets through, and none of its words is an option of the input", () => {
  const word = fc.oneof(
    fc.constantFrom(...INJECTED, ...QUIET, ...SILENT, ...BACKGROUND, ...CLICKS.flatMap(([, args]) => args)),
    fc.constantFrom(
      "--upload-pack=x",
      "--force",
      "+a",
      "a:b",
      "ext::sh",
      "https://git.example.com/a",
      "--",
      "me@fork",
      "a\u00a0b",
      "-C",
      "clone",
    ),
    fc.string({ maxLength: 8 }),
  );
  const mixed = fc
    .tuple(fc.constantFrom(...CLICKS.map(([, args]) => args), BACKGROUND), fc.nat(5), word, fc.boolean())
    .map(([args, at, extra, insert]) => args.toSpliced(at, insert ? 0 : 1, extra));
  const ref = String.raw`(?![-+.])[^ :~^?*[\\\x00-\x1f\x7f]+`;
  const remote = String.raw`(?![-/.])[^ :~^?*[\\\x00-\x1f\x7f]+`;
  const oid = "(?:[0-9a-f]{40}|[0-9a-f]{64})";
  const allowed = [
    /^pull( --rebase)?$/,
    new RegExp(`^push ${remote} ${oid}:refs/heads/${ref}$`),
    new RegExp(`^push --force-with-lease=refs/heads/(${ref}):(${oid})? ${remote} ${oid}:refs/heads/\\1$`),
    new RegExp(`^push -u ${remote} refs/heads/${ref}$`),
    new RegExp(`^push --force-with-lease=refs/heads/(${ref}):(${oid})? -u ${remote} refs/heads/\\1$`),
    new RegExp(`^fetch --prune ${remote}$`),
    new RegExp(`^fetch ${remote} \\+${ref}:${ref}( --force)?$`),
    new RegExp(`^fetch ${remote} (${ref}):\\1$`),
    new RegExp(
      `^-c maintenance\\.auto=false -c gc\\.auto=0 fetch --no-write-fetch-head --prune --no-recurse-submodules ${remote}$`,
    ),
  ];
  let taken = 0;
  fc.assert(
    fc.property(fc.oneof(mixed, fc.array(word, { maxLength: 7 })), (args) => {
      const form = appGitForm(args);
      if (form === null) return;
      taken++;
      const line = form.argv.join(" ");
      assert.ok(
        allowed.some((pattern) => pattern.test(line)),
        line,
      );
    }),
    propertyOptions({ seed: 20261223, numRuns: 3000 }),
  );
  assert.ok(taken > 0, "no random arguments made a form");
});
