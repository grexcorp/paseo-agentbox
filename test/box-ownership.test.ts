import { test } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import fc from "fast-check";
import { BOX_IMAGE } from "../server/box-image";
import { Boxes } from "../server/boxes";
import { transcriptsSlug, type ProjectFolder } from "../server/built-in-boxes";
import { DataFolder } from "../server/data-dir";
import { Lifetime } from "../server/lifetime";
import { worktreesHash } from "../server/worktrees-hash.mjs";
import { agreeToBuilds, nodeFolder, podmanFolder } from "./box-fixtures";
import { profileOf } from "./harness";
import { propertyOptions } from "./property";
import { tempDir } from "./temp-dir";

// What the plugin keeps per box name (home, port, record, history link) reaches only the project folder it belongs
// to, through the one comparison start and *Create Box* share (`BuiltInBoxes.ofProject`, invariant B29).

const params = propertyOptions({ seed: 20261222, numRuns: 12 });

/** Paseo's projects of the world: two folders named `web`, and two Claude names each folder of them as its own. */
const PROJECTS = [
  { rel: "x/web", id: "prj_xw", box: "web" },
  { rel: "y/web", id: "prj_yw", box: "web" },
  { rel: "x-web", id: "prj_xd", box: "x-web" },
  { rel: "y-web", id: "prj_yd", box: "y-web" },
] as const;
type Project = (typeof PROJECTS)[number];

/** A host in built-in mode with the projects of `PROJECTS`, the boxes behind their one interface, and its log. */
function world() {
  const root = tempDir("av-ownership-");
  const run = join(root, "run");
  const home = join(root, "home");
  const paseoHome = join(root, "paseo");
  const ca = join(root, "ca.pem");
  for (const dir of [run, home, join(paseoHome, "uploads")]) mkdirSync(dir, { recursive: true });
  copyFileSync(join(import.meta.dirname, "fixtures/ca-a.pem"), ca);
  writeFileSync(join(run, "podman-images"), `${BOX_IMAGE}\n`);
  const projects: ProjectFolder[] = PROJECTS.map((p) => ({ id: p.id, rootPath: join(root, "code", p.rel) }));
  for (const p of projects) mkdirSync(p.rootPath, { recursive: true });
  const daemonEnv: NodeJS.ProcessEnv = {
    PATH: `${podmanFolder()}:${nodeFolder()}`,
    XDG_RUNTIME_DIR: run,
    LANG: "C.UTF-8",
    HOME: home,
    PASEO_HOME: paseoHome,
  };
  const logs: string[] = [];
  const data = new DataFolder(join(root, "data"), { land: (write) => write() });
  agreeToBuilds(data.dir);
  const boxes = new Boxes({
    data,
    daemonEnv,
    profile: profileOf(daemonEnv),
    lifetime: new Lifetime(),
    caFile: async () => ({ path: ca, fetched: false }),
    log: (m) => logs.push(m),
  });
  const list = async (): Promise<readonly ProjectFolder[]> => projects;
  const folder = (p: Project) => join(root, "code", p.rel);
  const boxHome = (box: string) => join(root, "data", "boxes", box, "home");
  const recordFile = (box: string) => join(root, "data", "boxes", box, "box.json");
  const record = (box: string): { port: number; project: string | null } | null => {
    try {
      return JSON.parse(readFileSync(recordFile(box), "utf8")) as { port: number; project: string | null };
    } catch {
      return null;
    }
  };
  /** Runs the action to its end; its job's state. */
  const act = async (request: Record<string, unknown>) => {
    assert.deepEqual(boxes.act(request, list), { ok: true }, JSON.stringify(request));
    await boxes.settled();
    const { jobs } = await boxes.answer();
    return jobs.find((j) => j.name === request.name)?.state;
  };
  /** A start in the project folder of `p`, as the own starter asks for it; then whatever it set going has ended. */
  const start = async (p: Project, workdir = folder(p)) => {
    const at = folder(p);
    const prepared = await boxes.prepareStart("test", {
      box: p.box,
      folder: at,
      projectId: p.id,
      cwd: workdir,
      workdir,
      projects: list,
      forFile: false,
    });
    await boxes.settled();
    return prepared;
  };
  const historyLink = (p: Project) => join(home, ".claude", "projects", transcriptsSlug(folder(p)));
  return { root, home, paseoHome, projects, act, start, folder, boxHome, record, recordFile, historyLink, logs };
}

test("B29: a start takes the box whose record names its project folder through a link, and refuses a box another project folder of the same name has", async () => {
  const w = world();
  const [xw, yw] = PROJECTS;
  assert.equal(await w.act({ action: "new", name: "web", project: xw.id }), "done");
  // A record as written before the check, naming the same folder through a link.
  symlinkSync(join(w.root, "code"), join(w.root, "link-code"));
  const kept = w.record("web");
  writeFileSync(w.recordFile("web"), JSON.stringify({ ...kept, project: join(w.root, "link-code", xw.rel) }));
  const own = await w.start(xw);
  assert.equal(own.ok, true, JSON.stringify(own));

  const other = await w.start(yw);
  assert.deepEqual(other.ok ? null : other.refusal, "otherBox");

  // A kept home whose record is gone is no project's: the start refuses it with nothing created.
  assert.equal(await w.act({ action: "rm", name: "web" }), "done");
  rmSync(w.recordFile("web"));
  const keptHome = await w.start(xw);
  assert.deepEqual(keptHome.ok ? null : keptHome.refusal, "homeLeft");
  assert.equal(existsSync(w.recordFile("web")), false);
});

test("B29: a start in a worktree whose chat history name another box's project has starts nothing, and that box's history link stays; the other order refuses Create Box", async () => {
  for (const worktreeFirst of [false, true]) {
    const label = `worktree first ${worktreeFirst}`;
    const w = world();
    const [xw] = PROJECTS;
    assert.equal(await w.act({ action: "new", name: xw.box, project: xw.id }), "done", label);
    const hash = worktreesHash(w.folder(xw));
    const worktree = join(w.paseoHome, "worktrees", hash, "feature");
    mkdirSync(worktree, { recursive: true });
    // A project folder Claude names as that worktree: `<root>/paseo-worktrees/<hash>-feature`.
    const other = join(w.root, "paseo-worktrees", `${hash}-feature`);
    mkdirSync(other, { recursive: true });
    w.projects.push({ id: "prj_other", rootPath: other });
    assert.equal(transcriptsSlug(other), transcriptsSlug(worktree), label);
    const link = join(w.home, ".claude", "projects", transcriptsSlug(worktree));
    if (worktreeFirst) {
      assert.equal((await w.start(xw, worktree)).ok, true, label);
      assert.ok(readlinkSync(link).startsWith(`${w.boxHome(xw.box)}/`), label);
      assert.equal(await w.act({ action: "new", name: basename(other), project: "prj_other" }), "failed", label);
      assert.ok(readlinkSync(link).startsWith(`${w.boxHome(xw.box)}/`), label);
      continue;
    }
    assert.equal(await w.act({ action: "new", name: basename(other), project: "prj_other" }), "done", label);
    const target = readlinkSync(link);
    assert.ok(target.startsWith(`${w.boxHome(basename(other))}/`), label);
    // Paseo would read (and on a rewind write) the other box's chats as this worktree's: the start is refused.
    const prepared = await w.start(xw, worktree);
    assert.deepEqual(prepared.ok ? null : prepared.refusal, "sharedHistory", label);
    assert.equal(readlinkSync(link), target, label);
  }
});

const step = fc.oneof(
  fc.record({ kind: fc.constant("new" as const), p: fc.constantFrom(...PROJECTS) }),
  fc.record({ kind: fc.constant("start" as const), p: fc.constantFrom(...PROJECTS) }),
  fc.record({ kind: fc.constant("rm" as const), p: fc.constantFrom(...PROJECTS), data: fc.boolean() }),
);

test("B29: in any order of Create Box, Delete Box with or without data and starts, for project folders of one name or one chat history name, no project gets another's home, history link or port", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 6 }), async (steps) => {
      const w = world();
      /** The home of a box as its project marked it, so a home another project gets shows. */
      const mark = (p: Project) => {
        const home = w.boxHome(p.box);
        if (!existsSync(home)) return;
        const file = join(home, "owner");
        if (existsSync(file)) assert.equal(readFileSync(file, "utf8"), p.rel, `the home of ${p.box} went to ${p.rel}`);
        else writeFileSync(file, p.rel);
      };
      const names = (p: Project) => w.record(p.box)?.project === w.folder(p);
      for (const s of steps) {
        if (s.kind === "new") {
          const state = await w.act({ action: "new", name: s.p.box, project: s.p.id });
          if (state === "done") {
            assert.ok(names(s.p), `the record of ${s.p.box} names ${s.p.rel}`);
            mark(s.p);
          }
        } else if (s.kind === "start") {
          const prepared = await w.start(s.p);
          if (prepared.ok) {
            const record = w.record(s.p.box);
            assert.ok(record === null || names(s.p), `a start of ${s.p.rel} went into the box of ${record?.project}`);
            if (record !== null) mark(s.p);
          }
        } else await w.act({ action: "rm", name: s.p.box, ...(s.data ? { data: true } : {}) });

        // Every project whose box is made sees only its own box's home through its history link.
        for (const p of PROJECTS) {
          if (!names(p)) continue;
          const link = w.historyLink(p);
          if (!isLink(link)) continue;
          const target = readlinkSync(link);
          assert.ok(
            target.startsWith(`${w.boxHome(p.box)}/`),
            `the history of ${p.rel} points to ${target}; steps ${JSON.stringify(steps)}; ${w.logs.join(" | ")}`,
          );
        }
        // No two records keep one port.
        const ports = readdirSafe(join(w.root, "data", "boxes"))
          .map((box) => w.record(box)?.port)
          .filter((port) => port !== undefined);
        assert.equal(new Set(ports).size, ports.length, `ports ${JSON.stringify(ports)}`);
      }
    }),
    params,
  );
});

function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

function readdirSafe(folder: string): string[] {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
}
