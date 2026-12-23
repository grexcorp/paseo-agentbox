// The Agent Vault tab's row for projects Paseo no longer has (client/removed-projects.ts) and what Clean Up forgets.
import { test } from "node:test";
import assert from "node:assert/strict";
import { goneProjects, removedProjectsView } from "../client/removed-projects";
import type { Known } from "../client/known";
import { assignedServices, DEFAULT_SETTINGS, withoutAssignments, type Settings } from "../shared/settings";
import type { Lists } from "../shared/switchboard/rpc";

const saved: Settings = {
  ...DEFAULT_SETTINGS,
  defaultServices: ["npm"],
  assignments: { prj_here: ["github"], prj_gone: ["bundle:design", "github"], prj_old: [] },
};
/** The projects with a list of their own. */
const OWN = Object.keys(saved.assignments);
const lists = (...ids: string[]): Known<Lists> => ({
  state: "read",
  value: { projects: ids.map((id) => ({ projectId: id, name: id, rootPath: `/srv/${id}` })), providers: [] },
});
const app = (...ids: string[]) => ids.map((id) => ({ id }));

test("removed projects: those that neither Paseo's project list, as read, nor the app's projects hold; none while that list is not read or could not be, whatever the app has loaded so far", () => {
  assert.deepEqual(goneProjects(OWN, lists("prj_here", "prj_new"), app("prj_here")), ["prj_gone", "prj_old"]);
  // The app has loaded one project of several (after a reconnect): Paseo's own list still holds the others.
  assert.deepEqual(goneProjects(OWN, lists("prj_here", "prj_gone", "prj_old"), app("prj_new")), []);
  // A project made since that list was read is only among the app's.
  assert.deepEqual(goneProjects(OWN, lists("prj_new"), app("prj_here")), ["prj_gone", "prj_old"]);
  for (const unread of [{ state: "reading" }, { state: "failed" }] as const)
    assert.deepEqual(goneProjects(OWN, unread, app("prj_new")), [], unread.state);
  assert.deepEqual(goneProjects([], lists("prj_here"), []), []);
});

test("one row for all removed projects; Clean Up asks first and names each with what is forgotten, the rest counted", () => {
  assert.deepEqual(removedProjectsView(saved, ["prj_gone", "prj_old"]), {
    label: "2 removed projects are still saved here",
    hint: "With the services chosen for them. Nothing uses them any more.",
    dialog: {
      open: "Clean Up…",
      title: "Clean Up the Removed Projects?",
      text: ["The services chosen for them are forgotten. A project you add again gets the defaults."],
      items: ["prj_gone: bundle design, github", "prj_old: no services"],
      confirm: "Clean Up",
      working: "Cleaning Up…",
    },
  });
  const one = removedProjectsView(saved, ["prj_gone"]);
  assert.deepEqual(
    [one.label, one.dialog.title],
    ["1 removed project is still saved here", "Clean Up the Removed Project?"],
  );
  const many = Array.from({ length: 20 }, (_, i) => `prj_${i}`);
  assert.deepEqual(removedProjectsView(saved, many).dialog.items?.slice(-2), ["prj_7: no services", "and 12 more"]);
});

test("Clean Up forgets the lists of the removed projects alone; a project added again follows the defaults", () => {
  const after = withoutAssignments(saved, goneProjects(OWN, lists("prj_here"), []));
  assert.deepEqual(after.assignments, { prj_here: ["github"] });
  assert.deepEqual(assignedServices(after, "prj_gone"), ["npm"]);
  // Nothing to forget: the settings as they are, so nothing is written.
  assert.equal(withoutAssignments(after, ["prj_gone"]), after);
});
