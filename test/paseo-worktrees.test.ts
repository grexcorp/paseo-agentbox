import { test } from "node:test";
import assert from "node:assert/strict";
import { homedir } from "node:os";
import { paseoHomeOf, worktreesBase, worktreesHash } from "../server/paseo-worktrees";

/*
 * Invariant B29's worktrees folder (`server/paseo-worktrees.ts`) against Paseo's own functions of the pinned
 * `@getpaseo/server`: its home, the base of all worktrees from its config, and the folder name of a project.
 */

const paseo = () => import("../node_modules/@getpaseo/server/dist/server/utils/worktree.js");
const paseoHome = () => import("../node_modules/@getpaseo/server/dist/server/server/paseo-home.js");

/** Paseo expands `~` with the process's home: the daemon's `HOME` is that home. */
const HOME = homedir();

test("B29: Paseo's home and its worktrees base as Paseo resolves them: PASEO_HOME with ~ or empty, worktrees.root trimmed, with ~, relative or absolute, a config with a byte order mark", async () => {
  const { resolvePaseoHome } = await paseoHome();
  const { resolvePaseoWorktreesBaseRoot } = await paseo();
  for (const value of [undefined, "", "~", "~/.paseo-dev", "/srv/paseo", "rel/paseo", "/srv/paseo/../p"]) {
    const env: NodeJS.ProcessEnv = { HOME, ...(value === undefined ? {} : { PASEO_HOME: value }) };
    const home = resolvePaseoHome(env);
    assert.equal(paseoHomeOf(env), home, String(value));
    for (const root of [undefined, "", "  trees  ", "~", "~/wt", "/abs/wt", "../up"]) {
      const config = root === undefined ? null : JSON.stringify({ worktrees: { root } });
      // Paseo trims the configured root before it passes it on (`resolveWorktreesRoot`).
      const configured = root?.trim() || undefined;
      const expected = resolvePaseoWorktreesBaseRoot({ paseoHome: home, worktreesRoot: configured });
      assert.equal(worktreesBase(env, config), expected, `${String(value)} ${String(root)}`);
      if (config !== null) assert.equal(worktreesBase(env, `\uFEFF${config}`), expected, "byte order mark");
    }
  }
  for (const text of ["[1]", "null", "{ not json", '"x"'])
    assert.equal(worktreesBase({ HOME, PASEO_HOME: "/p" }, text), null, text);
  assert.equal(worktreesBase({ HOME, PASEO_HOME: "/p" }, "{}"), "/p/worktrees");
  assert.equal(worktreesBase({ HOME, PASEO_HOME: "/p" }, '{"worktrees":{"root":7}}'), "/p/worktrees");
});

test("B29: the folder name of a project's worktrees is Paseo's", async () => {
  const { getPaseoWorktreesRoot } = await paseo();
  // A folder that is not there and in no repository: Paseo hashes the path itself.
  for (const project of ["/no/such/project-a", "/no/such/b", "/no/such/c d"]) {
    const root = await getPaseoWorktreesRoot(project, "/p");
    assert.equal(root, `/p/worktrees/${worktreesHash(project)}`, project);
  }
});
