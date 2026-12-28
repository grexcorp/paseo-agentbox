import { test } from "node:test";
import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";
import { defaultDataDir } from "../server/data-dir";
import { paseoHomeOf, worktreesBase } from "../server/paseo-worktrees";
import { worktreesHash } from "../server/worktrees-hash.mjs";
import { computeHostId } from "../server/plugin";

/*
 * Invariant B29's worktrees folder (`server/paseo-worktrees.ts`) against Paseo's own functions of the pinned
 * `@getpaseo/server`: its home, the base of all worktrees from its config, and the folder name of a project.
 */

const paseo = () => import("../node_modules/@getpaseo/server/dist/server/utils/worktree.js");
const paseoHome = () => import("../node_modules/@getpaseo/server/dist/server/server/paseo-home.js");

/** Paseo expands `~` with the process's home: the daemon's `HOME` is that home. */
const HOME = homedir();

test("B29: Paseo's home and its worktrees base as Paseo resolves them: PASEO_HOME with ~ or blank, worktrees.root trimmed, with ~, relative or absolute, a config with a byte order mark", async () => {
  const { resolvePaseoHome } = await paseoHome();
  const { resolvePaseoWorktreesBaseRoot } = await paseo();
  for (const value of [undefined, "", " ", "~", "~/.paseo-dev", "/srv/paseo", "rel/paseo", "/srv/paseo/../p"]) {
    const env: NodeJS.ProcessEnv = { HOME, ...(value === undefined ? {} : { PASEO_HOME: value }) };
    const home = resolvePaseoHome(env);
    assert.equal(paseoHomeOf(env), home, String(value));
    for (const root of [undefined, "", "  trees  ", "~", "~/wt", "~//wt", "/abs/wt", "../up"]) {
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

test("B29: the plugin's data folder and host id lie in Paseo's home as Paseo resolves it: PASEO_HOME with ~ or blank", async () => {
  const { resolvePaseoHome } = await paseoHome();
  for (const value of [undefined, "", " ", "~", "~/.paseo-dev", "/srv/paseo", "rel/paseo"]) {
    const env: NodeJS.ProcessEnv = { HOME, ...(value === undefined ? {} : { PASEO_HOME: value }) };
    const home = resolvePaseoHome(env);
    assert.equal(defaultDataDir(env), join(home, "plugin-data", "agentbox"), String(value));
    assert.equal(computeHostId(env), computeHostId({ HOME, PASEO_HOME: home }), String(value));
  }
});

test("B29: the folder name of a project's worktrees is Paseo's", async () => {
  const { getPaseoWorktreesRoot } = await paseo();
  // A folder that is not there and in no repository: Paseo hashes the path itself.
  for (const project of ["/no/such/project-a", "/no/such/b", "/no/such/c d"]) {
    const root = await getPaseoWorktreesRoot(project, "/p");
    assert.equal(root, `/p/worktrees/${worktreesHash(project)}`, project);
  }
});
