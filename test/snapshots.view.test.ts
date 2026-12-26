// The Snapshots screen (B46): what it shows and says (client/snapshots-view.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SNAPSHOT_JOBS,
  SNAPSHOT_REFUSALS,
  type Snapshot,
  type SnapshotChanges,
  type SnapshotsAnswer,
} from "../shared/box-snapshots";
import { clock, yearClock } from "../client/clock";
import {
  changesText,
  endedText,
  groupTitle,
  missedText,
  nothingText,
  restoreGroups,
  SNAPSHOT_REFUSAL_TEXTS,
  SNAPSHOTS_TEXTS as T,
  type SnapshotsShown,
  snapshotsPace,
  snapshotsView,
} from "../client/snapshots-view";

const MB = 1024 ** 2;
const GB = 1024 ** 3;
const AT = Date.parse("2026-12-26T14:05:00Z");
const shot = (patch: Partial<Snapshot> = {}): Snapshot => ({
  id: "20261226T140500-0000000a",
  at: AT,
  why: "auto",
  files: 1204,
  bytes: 230 * MB,
  added: 4.5 * MB,
  big: 0,
  unread: 0,
  ...patch,
});
const answer = (patch: Partial<SnapshotsShown> = {}): SnapshotsAnswer => ({
  ok: true,
  shots: [shot()],
  used: 512 * MB,
  limit: 2 * GB,
  hourly: true,
  doing: null,
  last: null,
  missed: null,
  compared: null,
  ...patch,
});
const read = (value: SnapshotsAnswer) => {
  const view = snapshotsView({ state: "read", value });
  assert.ok(view.state === "read", view.state);
  return view;
};

test("B46: the first row says how many snapshots there are, what they take and when one is taken, and what is being done; each snapshot when it was taken, why and what it takes", () => {
  assert.deepEqual(snapshotsView({ state: "reading" }), { state: "reading" });
  assert.deepEqual(snapshotsView({ state: "read", value: answer({ shots: null, doing: "read" }) }), {
    state: "reading",
  });
  assert.deepEqual(snapshotsView({ state: "failed" }), { state: "refused", why: T.noAnswer });
  assert.deepEqual(snapshotsView({ state: "read", value: { ok: false, why: "noBox" } }), {
    state: "refused",
    why: SNAPSHOT_REFUSAL_TEXTS.noBox,
  });
  assert.deepEqual(read(answer()).top, {
    title: "1 snapshot",
    doing: null,
    text: "512 MB of 2 GB · One an hour while agents work",
  });
  assert.deepEqual(read(answer({ shots: [], used: 0, hourly: false, doing: "take" })).top, {
    title: "No snapshots yet",
    doing: "Taking a snapshot",
    text: "0 bytes of 2 GB · Only when you take one",
  });
  // The settings can't be read, or the snapshots.
  assert.equal(read(answer({ limit: null, hourly: null })).top.text, "512 MB");
  assert.deepEqual(read(answer({ shots: null, used: null })).top, {
    title: "The snapshots aren't read",
    doing: null,
    text: "One an hour while agents work",
  });
  const rows = read(
    answer({ shots: [shot(), shot({ why: "own", big: 1, unread: 2 }), shot({ why: "restore", added: 0 })] }),
  ).rows;
  assert.deepEqual(
    rows.map(({ title, text }) => [title, text]),
    [
      [yearClock(AT), "Taken by itself · 4.5 MB"],
      [yearClock(AT), "Taken by you · 4.5 MB"],
      [yearClock(AT), "From right before a restore · 0 bytes"],
    ],
  );
  const holds = [
    { label: "Holds", value: "1204 files, 230 MB" },
    { label: "Takes", value: "4.5 MB that no older one has" },
  ];
  assert.deepEqual(rows[0]!.facts, holds);
  assert.deepEqual(rows[1]!.facts, [
    ...holds,
    { label: "Left out", value: "1 file over 100 MB" },
    { label: "Not readable", value: "2 files and folders the box's own user can't read" },
  ]);
});

test("B46: that none could be taken by itself is said with why, while they are taken so", () => {
  const shown = (patch: Partial<SnapshotsShown>) => answer(patch) as SnapshotsShown;
  const missed = { why: "full" as const, at: AT };
  assert.deepEqual(missedText(shown({ missed }), AT), {
    tone: "warning",
    text: `At ${clock(AT, AT)} none could be taken by itself. ${SNAPSHOT_REFUSAL_TEXTS.full}`,
  });
  assert.equal(missedText(shown({ missed, hourly: false }), AT), null);
  assert.equal(missedText(shown({}), AT), null);
});

test("B46: what bringing one back changes stands per folder; only what changes can be chosen, and to begin with only the project folder", () => {
  const change = (name: string, patch: Partial<SnapshotChanges> = {}): SnapshotChanges => ({
    name,
    back: 0,
    gone: 0,
    again: 0,
    folders: 0,
    stays: 0,
    ...patch,
  });
  const groups = restoreGroups([
    change("project", { back: 3, gone: 1, again: 2, folders: 5, stays: 4 }),
    change("worktree/fix-it", { gone: 1 }),
    change("worktree/same"),
    change("worktree/other", { stays: 2 }),
    change("worktree/rights", { folders: 1 }),
    change("chats", { again: 1 }),
  ]);
  assert.deepEqual(groups, [
    {
      name: "project",
      title: "Project folder",
      text: "3 changed back, 2 brought back, 1 removed, 4 left as they are",
      chosen: true,
    },
    { name: "worktree/fix-it", title: "Worktree “fix-it”", text: "1 removed", chosen: false },
    { name: "worktree/rights", title: "Worktree “rights”", text: "1 folder", chosen: false },
    { name: "chats", title: "Chats", text: "1 brought back", chosen: false },
  ]);
  assert.deepEqual(
    restoreGroups([change("project"), change("worktree/a", { back: 1 })]).map(({ name, chosen }) => [name, chosen]),
    [["worktree/a", true]],
  );
  assert.deepEqual(restoreGroups([change("project"), change("chats")]), []);
  assert.equal(nothingText([change("project"), change("chats")]), T.restoreDialog.same);
  assert.equal(
    nothingText([change("project", { stays: 2 }), change("chats", { stays: 1 })]),
    "Nothing can be restored: 3 files can't be brought back as things are now, and the rest hasn't changed.",
  );
  assert.equal(groupTitle("chats"), "Chats");
});

test("B46: what became of a job is said in its own words; one that failed says what did not happen, and only a restore cut off in the middle that some of it may have", () => {
  const ended = (last: SnapshotsShown["last"]) => endedText(last!, AT + 60_000);
  const at = AT;
  assert.deepEqual(ended({ does: "take", at, outcome: { ok: true, taken: shot().id } }), {
    tone: "success",
    text: "Snapshot taken.",
  });
  assert.deepEqual(ended({ does: "take", at, outcome: { ok: true, same: shot().id } }), {
    tone: "warning",
    text: "Nothing has changed since the last snapshot, so there is no new one.",
  });
  const done = { back: 3, gone: 1, again: 0, folders: 2, stays: 0 };
  assert.deepEqual(ended({ does: "restore", at, outcome: { ok: true, done } }), {
    tone: "success",
    text: `Restored at ${clock(AT, AT)}: 3 changed back, 1 removed.`,
  });
  assert.deepEqual(ended({ does: "restore", at, outcome: { ok: true, done: { ...done, stays: 2 } } }), {
    tone: "warning",
    text: `Restored at ${clock(AT, AT)}: 3 changed back, 1 removed. Left as they are: 2 files no snapshot has, or that changed meanwhile.`,
  });
  // The list says it already.
  for (const does of ["read", "remove", "compare"] as const)
    assert.equal(ended({ does, at, outcome: { ok: true } }), null);
  const failed = (does: (typeof SNAPSHOT_JOBS)[number], why: (typeof SNAPSHOT_REFUSALS)[number]) =>
    ended({ does, at, outcome: { ok: false, why } });
  assert.deepEqual(failed("take", "own"), {
    tone: "danger",
    text: "No snapshot was taken. There are 10 of yours already. Delete one first.",
  });
  for (const why of SNAPSHOT_REFUSALS)
    assert.equal(
      failed("restore", why)?.text.startsWith("The snapshot may be restored only in part."),
      why === "late" || why === "failed",
      why,
    );
});

test("B46: while something is being done the screen asks every second, else once a minute for one taken by itself", () => {
  assert.deepEqual(
    [undefined, answer(), answer({ doing: "take" }), { ok: false, why: "noBox" } as const].map(snapshotsPace),
    [60_000, 60_000, 1_000, 60_000],
  );
});

test("L27: what the Snapshots screen says in a row is short: a title of at most 40 characters, a quiet line of at most 80 without a full stop", () => {
  const S = T.settings;
  for (const title of [T.count(0), T.unread, S.label, S.space]) assert.ok(title.length <= 40, title);
  const n = 99_999;
  const most: SnapshotChanges = { name: "project", back: n, gone: n, again: n, folders: n, stays: n };
  const lines = [
    `${T.doing.compare} · ${T.takes("9.9 GB", "10 GB")} · ${T.hourly}`,
    `${T.why.restore} · 1023 bytes`,
    changesText(most),
    ...Object.values(S.hint),
    S.spaceHint,
  ];
  for (const line of lines) {
    assert.ok(line.length <= 80, `${line.length}: ${line}`);
    assert.doesNotMatch(line, /\.$/);
  }
});
