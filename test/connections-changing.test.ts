import { test } from "node:test";
import assert from "node:assert/strict";
import { keptOn, projectWrite } from "../client/box-kept";
import { deciding, partOf, type Connection } from "../client/connections-change";
import type { Changing } from "../client/connections-changing";
import { choiceView } from "../client/connections-choice";
import { connectionsModel } from "../client/connections-model";
import { CONNECTION_TEXTS } from "../client/connections-texts";
import { tracked } from "../client/connections-undo";
import type { ListRow } from "../client/list";
import { phaseWorded } from "../client/sb-phase";
import { SETTINGS_TEXTS, updateChanged, updateDocument, type Updatable } from "../client/settings-update";
import { LIST_TEXTS } from "../client/ui-texts";
import { claudeSettingsSchema, type ClaudeSettings } from "../shared/claude-settings";
import { statusRpc } from "../shared/rpc";
import { settingsSchema, type Settings } from "../shared/settings";
import type { Lists } from "../shared/switchboard/rpc";
import { settingsSchema as messagesSchema, type Settings as MessagesSettings } from "../shared/switchboard/settings";
import { inputs, pair, read, service } from "./connections.fixtures";
import { drawnIn, mounted, type Drawn } from "./source-code";

/*
 * How a change of a connection goes on the Connections page (`useChanging`): pressed, asked about, saved at once, said
 * in the page, taken back; and what happens where the write fails, the answer is late, another window wrote first or the
 * page is gone. The hook is run from its source with the real decision, the real writes and documents a test holds.
 */

const FILE = "client/connections-changing.tsx";
const T = CONNECTION_TEXTS.change;
const LISTS: Lists = {
  projects: [],
  providers: [
    {
      provider: "claude",
      label: "Claude",
      models: [{ id: "sonnet", label: "Sonnet", isDefault: true }],
      modes: [{ id: "plan", label: "Plan" }],
    },
  ],
};

interface Doc<Values> extends Updatable<Values> {
  values: Values;
}
interface Line {
  title: string;
  state: "busy" | "saved" | "failed";
  text?: string | null;
  word?: string;
  undo?: object | null;
}

/** The page's change of connections on a host of its own, with settings that are saved unless the test says else. */
function page(hostId: string) {
  let writes = 0;
  const state = {
    fails: false,
    /** The next save is stored, and its answer is lost. */
    lost: false,
    /** What another window saves right before the next save, which is refused for it. */
    first: null as (() => void) | null,
    now: 10_000,
    working: (): Promise<number | null> => Promise.resolve(0),
  };
  const asked: unknown[] = [];
  const doc = <Values>(values: Values): Doc<Values> => {
    const one: Doc<Values> = {
      status: "ready",
      values,
      revision: "0",
      save: async (next, revision) => {
        const { first, lost } = state;
        Object.assign(state, { first: null, lost: false });
        first?.();
        if (state.fails || revision !== one.revision) return false;
        writes++;
        Object.assign(one, { values: next, revision: String(Number(one.revision) + 1) });
        return !lost;
      },
      // Another window wrote: a new revision.
      reload: async () => void Object.assign(one, { revision: `${Number(one.revision) + 1}` }),
    };
    return one;
  };
  const vault = doc<Settings>(
    settingsSchema.parse({
      defaultServices: ["github"],
      assignments: { "p-shop": ["bundle:observability", "stripe"], "p-notes": ["messages"] },
    }),
  );
  const claude = doc<ClaudeSettings>(
    claudeSettingsSchema.parse({
      accounts: [
        { name: "work", label: "Work" },
        { name: "studio", label: "Studio" },
      ],
      activeAccount: "work",
      projectAccounts: { "p-notes": "studio" },
    }),
  );
  const messages = doc<MessagesSettings>(
    messagesSchema.parse({
      activeIn: "agentbox",
      stage2Enabled: true,
      messagesService: "messages",
      pairs: [pair("p-shop", "p-notes", { model: "opus", archiveWhenDone: true }), pair("p-notes", "p-shop")],
    }),
  );
  const ends: Array<() => void> = [];
  const hook = mounted<[object], Changing>(FILE, "useChanging", {
    ...{ T, TAKEN_AFTER: 500, CONNECTION_TEXTS, SETTINGS_TEXTS, LIST_TEXTS, statusRpc },
    ...{ deciding, partOf, tracked, choiceView, projectWrite, updateChanged, phaseWorded },
    useSettingsUpdater:
      <Values>(one: Doc<Values>) =>
      (change: (values: Values) => Values) =>
        updateDocument(() => one, change),
    useRpc: () => async (input: unknown) => {
      asked.push(input);
      return { working: await state.working() };
    },
    useBoxKept: () => keptOn(hostId),
    inTime: (ask: () => Promise<unknown>) => ask(),
    Date: { now: () => state.now },
    // Once the dialog is gone: when the test says so.
    setTimeout: (later: () => void) => void ends.push(later),
  });
  const catalog = read([
    service("github", ["observability"]),
    service("sentry", ["observability"]),
    service("stripe"),
    service("messages"),
  ]);
  const draw = (): Changing => {
    const given = inputs({ vault: read(vault.values), claude: read(claude.values), messages: read(messages.values) });
    return hook({
      hostId,
      documents: { vault, claude, messages },
      inputs: { ...given, catalog, lists: read(LISTS) },
      model: connectionsModel(given),
      refs: new Map(),
      theme: {},
    });
  };
  const settled = async () => {
    // As many turns as the longest way takes: the count, the write and its answer.
    for (let i = 0; i < 40; i++) await new Promise((resolve) => setImmediate(resolve));
  };
  const drawn = (node: unknown, tag: string): Drawn | undefined =>
    node === null || node === undefined ? undefined : drawnIn(node as Drawn, tag)[0];
  return {
    ...{ vault, claude, messages, state, asked, draw, settled, ends },
    writes: () => writes,
    docs: () => structuredClone([vault.values, claude.values, messages.values]),
    cross: (c: Connection) => draw().crossOf(c),
    /** Presses a row's cross, later than the last change, and waits for what comes of it. */
    cut: async (c: Connection) => {
      state.now += 1000;
      const cross = draw().crossOf(c);
      assert.ok(cross, JSON.stringify(c));
      cross.onPress();
      await settled();
    },
    said: () => drawn(draw().line ?? drawn(draw().dialog, "ChangeLine"), "ChangeLine")!.props.said as Line | null,
    undo: async () => {
      const all = draw();
      const { said, onUndo } = drawn(all.line ?? drawn(all.dialog, "ChangeLine"), "ChangeLine")!.props as {
        said: Line;
        onUndo(step: object): void;
      };
      onUndo(said.undo!);
      await settled();
    },
    /** Closes the line that says what became of the last change. */
    dismiss: () => (drawn(draw().line, "ChangeLine")!.props.close as () => void)(),
    /** Another window saves `list` as the services of `project`; null: it follows the defaults again. */
    elsewhere: (project: string, list: string[] | null) => {
      const { [project]: _was, ...rest } = vault.values.assignments;
      const assignments = list === null ? rest : { ...rest, [project]: list };
      const revision = String(Number(vault.revision) + 1);
      Object.assign(vault, { values: { ...vault.values, assignments }, revision });
    },
    ask: () =>
      drawn(draw().dialog, "Ask")?.props as
        | {
            question: { title: string; text: string; facts: Array<{ label: string; value: string }> };
            failed: string | null;
            onConfirm(): Promise<boolean>;
            close(): void;
          }
        | undefined,
    closeChoice: () => (drawn(draw().dialog, "Dialog")!.props.close as () => void)(),
    choice: () => {
      const dialog = drawn(draw().dialog, "Dialog");
      return dialog && { title: dialog.props.title, rows: drawn(dialog, "List")!.props.rows as ListRow[] };
    },
  };
}
const STRIPE: Connection = { kind: "use", project: "p-shop", entry: "stripe" };
const ROUTE: Connection = { kind: "message", project: "p-shop", to: "p-notes" };

test("a cross takes the connection away at once, the page says what happened, and Undo there gives exactly the settings from before", async () => {
  const one = page("host-cut");
  const before = one.docs();
  for (const c of [
    STRIPE,
    { kind: "account", project: "p-notes", account: "studio" },
    { kind: "message", project: "p-notes", to: "p-shop" },
  ] as Connection[]) {
    await one.cut(c);
    assert.notDeepEqual(one.docs(), before);
    assert.equal(one.said()!.state, "saved");
    assert.equal(one.cross(c), null, "it is gone, and so is its cross");
    assert.deepEqual(one.draw().landed!.connection, c);
    await one.undo();
    assert.deepEqual(one.docs(), before);
    assert.equal(one.said()!.undo, null);
    assert.match(one.said()!.title, /^Undone: /);
  }
  assert.equal(one.writes(), 6);
  assert.equal(keptOn("host-cut").tab.unsaved.size, 0);
});

test("where agents at work would lose a service it asks first, by how many there are, and writes only once confirmed; where none are it doesn't ask", async () => {
  const one = page("host-ask");
  await one.cut(STRIPE);
  assert.deepEqual(one.asked, [{ projectId: "p-shop", countAgents: true }]);
  assert.equal(one.writes(), 1);
  // Undo gives it back, which takes nothing from anyone.
  await one.undo();
  assert.equal(one.asked.length, 1);

  one.state.working = () => Promise.resolve(2);
  await one.cut(STRIPE);
  const { question, onConfirm, close } = one.ask()!;
  assert.equal(question.title, "Take Services From “web-shop”?");
  assert.match(question.text, /^2 agents are at work there\. They lose access/);
  assert.deepEqual(question.facts, [{ label: T.goes, value: "stripe" }]);
  assert.equal(one.writes(), 2);
  assert.equal(await onConfirm(), true);
  assert.equal(one.writes(), 3);
  close();
  assert.equal(one.ask(), undefined);

  // Not known is never taken for none.
  for (const working of [() => Promise.resolve(null), () => Promise.reject(new Error("late"))]) {
    one.state.working = working;
    await one.cut({ kind: "use", project: "p-shop", entry: "bundle:observability" });
    assert.match(one.ask()!.question.text, /can't be read/);
    one.ask()!.close();
  }
  assert.equal(one.writes(), 3);
});

test("a route with an agent of its own or archiving asks first and names them; kept, the focus goes back to its row", async () => {
  const one = page("host-route");
  const before = one.docs();
  await one.cut(ROUTE);
  assert.deepEqual(one.asked, []);
  const { question, close } = one.ask()!;
  // Both names stand in the text: a phone cuts a title that is too long.
  assert.deepEqual(
    [question.title, question.text],
    [
      "Remove This Route?",
      "web-shop can't message research-notes any more. Set again later, the route starts the usual agent.",
    ],
  );
  // What goes, then how to go back, as facts under the two sentences.
  assert.deepEqual(
    question.facts.map(({ label }) => label),
    [CONNECTION_TEXTS.sheet.agent, CONNECTION_TEXTS.sheet.archive, "To go back"],
  );
  assert.equal(question.facts.at(-1)!.value, "Undo brings the route back as it is now");
  close();
  assert.equal(one.ask(), undefined);
  assert.deepEqual(one.draw().landed!.connection, ROUTE);
  assert.deepEqual(one.docs(), before);
  // Undo brings the agent, the archiving and the place among the routes back.
  await one.cut(ROUTE);
  await one.ask()!.onConfirm();
  one.ask()?.close();
  assert.equal(one.messages.values.pairs.length, 1);
  await one.undo();
  assert.deepEqual(one.docs(), before);
});

test("a write that fails leaves the page as it was and names the reason there; an Undo that was not saved can be pressed again", async () => {
  const one = page("host-fails");
  const before = one.docs();
  one.state.fails = true;
  await one.cut(STRIPE);
  assert.deepEqual(one.docs(), before);
  const failed = one.said()!;
  assert.deepEqual([failed.state, failed.text, failed.undo], ["failed", SETTINGS_TEXTS.notSaved, null]);
  assert.ok(one.cross(STRIPE));
  assert.equal(one.draw().landed, null);
  // Said at the project's row in Boxes too, as for its sheet.
  assert.deepEqual([...keptOn("host-fails").tab.unsaved.keys()], ["services:p-shop"]);
  one.state.fails = false;
  await one.cut(STRIPE);
  one.state.fails = true;
  await one.undo();
  assert.equal(one.said()!.state, "failed");
  one.state.fails = false;
  await one.undo();
  assert.deepEqual(one.docs(), before);
});

test("Undo writes nothing where another window changed the same since, and says so", async () => {
  const one = page("host-since");
  await one.cut(STRIPE);
  const theirs = { ...one.vault.values, assignments: { ...one.vault.values.assignments, "p-shop": ["messages"] } };
  Object.assign(one.vault, { values: theirs, revision: "9" });
  const { length } = [...Array(one.writes())];
  await one.undo();
  assert.deepEqual([one.said()!.state, one.said()!.text, one.said()!.undo], ["failed", T.since, null]);
  assert.equal(one.vault.values, theirs);
  assert.equal(one.writes(), length);
});

test("one change at a time, and a double click never takes the row that comes under it", async () => {
  const one = page("host-twice");
  let answer = (_: number) => {};
  one.state.working = () => new Promise((resolve) => (answer = resolve));
  await one.cut(STRIPE);
  assert.deepEqual([one.said()!.state, one.said()!.word], ["busy", T.counting]);
  const other: Connection = { kind: "message", project: "p-notes", to: "p-shop" };
  assert.equal(one.cross(other)!.busy, true);
  await one.cut(other);
  answer(0);
  await one.settled();
  assert.equal(one.writes(), 1);
  assert.equal(one.said()!.title, "web-shop can't use stripe any more");
  one.cross(other)!.onPress();
  await one.settled();
  assert.equal(one.writes(), 1, "within half a second of the change before");
  await one.cut(other);
  assert.equal(one.writes(), 2);
});

test("what went or changed elsewhere while the agents were counted, or while the question stood, is decided anew", async () => {
  const one = page("host-late");
  let answer = (_: number) => {};
  one.state.working = () => new Promise((resolve) => (answer = resolve));
  const without = () => {
    const { "p-shop": _gone, ...assignments } = one.vault.values.assignments;
    Object.assign(one.vault, { values: { ...one.vault.values, assignments }, revision: "9" });
  };
  await one.cut(STRIPE);
  const [before] = [one.vault.values];
  without();
  one.draw();
  answer(2);
  await one.settled();
  assert.equal(one.ask(), undefined);
  assert.deepEqual([one.said()!.state, one.said()!.text], ["failed", "web-shop doesn't use stripe"]);
  Object.assign(one.vault, { values: before, revision: "10" });
  await one.cut(STRIPE);
  answer(2);
  await one.settled();
  assert.ok(one.ask());
  without();
  assert.equal(one.ask(), undefined);
  assert.equal(one.said()!.text, "web-shop doesn't use stripe");
  assert.equal(one.writes(), 0);
});

test("the choice gives and takes by one switch a project and says there what became of it; its question stands in its place and gives way to it again", async () => {
  const one = page("host-choice");
  one.draw().choose({ kind: "service", key: "stripe" });
  assert.equal(one.choice()!.title, "Choose Who Uses “stripe”");
  const row = (title: string) => one.choice()!.rows.find((r) => r.title === title)!;
  assert.deepEqual(
    one.choice()!.rows.map((r) => [r.title, r.toggle!.on]),
    [
      ["billing-api", false],
      ["blog", false],
      ["research-notes", false],
      ["web-shop", true],
    ],
  );
  row("blog").toggle!.onChange(true);
  await one.settled();
  assert.deepEqual(one.vault.values.assignments["p-blog"], ["github", "stripe"]);
  assert.equal(row("blog").toggle!.on, true);
  assert.equal(one.draw().line, null, "said in the dialog, not behind it");
  assert.equal(one.said()!.title, "blog can use stripe");
  assert.equal(one.draw().landed, null);
  one.state.working = () => Promise.resolve(1);
  row("web-shop").toggle!.onChange(false);
  await one.settled();
  assert.match(one.ask()!.question.text, /^1 agent is at work there\. It loses/);
  one.ask()!.close();
  assert.equal(one.choice()!.title, "Choose Who Uses “stripe”");
  assert.equal(row("web-shop").toggle!.on, true);
});

test("what another window gave right before the save is never taken without the question: nothing is written, the page says so, and the next press asks", async () => {
  const one = page("host-first");
  one.state.working = () => Promise.resolve(2);
  const rules = (more: object, within: boolean) => () => {
    const pairs = one.messages.values.pairs.map((rule) =>
      rule.fromProject === "p-notes" && (rule.toProject === "p-notes") === within ? { ...rule, ...more } : rule,
    );
    const revision = String(Number(one.messages.revision) + 1);
    Object.assign(one.messages, { values: { ...one.messages.values, pairs }, revision });
  };
  one.messages.values = {
    ...one.messages.values,
    allowSameProject: { "p-notes": true },
    pairs: [...one.messages.values.pairs, pair("p-notes", "p-notes")],
  };
  const cases: Array<[Connection, () => void, string[]]> = [
    [
      { kind: "message", project: "p-notes", to: "p-shop" },
      rules({ model: "opus", archiveWhenDone: true }, false),
      [CONNECTION_TEXTS.sheet.agent, CONNECTION_TEXTS.sheet.archive, "To go back"],
    ],
    [
      { kind: "message", project: "p-notes", to: "p-notes" },
      rules({ archiveWhenDone: true }, true),
      [CONNECTION_TEXTS.sheet.archive, "To go back"],
    ],
  ];
  for (const [c, first, facts] of cases) {
    one.state.first = first;
    await one.cut(c);
    assert.equal(one.writes(), 0, JSON.stringify(c));
    assert.deepEqual([one.said()!.state, one.said()!.text, one.said()!.undo], ["failed", T.elsewhere, null]);
    assert.ok(one.cross(c), "it is still there");
    await one.cut(c);
    assert.deepEqual(
      one.ask()!.question.facts.map(({ label }) => label),
      facts,
    );
    one.ask()!.close();
  }
  assert.equal(one.writes(), 0);
  // What it was asked about is taken whatever else was saved first, and what went already needs no write.
  one.state.first = () => one.elsewhere("p-shop", ["bundle:observability", "messages"]);
  await one.cut({ kind: "use", project: "p-shop", entry: "bundle:observability" });
  assert.equal(await one.ask()!.onConfirm(), true);
  one.ask()?.close();
  assert.deepEqual(one.vault.values.assignments["p-shop"], ["messages"]);
  one.state.first = () => {
    const pairs = one.messages.values.pairs.filter((rule) => rule.toProject !== "p-shop");
    Object.assign(one.messages, { values: { ...one.messages.values, pairs }, revision: "20" });
  };
  await one.cut({ kind: "message", project: "p-notes", to: "p-shop" });
  assert.equal(await one.ask()!.onConfirm(), true);
  one.ask()?.close();
  assert.deepEqual([one.said()!.state, one.writes()], ["saved", 1]);
  assert.ok(one.said()!.undo, "an answer that was lost looks the same");
});

test("what the last change did stays said, with its Undo, until the next change is made or it is closed: not when a choice opens, a question is asked and kept, or a change fails", async () => {
  const one = page("host-stays");
  const before = one.docs();
  await one.cut(STRIPE);
  const line = one.said()!;
  assert.ok(line.undo);
  one.draw().choose({ kind: "service", key: "github" });
  assert.deepEqual(one.said(), line, "in the choice too");
  one.closeChoice();
  assert.deepEqual(one.said(), line);
  // Asked without a count, and after one.
  await one.cut(ROUTE);
  assert.equal(one.ask()!.failed, null);
  one.ask()!.close();
  assert.deepEqual(one.said(), line);
  one.state.working = () => Promise.resolve(2);
  await one.cut({ kind: "use", project: "p-shop", entry: "bundle:observability" });
  assert.ok(one.ask());
  one.ask()!.close();
  assert.deepEqual(one.said(), line);
  // One that fails says so; closed, the line of before stands there again.
  one.state.fails = true;
  await one.cut({ kind: "message", project: "p-notes", to: "p-shop" });
  assert.equal(one.said()!.state, "failed");
  // The reason of that one is not the reason of the next question.
  await one.cut(ROUTE);
  assert.equal(one.ask()!.failed, null);
  one.ask()!.close();
  one.dismiss();
  assert.deepEqual(one.said(), line);
  one.state.fails = false;
  await one.undo();
  assert.deepEqual(one.docs(), before);
  one.dismiss();
  assert.equal(one.said(), null);
  // An Undo that can't be made any more is not offered again.
  await one.cut({ kind: "message", project: "p-notes", to: "p-shop" });
  one.messages.values = { ...one.messages.values, pairs: [pair("p-notes", "p-shop", { model: "opus" })] };
  await one.undo();
  assert.equal(one.said()!.text, T.since);
  one.dismiss();
  assert.equal(one.said(), null);
});

test("a choice opened while a change is under way says so and takes no press until it is over", async () => {
  const one = page("host-busy");
  let answer = (_: number) => {};
  one.state.working = () => new Promise((resolve) => (answer = resolve));
  await one.cut(STRIPE);
  one.draw().choose({ kind: "service", key: "github" });
  assert.deepEqual([one.said()!.state, one.said()!.word], ["busy", T.counting]);
  assert.equal(one.cross(ROUTE)!.busy, true);
  const locked = () => one.choice()!.rows.map((row) => row.toggle!.disabled);
  assert.deepEqual(locked(), [true, true, true, true]);
  answer(0);
  await one.settled();
  assert.equal(one.said()!.title, "web-shop can't use stripe any more");
  assert.deepEqual(locked(), [false, false, false, false]);
  assert.equal(one.draw().landed, null, "no row behind the choice takes its focus");
  // Undone there no row behind it takes the focus either; made in a choice and undone on the page, one does.
  await one.undo();
  assert.equal(one.draw().landed, null);
  one.state.working = () => Promise.resolve(0);
  one
    .choice()!
    .rows.find((row) => row.title === "research-notes")!
    .toggle!.onChange(true);
  await one.settled();
  one.closeChoice();
  await one.undo();
  assert.deepEqual(one.draw().landed!.connection, { kind: "use", project: "p-notes", entry: "github" });
});

test("a question whose change was not saved still closes by itself once another window took the connection away", async () => {
  const one = page("host-again");
  one.state.working = () => Promise.resolve(2);
  await one.cut(STRIPE);
  one.state.fails = true;
  assert.equal(await one.ask()!.onConfirm(), false);
  assert.equal(one.ask()!.failed, SETTINGS_TEXTS.notSaved);
  one.elsewhere("p-shop", null);
  assert.equal(one.ask(), undefined);
  assert.equal(one.said()!.text, "web-shop doesn't use stripe");
  // Gone while the save was under way and failing: it closes once that is over.
  one.elsewhere("p-shop", ["stripe"]);
  await one.cut(STRIPE);
  const { save } = one.vault;
  one.vault.save = async (values, revision) => {
    one.elsewhere("p-shop", null);
    return save(values, revision);
  };
  // Every try of the save meets another window's, the connection back in between.
  one.vault.reload = async () => one.elsewhere("p-shop", ["stripe"]);
  const { onConfirm } = one.ask()!;
  const confirmed = onConfirm();
  one.draw();
  assert.equal(await confirmed, false);
  one.elsewhere("p-shop", null);
  assert.equal(one.ask(), undefined);
});

test("the question before an Undo closes by itself where the Undo can't be made any more, or takes nothing any more", async () => {
  const one = page("host-undo-asks");
  const given = async () => {
    one.state.now += 1000;
    one.draw().choose({ kind: "service", key: "stripe" });
    one
      .choice()!
      .rows.find((row) => row.title === "blog")!
      .toggle!.onChange(true);
    await one.settled();
    one.closeChoice();
    one.state.working = () => Promise.resolve(2);
    await one.undo();
    assert.deepEqual(one.ask()!.question.facts, [{ label: T.goes, value: "stripe" }]);
  };
  await given();
  one.elsewhere("p-blog", ["github"]);
  assert.equal(one.ask(), undefined);
  assert.deepEqual([one.said()!.state, one.said()!.text, one.said()!.undo], ["failed", T.since, null]);
  // An Undo that was not saved and is then asked about and kept is still offered.
  one.elsewhere("p-blog", null);
  await given();
  one.state.fails = true;
  assert.equal(await one.ask()!.onConfirm(), false);
  one.ask()!.close();
  one.state.fails = false;
  assert.equal(one.said()!.text, SETTINGS_TEXTS.notSaved);
  await one.undo();
  one.ask()!.close();
  assert.equal(one.said()!.title, "blog can use stripe");
  assert.ok(one.said()!.undo);
  // Taken back by the other window exactly as Undo would: nothing left to ask, and Undo says it is so.
  one.elsewhere("p-blog", null);
  await given();
  const writes = one.writes();
  one.elsewhere("p-blog", null);
  assert.equal(one.ask(), undefined);
  assert.equal(one.said()!.title, "blog can use stripe");
  await one.undo();
  assert.match(one.said()!.title, /^Undone: blog/);
  assert.equal(one.writes(), writes);
});

test("an Undo that was saved while its answer was lost says it is undone", async () => {
  const one = page("host-lost");
  const before = one.docs();
  await one.cut(STRIPE);
  one.state.lost = true;
  await one.undo();
  assert.deepEqual(one.docs(), before);
  assert.match(one.said()!.title, /^Undone: /);
  assert.equal(keptOn("host-lost").tab.unsaved.size, 0);
});

test("a change that was saved while its answer was lost says it is made, and is written once", async () => {
  const account: Connection = { kind: "account", project: "p-notes", account: "studio" };
  for (const [name, c] of Object.entries({ service: STRIPE, account, route: ROUTE })) {
    const one = page(`host-lost-${name}`);
    const before = one.docs();
    one.state.lost = true;
    await one.cut(c);
    await one.ask()?.onConfirm();
    one.ask()?.close();
    assert.notDeepEqual(one.docs(), before, name);
    assert.equal(one.writes(), 1, name);
    assert.equal(one.said()!.state, "saved", name);
    assert.equal(keptOn(`host-lost-${name}`).tab.unsaved.size, 0, name);
    await one.undo();
    await one.ask()?.onConfirm();
    one.ask()?.close();
    assert.deepEqual(one.docs(), before, name);
  }
});

test("the question and the choice close while the change is still being saved, and the page then says what became of it", async () => {
  const one = page("host-leave");
  const { save } = one.vault;
  let go = () => {};
  one.vault.save = (values, revision) => new Promise((resolve) => (go = () => resolve(save(values, revision))));
  one.state.working = () => Promise.resolve(2);
  one.draw().choose({ kind: "service", key: "stripe" });
  one
    .choice()!
    .rows.find((row) => row.title === "web-shop")!
    .toggle!.onChange(false);
  await one.settled();
  const { onConfirm, close } = one.ask()!;
  const confirmed = onConfirm();
  close();
  assert.equal(one.ask(), undefined);
  assert.deepEqual([one.said()!.state, one.said()!.word], ["busy", T.saving]);
  one.closeChoice();
  assert.equal(one.choice(), undefined);
  go();
  assert.equal(await confirmed, true);
  assert.equal(one.said()!.title, "web-shop can't use stripe any more");
  assert.equal(one.ask(), undefined);
});

test("closing the choice gives the focus back to the Change… that opened it", async () => {
  const one = page("host-focus");
  let focused = 0;
  one.draw().choose({ kind: "service", key: "stripe" });
  (one.draw().opener as { current: unknown }).current = { focus: () => focused++ };
  one.closeChoice();
  assert.equal(focused, 0, "the dialog still holds it");
  one.ends.splice(0).forEach((later) => later());
  assert.equal(focused, 1);
});
