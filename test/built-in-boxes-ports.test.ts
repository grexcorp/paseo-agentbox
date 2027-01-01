// The built-in boxes (test/built-in-boxes-stage.ts says how they are tested):
// whose home a box takes, its Git name, its preview ports (B27, B197, B231, B314) and its systemd scope (B154).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { BUILT_IN_RENEW_TIMEOUT_MS } from "../server/box-actions";
import { CREATE_PASTA_TOO_OLD, NO_NETWORK_FILE, CREATING_FILE } from "../server/box-lock";
import { BOX_IMAGE } from "../server/box-image";
import { transcriptsSlug } from "../server/built-in-boxes";
import { logLine } from "../server/log-text";
import { asideName, containerName, GIT_IDENTITY_SCRIPT, pastaTooOld } from "../server/podman-boxes";
import { SWAP_FILE } from "../server/box-swap";
import { OWN_STARTER_SENTENCES } from "../server/own-starter";
import type { ChosenGit } from "../shared/git-identity";
import {
  boxJobSchema,
  NO_BOX,
  OTHER_PROJECTS_DATA,
  NO_SYSTEMD_RUN,
  PASTA_TOO_OLD,
  BOX_NAME_TAKEN,
  KEPT_WITHOUT_RECORD,
  PREVIEW_PORT_TAKEN,
  PODMAN_STEP_REFUSED,
  SHARED_HISTORY_NAME,
} from "../shared/box-actions";
import { PREVIEW_PORTS } from "../shared/boxes";
import { IN_UNIT, NO_UNIT, notes, podmanFolder, SCOPE_OPTIONS, systemdRuns } from "./box-fixtures";
import { manualClock } from "./manual-clock";
import {
  MARKER,
  PATH,
  PORT_IN_USE,
  assertOneBox,
  containersOf,
  gitIdentityExec,
  nested,
  nestedProject,
  starterIn,
  world,
} from "./built-in-boxes-stage";

test("B29: Delete Box without data removes only the container; Create Box again keeps the home and the port", async () => {
  const w = world();
  const web = w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  w.podmanRuns();
  await w.act({ action: "rm", name: "web" });
  assert.deepEqual(w.podmanRuns(), [
    ["container", "exists", asideName("web")],
    ["rm", "--force", "--ignore", containerName("web"), asideName("web")],
  ]);
  assert.ok(existsSync(join(w.boxHome("web"), ".gitconfig")));
  assert.ok(lstatSync(w.historyLink(web)).isSymbolicLink());

  const again = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.equal(again.state, "done");
  const runs = w.podmanRuns();
  // Owners go only to what is still the daemon user's: the home and the project folder are the box's since the first.
  assert.deepEqual(
    runs.filter((argv) => argv[0] === "unshare"),
    [],
  );
  assert.ok(runs.find((argv) => argv[0] === "run")?.includes("--publish=127.0.0.1:27500:27500"));
});

test("B29: Create Box for another project of the same folder name never takes the home a deleted box kept: it fails as another project's box data with nothing run or changed, also in box mode", async () => {
  for (const boxMode of [false, true]) {
    const label = `box mode ${boxMode}`;
    const w = world(undefined, undefined, boxMode);
    nestedProject(w, "a/web", "a");
    assert.equal((await w.act({ action: "new", name: "web", project: "prj_a" })).state, "done", label);
    const secret = join(w.boxHome("web"), ".claude", ".credentials.json");
    mkdirSync(dirname(secret), { recursive: true });
    writeFileSync(secret, "project a's login\n");
    assert.equal((await w.act({ action: "rm", name: "web" })).state, "done", label);
    const kept = readFileSync(w.record("web"), "utf8");
    nestedProject(w, "b/web", "b");
    w.podmanRuns();

    const job = await w.act({ action: "new", name: "web", project: "prj_b" });
    assert.deepEqual([job.state, job.reason], ["failed", OTHER_PROJECTS_DATA], label);
    assert.deepEqual(w.podmanRuns(), [], label);
    // Nothing removed in silence, and the record still names project a.
    assert.equal(readFileSync(secret, "utf8"), "project a's login\n", label);
    assert.equal(readFileSync(w.record("web"), "utf8"), kept, label);
    assert.ok(
      w.logs.includes("box action: new web: failed (the box's kept home and record belong to another project folder)"),
      `${label}: ${w.logs.join(" | ")}`,
    );
  }
});

test("B29: a kept home whose record is unreadable or gone is never handed to a project either: Create Box fails as another project's box data, in box mode as kept data without a record", async () => {
  for (const boxMode of [false, true]) {
    for (const damage of ["unreadable", "gone"] as const) {
      const label = `box mode ${boxMode}, record ${damage}`;
      const w = world(undefined, undefined, boxMode);
      w.project("web");
      assert.equal((await w.act({ action: "new", name: "web", project: "prj_web" })).state, "done", label);
      const secret = join(w.boxHome("web"), ".claude", ".credentials.json");
      mkdirSync(dirname(secret), { recursive: true });
      writeFileSync(secret, "a login\n");
      assert.equal((await w.act({ action: "rm", name: "web" })).state, "done", label);
      if (damage === "unreadable") writeFileSync(w.record("web"), "{not json");
      else rmSync(w.record("web"));
      w.podmanRuns();

      const job = await w.act({ action: "new", name: "web", project: "prj_web" });
      const reason = boxMode ? KEPT_WITHOUT_RECORD : OTHER_PROJECTS_DATA;
      assert.deepEqual([job.state, job.reason], ["failed", reason], label);
      assert.deepEqual(w.podmanRuns(), [], label);
      assert.equal(readFileSync(secret, "utf8"), "a login\n", label);
    }
  }
});

test("B29: Create Box refuses a project folder Claude names as another box's (`a-b` and `a/b`): nothing run, the other box's history link left, also when that box was deleted without data, and also in box mode", async () => {
  for (const boxMode of [false, true]) {
    for (const dashFirst of [false, true]) {
      const label = `box mode ${boxMode}, a-b first ${dashFirst}`;
      const w = world(undefined, undefined, boxMode);
      const dash = nestedProject(w, "a-b", "dash");
      const nested = nestedProject(w, "a/b", "nested");
      assert.equal(transcriptsSlug(dash), transcriptsSlug(nested));
      const [first, second] = dashFirst
        ? [
            { name: "a-b", project: "prj_dash" },
            { name: "b", project: "prj_nested" },
          ]
        : [
            { name: "b", project: "prj_nested" },
            { name: "a-b", project: "prj_dash" },
          ];
      assert.equal((await w.act({ action: "new", ...first })).state, "done", label);
      const link = w.historyLink(dash);
      const target = readlinkSync(link);
      assert.ok(target.startsWith(`${w.boxHome(first.name)}/`), label);
      for (const kept of [false, true]) {
        if (kept) assert.equal((await w.act({ action: "rm", name: first.name })).state, "done", label);
        w.podmanRuns();
        const job = await w.act({ action: "new", ...second });
        assert.deepEqual([job.state, job.reason], ["failed", SHARED_HISTORY_NAME], `${label}, kept ${kept}`);
        assert.deepEqual(w.podmanRuns(), [], `${label}, kept ${kept}`);
        assert.equal(readlinkSync(link), target, `${label}, kept ${kept}`);
        assert.equal(existsSync(w.record(second.name)), false, `${label}, kept ${kept}`);
      }
      // Once the other box is deleted with its data, the folder takes its own box and history link.
      assert.equal((await w.act({ action: "rm", name: first.name, data: true })).state, "done", label);
      assert.equal((await w.act({ action: "new", ...second })).state, "done", label);
      assert.ok(readlinkSync(link).startsWith(`${w.boxHome(second.name)}/`), label);
    }
  }
});

test("B29: the kept home comes back to its own project also when its record names the folder through a link", async () => {
  const w = world();
  const web = w.project("web");
  symlinkSync(join(w.root, "code"), join(w.root, "link-code"));
  // A record as written before the check, naming the same folder through a link.
  mkdirSync(join(w.dataDir, "boxes", "web"), { recursive: true });
  writeFileSync(
    w.record("web"),
    JSON.stringify({ port: 47150, project: join(w.root, "link-code", "web"), worktrees: null }),
  );
  const job = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([job.state, job.reason], ["done", null]);
  assert.equal(JSON.parse(readFileSync(w.record("web"), "utf8")).project, web);
  assert.ok(
    w
      .podmanRuns()
      .find((argv) => argv[0] === "run")
      ?.includes("--publish=127.0.0.1:47150:47150"),
  );
});

test("B29: a link in place of a folder leads to nothing: Delete Box with data removes the box's own files only, and a folder of the user's own stays in place of the history link", async () => {
  const w = world();
  const web = w.project("web");
  // The user's own Claude history of this folder from before: the plugin makes no link over it.
  const own = w.historyLink(web);
  mkdirSync(own, { recursive: true });
  writeFileSync(join(own, "chat.jsonl"), "mine\n");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.ok(lstatSync(own).isDirectory());
  assert.ok(w.logs.includes("box new: no history link for web, something else is at its place"));

  // The box puts links in its home to the daemon user's files: deleting with data removes the links, not their targets.
  const victim = join(w.root, "victim");
  mkdirSync(victim);
  writeFileSync(join(victim, "secret"), "keep\n");
  symlinkSync(victim, join(w.boxHome("web"), "linked-folder"));
  symlinkSync(join(victim, "secret"), join(w.boxHome("web"), "linked-file"));
  const job = await w.act({ action: "rm", name: "web", data: true });
  assert.equal(job.state, "done");
  assert.equal(readFileSync(join(victim, "secret"), "utf8"), "keep\n");
  assert.equal(readFileSync(join(own, "chat.jsonl"), "utf8"), "mine\n");
  assert.ok(existsSync(web));
});

test("B29: a missing Git value gets no entry and a log line; a value is quoted and escaped, never a line of its own", async () => {
  const w = world({ email: 'a"b\\c@example.com' });
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.equal(
    readFileSync(join(w.boxHome("web"), ".gitconfig"), "utf8"),
    '[user]\n\temail = "a\\"b\\\\c@example.com"\n',
  );
  assert.ok(w.logs.includes("box new: the daemon user's Git user.name is not set, the box gets none"));

  const none = world({});
  none.project("web");
  await none.act({ action: "new", name: "web", project: "prj_web" });
  assert.ok(!existsSync(join(none.boxHome("web"), ".gitconfig")));
  assert.ok(none.logs.includes("box new: the daemon user's Git user.email is not set, the box gets none"));
});

test("B298: the Git name of the settings goes into a new box and into one that is there with Set Up Again; one that isn't chosen comes from the computer's Git, and settings that can't be read leave a box as it is", async () => {
  let git: ChosenGit | null = { name: "Ada Example", email: "" };
  const w = world(undefined, undefined, false, { git: () => git });
  writeFileSync(join(w.home, "git-user.email"), "computer@example.com\n");
  const written = (name: string) => readFileSync(join(w.boxHome(name), ".gitconfig"), "utf8");
  // Those since it was last asked.
  const execs = () => w.podmanRuns().filter((argv) => argv[0] === "exec" && argv.includes(GIT_IDENTITY_SCRIPT));
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.equal(written("web"), '[user]\n\tname = "Ada Example"\n\temail = "computer@example.com"\n');

  git = { name: "Bo Example", email: "bo@example.com" };
  await w.act({ action: "renew", name: "web" });
  assert.deepEqual(execs(), [gitIdentityExec("web", "name", "Bo Example", "email", "bo@example.com")]);

  git = null;
  await w.act({ action: "renew", name: "web" });
  assert.deepEqual(execs(), [], "the box keeps what it has");
  assert.ok(
    w.logs.includes("box renew: the boxes' settings could not be read, the box keeps its own Git name and e-mail"),
  );
  w.project("blog");
  await w.act({ action: "new", name: "blog", project: "prj_blog" });
  assert.match(written("blog"), /email = "computer@example\.com"/, "a new box gets the computer's");
  assert.ok(
    w.logs.includes(
      "box new: the boxes' settings could not be read, the box gets the daemon user's Git name and e-mail",
    ),
  );
});

test("B153: a Git the program check refuses is said as refused with its path and why at Create Box and at Set Up Again, never as not set or not readable", async () => {
  const w = world();
  w.project("web");
  // Git alone: a link in a safe folder first on the PATH, to a folder the group can write.
  const bin = join(w.root, "git-bin");
  const lib = join(w.root, "git-lib");
  mkdirSync(bin);
  mkdirSync(lib);
  writeFileSync(join(lib, "git"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  chmodSync(lib, 0o775);
  symlinkSync(join(lib, "git"), join(bin, "git"));
  w.daemonEnv.PATH = `${bin}:${PATH}`;
  const said = (action: string, key: string, keeps: string) =>
    `box ${action}: the daemon user's Git user.${key} was not read, as Git was refused (${lib} is writable by group or others), the box ${keeps}`;

  assert.equal((await w.act({ action: "new", name: "web", project: "prj_web" })).state, "done");
  assert.ok(!existsSync(join(w.boxHome("web"), ".gitconfig")));
  const git = () => w.logs.filter((line) => line.includes("daemon user's Git"));
  assert.deepEqual(git(), [said("new", "name", "gets none"), said("new", "email", "gets none")]);

  w.logs.length = 0;
  w.podmanRuns();
  assert.equal((await w.act({ action: "renew", name: "web" })).state, "done");
  assert.deepEqual(git(), [said("renew", "name", "keeps its own"), said("renew", "email", "keeps its own")]);
  assert.ok(!w.podmanRuns().some((argv) => argv[0] === "exec"));
});

test("B29 B150: a Podman step that fails ends the job refused with the step as its reason, its exit code and Podman's reason only in the log line", async () => {
  const w = world();
  w.project("web");
  writeFileSync(join(w.run, "podman-fail"), "run\n");
  const job = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([job.state, job.reason], ["refused", PODMAN_STEP_REFUSED.run]);
  assert.deepEqual(
    w.podmanRuns().map((argv) => argv[0]),
    // The last asks for a container the refused run left.
    ["image", "unshare", "run", "ps"],
  );
  assert.ok(
    w.logs.includes(`box action: new web: refused (${PODMAN_STEP_REFUSED.run}, exit 125: ${MARKER})`),
    w.logs.join("\n"),
  );
  assert.ok(!JSON.stringify(w.actions.list()).includes(MARKER));

  // The image check too: an exit other than 0 (there) or 1 (not there) builds nothing and makes nothing.
  writeFileSync(join(w.run, "podman-fail"), "image\n");
  const check = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([check.state, check.reason], ["refused", PODMAN_STEP_REFUSED.imageCheck]);
  assert.deepEqual(w.podmanRuns(), [["image", "exists", BOX_IMAGE]]);
  assert.ok(w.logs.includes(`box action: new web: refused (${PODMAN_STEP_REFUSED.imageCheck}, exit 125)`));

  // What a program in the box printed is none of Podman's reasons.
  writeFileSync(join(w.run, "podman-fail"), "exec\n");
  assert.equal((await w.act({ action: "new", name: "web", project: "prj_web" })).reason, PODMAN_STEP_REFUSED.rights);
  assert.ok(
    w.logs.includes(`box action: new web: refused (${PODMAN_STEP_REFUSED.rights}, exit 125)`),
    w.logs.join("\n"),
  );
});

test("B129: pasta too old is read from each way it says so: the new release's remap refusal, and the option it does not know in glibc's, musl's or a translated getopt message; no other pasta error", () => {
  const failed = (out: string) => `Error: pasta failed with exit code 1:\n${out}\n`;
  for (const out of [
    "Invalid address to remap to host: none",
    "pasta: unrecognized option '--map-guest-addr'",
    "pasta: unrecognized option '--map-host-loopback'",
    "pasta: unrecognized option: map-guest-addr",
    "pasta: unrecognized option: map-host-loopback",
    "pasta: Unbekannte Option »--map-guest-addr«",
  ])
    assert.equal(pastaTooOld(failed(out)), true, out);
  for (const out of [
    "Failed to open tun/tap interface: No such device",
    "pasta: unrecognized option '--frobnicate'",
    "pasta: unrecognized option: frobnicate",
  ])
    assert.equal(pastaTooOld(failed(out)), false, out);
  assert.equal(pastaTooOld("Error: unrecognized option: map-guest-addr\n"), false, "not pasta's");
});

test("B105: a box run that pasta refuses as too old ends the job failed with the fixed reason naming pasta and its least release, and the creation mark says so to the starters", async () => {
  const w = world();
  w.project("web");
  writeFileSync(join(w.run, "podman-pasta"), "");
  const job = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([job.state, job.reason], ["failed", PASTA_TOO_OLD]);
  assert.match(PASTA_TOO_OLD, /pasta.*after 9 April 2025/);
  assert.equal(readFileSync(join(w.dataDir, "boxes", "web", CREATING_FILE), "utf8"), CREATE_PASTA_TOO_OLD);
  assert.ok(
    w.logs.some((l) => l.includes("pasta") && l.includes("too old")),
    w.logs.join("\n"),
  );
  // The container Podman made before pasta refused goes, so the next try meets pasta again, not the name in use.
  const runs = w.podmanRuns();
  const failedRun = runs.findIndex((argv) => argv[0] === "run" && !argv.includes("--rm"));
  assert.deepEqual(
    runs.slice(failedRun + 1).map((argv) => argv[0]),
    ["ps", "rm"],
  );
  assert.equal(readFileSync(join(w.run, "podman-containers"), "utf8"), "");
  // Set Up Again of a box deleted without its data meets the same pasta.
  rmSync(join(w.run, "podman-pasta"));
  await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.equal(existsSync(join(w.dataDir, "boxes", "web", CREATING_FILE)), false, "the box was made");
  await w.act({ action: "rm", name: "web" });
  writeFileSync(join(w.run, "podman-pasta"), "");
  const again = await w.act({ action: "renew", name: "web" });
  assert.deepEqual([again.state, again.reason], ["failed", PASTA_TOO_OLD]);
  // B129: no old box to bring back: its next start says pasta too, not that the box could not start.
  assert.equal(readFileSync(join(w.dataDir, "boxes", "web", CREATING_FILE), "utf8"), CREATE_PASTA_TOO_OLD);
});

test("B27: a run Podman refuses for the box's name or its preview port says so with its fixed reason, the port from the box's own record, and nothing Podman printed reaches job or log", async () => {
  const w = world();
  w.project("web");
  // Refused at every port it tries: it keeps its own, and the job names that.
  await w.act({ action: "new", name: "web", project: "prj_web" });
  await w.act({ action: "rm", name: "web" });
  writeFileSync(join(w.run, "podman-run-refuses"), PORT_IN_USE);
  const port = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([port.state, port.reason, port.port], ["failed", PREVIEW_PORT_TAKEN, 27500]);
  assert.ok(w.logs.includes(`box action: new web: failed (${PREVIEW_PORT_TAKEN}: 27500)`), w.logs.join("\n"));
  // The refused run's container is gone, so the next try works once the port is free.
  assert.equal(readFileSync(join(w.run, "podman-containers"), "utf8"), "");
  rmSync(join(w.run, "podman-run-refuses"));
  assert.equal((await w.act({ action: "new", name: "web", project: "prj_web" })).state, "done");

  const there = `${JSON.stringify({ id: "c".repeat(64), name: containerName("web"), run: "another" })}\n`;
  writeFileSync(join(w.run, "podman-containers"), there);
  const name = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([name.state, name.reason, name.port], ["failed", BOX_NAME_TAKEN, undefined]);
  assert.ok(w.logs.includes(`box action: new web: failed (${BOX_NAME_TAKEN})`), w.logs.join("\n"));
  assert.equal(readFileSync(join(w.run, "podman-containers"), "utf8"), there);
  assert.ok(!`${w.logs.join("\n")}${JSON.stringify(w.actions.list())}`.includes("PODMAN-OUTPUT-MARKER"));
});

test("B197 B27: a further preview port that is taken is named, the box's first one when Podman names none of its own", async () => {
  const w = world(undefined, undefined, false, { previews: () => 3 });
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  await w.act({ action: "rm", name: "web" });
  for (const [said, port] of [
    [27101, 27101],
    [27103, 27500],
    [27501, 27500],
  ] as const) {
    writeFileSync(join(w.run, "podman-run-refuses"), PORT_IN_USE.replaceAll("27500", String(said)));
    // As for a start, which leaves the box its port.
    await w.actions.ensure("web", "prj_web", async () => w.projects);
    await w.actions.settled();
    const job = w.actions.list().find((j) => j.name === "web")!;
    assert.deepEqual([job.state, job.reason, job.port], ["failed", PREVIEW_PORT_TAKEN, port], String(said));
    assert.equal(boxJobSchema.parse(job).port, port);
  }
});

/** The first preview port in the record of the box `name`. */
const portOf = (w: ReturnType<typeof world>, name: string): number =>
  (JSON.parse(readFileSync(w.record(name), "utf8")) as { port: number }).port;

test("B231 B27: Create Box makes a new box with the next preview port while another program holds one of its own, also a further one, and leaves nothing of the refused tries", async () => {
  const w = world(undefined, undefined, false, { previews: () => 5 });
  w.project("web");
  w.project("api");
  const held = join(w.run, "podman-taken-ports");
  // The first port of the first slot, and the last further one of the second.
  writeFileSync(held, "27500\n27107\n");
  const job = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([job.state, job.reason, job.port], ["done", null, undefined], w.logs.join("\n"));
  assert.equal(portOf(w, "web"), 27502);
  const ports = [27502, 27108, 27109, 27110, 27111];
  assert.deepEqual(
    previewArgs(w.podmanRuns()).filter((arg) => arg.startsWith("--publish")),
    ports.map((port) => `--publish=127.0.0.1:${port}:${port}`),
  );
  assert.deepEqual(containersOf(w), [[containerName("web"), "running"]]);
  assert.deepEqual(
    w.logs.filter((line) => line.includes("preview port")),
    [
      "box web: another program holds its preview port 27500, so it gets 27501",
      "box web: another program holds its preview port 27107, so it gets 27502",
    ],
  );
  // Free again, the lowest goes to the next box.
  writeFileSync(held, "");
  await w.act({ action: "new", name: "api", project: "prj_api" });
  assert.equal(portOf(w, "api"), 27500);
});

test("B231 B27: Create Box gives up after ten preview ports other programs hold, naming the last, and the next try works once that is free", async () => {
  const w = world();
  w.project("web");
  const held = join(w.run, "podman-taken-ports");
  writeFileSync(held, Array.from({ length: 100 }, (_, i) => `${PREVIEW_PORTS.first + i}\n`).join(""));
  const job = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([job.state, job.reason, job.port], ["failed", PREVIEW_PORT_TAKEN, 27509]);
  assert.equal(w.podmanRuns().filter(([step, detach]) => step === "run" && detach === "--detach").length, 10);
  assert.deepEqual([portOf(w, "web"), containersOf(w)], [27509, []]);
  writeFileSync(held, "27500\n");
  assert.equal((await w.act({ action: "new", name: "web", project: "prj_web" })).state, "done");
  assert.equal(portOf(w, "web"), 27509);
});

test("B231 B27: a box that never ran gets the next preview port also at a later Create Box, and nobody is told", async () => {
  const w = world();
  w.project("web");
  const create = () => w.act({ action: "new", name: "web", project: "prj_web" });
  const [held, refuses] = [join(w.run, "podman-taken-ports"), join(w.run, "podman-run-refuses")];
  // The first try fails for something else, which leaves the record; then another program takes the port.
  writeFileSync(refuses, "Error: no space left on device\n");
  assert.equal((await create()).state, "refused");
  assert.equal(portOf(w, "web"), 27500);
  rmSync(refuses);
  writeFileSync(held, "27500\n");
  const made = await create();
  assert.deepEqual([made.state, made.moved], ["done", undefined], w.logs.join("\n"));
  const record = readFileSync(w.record("web"), "utf8");
  assert.deepEqual([portOf(w, "web"), record.includes("made")], [27501, false]);
});

/** Starts the box's project as an agent does whose box is missing (`BoxActions.ensure`), to the job's end. */
async function ensured(w: ReturnType<typeof world>, name: string) {
  await w.actions.ensure(name, `prj_${name}`, async () => w.projects);
  await w.actions.settled();
  return w.actions.list().find((j) => j.name === name)!;
}

test("B314 B27: Create Box and Set Up Again move a box whose preview port is taken to the next free place with all its ports, say the new address and keep home and chats; a free port stays", async () => {
  for (const boxMode of [false, true]) {
    const w = world(undefined, undefined, boxMode, { previews: () => 3 });
    w.project("web");
    const held = join(w.run, "podman-taken-ports");
    await w.act({ action: "new", name: "web", project: "prj_web" });
    const chat = join(w.boxHome("web"), "chat");
    writeFileSync(chat, "kept");
    const published = () => previewArgs(w.podmanRuns()).filter((arg) => arg.startsWith("--publish"));
    const all = (ports: readonly number[]) => ports.map((port) => `--publish=127.0.0.1:${port}:${port}`);

    // Stopped, its port goes to another program; also a further one of the next place is taken.
    await w.act({ action: "stop", name: "web" });
    writeFileSync(held, "27500\n27105\n");
    w.podmanRuns();
    const again = await w.act({ action: "renew", name: "web" });
    assert.deepEqual([again.state, again.moved], ["done", { from: 27500, to: 27502 }], w.logs.join("\n"));
    assert.deepEqual(boxJobSchema.parse(again).moved, again.moved);
    assert.equal(portOf(w, "web"), 27502);
    assert.deepEqual(published(), all([27502, 27108, 27109]));
    assertOneBox(w, "web", "exited", "stopped as it was");

    // Taken away with its data kept: the same at Create Box.
    await w.act({ action: "rm", name: "web" });
    writeFileSync(held, "27109\n");
    w.podmanRuns();
    const made = await w.act({ action: "new", name: "web", project: "prj_web" });
    assert.deepEqual([made.state, made.moved], ["done", { from: 27502, to: 27500 }], w.logs.join("\n"));
    assert.deepEqual(published(), all([27500, 27100, 27101]));
    assert.equal(readFileSync(chat, "utf8"), "kept");

    // Free: both keep it, and there is nothing to say.
    for (const request of [
      { action: "renew", name: "web" },
      { action: "rm", name: "web" },
      { action: "new", name: "web", project: "prj_web" },
    ]) {
      const kept = await w.act(request);
      assert.deepEqual([kept.state, kept.moved, portOf(w, "web")], ["done", undefined, 27500], request.action);
    }
  }
});

test("B314: a job that gave a box another preview port says which of its ports was taken, where that is not the first one", async () => {
  const w = world(undefined, undefined, false, { previews: () => 2 });
  const held = join(w.run, "podman-taken-ports");
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  writeFileSync(held, "27100\n");
  const further = await w.act({ action: "renew", name: "web" });
  assert.deepEqual([further.moved, further.taken], [{ from: 27500, to: 27501 }, 27100]);
  assert.equal(boxJobSchema.parse(further).taken, 27100);
  writeFileSync(held, "27501\n");
  assert.deepEqual((await w.act({ action: "stop", name: "web" })).moved, undefined);
  const first = await w.act({ action: "renew", name: "web" });
  assert.deepEqual([first.moved, "taken" in first], [{ from: 27501, to: 27500 }, false]);

  // A creation cut off at another port, whose box is then set up again: no job knows any more what was taken.
  const note = `${"0".repeat(8)}-0000-0000-0000-${"0".repeat(12)} 27503`;
  writeFileSync(join(w.dataDir, "boxes", "web", "run"), note);
  const later = await w.act({ action: "renew", name: "web" });
  assert.deepEqual([later.moved, later.taken], [{ from: 27503, to: 27500 }, null]);
});

test("B314: a box of the older range moves whole to the new one, and never to a place another box has or had before its swap", async () => {
  const w = world(undefined, undefined, false, { previews: () => 2 });
  for (const name of ["old", "web"]) w.project(name);
  await w.act({ action: "new", name: "old", project: "prj_old" });
  writeFileSync(w.record("old"), readFileSync(w.record("old"), "utf8").replace("27500", "47101"));
  await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.equal(portOf(w, "web"), 27500);
  writeFileSync(join(w.run, "podman-taken-ports"), "47101\n");
  w.podmanRuns();
  assert.deepEqual((await w.act({ action: "renew", name: "old" })).moved, { from: 47101, to: 27502 });
  assert.deepEqual(
    previewArgs(w.podmanRuns()).filter((arg) => arg.startsWith("--publish")),
    [27502, 27108].map((port) => `--publish=127.0.0.1:${port}:${port}`),
  );
});

test("B314: an update, a Start and a start that makes a missing box leave a box that ran its preview port, name the taken one and leave the box as it was", async () => {
  const w = world(undefined, undefined, false, { previews: () => 2 });
  w.project("web");
  const held = join(w.run, "podman-taken-ports");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  await w.act({ action: "stop", name: "web" });
  const record = readFileSync(w.record("web"), "utf8");
  for (const port of [27500, 27100]) {
    writeFileSync(held, `${port}\n`);
    const update = await w.builtIn.renew("web", 60_000, "there", false);
    assert.deepEqual(update.kind === "failed" && [update.failure, update.port], ["portTaken", port]);
    for (const action of ["start", "restart"]) {
      const start = await w.act({ action, name: "web" });
      assert.deepEqual([start.state, start.reason, start.port], ["failed", PREVIEW_PORT_TAKEN, port], action);
      assert.ok(w.logs.includes(`box action: ${action} web: failed (${PREVIEW_PORT_TAKEN}: ${port})`));
    }
    assert.equal(readFileSync(w.record("web"), "utf8"), record);
    assertOneBox(w, "web", "exited", "as it was");
  }
  // Any other refusal of Podman's is one as before.
  writeFileSync(held, "");
  writeFileSync(join(w.run, "podman-fail"), "start\n");
  assert.equal((await w.act({ action: "start", name: "web" })).reason, PODMAN_STEP_REFUSED.start);
  rmSync(join(w.run, "podman-fail"));

  await w.act({ action: "rm", name: "web" });
  writeFileSync(held, "27500\n");
  const missing = await ensured(w, "web");
  assert.deepEqual([missing.state, missing.reason, missing.port], ["failed", PREVIEW_PORT_TAKEN, 27500]);
  assert.equal(readFileSync(w.record("web"), "utf8"), record);
  assert.ok(!JSON.stringify(w.actions.list()).includes(MARKER));
  // The next start in it says so too, until someone presses Create Box.
  const starter = starterIn(w, "web");
  assert.equal(await starter.code, 1);
  assert.equal(starter.stderr(), `Agentbox: ${OWN_STARTER_SENTENCES.madePortTaken.replace("<port>", "27500")}\n`);
  assert.deepEqual((await w.act({ action: "new", name: "web", project: "prj_web" })).moved, { from: 27500, to: 27501 });
});

test("B314 B30: a Set Up Again that finds no free place, or is cut off on its way to one, leaves the box its old port", async () => {
  const w = world();
  w.project("web");
  w.project("api");
  const held = join(w.run, "podman-taken-ports");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  await w.act({ action: "stop", name: "web" });
  const record = readFileSync(w.record("web"), "utf8");
  writeFileSync(held, Array.from({ length: 100 }, (_, i) => `${PREVIEW_PORTS.first + i}\n`).join(""));
  const none = await w.act({ action: "renew", name: "web" });
  assert.deepEqual([none.state, none.reason, none.port, none.moved], ["failed", PREVIEW_PORT_TAKEN, 27500, undefined]);
  assert.equal(readFileSync(w.record("web"), "utf8"), record);
  assertOneBox(w, "web", "exited", "the old box is back");

  // The daemon ends while the record names the new place and the old box lies put aside: another box gets neither.
  const { worktrees } = JSON.parse(record) as { worktrees: string };
  const swap = { there: true, running: false, port: 27500, worktrees, home: null, done: false, deletes: false };
  writeFileSync(join(w.dataDir, "boxes", "web", "swap.json"), JSON.stringify(swap));
  writeFileSync(w.record("web"), record.replace("27500", "27501"));
  const file = join(w.run, "podman-containers");
  writeFileSync(file, readFileSync(file, "utf8").replace(`"${containerName("web")}"`, `"${containerName("web")}.old"`));
  writeFileSync(held, "");
  await w.act({ action: "new", name: "api", project: "prj_api" });
  assert.equal(portOf(w, "api"), 27502);
  await w.builtIn.settleSwaps();
  assert.equal(readFileSync(w.record("web"), "utf8"), record);
  await w.act({ action: "rm", name: "api" });
  assertOneBox(w, "web", "exited", "the old box is back with its port");

  // So it is at Create Box, whether the last try fails for a taken port or for anything else.
  await w.act({ action: "rm", name: "web" });
  writeFileSync(held, Array.from({ length: 100 }, (_, i) => `${PREVIEW_PORTS.first + i}\n`).join(""));
  const create = () => w.act({ action: "new", name: "web", project: "prj_web" });
  const full = await create();
  assert.deepEqual([full.state, full.port, full.moved], ["failed", 27500, undefined]);
  assert.equal(readFileSync(w.record("web"), "utf8"), record);
  writeFileSync(held, "27500\n");
  assert.deepEqual((await create()).moved, { from: 27500, to: 27501 });
});

/** The box's containers, each with its first preview port. */
const portsOf = (w: ReturnType<typeof world>): [string, string][] =>
  notes<{ name: string; ports: string[] }>(join(w.run, "podman-containers")).map(({ name, ports }) => [
    name,
    ports[0]!,
  ]);

/** Cuts off the run at `port`, whose container Podman makes when it `comes` up; once `stopped` the plugin gets no answer any more. */
function cutRunAt(
  w: ReturnType<typeof world>,
  time: ReturnType<typeof manualClock>,
  port: number,
  { how, comes }: { how: "timeout" | "stopped"; comes: boolean },
): () => void {
  const podman = w.command.podman.bind(w.command);
  let cut = false;
  w.command.podman = async (argv, limits) => {
    if (cut && how === "stopped") return { ok: false, kind: how, reason: logLine`planted` };
    if (argv[0] !== "run" || !argv.includes(`--publish=127.0.0.1:${port}:${port}`)) return podman(argv, limits);
    if (comes) await podman(argv, limits);
    cut = true;
    if (how === "timeout") time.advance(BUILT_IN_RENEW_TIMEOUT_MS);
    return { ok: false, kind: how, reason: logLine`planted` };
  };
  return () => (w.command.podman = podman);
}

test("B314 B30: a Set Up Again cut off in its run at the new port keeps the box that runs, with its port in the record, and says the new address; else the old box is back at its own", async () => {
  for (const how of ["timeout", "stopped"] as const)
    for (const comes of [true, false]) {
      const why = `${how}, ${comes}`;
      const time = manualClock();
      const w = world(undefined, undefined, false, { clock: time.clock });
      w.project("web");
      await w.act({ action: "new", name: "web", project: "prj_web" });
      await w.act({ action: "stop", name: "web" });
      writeFileSync(join(w.run, "podman-taken-ports"), "27500\n");
      const podmanBack = cutRunAt(w, time, 27501, { how, comes });
      const job = await w.act({ action: "renew", name: "web" });
      assert.equal(job.state, "failed", why);
      podmanBack();
      const v = how === "timeout" ? w : world(undefined, undefined, false, { root: w.root });
      // The plugin's next start ends what its stop left; the row shows the address then.
      await v.builtIn.settleSwaps();
      const port = comes ? 27501 : 27500;
      assert.deepEqual(job.moved, comes && how === "timeout" ? { from: 27500, to: 27501 } : undefined, why);
      assertOneBox(v, "web", "exited", why);
      assert.deepEqual([portsOf(v), portOf(v, "web")], [[[containerName("web"), String(port)]], port], why);
      // The next box gets another one, and an update leaves the address as it is.
      for (const name of ["web", "api"]) if (v !== w || name !== "web") v.project(name);
      writeFileSync(join(w.run, "podman-taken-ports"), "");
      await v.act({ action: "new", name: "api", project: "prj_api" });
      assert.equal(portOf(v, "api"), comes ? 27500 : 27501, why);
      assert.equal((await v.builtIn.renew("web", 60_000, "there", false)).kind, "done", v.logs.join("\n"));
      assert.equal(portOf(v, "web"), port, why);
    }
});

test("B314 B30: a swap whose new container Podman made only after the old port was back in the record ends with the port of the container that is there, also with a note that can't be read", async () => {
  for (const runs of [true, false])
    for (const readable of runs ? [true] : [true, false]) {
      const w = world();
      w.project("web");
      await w.act({ action: "new", name: "web", project: "prj_web" });
      const [old] = notes<Record<string, unknown>>(join(w.run, "podman-containers"));
      const fresh = { ...old, id: "b".repeat(64), ports: ["27501"], state: runs ? "running" : "created" };
      const both = [{ ...old, name: asideName("web"), state: "exited" }, fresh];
      writeFileSync(join(w.run, "podman-containers"), both.map((one) => `${JSON.stringify(one)}\n`).join(""));
      const { worktrees } = JSON.parse(readFileSync(w.record("web"), "utf8")) as { worktrees: string | null };
      const note = { there: true, running: true, port: 27500, worktrees, home: null, done: false, deletes: false };
      writeFileSync(join(w.dataDir, "boxes", "web", SWAP_FILE), readable ? JSON.stringify(note) : "{");
      // Where the new one runs the record has the old port again, else still the new one.
      if (!runs) writeFileSync(w.record("web"), readFileSync(w.record("web"), "utf8").replace("27500", "27501"));
      await w.builtIn.settleSwaps();
      const port = runs ? 27501 : 27500;
      const why = `${runs}, ${readable}`;
      assert.deepEqual([portsOf(w), portOf(w, "web")], [[[containerName("web"), String(port)]], port], why);
    }
});

test("B314 B33: a Create Box cut off in its run at the new port keeps both ports for the box; the next one goes back to the port people know or says the new address, a start's to that port alone", async () => {
  for (const how of ["timeout", "stopped"] as const)
    for (const comes of [true, false])
      for (const next of ["free", "taken", "start"] as const) {
        const why = `${how}, ${comes}, ${next}`;
        const time = manualClock();
        const w = world(undefined, undefined, false, { clock: time.clock });
        const held = join(w.run, "podman-taken-ports");
        for (const name of ["web", "api"]) w.project(name);
        await w.act({ action: "new", name: "web", project: "prj_web" });
        await w.act({ action: "rm", name: "web" });
        writeFileSync(held, "27500\n");
        const podmanBack = cutRunAt(w, time, 27501, { how, comes });
        const job = await w.act({ action: "new", name: "web", project: "prj_web" });
        assert.deepEqual([job.state, job.moved], ["failed", undefined], why);
        podmanBack();
        if (comes) assert.deepEqual(portsOf(w), [[containerName("web"), String(portOf(w, "web"))]], why);
        writeFileSync(held, "");
        await w.act({ action: "new", name: "api", project: "prj_api" });
        assert.equal(portOf(w, "api"), 27502, why);
        if (next !== "free") writeFileSync(held, "27500\n");
        if (next === "start") {
          const start = await ensured(w, "web");
          assert.deepEqual([start.reason, start.port, start.moved], [PREVIEW_PORT_TAKEN, 27500, undefined], why);
          assert.equal(portOf(w, "web"), 27500, why);
          continue;
        }
        const again = await w.act({ action: "new", name: "web", project: "prj_web" });
        const port = next === "free" ? 27500 : 27501;
        assert.deepEqual(
          [again.state, again.moved],
          ["done", next === "free" ? undefined : { from: 27500, to: 27501 }],
          why,
        );
        assert.deepEqual(portsOf(w).at(-1), [containerName("web"), String(port)], why);
        assert.equal(portOf(w, "web"), port, why);
      }
});

test("B231 B27: a refused try whose container can't be removed is the last one, and the job names the port", async () => {
  const w = world();
  w.project("web");
  const held = join(w.run, "podman-taken-ports");
  writeFileSync(held, "27500\n");
  writeFileSync(join(w.run, "podman-fail"), "made\n");
  const job = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([job.state, job.reason, job.port], ["failed", PREVIEW_PORT_TAKEN, 27500]);
  assert.equal(portOf(w, "web"), 27500);
  // It is that box until it ran: Set Up Again brings back a container that never did, Start then runs it.
  const neverRan = () => readFileSync(w.record("web"), "utf8").includes('"made":false');
  assert.equal((await w.act({ action: "renew", name: "web" })).port, 27500, "nor does Set Up Again go on beside it");
  assert.ok(neverRan());
  writeFileSync(held, "");
  assert.equal((await w.act({ action: "start", name: "web" })).state, "done");
  assert.ok(!neverRan());
});

test("B231 B29: a box keeps its preview port at Create Box, Set Up Again and an update, also one of the older range, and no new box gets a port that goes with it", async () => {
  const w = world(undefined, undefined, false, { previews: () => 5 });
  for (const name of ["old", "web", "api"]) w.project(name);
  await w.act({ action: "new", name: "old", project: "prj_old" });
  // As an earlier version made it.
  const record = readFileSync(w.record("old"), "utf8").replace("27500", "47101");
  writeFileSync(w.record("old"), record);
  const published = () =>
    previewArgs(w.podmanRuns())
      .filter((arg) => arg.startsWith("--publish"))
      .map((arg) => Number(arg.split(":")[1]));
  const own = [47101, 27104, 27105, 27106, 27107];
  w.podmanRuns();
  assert.equal((await w.act({ action: "renew", name: "old" })).state, "done");
  assert.deepEqual(published(), own);
  assert.equal((await w.builtIn.renew("old", 60_000, "there", false)).kind, "done", "as an update does");
  assert.deepEqual(published(), own);

  const all = [...own];
  for (const [name, first] of [
    ["web", 27500],
    ["api", 27502],
  ] as const) {
    assert.equal((await w.act({ action: "new", name, project: `prj_${name}` })).state, "done");
    assert.equal(portOf(w, name), first);
    all.push(...published());
  }
  assert.equal(new Set(all).size, 15, "no two boxes share a port");

  await w.act({ action: "rm", name: "old" });
  assert.equal((await w.act({ action: "new", name: "old", project: "prj_old" })).state, "done");
  assert.deepEqual(published(), own);
  assert.equal(readFileSync(w.record("old"), "utf8"), record);
});

/** What the last `podman run` of `runs` gives a box of its previews. */
const previewArgs = (runs: string[][]) =>
  runs
    .filter(([step, detach]) => step === "run" && detach === "--detach")
    .at(-1)!
    .filter((arg) => /^--(publish|env=PREVIEW|label=.*preview)/.test(arg));

test("B197: a box gets as many preview addresses as set when it is made or set up again, up and down, the first as before and all on 127.0.0.1", async () => {
  for (const boxMode of [false, true]) {
    let previews = 1;
    const origin = "https://host.example.com";
    const env = { AGENTBOX_PREVIEW_BASE: origin };
    const w = world(undefined, undefined, boxMode, { previews: () => previews, env });
    w.project("api");
    w.project("web");
    const args = (first: number, more: number[]) => {
      const ports = [first, ...more];
      const urls = ports.map((port) => `${origin}:${port}`);
      return [
        `--label=paseo-agentbox.preview-port=${first}`,
        ...(more.length === 0 ? [] : [`--label=paseo-agentbox.more-preview-ports=${more.join(",")}`]),
        ...ports.map((port) => `--publish=127.0.0.1:${port}:${port}`),
        `--env=PREVIEW_URL=${urls[0]}`,
        ...(more.length === 0 ? [] : [`--env=PREVIEW_URLS=${urls.join(" ")}`]),
      ];
    };
    const act = async (request: Record<string, unknown>) => {
      const job = await w.act(request);
      assert.deepEqual([job.state, job.reason], ["done", null], w.logs.join("\n"));
      return previewArgs(w.podmanRuns());
    };
    assert.deepEqual(await act({ action: "new", name: "api", project: "prj_api" }), args(27500, []));
    previews = 5;
    assert.deepEqual(
      await act({ action: "new", name: "web", project: "prj_web" }),
      args(27501, [27104, 27105, 27106, 27107]),
    );
    const record = readFileSync(w.record("web"), "utf8");
    for (const [count, more] of [
      [2, [27104]],
      [1, []],
      [3, [27104, 27105]],
    ] as const) {
      previews = count;
      assert.deepEqual(await act({ action: "renew", name: "web" }), args(27501, [...more]), `${count}`);
      assert.equal(readFileSync(w.record("web"), "utf8"), record, "the record keeps the first port alone");
    }
    // Deleted with its data, all its ports are free again: the next box gets them.
    assert.equal((await w.act({ action: "rm", name: "web", data: true })).state, "done");
    w.project("new");
    assert.deepEqual(await act({ action: "new", name: "new", project: "prj_new" }), args(27501, [27104, 27105]));
  }
});

test("B197: a number that never comes ends Set Up Again as timed out, with the old box as it was", async () => {
  const time = manualClock();
  let asked: (() => void) | null = null;
  const w = world(undefined, undefined, false, {
    clock: time.clock,
    previews: () => {
      if (asked === null) return 1;
      asked();
      return new Promise<number>(() => {});
    },
  });
  w.project("web");
  assert.equal((await w.act({ action: "new", name: "web", project: "prj_web" })).state, "done");
  w.podmanRuns();
  const stuck = new Promise<void>((resolve) => (asked = resolve));
  const renewed = w.builtIn.renew("web", 60_000);
  await stuck;
  time.advance(60_000);
  const outcome = await renewed;
  assert.deepEqual([outcome.kind, outcome.kind === "failed" && outcome.failure], ["failed", "timeout"]);
  assert.ok(!w.podmanRuns().some(([step]) => step === "rm" || step === "run"), "nothing of the box went");
});

test("B197: the shared box gets as many preview addresses as set, too", async () => {
  const w = world(undefined, undefined, false, { previews: () => 2 });
  await w.actions.ensure(NO_BOX, null, async () => []);
  await w.actions.settled();
  assert.ok(previewArgs(w.podmanRuns()).includes("--env=PREVIEW_URLS=http://127.0.0.1:27500 http://127.0.0.1:27100"));
});

test("B27: a refused run removes only the container it made: one of the same name stays, also when Podman's words for a taken name are not known", async () => {
  const w = world();
  w.project("web");
  const there = `${JSON.stringify({ id: "c".repeat(64), name: containerName("web"), run: "another" })}\n`;
  writeFileSync(join(w.run, "podman-containers"), there);
  writeFileSync(join(w.run, "podman-name-words"), "Error: some other words\n");
  const job = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([job.state, job.reason], ["refused", PODMAN_STEP_REFUSED.run]);
  assert.equal(readFileSync(join(w.run, "podman-containers"), "utf8"), there);
  assert.ok(!w.podmanRuns().some((argv) => argv[0] === "rm"));
});

test("B154: with the daemon in a systemd user unit, podman run and podman start of a box run in a scope of their own, no other step does", async () => {
  const w = world(undefined, undefined, false, { cgroup: IN_UNIT, systemdRun: true });
  w.project("web");
  const podman = join(podmanFolder(), "podman");
  for (const request of [
    { action: "new", name: "web", project: "prj_web" },
    { action: "stop", name: "web" },
    { action: "start", name: "web" },
    { action: "renew", name: "web" },
  ])
    assert.equal((await w.act(request)).state, "done", request.action);
  const scoped = systemdRuns(w.run);
  const starts = `${SCOPE_OPTIONS.join(" ")} ${podman} `;
  assert.deepEqual(
    scoped.map((line) => (line.startsWith(starts) ? line.slice(starts.length).split(" ")[0] : line)),
    ["run", "start", "run"],
  );
  // Podman gets the same arguments as without a scope.
  const boxRuns = w.podmanRuns().filter((argv) => argv[0] === "start" || argv.includes("--detach"));
  assert.deepEqual(
    boxRuns.map((argv) => starts + argv.join(" ")),
    scoped,
  );
});

test("B154: no scope outside a unit, systemd-run there or not, nor in box mode, where the network is the Podman service's", async () => {
  for (const [boxMode, cgroup, systemdRun] of [
    [false, NO_UNIT, false],
    [false, NO_UNIT, true],
    [true, IN_UNIT, true],
    [true, IN_UNIT, false],
  ] as const) {
    const w = world(undefined, undefined, boxMode, { cgroup, systemdRun });
    w.project("web");
    assert.equal((await w.act({ action: "new", name: "web", project: "prj_web" })).state, "done");
    assert.equal((await w.act({ action: "start", name: "web" })).state, "done");
    assert.deepEqual(systemdRuns(w.run), []);
  }
});

test("B154: in a unit without systemd-run a box is neither made, set up again nor started, with the fixed reason and nothing changed; Stop still works", async () => {
  const w = world(undefined, undefined, false, { cgroup: IN_UNIT });
  const web = w.project("web");
  // The box of an earlier version of the plugin.
  mkdirSync(w.boxHome("old"), { recursive: true });
  const old = w.project("old");
  writeFileSync(w.record("old"), JSON.stringify({ port: 47101, project: old, worktrees: null }));
  for (const request of [
    { action: "new", name: "web", project: "prj_web" },
    { action: "renew", name: "old" },
    { action: "start", name: "old" },
  ]) {
    const job = await w.act(request);
    assert.deepEqual([job.state, job.reason], ["failed", NO_SYSTEMD_RUN], request.action);
  }
  assert.deepEqual(w.podmanRuns(), [], "no owner changed, no box removed");
  assert.equal(existsSync(w.boxHome("web")), false);
  assert.ok(existsSync(web));
  assert.equal((await w.act({ action: "stop", name: "old" })).state, "done");
});

test("B154: a user service counts whatever its name, and with a cgroup of its own below it", async () => {
  const slice = "0::/user.slice/user-1000.slice/user@1000.service/app.slice";
  for (const [cgroup, scoped] of [
    [`${slice}/app-paseo\\x2ddesktop@autostart.service\n`, true],
    [`${slice}/paseo.service/main\n`, true],
    [`1:name=systemd:/user.slice/user-1000.slice/user@1000.service/paseo.service\n`, true],
    [`${slice}/app-terminal.scope\n`, false],
    ["0::/user.slice/user-1000.slice/session-3.scope\n", false],
    ["0::/system.slice/paseo.service\n", false],
    ["", false],
  ] as const) {
    const w = world(undefined, undefined, false, { cgroup, systemdRun: true });
    assert.equal((await w.act({ action: "start", name: "web" })).state, "done");
    assert.equal(systemdRuns(w.run).length, scoped ? 1 : 0, cgroup);
  }
});

test("B154: Stop, Start, Restart and Set Up Again each take the mark of a box without a network away", async () => {
  const w = world();
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  const mark = join(w.dataDir, "boxes", "web", NO_NETWORK_FILE);
  for (const action of ["stop", "start", "restart", "renew"]) {
    writeFileSync(mark, "");
    assert.equal((await w.act({ action, name: "web" })).state, "done", action);
    assert.equal(existsSync(mark), false, action);
  }
});
