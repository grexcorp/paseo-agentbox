// A box's one state (client/box-state.ts): its dot and word, as the Boxes tab and the Connections map show it.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { boxCounts, boxListState, boxStates, type BoxesRead } from "../client/box-state";
import { boxesView, NO_TAB_STATE, type TabProject } from "../client/boxes-view";
import { BOX_TEXTS } from "../client/boxes-texts";
import { connectionsModel } from "../client/connections-model";
import { mapView } from "../client/connections-map";
import type { Known } from "../client/known";
import type { BoxJob } from "../shared/box-actions";
import { answer, anyHost, box, CHECKED, iso, params } from "./connections.fixtures";

const projects: TabProject[] = [
  { id: "p-shop", rootPath: "/home/user/projects/web-shop", title: "web-shop" },
  { id: "p-notes", rootPath: "/home/user/projects/research-notes", title: "research-notes" },
  { id: "p-billing", rootPath: "/home/user/projects/billing-api", title: "billing-api" },
  { id: "p-blog", rootPath: "/srv/blog", title: "blog" },
  { id: "p-odd", rootPath: "/srv/Odd Name", title: "odd" },
  { id: "p-a", rootPath: "/a/docs", title: "docs a" },
  { id: "p-b", rootPath: "/b/docs", title: "docs b" },
];

const job = (name: string, action: BoxJob["action"], endedAt: number | null): BoxJob => ({
  action,
  name,
  data: false,
  state: endedAt === null ? "running" : "done",
  reason: null,
  startedAt: iso(CHECKED - 30_000),
  endedAt: endedAt === null ? null : iso(endedAt),
});

/** The read value, failing when the list is not read. */
function readOf(known: Known<BoxesRead>): BoxesRead {
  assert.equal(known.state, "read");
  return (known as { value: BoxesRead }).value;
}

/** Each project's dot and word as the module says it: the state line, else the hint without a dot. */
const shown = (read: BoxesRead) => read.projects.map((p) => [p.line?.word ?? p.hint, p.line?.dot ?? null]);

test("B154: a running box without a network says so with a bad dot, on both tabs and in the counts; once it stopped it is Stopped", () => {
  const without = (state: string) => ({ ...box("web-shop", state), noNetwork: true as const });
  const line = (state: string) => readOf(boxStates(projects.slice(0, 1), answer([without(state)]))).projects[0]!.line;
  assert.deepEqual(line("running"), { word: "No network", dot: "bad" });
  assert.deepEqual(line("exited"), { word: BOX_TEXTS.stopped, dot: "off" });
  assert.equal(boxCounts([without("running"), box("docs")]), "1 running · 0 stopped · 1 not working");
});

test("a box's state: Running, Stopped for every state but running and dead, Not working; a missing box, a folder name that is no box name, one two projects share", () => {
  const list = answer([box("web-shop"), box("billing-api", "exited"), box("research-notes", "dead"), box("docs")]);
  assert.deepEqual(shown(readOf(boxStates(projects, list))), [
    [BOX_TEXTS.running, "on"],
    [BOX_TEXTS.broken, "bad"],
    [BOX_TEXTS.stopped, "off"],
    [BOX_TEXTS.noBox, null],
    [BOX_TEXTS.noName, null],
    [BOX_TEXTS.ambiguous, null],
    [BOX_TEXTS.ambiguous, null],
  ]);
  for (const state of ["created", "paused", "restarting"])
    assert.deepEqual(readOf(boxStates(projects.slice(0, 1), answer([box("web-shop", state)]))).projects[0]!.line, {
      word: BOX_TEXTS.stopped,
      dot: "off",
    });
});

test("a box name the list has twice: the project is ambiguous, both boxes are others", () => {
  const read = readOf(boxStates(projects.slice(0, 1), answer([box("web-shop"), box("web-shop", "exited")])));
  assert.deepEqual(shown(read), [[BOX_TEXTS.ambiguous, null]]);
  assert.deepEqual(
    read.others.map((b) => b.state),
    ["running", "exited"],
  );
});

test("the boxes no project maps to, in the list's order, each once", () => {
  const list = answer([box("none"), box("web-shop"), box("spare", "exited"), box("docs")]);
  assert.deepEqual(
    readOf(boxStates(projects, list)).others.map((b) => b.name),
    ["none", "spare", "docs"],
  );
});

test("a job under way, or an action this tab sent, shows its word with the busy dot, at a box and where the box is still missing", () => {
  const list = answer([box("web-shop"), box("research-notes", "exited")], {
    jobs: [job("web-shop", "stop", null), job("blog", "new", CHECKED + 1), job("research-notes", "start", CHECKED - 1)],
  });
  const read = readOf(boxStates(projects.slice(0, 4), list));
  assert.deepEqual(shown(read), [
    [BOX_TEXTS.underWay.stop, "busy"],
    [BOX_TEXTS.stopped, "off"],
    [BOX_TEXTS.noBox, null],
    [BOX_TEXTS.underWay.new, "busy"],
  ]);
  assert.deepEqual(
    ["web-shop", "research-notes", "billing-api", "blog"].map((name) => read.busy(name)),
    ["stop", null, null, "new"],
  );
  const sent = readOf(boxStates(projects.slice(0, 3), list, new Map([["billing-api", "new"]])));
  assert.deepEqual(shown(sent)[2], [BOX_TEXTS.underWay.new, "busy"]);
  assert.equal(sent.busy("billing-api"), "new");
  assert.equal(sent.busy("research-notes"), null);
});

test("while the list loads every box is being read; a list that can't be read, or no box overview, leaves every box unreadable", () => {
  assert.deepEqual(boxStates(projects, { state: "reading" }), { state: "reading" });
  assert.deepEqual(boxStates(projects, { state: "failed" }), { state: "failed" });
  assert.deepEqual(boxStates(projects, answer([box("web-shop")], { available: false })), { state: "failed" });
  assert.deepEqual(
    [
      boxListState({ state: "reading" }),
      boxListState({ state: "failed" }),
      boxListState(answer([], { available: false })),
      boxListState(answer([])),
    ],
    ["reading", "failed", "none", "read"],
  );
});

test("N3: one state per box in both tabs: a project's Boxes row and its node on the Connections map show the same dot and word, also while the list loads or can't be read, and busy for an action either tab sent that the list does not show yet", () => {
  fc.assert(
    fc.property(anyHost, ({ inputs: given }) => {
      // The actions sent are the box list's, so a box one tab sent at is busy on both.
      const states = boxStates(given.projects, given.boxes, given.boxesSent);
      const rows = boxesView(given.projects, given.boxes, given.now, {
        ...NO_TAB_STATE,
        pending: given.boxesSent,
      }).projects;
      const model = connectionsModel(given);
      const nodes = mapView(model, null).columns.find((c) => c.key === "projects")!.nodes;
      given.projects.forEach((p, i) => {
        const row = rows[i]!;
        const part = model.projects.find((m) => m.id === p.id)!.box;
        const node = nodes.find((n) => n.key === p.id)!;
        assert.equal(row.projectId, p.id);
        if (states.state === "reading") {
          // Being read: no state line in Boxes, whose top line says the list is read; Checking… on the map.
          assert.deepEqual([row.state, row.hint], [null, null]);
          assert.deepEqual(part, { word: BOX_TEXTS.checking, dot: null });
        } else if (states.state === "failed") {
          // Not readable: no box at any project on either tab; each says so once, above its list.
          assert.deepEqual([row.state, row.hint, part], [null, null, null]);
        } else {
          const one = states.value.projects[i]!;
          const word = one.line === null ? one.hint : one.line.word;
          const dot = one.line === null ? null : one.line.dot;
          assert.deepEqual([row.state?.word ?? row.hint, row.state?.dot ?? null], [word, dot]);
          assert.deepEqual(part, { word, dot });
          assert.ok(node.accessibilityLabel.includes(word), node.accessibilityLabel);
        }
        assert.equal(node.dot, part?.dot ?? null);
      });
    }),
    params,
  );
});

test("N3: an action sent at a box is busy on the host it was sent on only: a box of the same name on another host stays as its list says, and the store is the same while nothing changes", async () => {
  const { boxSent, sentOn } = await import("../client/box-list");
  const before = sentOn("host-b");
  boxSent("host-a", "web", "stop");
  try {
    assert.equal(sentOn("host-a").get("web"), "stop");
    assert.equal(sentOn("host-b").has("web"), false);
    assert.equal(sentOn("host-b"), before);
    assert.equal(sentOn("host-a"), sentOn("host-a"));
  } finally {
    boxSent("host-a", "web", null);
  }
  assert.equal(sentOn("host-a").size, 0);
});
