import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import {
  foldersCommand,
  forgetFoldersCommand,
  GUARD_OFF_COMMAND,
  GUARD_ON_COMMAND,
  handOverCommand,
  plainFolder,
  readFolders,
  rootsOf,
  takeBackCommand,
} from "../shared/box-mode-commands";
import { BOX_MODE_OFF_COMMAND, BOX_MODE_UPDATE_COMMAND } from "../shared/setup-checklist";
import { tempDir } from "./temp-dir";
import { propertyOptions } from "./property";

/*
 * The commands box mode's guide shows (invariant BM44), run with a real shell in a temporary home, where `systemctl`,
 * `podman` and `paseo` are stand-ins that note how they were called. With a real Podman: test/box-mode/hand-over.test.ts.
 */

const OWN = { home: "/home/you", paseoHome: "/home/you/.paseo" };

/** A home with stand-ins: `podman unshare` runs what follows it, `chown` and the others only note their arguments. */
function home() {
  const root = realpathSync(tempDir("bm-commands-"));
  const [dir, bin, log] = [join(root, "home"), join(root, "bin"), join(root, "log")];
  for (const folder of [dir, bin, join(dir, ".paseo")]) mkdirSync(folder);
  const note = (name: string, then = "") => {
    writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> '${log}'\n${then}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  for (const name of ["systemctl", "chown", "paseo"]) note(name);
  note("podman", 'shift; exec "$@"');
  const run = (command: string) =>
    spawnSync("/bin/sh", ["-c", command], { env: { HOME: dir, PATH: `${bin}:/usr/bin:/bin` }, encoding: "utf8" });
  const said = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);
  return { root, dir, bin, paseoHome: join(dir, ".paseo"), note, run, said };
}

test("BM44: the command that names the folders makes them, tells Paseo's config and service, and starts Paseo anew; run again it writes the same", () => {
  const h = home();
  const at = (name: string) => join(h.dir, name);
  const folders = { projects: [at("projects"), at("more")], worktrees: at("worktrees"), boxHomes: at("box-homes") };
  const command = foldersCommand(folders, { unit: "paseo.service", paseoHome: at(".paseo") });
  const file = at(".config/systemd/user/paseo.service.d/zz-agentbox-box-mode.conf");
  for (let run = 0; run < 2; run++) {
    const { status, stderr } = h.run(command);
    assert.equal(status, 0, stderr);
    assert.equal(
      readFileSync(file, "utf8"),
      `[Service]\nEnvironment=AGENTBOX_BOX_MODE_ROOTS=${at("projects")}:${at("more")}:${at("worktrees")}\n` +
        `Environment=AGENTBOX_BOX_MODE_BOX_HOMES=${at("box-homes")}\n`,
    );
  }
  for (const name of ["projects", "more", "worktrees", "box-homes"]) assert.ok(statSync(at(name)).isDirectory());
  assert.deepEqual(h.said().slice(0, 3), [
    `paseo daemon config set worktrees.root ${at("worktrees")} --string --home ${at(".paseo")}`,
    "systemctl --user daemon-reload",
    "systemctl --user restart paseo.service",
  ]);
  // The way back leaves nothing of it in the service.
  assert.equal(h.run(forgetFoldersCommand("paseo.service")).status, 0);
  assert.equal(existsSync(file), false);
});

test("BM44: a folder that can't be made, or a config Paseo doesn't take, ends the command before anything is named", () => {
  const h = home();
  writeFileSync(join(h.dir, "file"), "");
  const folders = (boxHomes: string) => ({
    projects: [join(h.dir, "projects")],
    worktrees: join(h.dir, "worktrees"),
    boxHomes: join(h.dir, boxHomes),
  });
  const own = { unit: "paseo.service", paseoHome: join(h.dir, ".paseo") };
  const nothingNamed = () =>
    !existsSync(join(h.dir, ".config/systemd/user/paseo.service.d/zz-agentbox-box-mode.conf")) &&
    !h.said().some((line) => line.startsWith("systemctl"));
  assert.notEqual(h.run(foldersCommand(folders("file/box-homes"), own)).status, 0);
  assert.ok(nothingNamed());
  h.note("paseo", "exit 1");
  assert.notEqual(h.run(foldersCommand(folders("box-homes"), own)).status, 0);
  assert.ok(nothingNamed());
});

test("BM44: handing over gives a linked file a copy of its own first, and no link left there leads the copy into another file", () => {
  const h = home();
  const projects = join(h.dir, "projects");
  mkdirSync(projects);
  const [outside, inside, victim] = [join(h.dir, "outside"), join(projects, "a file"), join(h.dir, "victim")];
  writeFileSync(outside, "shared");
  linkSync(outside, inside);
  writeFileSync(victim, "mine");
  // What an agent could leave beside a file whose copy had a fixed name.
  for (const name of ["a file.own", "a file.agentbox-own", "a file.XXXXXX"]) symlinkSync(victim, join(projects, name));
  const homes = join(h.dir, "box-homes");
  const { status, stderr } = h.run(handOverCommand([projects, homes], h.paseoHome));
  assert.equal(status, 0, stderr);
  assert.equal(readFileSync(victim, "utf8"), "mine");
  assert.equal(readFileSync(inside, "utf8"), "shared");
  assert.deepEqual([statSync(outside).nlink, statSync(inside).nlink], [1, 1]);
  assert.ok(statSync(homes).isDirectory(), "a folder that is not there yet is made");
  assert.equal(h.said().at(-1), `chown -R -P -h 1001:1001 ${projects} ${homes}`);
  // `find` refuses to run in a file's folder with a relative folder in the PATH: it is left out.
  linkSync(outside, join(projects, "relative"));
  const env = { HOME: h.dir, PATH: `./node_modules/.bin:${h.bin}:/usr/bin:/bin:` };
  const relative = spawnSync("/bin/sh", ["-c", handOverCommand([projects], h.paseoHome)], { env, encoding: "utf8" });
  assert.equal(relative.status, 0, relative.stderr);
  assert.equal(statSync(outside).nlink, 1);
  // A copy that can't be made ends it: nothing is given away while another folder would go with it.
  linkSync(outside, join(projects, "again"));
  h.note("cp", "exit 1");
  const before = h.said().length;
  assert.notEqual(h.run(handOverCommand([projects], h.paseoHome)).status, 0);
  assert.ok(
    !h
      .said()
      .slice(before)
      .some((line) => line.startsWith("chown")),
  );
  assert.equal(h.run(takeBackCommand([projects, homes])).status, 0);
  assert.equal(h.said().at(-1), `chown -R -P -h 0:0 ${projects} ${homes}`);
});

test("BM44: neither command names or gives away the home, Paseo's own, a hidden folder or a link, whatever path leads to it", () => {
  const h = home();
  const at = (...names: string[]) => join(h.dir, ...names);
  for (const folder of ["projects", ".ssh", ".config/x"]) mkdirSync(at(folder), { recursive: true });
  symlinkSync(h.root, join(h.root, "way"));
  symlinkSync(at("projects"), at("linked"));
  const taken = (command: string) => {
    const before = h.said().length;
    const { status, stderr } = h.run(command);
    const did = h
      .said()
      .slice(before)
      .some((line) => /^(chown|systemctl|paseo) /.test(line));
    assert.equal(did, status === 0, "a refusal comes before anything is named or given");
    return status === 0 ? null : stderr;
  };
  const commands = (folder: string, boxHomes = join(h.root, "box-homes")) => [
    handOverCommand([folder], h.paseoHome),
    foldersCommand(
      { projects: [folder], worktrees: join(h.root, "worktrees"), boxHomes },
      { unit: "paseo.service", paseoHome: h.paseoHome },
    ),
  ];
  for (const command of commands(at("projects"))) assert.equal(taken(command), null);
  for (const [folder, why] of [
    [h.dir, /holds your home/],
    [h.root, /holds your home/],
    [h.paseoHome, /holds your home folder or the one of Paseo/],
    [join(h.paseoHome, "worktrees"), /in the folder of Paseo/],
    [at(".ssh"), /, a hidden name of your home/],
    [at(".config", "x"), /, a hidden name of your home/],
    [at("linked"), /a link leads to it/],
    [join(h.root, "way", "home"), /a link leads to it/],
  ] as const)
    for (const command of commands(folder)) assert.match(taken(command) ?? "taken", why, folder);
  // The home behind a link, as where /home leads to /var/home: its real path is the home all the same.
  symlinkSync(h.root, `${h.root}-link`);
  const env = { HOME: join(`${h.root}-link`, "home"), PATH: `${h.bin}:/usr/bin:/bin` };
  for (const folder of [h.root, h.dir, at(".ssh")])
    for (const command of commands(folder))
      assert.notEqual(spawnSync("/bin/sh", ["-c", command], { env }).status, 0, folder);
  // Another user's, which the namespace shows as the overflow uid.
  h.note("podman", `echo ${readFileSync("/proc/sys/kernel/overflowuid", "utf8").trim()}`);
  for (const command of commands("/usr/share")) assert.match(taken(command) ?? "taken", /belongs to another user/);
});

test("BM44: a file an agent swaps for a link while it gets its copy leads the copy nowhere", () => {
  const h = home();
  const projects = join(h.dir, "projects");
  mkdirSync(join(projects, "deep"), { recursive: true });
  const [secret, victim] = [join(h.dir, "secret"), join(h.dir, "victim")];
  writeFileSync(secret, "secret");
  writeFileSync(victim, "mine");
  const file = join(projects, "deep", "file");
  linkSync(secret, file);
  // The copy's place a link to a folder, with a file of the same name in it.
  const [keys, there] = [join(projects, "keys"), join(h.dir, "there")];
  mkdirSync(there);
  writeFileSync(join(there, "keys"), "mine");
  linkSync(secret, keys);
  h.note("mktemp", 't=$(/usr/bin/mktemp "$@") && ln -sfT "$THERE" "$t" && echo "$t"');
  const into = { HOME: h.dir, PATH: `${h.bin}:/usr/bin:/bin`, THERE: there };
  spawnSync("/bin/sh", ["-c", handOverCommand([projects], h.paseoHome)], { env: into });
  assert.deepEqual([readdirSync(there), readFileSync(join(there, "keys"), "utf8")], [["keys"], "mine"]);
  rmSync(keys, { force: true });
  linkSync(secret, join(h.dir, "again"));
  rmSync(file);
  linkSync(secret, file);
  // Between `mktemp` and `cp`: the file and its copy's place are links now.
  h.note("mktemp", 't=$(/usr/bin/mktemp "$@") && ln -sf "$VICTIM" "$t" && ln -sf "$SECRET" ./file && echo "$t"');
  const env = { HOME: h.dir, PATH: `${h.bin}:/usr/bin:/bin`, VICTIM: victim, SECRET: secret };
  spawnSync("/bin/sh", ["-c", handOverCommand([projects], h.paseoHome)], { env });
  assert.equal(readFileSync(victim, "utf8"), "mine");
  assert.ok(lstatSync(file).isSymbolicLink(), "no file with what the link leads to");
});

test("BM44: no text gets into a command but a plain path and a service's name, as setup.sh takes them", () => {
  // The characters box-mode/setup.sh refuses a path by.
  assert.match(readFileSync("box-mode/setup.sh", "utf8"), /\*\[!A-Za-z0-9\._\/@\+-\]\*\) no "the path/);
  const unit = "paseo.service";
  fc.assert(
    fc.property(
      fc.oneof(
        fc.string(),
        fc.string().map((s) => `/srv/${s}`),
        fc.webPath(),
      ),
      (path) => {
        const taken = /^\/[A-Za-z0-9._/@+-]+$/.test(path);
        if (plainFolder(path)) assert.ok(taken, path);
        const make = [
          () => handOverCommand([path], "/p"),
          () => handOverCommand(["/srv/a"], path),
          () => takeBackCommand(["/srv/a", path]),
          () =>
            foldersCommand({ projects: [path], worktrees: "/srv/w", boxHomes: "/srv/h" }, { unit, paseoHome: "/p" }),
          () =>
            foldersCommand({ projects: ["/srv/a"], worktrees: path, boxHomes: "/srv/h" }, { unit, paseoHome: "/p" }),
          () => foldersCommand({ projects: ["/srv/a"], worktrees: "/w", boxHomes: path }, { unit, paseoHome: "/p" }),
          () => foldersCommand({ projects: ["/srv/a"], worktrees: "/w", boxHomes: "/h" }, { unit, paseoHome: path }),
        ];
        for (const command of make) if (!plainFolder(path)) assert.throws(command, /not a plain folder/);
      },
    ),
    propertyOptions({ seed: 20261230, numRuns: 300 }),
  );
  for (const odd of ["paseo.service; reboot", "a b.service", "$(id).service", "paseo", ""])
    assert.throws(() => forgetFoldersCommand(odd), /not a service's name/);
  for (const folder of ["/data", "/srv/projects"]) assert.ok(plainFolder(folder), folder);
  for (const odd of ["/", "/srv/", "/srv//a", "/srv/../etc", "/srv/.", "srv", "~/a", "/a b", "/a:b", "/a'b", ""])
    assert.equal(plainFolder(odd), false, odd);
});

test("BM44: the commands shown while Paseo runs in box mode are fixed words", () => {
  assert.equal(BOX_MODE_OFF_COMMAND, "~/.local/lib/paseo-box/box-mode/setup.sh off");
  assert.equal(BOX_MODE_UPDATE_COMMAND, "~/.local/lib/paseo-box/box-mode/setup.sh update");
  assert.equal(GUARD_ON_COMMAND, 'sudo ~/.local/lib/paseo-box/box-mode/net-guard.sh on --user "$(id -un)"');
  assert.equal(
    GUARD_OFF_COMMAND,
    "sudo ~/.local/lib/paseo-box/box-mode/net-guard.sh off && rm -r ~/.local/lib/paseo-box/box-mode",
  );
});

test("BM44: the home folder, one above it, a hidden one in it and Paseo's own are never given to the boxes", () => {
  const read = (projects: string, worktrees = "/srv/worktrees", boxHomes = "/srv/box-homes") =>
    readFolders({ projects, worktrees, boxHomes }, OWN);
  for (const [path, problem] of [
    ["/home/you", "home"],
    ["/home", "home"],
    ["/home/you/.ssh", "hidden"],
    ["/home/you/.config", "hidden"],
    ["/home/you/.local/share/containers", "hidden"],
    ["/home/you/.paseo", "paseo"],
    ["/home/you/.paseo/worktrees", "paseo"],
    ["/", "path"],
    ["projects", "path"],
    ["/srv/my projects", "path"],
    ["", "missing"],
    [" , ", "missing"],
  ] as const) {
    assert.deepEqual(read(path), { problems: { projects: problem } }, path);
    // Also one among others.
    if (problem !== "missing") assert.deepEqual(read(`/srv/a, ${path}`), { problems: { projects: problem } }, path);
  }
  // Paseo's home elsewhere, above which nothing is given either.
  const elsewhere = { ...OWN, paseoHome: "/srv/paseo/home" };
  const typed = { projects: "/srv/paseo", worktrees: "/srv/worktrees", boxHomes: "/srv/box-homes" };
  assert.deepEqual(readFolders(typed, elsewhere), { problems: { projects: "paseo" } });
  // The boxes' homes lie beside the others.
  for (const homes of ["/srv/projects", "/srv/projects/homes", "/srv"])
    assert.deepEqual(read("/srv/projects", "/srv/worktrees", homes), { problems: { boxHomes: "nested" } }, homes);
});

test("BM44: several project folders stay, a slash at the end is dropped, and a folder in another is no root of its own", () => {
  const read = readFolders(
    { projects: "/srv/a/, /srv/b ,/srv/a", worktrees: "/srv/a/worktrees", boxHomes: "/home/you/box-homes/" },
    OWN,
  );
  assert.deepEqual(read, {
    folders: { projects: ["/srv/a", "/srv/b"], worktrees: "/srv/a/worktrees", boxHomes: "/home/you/box-homes" },
  });
  assert.ok("folders" in read);
  assert.deepEqual(rootsOf(read.folders), ["/srv/a", "/srv/b"]);
  assert.deepEqual(rootsOf({ projects: ["/srv/a"], worktrees: "/srv/ab" }), ["/srv/a", "/srv/ab"]);
});
