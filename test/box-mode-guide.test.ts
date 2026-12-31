// The *Box mode* screen's view model (client/box-mode-view.ts, invariant BM44): where the setup stands comes from the box
// mode line alone, each of its reasons at one place; the commands are made of what the daemon named, never of more.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  boxModeDialog,
  boxModeGuide,
  boxModeRow,
  chooseView,
  foldersDialog,
  foldersFilled,
  GUIDE_PLACES,
  settingUpNow,
  turnOffDialog,
  type BoxModeReason,
  type GuideState,
} from "../client/box-mode-view";
import { BOX_MODE_TEXTS } from "../client/box-mode-texts";
import { BOX_TEXTS } from "../client/boxes-texts";
import type { Known } from "../client/known";
import { GUARD_OFF_COMMAND, GUARD_ON_COMMAND, type BoxModePlace, type FolderState } from "../shared/box-mode-commands";
import type { SetupResult } from "../shared/rpc";
import {
  BOX_MODE_OFFERED,
  PROFILE_FILES,
  SETUP_SENTENCES,
  type SetupLine,
  type SetupReason,
} from "../shared/setup-checklist";

const REASONS = Object.keys(GUIDE_PLACES) as BoxModeReason[];
const STEPS = ["folders", "give", "ready", "setUp", "guard"];

const PLACE: BoxModePlace = {
  unit: "paseo.service",
  home: "/home/u",
  paseoHome: "/home/u/.paseo",
  roots: ["/home/u/projects", "/home/u/worktrees"],
  boxHomes: "/home/u/box-homes",
  worktrees: "/home/u/worktrees",
  states: [],
  left: { guard: false, service: false },
};
/** `place` with each named folder in `state`, but those in `other`. */
const inState = (place: BoxModePlace, state: FolderState | null, other: Record<string, FolderState | null> = {}) => ({
  ...place,
  states: [...place.roots, place.boxHomes!].map((path) => ({ path, state: path in other ? other[path]! : state })),
});
const read = <T>(value: T): Known<T> => ({ state: "read", value });
const IDLE: GuideState = { sent: false, copiedAt: null };
const checksOf = (reason: BoxModeReason, more: Partial<SetupLine> = {}): Known<SetupResult> =>
  read({
    lines: [
      { check: "podman", light: "green", reason: "podmanReady", closes: false },
      { check: "boxMode", light: "yellow", reason, closes: false, ...more },
    ],
  });
const guideOf = (
  reason: BoxModeReason,
  {
    line = {},
    place = PLACE,
    state = IDLE,
  }: { line?: Partial<SetupLine>; place?: BoxModePlace | null; state?: GuideState } = {},
) => boxModeGuide(checksOf(reason, line), read(place), state)!;
/** The row of the step to do now. */
const now = (guide: ReturnType<typeof guideOf>) =>
  guide.rows.find((row) => row.tone !== "success" && row.tone !== null)!;

test("BM44: every reason of the box mode line has one place in the guide, with those before it done and those after it waiting", () => {
  const all = Object.keys(SETUP_SENTENCES).filter((reason) => reason.startsWith("boxMode"));
  assert.deepEqual(REASONS.filter((reason) => reason !== "programRefused").sort(), all.sort());
  for (const reason of REASONS) {
    const guide = guideOf(reason);
    const at = STEPS.indexOf(GUIDE_PLACES[reason]);
    if (at < 0) {
      assert.equal(guide.rows.length, 1, reason);
      continue;
    }
    assert.deepEqual(
      guide.rows.map((row) => [row.key, row.tone === "success" ? "done" : row.tone === null ? "later" : "now"]),
      STEPS.map((step, i) => [step, i < at ? "done" : i === at ? "now" : "later"]),
      reason,
    );
    assert.equal(guide.title, `Set up · ${5 - at} ${at === 4 ? "step" : "steps"} left`);
    assert.equal(guide.fresh, at === 0, reason);
    for (const row of guide.rows) if (row.key !== STEPS[at]) assert.equal(row.button, null, `${reason}: ${row.key}`);
  }
});

test("BM44: the setup itself is offered exactly while the daemon offers it, and not while it runs", () => {
  for (const reason of REASONS) {
    const press = guideOf(reason).rows.map((row) => row.button?.does.kind === "setUp" && !row.button.disabled);
    assert.equal(press.includes(true), BOX_MODE_OFFERED.includes(reason), reason);
  }
  const { rows, next } = guideOf("boxModeOff", { state: { ...IDLE, sent: true } });
  for (const row of [rows[3]!, guideOf("boxModeSettingUp").rows[3]!])
    assert.deepEqual([row.line.state?.word, row.button?.disabled], ["Setting up…", true]);
  assert.equal(next, null);
  assert.deepEqual([settingUpNow(checksOf("boxModeSettingUp")), settingUpNow(checksOf("boxModeOff"))], [true, false]);
});

test("BM44: each step has its command, and without what the daemon must name there is none", () => {
  const does = (guide: ReturnType<typeof guideOf>) => now(guide).button?.does;
  assert.deepEqual(does(guideOf("boxModeNoRoots")), { kind: "choose" });
  assert.deepEqual(does(guideOf("boxModeFoldersYours")), { kind: "give" });
  for (const profile of PROFILE_FILES)
    assert.deepEqual(does(guideOf("boxModeNoCliPath", { line: { profile } })), {
      kind: "copy",
      text: `(umask go-w; { echo; echo 'export PATH="$HOME/.local/lib/paseo-box/cli:$PATH"'; } >> ~/${profile})`,
    });
  assert.deepEqual(does(guideOf("boxModeSetupStuck", { line: { light: "red" } })), {
    kind: "turnOff",
  });
  assert.equal(does(guideOf("boxModeFoldersUnknown"))?.kind, "again");
  assert.deepEqual(
    now(guideOf("boxModeFoldersUnknown")).more?.buttons.map((button) => button.does.kind),
    ["choose"],
    "one that never can be read is chosen anew",
  );
  // What setup.sh refused may be the folders: they can be chosen anew from there.
  const refused = (place: BoxModePlace | null) =>
    now(guideOf("boxModeSetupRefused", { place })).more?.buttons.map((button) => button.does.kind);
  assert.deepEqual([refused(PLACE), refused({ ...PLACE, unit: null }), refused(null)], [["choose"], [], []]);
  // In box mode the daemon names nothing (`place` null), and the guard's command needs nothing.
  assert.deepEqual(does(guideOf("boxModeNoNetGuard", { place: null })), { kind: "copy", text: GUARD_ON_COMMAND });
  assert.equal(does(guideOf("boxModeNetGuardUnknown", { place: null }))?.kind, "again");
  for (const reason of ["boxModeSetUpAlready", "boxModeNoCliPathUnit"] as const)
    assert.equal(does(guideOf(reason))?.kind, "docs", reason);
  assert.match(now(guideOf("boxModeNoCliPathUnit")).more?.notes[0] ?? "", /Put %h\/\.local\/lib\/paseo-box\/cli first/);
  assert.deepEqual(now(guideOf("boxModeFailed")).more?.notes, [
    "On this computer, journalctl --user -u agentbox-box-mode-setup.service says why.",
  ]);
  for (const place of [null, { ...PLACE, home: null }, { ...PLACE, paseoHome: null }])
    for (const reason of ["boxModeNoRoots", "boxModeFoldersYours"] as const)
      assert.equal(does(guideOf(reason, { place }))?.kind, "docs", reason);
  assert.equal(does(guideOf("boxModeNoRoots", { place: { ...PLACE, unit: null } }))?.kind, "docs");
});

test("BM44: folders in the service that are never a box's get no command, and the step says which", () => {
  const place = { ...PLACE, roots: ["/home/u/projects", "/home/u/.config", "/home/u"] };
  const row = now(guideOf("boxModeFoldersYours", { place }));
  assert.equal(row.button?.does.kind, "choose");
  assert.match(row.more?.notes[0] ?? "", /^\/home\/u\/\.config, \/home\/u holds /);
  for (const kind of ["give", "takeBack"] as const)
    assert.doesNotMatch(foldersDialog(kind, place)!.command, /\.config|\/home\/u( |$)/);
});

test("BM44: a folder of another user or behind a link gets no command, and the step says which", () => {
  for (const state of ["others", "link"] as const) {
    const place = inState(PLACE, "yours", { "/home/u/projects": state });
    const row = now(guideOf("boxModeFoldersOthers", { place }));
    assert.equal(row.button?.does.kind, "choose");
    assert.match(row.more?.notes[0] ?? "", /^\/home\/u\/projects belongs /);
    assert.doesNotMatch(foldersDialog("give", place)!.command, /\/home\/u\/projects/);
  }
});

test("BM44: what the setup itself said stands in its opened step alone", () => {
  const said = "Box mode setup: a sentence with /home/user/secret in it; nothing was changed.";
  for (const reason of ["boxModeSetupRefused", "boxModeSetupPutBack", "boxModeSetupStuck"] as const) {
    const guide = guideOf(reason, { line: { said } });
    const { more, ...row } = now(guide);
    assert.deepEqual(more?.notes.at(-1), said, reason);
    assert.ok(!JSON.stringify([row, guide.rows.filter(({ key }) => key !== "setUp")]).includes("secret"), reason);
    // Without its words nothing announces them.
    const silent = now(guideOf(reason)).more?.notes;
    assert.deepEqual(silent?.length, 1, reason);
    assert.match(silent?.[0] ?? "", /says why\.$/);
  }
});

test("BM44: a computer that can't run box mode, or a Paseo it can't be set up for, gets no step but the reason, with the variable it is about", () => {
  const cannot = guideOf("boxModeLandlock", { line: { light: "red" } }).rows[0]!;
  assert.deepEqual(
    [cannot.tone, cannot.title, cannot.button, cannot.more?.notes],
    ["danger", "This computer can't run box mode", null, [SETUP_SENTENCES.boxModeLandlock]],
  );
  const program = guideOf("programRefused").rows[0]!;
  assert.equal(
    program.title,
    "Box mode can't be set up from here",
    "a program that isn't safe to start can be put right",
  );
  const variable = guideOf("boxModeOwnFileRefused", { line: { variable: "AGENTBOX_BOX_CLAUDE_SETTINGS" } }).rows[0]!;
  assert.match(variable.more?.notes[0] ?? "", /Variable: AGENTBOX_BOX_CLAUDE_SETTINGS\.$/);
});

test("BM44: the way back offers only setup.sh off while box mode's setup is there, and after it what it left", () => {
  const all = { ...PLACE, left: { guard: true, service: true } };
  const given = inState(all, "yours", { "/home/u/projects": "boxes" });
  const back = (reason: BoxModeReason, place: BoxModePlace | null) =>
    guideOf(reason, { place }).back.map((row) => [row.key, row.button?.does.kind]);
  for (const reason of ["boxModeOn", "boxModeHostFilesOld", "boxModeNoNetGuard", "boxModeRefusedNoBoxHomes"] as const)
    assert.deepEqual(back(reason, null), [["off", "turnOff"]], reason);
  assert.deepEqual(back("boxModeSetUpAlready", all), [["off", "turnOff"]]);
  // The service names the folders to take back, so its lines go only once none is the boxes' any more.
  assert.deepEqual(back("boxModeOff", given), [
    ["guard", "copy"],
    ["folders", "takeBack"],
  ]);
  const taken = inState(all, "yours");
  assert.deepEqual(back("boxModeFoldersYours", taken), [
    ["guard", "copy"],
    ["service", "copy"],
  ]);
  // One given by hand that the guide never would give is taken back all the same.
  const hidden = inState({ ...all, roots: ["/home/u/.boxes"] }, "yours", { "/home/u/.boxes": "boxes" });
  assert.deepEqual(back("boxModeOff", hidden), [
    ["guard", "copy"],
    ["folders", "takeBack"],
  ]);
  assert.match(foldersDialog("takeBack", hidden)!.command, /\/home\/u\/\.boxes/);
  assert.deepEqual(back("boxModeFoldersUnknown", inState(all, null)), [["guard", "copy"]]);
  assert.deepEqual(back("boxModeSetupStuck", given), [], "its step is the way back");
  assert.deepEqual(back("boxModeNoRoots", PLACE), []);
  assert.deepEqual(back("boxModeSettingUp", all), []);
  const [guard, service] = guideOf("boxModeFoldersYours", { place: taken }).back;
  assert.deepEqual(guard?.button?.does, { kind: "copy", text: GUARD_OFF_COMMAND });
  assert.match(JSON.stringify(service?.button?.does), /paseo\.service/);
  assert.equal(turnOffDialog().command, "~/.local/lib/paseo-box/box-mode/setup.sh off");
});

test("BM44: once a command was copied its step says so until the state changes", () => {
  const state: GuideState = { ...IDLE, copiedAt: guideOf("boxModeFoldersYours").at };
  assert.equal(now(guideOf("boxModeFoldersYours", { state })).line.text, BOX_MODE_TEXTS.copied);
  // Other folders are another state, though the step is the same.
  const place = { ...PLACE, roots: ["/srv/other"] };
  assert.notEqual(now(guideOf("boxModeFoldersYours", { place, state })).line.text, BOX_MODE_TEXTS.copied);
  assert.notEqual(now(guideOf("boxModeOff", { state })).line.text, BOX_MODE_TEXTS.copied);
});

test("BM44: checks or folders that can't be read are said, never taken for a step", () => {
  const failed = { state: "failed" } as const;
  for (const guide of [
    boxModeGuide(failed, { state: "reading" }, IDLE),
    boxModeGuide(checksOf("boxModeOff"), failed, IDLE),
    boxModeGuide(read({ lines: [] }), read(PLACE), IDLE),
  ])
    assert.deepEqual(
      guide?.rows.map((row) => [row.key, row.tone, row.button?.does.kind]),
      [["unread", "danger", "again"]],
    );
  assert.equal(boxModeGuide({ state: "reading" }, read(PLACE), IDLE), null);
  assert.equal(boxModeGuide(checksOf("boxModeOff"), { state: "reading" }, IDLE), null);
});

test("BM44: the form starts with the folders the service names, else those the app's projects lie in, never the home itself", () => {
  const projects = [
    { id: "a", title: "Shop", rootPath: "/home/u/code/shop" },
    { id: "b", title: "Blog", rootPath: "/home/u/code/blog" },
    { id: "c", title: "Notes", rootPath: "/home/u/notes" },
    { id: "d", title: "Site", rootPath: "/data/web/site" },
  ];
  const none = { ...PLACE, roots: [], boxHomes: null, worktrees: null };
  assert.deepEqual(foldersFilled(none, projects), {
    projects: "/home/u/code, /data/web",
    worktrees: "/home/u/worktrees",
    boxHomes: "/home/u/box-homes",
  });
  assert.equal(foldersFilled(PLACE, projects).projects, "/home/u/projects");
  const several = { ...PLACE, roots: ["/srv/a", "/srv/b", "/home/u/worktrees", "/home/u/box-homes"] };
  assert.equal(foldersFilled(several, projects).projects, "/srv/a, /srv/b", "several stay");

  const typed = foldersFilled(none, projects);
  const view = chooseView(typed, none, projects);
  assert.deepEqual(view.wrong, { projects: null, worktrees: null, boxHomes: null });
  assert.match(view.command ?? "", /^mkdir -p \/home\/u\/code \/data\/web \/home\/u\/worktrees \/home\/u\/box-homes /);
  assert.equal(view.facts.at(-1)?.value, "No box for projects not inside these folders: Notes");
  const wrong = chooseView({ projects: "/home/u", worktrees: "", boxHomes: "/home/u/code/x y" }, none, projects);
  const { problems } = BOX_MODE_TEXTS.choose;
  assert.deepEqual(wrong.wrong, { projects: problems.home, worktrees: problems.missing, boxHomes: problems.path });
  assert.equal(wrong.command, null);
});

test("BM44: a project itself, or folders that leave out one the boxes have, get no command", () => {
  const { problems } = BOX_MODE_TEXTS.choose;
  const projects = [{ id: "a", title: "Shop", rootPath: "/home/u/code/shop" }];
  const typed = { projects: "/home/u/code", worktrees: "/home/u/worktrees", boxHomes: "/home/u/box-homes" };
  const lone = chooseView({ ...typed, projects: "/home/u/code/shop" }, PLACE, projects);
  assert.deepEqual([lone.wrong.projects, lone.command], [problems.project, null]);
  // The home or the folder of all projects open as a project too: no reason to refuse what holds the others.
  for (const open of ["/home/u", "/home/u/code"]) {
    const more = [...projects, { id: "b", title: "All", rootPath: open }];
    const view = chooseView(typed, PLACE, more);
    assert.notEqual(view.command, null, open);
    // It gets no box itself, as one has its project inside a data root.
    assert.match(view.facts.at(-1)?.value ?? "", /: All$/);
  }
  const given = inState(PLACE, "yours", { "/home/u/projects": "boxes" });
  const left = chooseView(typed, given, projects);
  assert.deepEqual([left.wrong.projects, left.command], [problems.given("/home/u/projects"), null]);
  for (const kept of ["/home/u/code, /home/u/projects", "/home/u/projects"])
    assert.notEqual(chooseView({ ...typed, projects: kept }, given, projects).command, null, kept);
  const homes = inState(PLACE, "yours", { "/home/u/box-homes": "boxes" });
  const moved = chooseView({ ...typed, boxHomes: "/srv/box-homes" }, homes, projects);
  assert.deepEqual([moved.wrong.boxHomes, moved.wrong.projects], [problems.given("/home/u/box-homes"), null]);
});

test("BM44: the row in the Boxes tab says how far the setup is", () => {
  const { row } = BOX_MODE_TEXTS;
  const said = (reason: BoxModeReason) => boxModeRow(checksOf(reason));
  assert.deepEqual(said("boxModeNoRoots"), { text: row.off });
  assert.deepEqual(said("boxModeOff"), { text: "Setup begun, 3 of 5 steps done" });
  assert.deepEqual(said("boxModeNoNetGuard"), { text: "Setup begun, 4 of 5 steps done" });
  assert.deepEqual(said("boxModeSettingUp").state?.word, "Setting up…");
  assert.deepEqual([said("boxModeOn"), said("boxModeHostFilesOld")], [{ text: row.on }, { text: row.old }]);
  assert.deepEqual([said("boxModeSeccomp"), said("boxModeNoUnit")], [{ text: row.cannot }, { text: row.notHere }]);
  assert.deepEqual(
    [said("boxModeSetupStuck"), said("boxModeSetUpAlready")],
    [{ text: row.stuck }, { text: row.outside }],
  );
  for (const text of Object.values(row)) if (typeof text === "string") assert.ok(text.length <= 80, text);
  assert.deepEqual(boxModeRow({ state: "failed" }), { text: row.failed });
});

test("the dialog of box mode's setup says what box mode is, that it runs only Claude and Codex, that Paseo restarts, the service it stops and where the way back is", () => {
  const B = BOX_MODE_TEXTS.setUp;
  const dialog = boxModeDialog("paseo.service");
  assert.deepEqual([dialog.title, dialog.text, dialog.confirm], [B.title, B.what, B.confirm]);
  assert.match(B.what, /restarts Paseo, and the app connects again/);
  assert.deepEqual(dialog.facts, [
    B.ends,
    B.providers,
    B.folder,
    B.image,
    BOX_TEXTS.image.loads,
    BOX_TEXTS.image.later,
    B.stops("paseo.service"),
    B.guard,
    B.fails,
    B.back,
  ]);
  assert.match(B.ends.value, /^Agents and terminals end/);
  assert.match(B.providers.value, /^Only Claude and Codex; the setup turns every other one off/);
  assert.match(B.fails.value, /everything is put back/);
  assert.match(B.stops("pm2-u.service").value, /stops and turns off pm2-u\.service/);
  // Without a name on the line, no fact names a unit.
  const without = boxModeDialog(null).facts;
  assert.ok(!without.some((f) => f.label === "Paseo's service") && without.length === dialog.facts.length - 1);
});

test("BM44: a row's title has at most 40 characters and its quiet line at most 80, and each dialog says what happens in at most two sentences", () => {
  const all = { ...PLACE, left: { guard: true, service: true } };
  const guides = REASONS.flatMap((reason) => [
    guideOf(reason, { place: all }),
    guideOf(reason, { place: null, state: { sent: false, copiedAt: guideOf(reason, { place: null }).at } }),
  ]);
  for (const { title, line } of guides.flatMap(({ rows, back }) => [...rows, ...back])) {
    assert.ok(title.length <= 40, title);
    assert.ok((line.text ?? "").length <= 80 && !/\.$/.test(line.text ?? ""), line.text ?? "");
  }
  const dialogs = [
    boxModeDialog("x.service"),
    turnOffDialog(),
    foldersDialog("give", PLACE)!,
    foldersDialog("takeBack", PLACE)!,
  ];
  for (const { text } of [...dialogs, { text: BOX_MODE_TEXTS.choose.what }]) {
    const count = text.match(/[.!?](?=\s|$)/g)?.length ?? 0;
    assert.ok(count >= 1 && count <= 2, `${count}: ${text}`);
  }
});
