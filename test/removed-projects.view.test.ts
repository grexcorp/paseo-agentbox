// The Agent Vault tab's row for projects Paseo no longer has (client/removed-projects.ts) and what Clean Up forgets.
import { test } from "node:test";
import assert from "node:assert/strict";
import { removedProjects, removedProjectsView } from "../client/removed-projects";
import { assignedServices, DEFAULT_SETTINGS, withoutAssignments, type Settings } from "../shared/settings";

const saved: Settings = {
  ...DEFAULT_SETTINGS,
  defaultServices: ["npm"],
  assignments: { prj_here: ["github"], prj_gone: ["bundle:design", "github"], prj_old: [] },
};
const HERE = new Set(["prj_here", "prj_new"]);

test("removed projects: those with a list of their own that Paseo no longer has; none while Paseo lists no project at all, as it may still be reading them", () => {
  assert.deepEqual(removedProjects(saved, HERE), ["prj_gone", "prj_old"]);
  assert.deepEqual(removedProjects(saved, new Set()), []);
  assert.deepEqual(removedProjects(DEFAULT_SETTINGS, HERE), []);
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
  const after = withoutAssignments(saved, removedProjects(saved, HERE));
  assert.deepEqual(after.assignments, { prj_here: ["github"] });
  assert.deepEqual(assignedServices(after, "prj_gone"), ["npm"]);
  // Nothing to forget: the settings as they are, so nothing is written.
  assert.equal(withoutAssignments(after, ["prj_gone"]), after);
});
