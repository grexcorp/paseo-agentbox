// Own groups of the Boxes tab (shared/box-groups.ts): invariants G1-G4 and examples.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { doneCheck, moveCheck } from "../client/box-groups-dialogs";
import { collapsedIn, collapsedSchema, MAX_COLLAPSED, setCollapsed } from "../client/collapsed";
import {
  addGroup,
  boxGroupsSchema,
  boxKey,
  canAddGroup,
  canMoveKey,
  deleteGroup,
  EMPTY_GROUPS,
  GROUP_NAME_MAX,
  groupNameProblem,
  isGroupKey,
  MAX_GROUPS,
  MAX_MEMBERSHIPS,
  moveKey,
  newGroupId,
  OTHER_SECTION,
  projectKey,
  renameGroup,
  renameGroups,
  type BoxGroups,
} from "../shared/box-groups";
import { sourcesIn } from "./sources";
import { parseSource } from "./source-code";
import { propertyOptions } from "./property";

const params = propertyOptions({ seed: 20261214, numRuns: 400 });

const doc = (groups: Array<[string, string]>, memberOf: Record<string, string> = {}): BoxGroups => ({
  groups: groups.map(([id, name]) => ({ id, name })),
  memberOf,
});
const valid = (value: unknown) => boxGroupsSchema.safeParse(value).success;

test("group keys: box:NAME for a box name, project:ID for a project ID; nothing else is a key", () => {
  assert.equal(boxKey("web-shop"), "box:web-shop");
  assert.equal(boxKey("none"), "box:none");
  assert.equal(boxKey("Web_Shop"), null);
  assert.equal(boxKey(""), null);
  assert.equal(projectKey("prj_5aa5be0c3347044f"), "project:prj_5aa5be0c3347044f");
  assert.equal(projectKey("1b4e28ba-2fa1-11d2-883f-0016d3cca427"), "project:1b4e28ba-2fa1-11d2-883f-0016d3cca427");
  assert.equal(projectKey("a b"), null);
  assert.equal(projectKey("x".repeat(129)), null);
  for (const key of ["box:web-shop", "project:p-shop"]) assert.ok(isGroupKey(key), key);
  for (const key of ["web-shop", "box:", "box:Web", "project:", "project:a/b", "__proto__", "constructor", "group:x"]) {
    assert.ok(!isGroupKey(key), key);
  }
});

test("group names: trimmed, 1 to 40 characters, no control or format characters, unique ignoring case", () => {
  const groups = doc([["g1", "Clients"]]).groups;
  assert.equal(groupNameProblem("  ", groups), "empty");
  assert.equal(groupNameProblem("x".repeat(GROUP_NAME_MAX + 1), groups), "long");
  assert.equal(groupNameProblem(` ${"x".repeat(GROUP_NAME_MAX)} `, groups), null);
  // Code points, not UTF-16 units, as in a profile's title (`characterCount`): this emoji is one code point.
  assert.equal(groupNameProblem("\u{1f680}".repeat(GROUP_NAME_MAX), groups), null);
  assert.equal(groupNameProblem("\u{1f680}".repeat(GROUP_NAME_MAX + 1), groups), "long");
  assert.equal(groupNameProblem("a\tb", groups), "control");
  assert.equal(groupNameProblem("a\u0085b", groups), "control");
  // Invisible characters, the line and paragraph separators, and those that turn the text around.
  for (const name of [
    "a\u2028b",
    "a\u2029b",
    "\u202eevil",
    "a\u202ab",
    "a\u2066b\u2069",
    "a\u200bb",
    "a\u200db",
    "a\ufeffb",
    "a\u00adb",
  ]) {
    assert.equal(groupNameProblem(name, groups), "control", JSON.stringify(name));
  }
  // Half of a surrogate pair alone, or a pair the wrong way round: not text, so not a name; a proper pair is.
  for (const name of ["a\ud800b", "\ud83d", "a\ude00", "\ude00\ud83d"]) {
    assert.equal(groupNameProblem(name, groups), "control", JSON.stringify(name));
  }
  assert.equal(groupNameProblem("a\ud83d\ude00b", groups), null);
  assert.equal(groupNameProblem("Kunden \u00e4\u00f6\u00fc \u65e5\u672c", groups), null);
  assert.equal(groupNameProblem(" clients ", groups), "taken");
  // A group keeps its own name, in another case too.
  assert.equal(groupNameProblem("CLIENTS", groups, "g1"), null);
  assert.equal(groupNameProblem("Personal", groups), null);
});

test("G3: the schema takes only documents within the limits, strictly", () => {
  assert.deepEqual(boxGroupsSchema.parse({}), EMPTY_GROUPS);
  assert.ok(valid(doc([["g1", "Clients"]], { "box:web-shop": "g1", "project:p-notes": "g1", "box:gone": "g9" })));
  const many = (n: number) => Array.from({ length: n }, (_, i) => [`g${i}`, `Group ${i}`] as [string, string]);
  assert.ok(valid(doc(many(MAX_GROUPS))));
  assert.ok(valid(doc([["g1", "\u{1f680}".repeat(GROUP_NAME_MAX)]])));
  assert.ok(!valid(doc(many(MAX_GROUPS + 1))));
  const members = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`box:b${i}`, "g1"]));
  assert.ok(valid(doc([["g1", "Clients"]], members(MAX_MEMBERSHIPS))));
  assert.ok(!valid(doc([["g1", "Clients"]], members(MAX_MEMBERSHIPS + 1))));
  for (const bad of [
    doc([
      ["g1", "Clients"],
      ["g1", "Personal"],
    ]),
    doc([
      ["g1", "Clients"],
      ["g2", "CLIENTS"],
    ]),
    doc([["g1", " Clients"]]),
    doc([["g1", ""]]),
    doc([["g1", "x".repeat(GROUP_NAME_MAX + 1)]]),
    doc([["g1", "\u{1f680}".repeat(GROUP_NAME_MAX + 1)]]),
    doc([["g1", "a\nb"]]),
    doc([["g1", "a\u2028b"]]),
    doc([["g1", "\u202eevil"]]),
    doc([["g1", "a\u200bb"]]),
    doc([["G1", "Clients"]]),
    doc([["other", "Clients"]]),
    doc([["g1", "Clients"]], { "web-shop": "g1" }),
    doc([["g1", "Clients"]], { "box:web-shop": "Clients" }),
    { groups: [{ id: "g1", name: "Clients", color: "red" }], memberOf: {} },
    { groups: [], memberOf: {}, collapsed: [] },
    { groups: "Clients", memberOf: {} },
  ]) {
    assert.ok(!valid(bad), JSON.stringify(bad));
  }
});

test("the operations: add, rename, delete with its memberships, move a key into one group or none", () => {
  let d = addGroup(EMPTY_GROUPS, "  Clients ", "g1");
  d = addGroup(d, "Personal", "g2");
  assert.deepEqual(d.groups, [
    { id: "g1", name: "Clients" },
    { id: "g2", name: "Personal" },
  ]);
  d = moveKey(d, "box:web-shop", "g1");
  d = moveKey(d, "project:p-notes", "g1");
  d = moveKey(d, "box:research-notes", "g2");
  // Like folders: moving puts the key in the new group only.
  d = moveKey(d, "box:web-shop", "g2");
  assert.deepEqual(d.memberOf, { "box:web-shop": "g2", "project:p-notes": "g1", "box:research-notes": "g2" });
  d = renameGroup(d, "g2", "Private");
  assert.deepEqual(d.groups[1], { id: "g2", name: "Private" });
  d = deleteGroup(d, "g2");
  assert.deepEqual(d, doc([["g1", "Clients"]], { "project:p-notes": "g1" }));
  d = moveKey(d, "project:p-notes", null);
  assert.deepEqual(d, doc([["g1", "Clients"]]));
});

test("renames are made as a whole, checked against the names they end with", () => {
  const d = doc(
    [
      ["g1", "Clients"],
      ["g2", "Personal"],
      ["g3", "Lab"],
    ],
    { "box:web-shop": "g1" },
  );
  const swapped = renameGroups(
    d,
    new Map([
      ["g1", " Personal "],
      ["g2", "clients"],
    ]),
  );
  assert.deepEqual(
    swapped,
    doc(
      [
        ["g1", "Personal"],
        ["g2", "clients"],
        ["g3", "Lab"],
      ],
      { "box:web-shop": "g1" },
    ),
  );
  // A clash in the result, or a name that is no name, leaves the document as it is.
  assert.equal(renameGroups(d, new Map([["g1", "Lab"]])), d);
  assert.equal(
    renameGroups(
      d,
      new Map([
        ["g1", "New"],
        ["g2", "new"],
      ]),
    ),
    d,
  );
  assert.equal(
    renameGroups(
      d,
      new Map([
        ["g1", "a\tb"],
        ["g2", "Clients"],
      ]),
    ),
    d,
  );
  // A group that is gone leaves the document as it is: the renames of the others are not made either.
  assert.equal(
    renameGroups(
      d,
      new Map([
        ["g9", "Lab"],
        ["g1", "Work"],
      ]),
    ),
    d,
  );
  assert.equal(renameGroups(d, new Map([["g9", "Work"]])), d);
});

test("refused changes leave the document as it is", () => {
  const d = doc([["g1", "Clients"]], { "box:web-shop": "g1", "box:gone": "g7" });
  assert.equal(addGroup(d, "clients", "g2"), d);
  assert.equal(addGroup(d, "", "g2"), d);
  assert.equal(addGroup(d, "Personal", "g1"), d, "an ID in use");
  assert.equal(addGroup(d, "Personal", "g7"), d, "an ID a membership still names");
  assert.equal(addGroup(d, "Personal", "Bad"), d, "not an ID");
  assert.equal(renameGroup(d, "g9", "Personal"), d);
  assert.equal(renameGroup(d, "g1", "x".repeat(GROUP_NAME_MAX + 1)), d);
  assert.equal(deleteGroup(d, "g9"), d);
  assert.equal(moveKey(d, "box:web-shop", "g9"), d, "a group that is gone");
  assert.equal(moveKey(d, "web-shop", "g1"), d, "not a key");
  const full = doc(
    Array.from({ length: MAX_GROUPS }, (_, i) => [`g${i}`, `Group ${i}`]),
    Object.fromEntries(Array.from({ length: MAX_MEMBERSHIPS }, (_, i) => [`box:b${i}`, "g0"])),
  );
  assert.equal(addGroup(full, "One more", "gnew"), full);
  assert.equal(moveKey(full, "box:new-one", "g1"), full);
  // A key already in a group may still change groups at the limit.
  assert.equal(moveKey(full, "box:b1", "g1").memberOf["box:b1"], "g1");
});

test("a new group's ID is not used by a group or a membership", () => {
  const d = doc([["g1", "Clients"]], { "box:gone": "g2" });
  const ids = ["g1", "g2", "g3"];
  let i = 0;
  const id = newGroupId(d, () => ids[i++]!);
  assert.equal(id, "g3");
  assert.ok(boxGroupsSchema.safeParse(addGroup(d, "Personal", newGroupId(d))).success);
});

// ---- G1, G2: any change on any valid document, also one decided on another document --------------

const NAMES = [
  "Clients",
  "clients",
  "Personal",
  "Web",
  " web ",
  "",
  "x".repeat(41),
  "a\tb",
  "a\u2029b",
  "\u202eevil",
  "Ünïcode",
  "Lab",
];
const KEYS = [
  "box:web-shop",
  "box:research-notes",
  "box:none",
  "project:p-shop",
  "project:prj_1",
  "web-shop",
  "box:Bad",
];
const IDS = ["g1", "g2", "g3", "g4", "gx", "Bad", "other"];

const docArb: fc.Arbitrary<BoxGroups> = fc
  .record({
    groups: fc.uniqueArray(fc.record({ id: fc.constantFrom(...IDS), name: fc.constantFrom(...NAMES) }), {
      maxLength: 5,
      selector: (g) => g.id,
    }),
    memberOf: fc.dictionary(fc.constantFrom(...KEYS), fc.constantFrom(...IDS), { maxKeys: 6 }),
  })
  .map((d) => boxGroupsSchema.safeParse(d))
  .filter((r) => r.success)
  .map((r) => r.data!);

type Op =
  | { op: "add"; name: string; id: string }
  | { op: "rename"; id: string; name: string }
  | { op: "renameAll"; names: Array<[string, string]> }
  | { op: "delete"; id: string }
  | { op: "move"; key: string; id: string | null };
const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ op: fc.constant("add" as const), name: fc.constantFrom(...NAMES), id: fc.constantFrom(...IDS) }),
  fc.record({ op: fc.constant("rename" as const), id: fc.constantFrom(...IDS), name: fc.constantFrom(...NAMES) }),
  fc.record({
    op: fc.constant("renameAll" as const),
    names: fc.uniqueArray(fc.tuple(fc.constantFrom(...IDS), fc.constantFrom(...NAMES)), {
      maxLength: 3,
      selector: ([id]) => id,
    }),
  }),
  fc.record({ op: fc.constant("delete" as const), id: fc.constantFrom(...IDS) }),
  fc.record({ op: fc.constant("move" as const), key: fc.constantFrom(...KEYS), id: fc.constantFrom(null, ...IDS) }),
);
function apply(d: BoxGroups, op: Op): BoxGroups {
  if (op.op === "add") return addGroup(d, op.name, op.id);
  if (op.op === "rename") return renameGroup(d, op.id, op.name);
  if (op.op === "renameAll") return renameGroups(d, new Map(op.names));
  if (op.op === "delete") return deleteGroup(d, op.id);
  return moveKey(d, op.key, op.id);
}

test("G1: every change on any valid document gives a valid document, and does what it says or nothing", () => {
  fc.assert(
    fc.property(docArb, opArb, (before, op) => {
      const after = apply(before, op);
      assert.ok(valid(after), `${JSON.stringify(op)} on ${JSON.stringify(before)}`);
      assert.ok(after.groups.length <= MAX_GROUPS && Object.keys(after.memberOf).length <= MAX_MEMBERSHIPS);
      const ids = (d: BoxGroups) => d.groups.map((g) => g.id);
      if (op.op === "delete") {
        // Its memberships go with it; nothing else changes.
        assert.ok(!ids(after).includes(op.id));
        assert.ok(!Object.values(after.memberOf).includes(op.id) || !ids(before).includes(op.id));
        for (const [key, id] of Object.entries(before.memberOf))
          if (id !== op.id) assert.equal(after.memberOf[key], id);
      }
      if (op.op === "move" && after !== before) {
        assert.equal(after.memberOf[op.key], op.id ?? undefined);
        assert.equal(
          Object.keys(after.memberOf).filter((k) => k !== op.key).length,
          Object.keys(before.memberOf).filter((k) => k !== op.key).length,
        );
      }
      if (op.op === "add" && after !== before)
        assert.deepEqual(after.groups.at(-1), { id: op.id, name: op.name.trim() });
      if (op.op === "rename" && after !== before)
        assert.equal(after.groups.find((g) => g.id === op.id)?.name, op.name.trim());
      if (op.op === "renameAll" && after !== before) {
        // Made only when every group it renames is there; every rename is made; nothing else changes.
        for (const [id] of op.names) assert.ok(ids(before).includes(id), `${id} is gone`);
        for (const g of before.groups) {
          const name = new Map(op.names).get(g.id);
          assert.equal(after.groups.find((x) => x.id === g.id)?.name, name === undefined ? g.name : name.trim());
        }
        assert.deepEqual(
          after.groups.map((g) => g.id),
          before.groups.map((g) => g.id),
        );
      }
      // A group is never made, renamed or kept with a membership to it dropped, but by delete.
      if (op.op !== "delete") {
        for (const [key, id] of Object.entries(before.memberOf))
          if (!(op.op === "move" && key === op.key)) assert.equal(after.memberOf[key], id);
      }
    }),
    params,
  );
});

test("G2: changes decided on the document shown and applied, one after another, to the document saved by then keep it valid", () => {
  fc.assert(
    fc.property(
      docArb,
      fc.array(opArb, { maxLength: 12 }),
      fc.array(opArb, { maxLength: 12 }),
      (start, mine, theirs) => {
        // Two apps change the same document; each change is applied to whatever was saved last.
        let saved = start;
        for (let i = 0; i < Math.max(mine.length, theirs.length); i++) {
          for (const op of [mine[i], theirs[i]]) {
            if (op === undefined) continue;
            saved = apply(saved, op);
            assert.ok(valid(saved), `${JSON.stringify(op)} -> ${JSON.stringify(saved)}`);
          }
        }
      },
    ),
    params,
  );
});

// ---- G2: a change of several steps, decided on the groups shown and made on the groups saved by then --

const SHOWN_IDS = ["g1", "g2", "g3", "g4"];
const SHOWN_NAMES = ["Clients", "Personal", "Web", "Lab"];
/** Names no group shown has: each draft is a rename, and each can be added on the groups shown. */
const RENAME_TO = ["Home", "Work", "Garden"];
const ADD_NAMES = ["Studio", "Desk"];
const ROW_KEYS = KEYS.filter(isGroupKey);

/** The groups one app shows: up to four, each with a valid name. */
const shownArb: fc.Arbitrary<BoxGroups> = fc
  .tuple(
    fc.shuffledSubarray(SHOWN_IDS),
    fc.shuffledSubarray(SHOWN_NAMES, { minLength: SHOWN_NAMES.length }),
    fc.dictionary(fc.constantFrom(...ROW_KEYS), fc.constantFrom(...SHOWN_IDS), { maxKeys: 3 }),
  )
  .map(([ids, names, memberOf]) =>
    doc(
      ids.map((id, i) => [id, names[i]!]),
      memberOf,
    ),
  );

type Theirs = { op: "delete"; id: string } | { op: "add"; name: string } | { op: "rename"; id: string; name: string };
/**
 * The groups saved by then: the ones shown after another app deleted, added or renamed a group,
 * often to a name this app chooses too, and at times filled to a limit.
 */
const savedArb = (shown: BoxGroups) =>
  fc
    .tuple(
      fc.array(
        fc.oneof(
          fc.record({ op: fc.constant("delete" as const), id: fc.constantFrom(...SHOWN_IDS) }),
          fc.record({ op: fc.constant("add" as const), name: fc.constantFrom(...RENAME_TO, ...ADD_NAMES) }),
          fc.record({
            op: fc.constant("rename" as const),
            id: fc.constantFrom(...SHOWN_IDS),
            name: fc.constantFrom(...RENAME_TO, ...ADD_NAMES),
          }),
        ),
        { maxLength: 2 },
      ),
      fc.constantFrom(false, false, false, true),
      fc.constantFrom(false, false, false, true),
    )
    .map(([theirs, fullGroups, fullMembers]) => {
      const step = (d: BoxGroups, t: Theirs, i: number) =>
        t.op === "delete"
          ? deleteGroup(d, t.id)
          : t.op === "add"
            ? addGroup(d, t.name, `gt${i}`)
            : renameGroup(d, t.id, t.name);
      let d = theirs.reduce(step, shown);
      for (let i = 0; fullGroups && canAddGroup(d); i++) d = addGroup(d, `Filler ${i}`, `gf${i}`);
      const memberOf = { ...d.memberOf };
      for (let i = 0; fullMembers && Object.keys(memberOf).length < MAX_MEMBERSHIPS; i++) memberOf[`box:f${i}`] = "g1";
      return { ...d, memberOf };
    });

/** Counts each branch a property reaches; `reached` fails for one it never did. */
function branches() {
  const seen = new Map<string, number>();
  return {
    count: (branch: string) => seen.set(branch, (seen.get(branch) ?? 0) + 1),
    reached: (...wanted: string[]) => {
      for (const branch of wanted)
        assert.ok((seen.get(branch) ?? 0) > 0, `never reached "${branch}": ${JSON.stringify([...seen])}`);
    },
  };
}

test("G2: Done of several steps (renames, an add) decided on the groups shown makes every step on the groups saved by then, or leaves them the same object", () => {
  const { count, reached } = branches();
  fc.assert(
    fc.property(
      shownArb.chain((shown) =>
        fc.tuple(
          fc.constant(shown),
          savedArb(shown),
          fc.shuffledSubarray(
            shown.groups.map((g) => g.id),
            { maxLength: Math.min(shown.groups.length, RENAME_TO.length) },
          ),
          fc.shuffledSubarray(RENAME_TO, { minLength: RENAME_TO.length }),
          fc.constantFrom("", ...ADD_NAMES),
        ),
      ),
      ([shown, saved, ids, targets, addText]) => {
        const drafts = new Map(ids.map((id, i) => [id, targets[i]!]));
        const check = doneCheck(shown, drafts, addText);
        assert.equal(check.error, null);
        const after = check.change!(saved);
        assert.ok(valid(after));
        const several = drafts.size + (addText === "" ? 0 : 1) >= 2;
        // What every step together makes there, worked out from the drafts and the groups saved.
        const renamed = saved.groups.map((g) => ({ id: g.id, name: drafts.get(g.id) ?? g.name }));
        const names = [...renamed.map((g) => g.name), ...(addText === "" ? [] : [addText])].map((n) => n.toLowerCase());
        const gone = ids.some((id) => !saved.groups.some((g) => g.id === id));
        const taken = new Set(names).size < names.length;
        const full = addText !== "" && saved.groups.length >= MAX_GROUPS;
        if (gone || taken || full) {
          assert.equal(after, saved, "refused whole: the same object");
          if (several)
            count(
              gone ? "refused: a renamed group gone" : taken ? "refused: a name taken" : "refused: groups at the limit",
            );
          return;
        }
        assert.deepEqual(after.groups.slice(0, renamed.length), renamed);
        const added = after.groups.slice(renamed.length);
        assert.deepEqual(
          added.map((g) => g.name),
          addText === "" ? [] : [addText],
        );
        for (const g of added)
          assert.ok(
            !saved.groups.some((x) => x.id === g.id) && !Object.values(saved.memberOf).includes(g.id),
            "a new ID",
          );
        assert.equal(after.memberOf, saved.memberOf);
        if (several) count("made whole");
      },
    ),
    params,
  );
  reached("made whole", "refused: a renamed group gone", "refused: a name taken", "refused: groups at the limit");
});

test("G2: Move into a new group decided on the groups shown makes the group and moves the row on the groups saved by then, moves it into a group of that name made meanwhile, or leaves them the same object", () => {
  const { count, reached } = branches();
  fc.assert(
    fc.property(
      shownArb.chain((shown) =>
        fc.tuple(
          fc.constant(shown),
          savedArb(shown),
          fc.constantFrom(...ROW_KEYS),
          fc.constantFrom(...ADD_NAMES, ...RENAME_TO),
        ),
      ),
      ([shown, saved, key, name]) => {
        const check = moveCheck(shown, key, { kind: "new", name });
        assert.equal(check.error, null);
        const after = check.change!(saved);
        assert.ok(valid(after));
        const room = Object.keys(saved.memberOf).includes(key) || Object.keys(saved.memberOf).length < MAX_MEMBERSHIPS;
        const meanwhile = saved.groups.find((g) => g.name.toLowerCase() === name.toLowerCase());
        if (meanwhile !== undefined) {
          // One step: the move into that group.
          if (room)
            assert.deepEqual(after, { groups: saved.groups, memberOf: { ...saved.memberOf, [key]: meanwhile.id } });
          else assert.equal(after, saved, "refused whole: the same object");
          count(room ? "into a group made meanwhile" : "into a group made meanwhile: refused");
          return;
        }
        if (!room || saved.groups.length >= MAX_GROUPS) {
          assert.equal(after, saved, "refused whole: the same object");
          count(room ? "refused: groups at the limit" : "refused: memberships at the limit");
          return;
        }
        const id = after.groups.at(-1)!.id;
        assert.deepEqual(after, {
          groups: [...saved.groups, { id, name }],
          memberOf: { ...saved.memberOf, [key]: id },
        });
        assert.ok(!saved.groups.some((g) => g.id === id) && !Object.values(saved.memberOf).includes(id), "a new ID");
        count("made whole");
      },
    ),
    params,
  );
  reached(
    "made whole",
    "refused: groups at the limit",
    "refused: memberships at the limit",
    "into a group made meanwhile",
  );
});

test("G2: from an empty document, a long run of changes never passes a limit", () => {
  let d = EMPTY_GROUPS;
  for (let i = 0; i < MAX_GROUPS + 10; i++) d = addGroup(d, `Group ${i}`, newGroupId(d));
  assert.equal(d.groups.length, MAX_GROUPS);
  for (let i = 0; i < MAX_MEMBERSHIPS + 10; i++) d = moveKey(d, `box:b${i}`, d.groups[i % MAX_GROUPS]!.id);
  assert.equal(Object.keys(d.memberOf).length, MAX_MEMBERSHIPS);
  assert.ok(valid(d));
});

test("one home for the limits: the dialogs ask canAddGroup and canMoveKey, which say what addGroup and moveKey do", () => {
  fc.assert(
    fc.property(docArb, fc.constantFrom(...KEYS), (d, key) => {
      assert.equal(addGroup(d, "A new name", newGroupId(d)) !== d, canAddGroup(d));
      for (const g of d.groups) {
        if (!isGroupKey(key) || d.memberOf[key] === g.id) continue;
        assert.equal(moveKey(d, key, g.id) !== d, canMoveKey(d, key), `${key} -> ${g.id}`);
      }
    }),
    params,
  );
  const full = doc(
    Array.from({ length: MAX_GROUPS }, (_, i) => [`g${i}`, `Group ${i}`]),
    Object.fromEntries(Array.from({ length: MAX_MEMBERSHIPS }, (_, i) => [`box:b${i}`, "g0"])),
  );
  assert.deepEqual(
    [canAddGroup(full), canMoveKey(full, "box:b1"), canMoveKey(full, "box:new-one")],
    [false, true, false],
  );
  // An inherited name is no membership.
  assert.equal(canMoveKey(doc([["g1", "Clients"]]), "box:constructor"), true);
  const view = readFileSync(join(import.meta.dirname, "..", "client", "box-groups-dialogs.ts"), "utf8");
  assert.doesNotMatch(view, /MAX_GROUPS|MAX_MEMBERSHIPS|hasOwnProperty|\.length >=/);
});

/**
 * The functions (and top levels) of a source that call more than one change of the groups, each as
 * "line: the changes it calls". A step passed to `allOrNone` is a function of its own; a local
 * function or arrow that calls a change counts as a change where it is called. Steps run another
 * way (functions of one change each, applied by `reduce`) are not found.
 */
function severalChanges(file: string, source: string, changes: readonly string[]): string[] {
  const code = parseSource(file, source);
  const scopes: ts.Node[] = [code];
  const helpers = new Map<string, ts.Node>();
  const collect = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) {
      scopes.push(node);
      if (ts.isFunctionDeclaration(node) && node.name !== undefined) helpers.set(node.name.text, node);
      if (ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name))
        helpers.set(node.parent.name.text, node);
    }
    ts.forEachChild(node, collect);
  };
  collect(code);
  const callsIn = (scope: ts.Node, names: ReadonlySet<string>): string[] => {
    const found: string[] = [];
    const walk = (node: ts.Node): void => {
      if (node !== scope && ts.isFunctionLike(node)) return;
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && names.has(node.expression.text))
        found.push(node.expression.text);
      ts.forEachChild(node, walk);
    };
    walk(scope);
    return found;
  };
  const names = new Set(changes);
  for (let grown = true; grown;) {
    grown = false;
    for (const [name, helper] of helpers) {
      if (names.has(name) || callsIn(helper, names).length === 0) continue;
      names.add(name);
      grown = true;
    }
  }
  return scopes.flatMap((scope) => {
    const calls = callsIn(scope, names);
    return calls.length < 2
      ? []
      : [`${code.getLineAndCharacterOfPosition(scope.getStart()).line + 1}: ${calls.join(", ")}`];
  });
}

test("a change of several steps is built with allOrNone: outside shared/box-groups.ts, no function in client/ or shared/ calls more than one change of the groups", () => {
  const root = join(import.meta.dirname, "..");
  const shared = readFileSync(join(root, "shared", "box-groups.ts"), "utf8");
  // Every change: an exported function from a document to a document.
  const changes = [...shared.matchAll(/export function (\w+)\(doc: BoxGroups\b[^)]*\): BoxGroups\b/g)].map(
    (m) => m[1]!,
  );
  assert.deepEqual([...changes].sort(), ["addGroup", "deleteGroup", "moveKey", "renameGroup", "renameGroups"]);
  const found = (body: string) =>
    severalChanges("shape.ts", `const change = (latest: BoxGroups) => {\n${body}\n};`, changes);
  // The check finds both changes made in part in client/box-groups-view.ts before allOrNone (main at 58812f3).
  const before = readFileSync(join(root, "test", "fixtures", "box-groups-view-58812f3.ts.txt"), "utf8");
  assert.deepEqual(severalChanges("client/box-groups-view.ts", before, changes), [
    "109: moveKey, moveKey, addGroup",
    "180: renameGroups, addGroup",
  ]);
  // It finds the usual shapes: nested, through a name (with a type, through a condition), through a local helper.
  assert.equal(found("return moveKey(addGroup(latest, name, id), key, id);").length, 1);
  assert.equal(found("const made = addGroup(latest, name, id);\nreturn moveKey(made, key, id);").length, 1);
  assert.equal(found("const made: BoxGroups = addGroup(latest, name, id);\nreturn moveKey(made, key, id);").length, 1);
  assert.equal(
    found(
      "const renamed = renames.size === 0 ? latest : renameGroups(latest, renames);\nreturn adding ? addGroup(renamed, text, newGroupId(renamed)) : renamed;",
    ).length,
    1,
  );
  assert.equal(
    found("const add = (d: BoxGroups) => addGroup(d, name, id);\nreturn moveKey(add(latest), key, id);").length,
    1,
  );
  assert.equal(
    found("function add(d: BoxGroups) { return addGroup(d, name, id); }\nreturn moveKey(add(latest), key, id);").length,
    1,
  );
  // A step of allOrNone made of two changes is found too; allOrNone's steps of one change each pass.
  assert.equal(found("return allOrNone((d) => moveKey(addGroup(d, name, id), key, id))(latest);").length, 1);
  assert.deepEqual(found("return allOrNone((d) => addGroup(d, name, id), (d) => moveKey(d, key, id))(latest);"), []);
  const files = sourcesIn(["client", "shared"]);
  assert.ok(
    files.some(([f]) => f === "client/box-groups-dialogs.ts") && files.some(([f]) => f === "client/boxes-screen.tsx"),
  );
  for (const [file, source] of files.filter(([f]) => f !== "shared/box-groups.ts")) {
    assert.deepEqual(severalChanges(file, source, changes), [], file);
  }
});

// ---- G4: collapsed sections on this device ---------------------------------------------------------

test("G4: collapsed sections are kept per host on this device, at most 200, the oldest dropped first", () => {
  let c = collapsedSchema.parse(undefined);
  c = setCollapsed(c, "host-a", "g1", true);
  c = setCollapsed(c, "host-a", OTHER_SECTION, true);
  c = setCollapsed(c, "host-b", "g1", true);
  assert.deepEqual([...collapsedIn(c, "host-a")].sort(), ["g1", "other"]);
  assert.deepEqual([...collapsedIn(c, "host-b")], ["g1"]);
  c = setCollapsed(c, "host-a", "g1", false);
  assert.deepEqual([...collapsedIn(c, "host-a")], ["other"]);
  // An entry that is not valid is left out, the others kept; it never breaks the page.
  assert.deepEqual(collapsedSchema.parse([{ host: "h", section: "Bad" }]), []);
  assert.deepEqual(collapsedSchema.parse([{ host: "h", section: "g1" }, { host: "h", section: "Bad" }, "x"]), [
    { host: "h", section: "g1" },
  ]);
  fc.assert(
    fc.property(
      fc.array(
        fc.tuple(
          fc.constantFrom("host-a", "host-b", "h".repeat(300)),
          fc.constantFrom("g1", "g2", "other", "Bad"),
          fc.boolean(),
        ),
        { maxLength: 300 },
      ),
      (steps) => {
        let d = collapsedSchema.parse(undefined);
        for (const [host, section, shut] of steps) {
          d = setCollapsed(d, host, section, shut);
          assert.ok(d.length <= MAX_COLLAPSED);
          assert.ok(collapsedSchema.safeParse(d).success);
        }
      },
    ),
    { ...params, numRuns: 100 },
  );
  let many = collapsedSchema.parse(undefined);
  for (let i = 0; i < MAX_COLLAPSED + 5; i++) many = setCollapsed(many, `host-${i}`, "g1", true);
  assert.equal(many.length, MAX_COLLAPSED);
  assert.deepEqual([...collapsedIn(many, "host-0")], []);
  assert.deepEqual([...collapsedIn(many, `host-${MAX_COLLAPSED + 4}`)], ["g1"]);
});
