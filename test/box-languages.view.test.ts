import { test } from "node:test";
import assert from "node:assert/strict";
import {
  afterLoads,
  asksLanguages,
  lackedOf,
  languageFacts,
  languageLoads,
  languagesHint,
  missingLanguages,
  missingText,
  rowsOfLanguages,
  withLanguages,
  withPicked,
} from "../client/box-languages-view";
import { BOX_TEXTS } from "../client/boxes-texts";
import { dialogShown, forceUpdateDialog, setUpDialog, updateDialog, type NextImage } from "../client/boxes-view";
import { sendDialogWrite, type AfterWrite, type DialogWriteState } from "../client/dialog-write";
import type { Known } from "../client/known";
import type { ListRow } from "../client/list";
import { updateDocument, type Updatable } from "../client/settings-update";
import { boxModeDialog } from "../client/box-mode-view";
import { imageBuildDialog } from "../client/setup-view";
import { LANGUAGES_BUILD_FAILED } from "../shared/box-actions";
import { BOX_LANGUAGES, inOrder, KIT_HOST, LANGUAGES, type BoxLanguage } from "../shared/box-languages";
import type { BoxImageLine } from "../shared/box-image";
import { DEFAULT_BOX_SETTINGS, type BoxSettings } from "../shared/box-settings";
import type { BoxesResult } from "../shared/rpc";
import { drawnIn, mounted, type Drawn } from "./source-code";

/*
 * The languages of the boxes in the app (B53): the row in the boxes' settings, the dialog that chooses them, and the same
 * choice where the box image is built first. What the daemon makes of it: test/box-languages.test.ts and
 * test/box-languages-image.test.ts.
 */

const FILE = "client/box-languages.tsx";
const T = BOX_TEXTS.languages;
const ALL = [...BOX_LANGUAGES];
/** Every choice there is, in the fixed order. */
const CHOICES = ALL.reduce<BoxLanguage[][]>((all, one) => [...all, ...all.map((some) => [...some, one])], [[]]);
const IMAGE: BoxImageLine = { present: true, own: false, askFirst: false, job: null };
const settings = (languages: BoxLanguage[]): BoxSettings => ({ ...DEFAULT_BOX_SETTINGS, languages });
const read = <V>(value: V): Known<V> => ({ state: "read", value });
/** Lets every write that needs no further answer end. */
const settled = () => new Promise((resolve) => setImmediate(resolve));

test("B53: whatever is ticked first, the choice stands in the fixed order, and one that says the same as the saved one changes nothing", () => {
  assert.deepEqual(withPicked(withPicked([], "go"), "typescript"), ["typescript", "go"]);
  assert.deepEqual(withPicked(["typescript", "go"], "typescript"), ["go"]);
  // Saved in the order another app sent it: the same choice all the same.
  const saved = settings(["go", "typescript"]);
  assert.equal(withLanguages(["typescript", "go"])(saved), saved);
  const changed = withLanguages(["python"])(saved);
  assert.deepEqual(changed, { ...saved, languages: ["python"] });
  assert.deepEqual(saved.languages, ["go", "typescript"], "what was saved stays as it is");
});

test("B53: the row says which languages are chosen and names those the box image lacks, and never takes an image not read for one that has them all", () => {
  assert.equal(languagesHint([], []), "None");
  assert.equal(languagesHint(["go", "python"], []), "Python, Go");
  assert.equal(languagesHint(["python", "go"], ["go"]), "Python. Not in the box image: Go.");
  assert.equal(languagesHint(["python", "go"], ["go", "python"]), "Not in the box image: Python, Go");
  assert.equal(languagesHint(["python", "go"], null), "Python, Go. Box image not read.");
  assert.equal(languagesHint(["python", "go"], "reading"), "Python, Go. Checking the box image…");
  // One no longer chosen is not missing, as in an answer from before the save.
  assert.equal(languagesHint(["python"], ["go"]), "Python");
  assert.equal(languagesHint([], null), "None");

  const answer = (image: BoxImageLine | null) => read({ image } as BoxesResult);
  assert.deepEqual(missingLanguages(answer(IMAGE)), []);
  assert.deepEqual(missingLanguages(answer({ ...IMAGE, languagesMissing: ["rust"] })), ["rust"]);
  assert.equal(missingLanguages(answer({ ...IMAGE, languagesMissing: null })), null);
  assert.equal(missingLanguages(answer(null)), null);
  assert.equal(missingLanguages({ state: "failed" }), null);
  assert.equal(missingLanguages({ state: "reading" }), "reading");
});

test("L27: the row of the languages is short, whatever is chosen, missing or not read: at most 80 characters, one thought without its full stop, two each with it", () => {
  for (const chosen of CHOICES)
    for (const missing of [...CHOICES, null, "reading"] as const) {
      const hint = languagesHint(chosen, missing);
      assert.ok(hint.length <= 80, `${hint.length}: ${hint}`);
      const thoughts = hint.split(/[.…](?: |$)/).filter((part) => part !== "").length;
      assert.equal(/[.…]$/.test(hint), thoughts === 2, hint);
    }
});

test("B53: the dialog names every host the ticked languages load from and no other, what they take on the disk and of the memory, and nothing of it while none is ticked", () => {
  assert.deepEqual(languageFacts([]), []);
  assert.deepEqual(languageLoads([]), []);
  assert.deepEqual(languageLoads(null), [T.loadsUnread], "not read is never none");
  const hosts = [...new Set([...ALL.flatMap((one) => LANGUAGES[one].hosts), KIT_HOST])];
  for (const picked of CHOICES.slice(1)) {
    const facts = languageFacts(picked);
    assert.deepEqual(
      facts.map(({ label }) => label),
      ["More disk space", "More downloads", "More memory"],
    );
    const loads = languageLoads(picked);
    assert.deepEqual(loads, [facts[1]]);
    const named = loads[0]!.value.split(/[ ,]+/);
    for (const host of hosts) {
      const loaded = host === KIT_HOST || picked.some((one) => LANGUAGES[one].hosts.includes(host));
      assert.equal(named.filter((one) => one === host).length, loaded ? 1 : 0, `${picked.join()}: ${host}`);
    }
    // All of it at the build: Claude gets its plugins from the image.
    assert.doesNotMatch(loads[0]!.value, /in a box|Claude/);
  }
  const disk = (picked: BoxLanguage[]) => languageFacts(picked)[0]!.value;
  assert.equal(disk(["python", "go"]), "About 710 MB, once for all boxes");
  assert.equal(disk(ALL), "About 3.9 GB, once for all boxes");
  assert.deepEqual(
    rowsOfLanguages().map(({ title, line }) => [title, line]),
    [
      ["TypeScript and JavaScript", "About 54 MB of disk space"],
      ["Python", "About 130 MB of disk space"],
      ["Go", "About 580 MB of disk space"],
      ["Rust", "About 1.8 GB of disk space"],
      ["C#", "About 1.3 GB of disk space"],
    ],
  );
  assert.match(missingText(["rust", "csharp"]), /^Not in the box image: Rust, C#\. .*own Containerfile.*BOX_IMAGE\.$/);
});

test("B53: what the languages load stands right after what the image loads, and in no dialog that loads nothing", () => {
  const { takes, loads, later } = BOX_TEXTS.image;
  const more = languageLoads(["go"]);
  assert.deepEqual(afterLoads([takes, loads, later], more), [takes, loads, ...more, later]);
  assert.deepEqual(afterLoads([takes, loads, later], []), [takes, loads, later]);
  assert.deepEqual(afterLoads([takes, later], more), [takes, later]);
  for (const facts of [BOX_TEXTS.settings.weeklyDialog.facts, BOX_TEXTS.updateAll.facts])
    assert.equal(afterLoads(facts, more).length, facts.length + 1);
  assert.deepEqual(afterLoads(BOX_TEXTS.updateFacts, more), BOX_TEXTS.updateFacts);
});

test("B53: the dialog of the languages goes when the settings can't be read any more, as it would save over what nobody sees", () => {
  const dialog = { kind: "languages" };
  assert.equal(dialogShown(dialog, { clear: null, groups: null, settings: DEFAULT_BOX_SETTINGS }), dialog);
  assert.equal(dialogShown(dialog, { clear: null, groups: null, settings: null }), null);
});

/**
 * The boxes' settings as Paseo's hook hands them, in memory: `saves` holds each document written, `fails` refuses a save,
 * `hold` keeps it open until `let go`, `other` is a save of another app since the last read.
 */
function documentOf(values: BoxSettings, revision = "missing") {
  const saves: BoxSettings[] = [];
  let held: Promise<void> | null = null;
  let release = () => {};
  const world = {
    saves,
    toasts: [] as string[],
    refetched: 0,
    state: "read" as Known<unknown>["state"],
    fails: false,
    stored: { values, revision },
    shown: { values, revision },
    hold: () => void (held = new Promise((resolve) => (release = resolve))),
    letGo: () => release(),
    other: (languages: BoxLanguage[]) =>
      void (world.stored = { values: { ...world.stored.values, languages, idleHours: 0 }, revision: "other" }),
  };
  const document = (): Updatable<BoxSettings> => ({
    status: world.state === "read" ? "ready" : world.state === "reading" ? "loading" : "invalid",
    ...world.shown,
    save: async (next, over) => {
      if (held !== null) await held;
      if (world.fails || over !== world.stored.revision) return false;
      saves.push(next);
      world.stored = { values: next, revision: `r${saves.length}` };
      world.shown = world.stored;
      return true;
    },
    // Each save refused finds another app's before it, so none of the tries waits for a new read.
    reload: async () => {
      if (world.fails) world.stored = { ...world.stored, revision: `${world.stored.revision}+` };
      world.shown = world.stored;
    },
  });
  const useBoxSettings = () => ({
    saved: world.state === "read" ? read(world.shown.values) : { state: world.state },
    update: (change: (saved: BoxSettings) => BoxSettings) => updateDocument(document, change),
  });
  return { world, useBoxSettings };
}

/** What `useLanguageChoice` gives, as the dialogs use it. */
interface Choice {
  picked: readonly BoxLanguage[] | null;
  saved: readonly BoxLanguage[] | null;
  reading: boolean;
  busy: boolean;
  toggle(language: BoxLanguage): void;
  confirm(then?: () => void): void;
}

/** The hook `useLanguageChoice` on a settings document, with the real way a dialog writes; `leave` is *Cancel*. */
function chooser(values: BoxSettings, revision?: string) {
  const { world, useBoxSettings } = documentOf(values, revision);
  const closed: string[] = [];
  const state: DialogWriteState = { busy: false, mounted: true };
  const use = mounted<[() => void], Choice>(FILE, "useLanguageChoice", {
    ...{ useBoxSettings, inOrder, withLanguages, withPicked, BOX_TEXTS, BOXES_KEY: ["boxes"] },
    useToast: () => ({ error: (text: string) => world.toasts.push(text) }),
    useQueryClient: () => ({
      refetchQueries: async () => {
        world.refetched++;
      },
    }),
    useDialogWrite: (close: () => void) => ({
      busy: state.busy,
      send: (write: () => Promise<boolean>, after?: AfterWrite) =>
        void sendDialogWrite(state, () => undefined, close, write, after),
    }),
  });
  const now = () => use(() => closed.push("closed"));
  return { world, now, closed, leave: () => void (state.mounted = false) };
}

test("B53: a choice that is not changed writes nothing and is done all the same, also on a host nothing was ever saved on", async () => {
  for (const [values, revision] of [
    [DEFAULT_BOX_SETTINGS, "missing"],
    [settings(["go", "typescript"]), "r9"],
  ] as const) {
    const { world, now, closed } = chooser(values, revision);
    now().confirm();
    await settled();
    // Ticked and taken back is not changed either.
    now().toggle("rust");
    now().toggle("rust");
    now().confirm();
    await settled();
    assert.deepEqual([world.saves, world.toasts, closed], [[], [], ["closed", "closed"]]);
  }
});

test("B53: a changed choice is saved once in the fixed order, leaves the other settings as they are by then, and the boxes are read again", async () => {
  const { world, now, closed } = chooser(DEFAULT_BOX_SETTINGS);
  now().toggle("go");
  now().toggle("typescript");
  assert.deepEqual([now().picked, now().saved], [["typescript", "go"], []]);
  world.other(["python"]);
  now().confirm();
  await settled();
  assert.deepEqual(world.saves, [{ ...DEFAULT_BOX_SETTINGS, idleHours: 0, languages: ["typescript", "go"] }]);
  assert.deepEqual([closed, world.toasts, world.refetched], [["closed"], [], 1]);
});

test("B53: until something is ticked the dialog follows the saved choice, and confirming it then never writes over another app's", async () => {
  const { world, now } = chooser(settings(["go"]), "r1");
  const opened = now();
  assert.deepEqual(opened.picked, ["go"]);
  world.other(["python"]);
  world.shown = world.stored;
  // Pressed before the dialog is drawn anew.
  opened.confirm();
  await settled();
  assert.deepEqual([world.saves, world.stored.values.languages], [[], ["python"]]);
  assert.deepEqual(now().picked, ["python"]);
});

test("B53: a choice that can't be saved keeps the dialog and its ticks and says so once", async () => {
  const { world, now, closed } = chooser(DEFAULT_BOX_SETTINGS);
  world.fails = true;
  now().toggle("go");
  const built: string[] = [];
  now().confirm(() => built.push("built"));
  await settled();
  assert.deepEqual([world.toasts, closed, built, world.refetched], [[BOX_TEXTS.settings.notSaved], [], [], 0]);
  assert.deepEqual(now().picked, ["go"]);
});

test("B53: while the settings are read or can't be read there is no choice to confirm, and none is shown as empty", () => {
  const { world, now } = chooser(settings(["go"]), "r1");
  for (const state of ["reading", "failed"] as const) {
    world.state = state;
    assert.deepEqual([now().picked, now().saved, now().reading], [null, null, state === "reading"], state);
    const drawn = picker({ ...now() });
    assert.deepEqual(drawnIn(drawn, "List"), []);
    const [said] = drawnIn(drawn, "DialogText");
    assert.equal(said!.props.text, state === "reading" ? BOX_TEXTS.checking : T.unread);
  }
});

/** `LanguagePicker` drawn for `choice`. */
const picker = (choice: Choice) =>
  mounted<[object], Drawn>(FILE, "LanguagePicker", { BOX_TEXTS, rowsOfLanguages })({
    ...{ choice, lines: "strong", theme: { colors: {} } },
  });

test("B53: the picker is one list with a tick per language, and no tick can be pressed while the choice is being saved", () => {
  const pressed: string[] = [];
  const choice = { saved: [], reading: false, toggle: (one: BoxLanguage) => pressed.push(one), confirm: () => {} };
  for (const busy of [false, true]) {
    const [list] = drawnIn(picker({ ...choice, picked: ["go"], busy }), "List");
    const rows = list!.props.rows as ListRow[];
    assert.deepEqual(
      rows.map(({ key, tick }) => [key, tick?.on, tick?.disabled]),
      ALL.map((one) => [one, one === "go", busy]),
    );
    if (!busy) rows[3]!.tick!.onToggle();
  }
  assert.deepEqual(pressed, ["rust"]);
});

test("B53: Choose Languages says what the languages are, when the boxes get them and what the box image lacks, and Save waits until the settings are read", () => {
  const draw = (choice: Partial<Choice>, missing: readonly BoxLanguage[] | null) =>
    mounted<[object], Drawn>(FILE, "LanguagesModal", {
      ...{ BOX_TEXTS, languageFacts, missingText, lackedOf },
      useLanguageChoice: () => ({ picked: [], saved: [], reading: false, busy: false, ...choice }),
    })({ missing, close: () => {}, lines: "strong", theme: { colors: {} } });
  const said = (drawn: Drawn) => drawnIn(drawn, "DialogText").map(({ props }) => [props.text, props.tone]);
  const labels = (drawn: Drawn) =>
    (drawnIn(drawn, "DialogFacts")[0]!.props.facts as Array<{ label: string }>).map(({ label }) => label);
  const none = draw({}, []);
  assert.deepEqual(said(none), [[T.what, undefined]]);
  assert.deepEqual(labels(none), ["Boxes there now", "Codex"]);
  const two = draw({ picked: ["go"], saved: ["go", "rust"] }, ["rust"]);
  assert.deepEqual(said(two)[1], [missingText(["rust"]), "wrong"]);
  assert.deepEqual(labels(two), ["Boxes there now", "Codex", "More disk space", "More downloads", "More memory"]);
  assert.deepEqual(said(draw({ saved: ["go"] }, null)).length, 1, "an image not read lacks nothing for sure");
  const buttons = (drawn: Drawn) => drawnIn(drawn, "DialogButtons")[0]!.props;
  assert.deepEqual([buttons(none).confirm, buttons(none).disabled], ["Save", false]);
  assert.equal(buttons(draw({ picked: null, saved: null }, null)).disabled, true);
});

const FAILED_JOB = { state: "failed", reason: LANGUAGES_BUILD_FAILED, startedAt: "", endedAt: "" } as const;

test("B53: the choice is offered where the box image is built first: until the first agreement, or after a build that failed while there is no image; never on a host that agreed and waits for a new version's", () => {
  assert.equal(asksLanguages({ ...IMAGE, askFirst: true, present: false }), true);
  assert.equal(asksLanguages({ ...IMAGE, askFirst: true }), true);
  assert.equal(asksLanguages({ ...IMAGE, present: false, job: FAILED_JOB }), true);
  // Agreed before, and this version's image is missing or being built: no question.
  assert.equal(asksLanguages({ ...IMAGE, present: false }), false);
  assert.equal(
    asksLanguages({ ...IMAGE, present: false, job: { ...FAILED_JOB, state: "running", reason: null } }),
    false,
  );
  // A finished image, also where only the build anew failed; and what Podman didn't say, or nobody read, asks nothing.
  assert.equal(asksLanguages(IMAGE), false);
  assert.equal(asksLanguages({ ...IMAGE, job: FAILED_JOB }), false);
  assert.equal(asksLanguages({ ...IMAGE, present: null, job: FAILED_JOB }), false);
  assert.equal(asksLanguages(null), false);
});

/** What `useBuildLanguages` gives a dialog that builds the image. */
interface BuildLanguages {
  picker: Choice | null;
  loads: Array<{ label: string; value: string }>;
  unread: boolean;
  busy: boolean;
  confirm(build: () => void): void;
}

/** The hook `useBuildLanguages` over `chooser`: the dialog of an image as the boxes answer has it. */
function builder(values: BoxSettings, image: BoxImageLine | null = { ...IMAGE, present: false, askFirst: true }) {
  const { world, now: choose, closed, leave } = chooser(values);
  const did: string[] = [];
  const use = mounted<[BoxImageLine | null, () => void], BuildLanguages>(FILE, "useBuildLanguages", {
    ...{ asksLanguages, languageLoads, useLanguageChoice: choose },
  });
  const now = (line = image) => use(line, () => did.push("closed"));
  return { world, now, leave, closed, did, build: () => void did.push(`build after ${world.saves.length} saves`) };
}

test("B53: the dialog that builds the image first saves the choice, then sends one build; a save that fails, or Cancel while it runs, sends none", async () => {
  const good = builder(DEFAULT_BOX_SETTINGS);
  good.now().picker!.toggle("go");
  good.now().confirm(good.build);
  good.now().confirm(good.build);
  await settled();
  assert.deepEqual([good.did, good.closed], [["build after 1 saves"], ["closed"]]);
  assert.deepEqual(good.world.stored.values.languages, ["go"]);

  const bad = builder(DEFAULT_BOX_SETTINGS);
  bad.world.fails = true;
  bad.now().picker!.toggle("go");
  bad.now().confirm(bad.build);
  await settled();
  assert.deepEqual([bad.did, bad.closed, bad.world.toasts], [[], [], [BOX_TEXTS.settings.notSaved]]);

  const cancelled = builder(DEFAULT_BOX_SETTINGS);
  cancelled.now().picker!.toggle("go");
  cancelled.world.hold();
  cancelled.now().confirm(cancelled.build);
  cancelled.leave();
  cancelled.world.letGo();
  await settled();
  assert.deepEqual([cancelled.world.saves.length, cancelled.did], [1, []], "saved perhaps, never built");
});

test("B53: with nothing ticked on a host nothing was ever saved on, nothing is written and the build starts", async () => {
  const { world, now, did, build } = builder(DEFAULT_BOX_SETTINGS);
  assert.deepEqual([now().unread, now().loads], [false, []]);
  now().confirm(build);
  await settled();
  assert.deepEqual([world.saves, did], [[], ["build after 0 saves"]]);
});

test("B53: settings that can't be read hold the build back only where the choice is offered; elsewhere it starts at once and the dialog says what the saved languages load", async () => {
  const first = builder(settings(["go"]));
  first.world.state = "failed";
  assert.deepEqual([first.now().unread, first.now().loads], [true, []]);
  const later = builder(settings(["go"]), IMAGE);
  assert.deepEqual([later.now().picker, later.now().unread], [null, false]);
  assert.deepEqual(later.now().loads, languageLoads(["go"]));
  for (const state of ["reading", "failed"] as const) {
    later.world.state = state;
    assert.deepEqual([later.now().unread, later.now().loads], [false, [T.loadsUnread]], state);
  }
  later.now().confirm(later.build);
  assert.deepEqual([later.did, later.world.saves], [["closed", "build after 0 saves"], []]);
});

test("B38 B53: Update and Update All name what the chosen languages load, and while the settings aren't read that this isn't known", () => {
  for (const name of ["web", null])
    for (const [saved, loads] of [
      [settings(["go"]), languageLoads(["go"])],
      [settings([]), []],
      [null, [T.loadsUnread]],
    ] as const) {
      const drawn = mounted<[object], Drawn>("client/box-work.tsx", "UpdateModal", {
        ...{ afterLoads, languageLoads, updateDialog, AskUpdateModal: "AskUpdateModal" },
      })({ name, settings: saved, theme: {}, close: () => {}, ask: () => {} });
      const { facts } = drawn.props.dialog as { facts: unknown };
      assert.deepEqual(facts, afterLoads(updateDialog(name).facts, loads));
    }
});

test("B53: while the boxes' settings are invalid, Update, Force Update, Update All and Set Up Again say that no new image is built and the boxes are made anew from the last one, and promise nothing of a build", () => {
  const forced = (image?: NextImage) => forceUpdateDialog("web", { state: "failed" }, 0, image);
  for (const dialog of [
    updateDialog(null, "last"),
    setUpDialog("web", "last")!,
    updateDialog("web", "last"),
    forced("last"),
  ]) {
    assert.match(dialog.text, /(^|\. )The boxes' settings can't be read, so no new box image is built/);
    assert.match(dialog.text, /set up fresh from the last one\./);
    const said = [dialog.text, ...dialog.facts.map(({ value }) => value)].join(" ");
    assert.doesNotMatch(said, /current tools|minutes|internet|GB/, dialog.title);
    assert.match(said, /reload or reset them at the end of the Boxes tab/);
    // Nothing is loaded, so nothing is said of what the languages load either.
    assert.deepEqual(afterLoads(dialog.facts, languageLoads(null)), dialog.facts);
  }
  // What the press does, and what stays and goes, is the same.
  const [all, allUnread, one, oneUnread] = [
    updateDialog(null),
    updateDialog(null, "last"),
    setUpDialog("web")!,
    setUpDialog("web", "last")!,
  ];
  assert.deepEqual([allUnread.title, allUnread.confirm, allUnread.input], [all.title, all.confirm, all.input]);
  assert.deepEqual([oneUnread.title, oneUnread.confirm, oneUnread.request], [one.title, one.confirm, one.request]);
  assert.deepEqual(allUnread.facts.slice(-2), all.facts.slice(-2));
  assert.deepEqual(oneUnread.facts.slice(-2), one.facts.slice(-2));
  for (const [read, unread] of [
    [updateDialog("web"), updateDialog("web", "last")],
    [forced(), forced("last")],
  ] as const) {
    assert.deepEqual([unread.title, unread.confirm, unread.input], [read.title, read.confirm, read.input]);
    assert.deepEqual(unread.facts.slice(-2), read.facts.slice(-2));
  }
  // What a force ends is said first all the same.
  assert.match(
    forced("last").text,
    /^Everything that runs in the box ends, also an agent in the middle of its work\. /,
  );
  assert.deepEqual(forced("last").facts[0], forced().facts[0]);
});

test("B53: after a failed read of the boxes' settings, Update, Force Update, Update All and Set Up Again say what a new image hangs on, and offer no reset", () => {
  const all = (image?: NextImage) => [
    updateDialog(null, image),
    updateDialog("web", image),
    forceUpdateDialog("web", { state: "failed" }, 0, image),
    setUpDialog("web", image)!,
  ];
  const read = all();
  for (const [i, dialog] of all("unsure").entries()) {
    // Neither that one is built nor that none is.
    assert.match(dialog.text, /from a new box image, or from the last one where none is built\./);
    assert.match(dialog.facts.find(({ label }) => label === "Takes")!.value, /^Seconds.* where a new image is built/);
    const more = dialog.facts.filter(({ label }) => read[i]!.facts.every((fact) => fact.label !== label));
    assert.deepEqual(
      more.map(({ label }) => label),
      ["New image"],
      dialog.title,
    );
    assert.match(more[0]!.value, /^Only if Paseo can read the boxes' settings, which the app couldn't\. Reload them /);
    assert.doesNotMatch([dialog.text, ...dialog.facts.map(({ value }) => value)].join(" "), /current tools|reset/);
    const rest = ({ title, confirm, facts }: typeof dialog) => [title, confirm, facts.slice(-2)];
    assert.deepEqual(rest(dialog), rest(read[i]!));
  }
});

test("B53: a choice once offered stays in its dialog, whatever a later read of the boxes says", () => {
  const { now } = builder(DEFAULT_BOX_SETTINGS);
  now().picker!.toggle("rust");
  for (const line of [IMAGE, null]) assert.deepEqual(now(line).picker?.picked, ["rust"]);
});

test("B53: the build dialog and box mode's say first what they do, with what the saved languages load, then offer the languages with what those ticked mean, and wait with them", () => {
  const sent: string[] = [];
  const more = languageLoads(["go"]);
  for (const [file, name, given, dialog] of [
    ["client/box-work.tsx", "ImageModal", { build: () => sent.push("build") }, imageBuildDialog()],
    ["client/box-mode-screen.tsx", "SetUpModal", { unit: null, setUp: () => sent.push("setUp") }, boxModeDialog(null)],
  ] as const) {
    const image = { ...IMAGE, askFirst: true };
    for (const unread of [false, true]) {
      const languages = { picker: {}, loads: more, unread, busy: false, confirm: (build: () => void) => build() };
      const drawn = mounted<[object], Drawn>(file, name, {
        ...{ afterLoads, imageBuildDialog, boxModeDialog, BOX_TEXTS },
        useBuildLanguages: (line: unknown) => (assert.equal(line, image), languages),
      })({ ...given, image, close: () => {}, theme: { colors: {} }, lines: "strong" });
      const [offer] = drawnIn(drawn, "LanguageOffer");
      const order = drawn.children.map(({ tag }) => tag);
      assert.ok(order.indexOf("DialogFacts") < order.indexOf("LanguageOffer"), name);
      assert.equal(offer!.props.languages, languages, name);
      const facts = drawnIn(drawn, "DialogFacts")[0]!.props.facts as typeof dialog.facts;
      assert.deepEqual(facts, afterLoads(dialog.facts, more));
      const buttons = drawnIn(drawn, "DialogButtons")[0]!.props;
      assert.equal(buttons.disabled, unread);
      if (!unread) (buttons.onConfirm as () => void)();
    }
  }
  assert.deepEqual(sent, ["build", "setUp"]);
  const offer = (picker: object | null) =>
    mounted<[object], Drawn | null>(FILE, "LanguageOffer", { BOX_TEXTS, languageFacts, SPACE: {} })({
      ...{ languages: { picker }, lines: "strong", theme: {} },
    });
  assert.equal(offer(null), null);
  const drawn = offer({ picked: ["go"] })!;
  assert.equal(drawnIn(drawn, "LanguagePicker").length, 1);
  assert.deepEqual(drawnIn(drawn, "DialogFacts")[0]!.props.facts, languageFacts(["go"]));
});
