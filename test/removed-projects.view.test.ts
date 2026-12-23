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

test("one row for all removed projects; Clean Up asks first and names all that is forgotten, projects with the same services together", () => {
  const lists: Record<string, string[]> = {
    prj_gone: ["bundle:design", "github"],
    prj_twin: ["github", "bundle:design"],
    prj_last: ["npm"],
  };
  const held: Settings = { ...saved, assignments: { ...saved.assignments, ...lists } };
  assert.deepEqual(removedProjectsView(held, Object.keys(lists)), {
    label: "3 deleted projects still have services",
    hint: "Nothing uses their services any more",
    dialog: {
      open: "Clean Up…",
      title: "Clean Up the Deleted Projects?",
      text: ["The services chosen for them are forgotten. A project you add again gets the defaults."],
      items: ["2 projects: bundle design, github", "1 project: npm"],
      confirm: "Clean Up",
      working: "Cleaning Up…",
    },
  });
  const one = removedProjectsView(held, ["prj_gone"]);
  assert.deepEqual(
    [one.label, one.hint, one.dialog.title, one.dialog.text, one.dialog.items],
    [
      "1 deleted project still has services",
      "Nothing uses them any more",
      "Clean Up the Deleted Project?",
      ["The services chosen for it are forgotten. A project you add again gets the defaults."],
      ["1 project: bundle design, github"],
    ],
  );
  // One whose own list is empty has no services: the row says only what is so.
  const none = removedProjectsView(saved, ["prj_gone", "prj_old"]);
  assert.deepEqual(
    [none.label, none.hint, none.dialog.items],
    [
      "2 deleted projects are still saved here",
      "Nothing uses what was chosen for them any more",
      ["1 project: bundle design, github", "1 project: no services"],
    ],
  );
  const alone = removedProjectsView(saved, ["prj_old"]);
  assert.deepEqual(
    [alone.label, alone.hint],
    ["1 deleted project is still saved here", "Nothing uses what was chosen for it any more"],
  );
  // However many there are, none goes that the question does not name.
  const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`prj_${i}`, [`service-${i % 12}`]]));
  const all = removedProjectsView({ ...saved, assignments: many }, Object.keys(many));
  assert.equal(all.dialog.items?.length, 12);
  assert.deepEqual(all.dialog.items?.slice(5, 7), ["3 projects: service-5", "2 projects: service-6"]);
  // A deleted project has no name left, and its ID says nothing to a reader.
  for (const view of [one, none, all]) assert.doesNotMatch(JSON.stringify(view), /prj_/);
});

test("Clean Up forgets the lists of the removed projects alone; a project added again follows the defaults", () => {
  const after = withoutAssignments(saved, goneProjects(OWN, lists("prj_here"), []));
  assert.deepEqual(after.assignments, { prj_here: ["github"] });
  assert.deepEqual(assignedServices(after, "prj_gone"), ["npm"]);
  // Nothing to forget: the settings as they are, so nothing is written.
  assert.equal(withoutAssignments(after, ["prj_gone"]), after);
});
