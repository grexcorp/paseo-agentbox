// The forms of Paseo's own fetch, pull and push that box mode runs in a project's box (server/app-git-form.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { appGitForm } from "../server/app-git-form";
import { propertyOptions } from "./property";

/** The pairs Paseo 0.22.4 puts before every git command (INJECTED_GIT_CONFIG_ENTRIES). */
const INJECTED = ["-c", "core.quotepath=false", "-c", "core.fsmonitor=false", "-c", "safe.bareRepository=explicit"];
const QUIET = ["-c", "maintenance.auto=false", "-c", "gc.auto=0", "-c", "fetch.writeCommitGraph=false"];
const BACKGROUND = ["fetch", "--dry-run", "--porcelain", "--prune", "--no-recurse-submodules", "origin"];

const CLICKS: readonly (readonly [string, readonly string[]])[] = [
  ["pull", ["pull"]],
  ["push", ["push", "fork", "HEAD:refs/heads/topic/a"]],
  ["push", ["push", "-u", "origin", "HEAD:refs/heads/topic"]],
  ["push", ["push", "-u", "origin", "refs/heads/topic"]],
  ["push", ["push", "-u", "origin", "topic"]],
  ["fetch", ["fetch", "origin", "+refs/heads/a:refs/remotes/origin/a"]],
  ["fetch", ["fetch", "origin", "+refs/pull/7/head:refs/heads/pr-7", "--force"]],
  ["fetch", ["fetch", "origin", "topic:topic"]],
];

test("app git form: each form Paseo uses is taken and built again without Paseo's pairs", () => {
  for (const [kind, args] of CLICKS)
    assert.deepEqual(appGitForm([...INJECTED, ...args]), { kind, argv: args }, args.join(" "));
});

test("app git form: the background fetch becomes a plain fetch without maintenance, as the box's older git takes it", () => {
  assert.deepEqual(appGitForm([...INJECTED, ...QUIET, ...BACKGROUND]), {
    kind: "background",
    argv: [
      ...["-c", "maintenance.auto=false", "-c", "gc.auto=0"],
      ...["fetch", "--no-write-fetch-head", "--prune", "--no-recurse-submodules", "origin"],
    ],
  });
});

test("app git form: every other command, option, config pair, remote or ref is refused", () => {
  for (const args of [
    [],
    ["clone", "https://git.example.com/a"],
    ["ls-remote", "origin"],
    ["pull", "origin"],
    ["pull", "--rebase"],
    ["push"],
    ["push", "origin"],
    ["push", "origin", "topic"],
    ["push", "--force", "origin", "HEAD:refs/heads/a"],
    ["push", "-u", "origin", "+topic"],
    ["push", "-u", "origin", "HEAD:refs/heads/+a"],
    ["push", "-u", "origin", ":topic"],
    ["push", "-u", "origin", "a", "b"],
    ["push", "-u", "https://git.example.com/a", "topic"],
    ["push", "-u", "ext::sh", "topic"],
    ["push", "-u", "../other", "topic"],
    ["push", "-u", "/srv/other", "topic"],
    ["push", "-u", "--exec=x", "topic"],
    ["fetch"],
    ["fetch", "origin"],
    ["fetch", "--upload-pack=x", "origin", "a:a"],
    ["fetch", "origin", "a:b"],
    ["fetch", "origin", "a:a", "--force"],
    ["fetch", "origin", "+a:b", "--prune"],
    ["fetch", "origin", "+a"],
    ["fetch", "origin", "+a:b:c"],
    ["fetch", "origin", "+--x:b"],
    [...BACKGROUND, "main"],
    BACKGROUND.slice(0, -1),
    ["-c", "core.sshCommand=x", "pull"],
    ["-c", "core.quotepath=false", "-c", "core.quotepath=false", "pull"],
    ["-c", "pull"],
    ["-C", "/srv/other", "pull"],
    ["push", "-u", "origin", "a\nb"],
    ["push", "-u", "origin", "a..b"],
    ["push", "-u", "origin", "a.lock"],
  ])
    assert.equal(appGitForm(args), null, JSON.stringify(args));
});

test("app git form: of random arguments only a listed form gets through, and none of its words is an option of the input", () => {
  const word = fc.oneof(
    fc.constantFrom(...INJECTED, ...QUIET, ...BACKGROUND, ...CLICKS.flatMap(([, args]) => args)),
    fc.constantFrom(
      "--upload-pack=x",
      "--force",
      "+a",
      "a:b",
      "ext::sh",
      "https://git.example.com/a",
      "--",
      "-C",
      "clone",
    ),
    fc.string({ maxLength: 8 }),
  );
  const mixed = fc
    .tuple(fc.constantFrom(...CLICKS.map(([, args]) => args), BACKGROUND), fc.nat(5), word, fc.boolean())
    .map(([args, at, extra, insert]) => args.toSpliced(at, insert ? 0 : 1, extra));
  const ref = String.raw`(?![-+.])[^\s:~^?*[\\\x00-\x1f\x7f]+`;
  const remote = String.raw`[A-Za-z0-9_][A-Za-z0-9._/-]*`;
  const allowed = [
    /^pull$/,
    new RegExp(`^push ${remote} HEAD:refs/heads/${ref}$`),
    new RegExp(`^push -u ${remote} (HEAD:refs/heads/|refs/heads/)?${ref}$`),
    new RegExp(`^fetch ${remote} \\+${ref}:${ref}( --force)?$`),
    new RegExp(`^fetch ${remote} (${ref}):\\1$`),
    /^-c maintenance\.auto=false -c gc\.auto=0 fetch --no-write-fetch-head --prune --no-recurse-submodules origin$/,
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
