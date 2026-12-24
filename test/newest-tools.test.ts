import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BOX_IMAGE } from "../server/box-image";
import { BOX_IMAGES_FILE } from "../server/box-image-store";
import { Boxes } from "../server/boxes";
import { DataFolder } from "../server/data-dir";
import { hostProfile } from "../server/host-profile";
import { Lifetime } from "../server/lifetime";
import { NEWEST_TOOLS_FILE, TOOL_PACKAGES, TOOLS_ANSWER_MS, TOOLS_ASK_MS } from "../server/newest-tools";
import { boxesView } from "../client/boxes-view";
import { NO_UNIT, nodeFolder, podmanFolder } from "./box-fixtures";
import { createHarness, npmAsked, until } from "./harness";
import { createPlugin } from "../server/plugin";
import { manualClock } from "./manual-clock";
import { tempDir } from "./temp-dir";

/* Invariant B42: whether npm has a newer Claude Code or Codex than at the last image build, with Podman's stand-in. */

const [CLAUDE, CODEX] = TOOL_PACKAGES;
const DAY = TOOLS_ASK_MS;

interface Npm {
  newest: Record<string, string>;
  /** Replaces the answer to each request. */
  answer: ((signal: AbortSignal) => Promise<Response>) | null;
  asked: { url: string; init: RequestInit | undefined }[];
  fetch: typeof fetch;
}

/** npm as the plugin meets it: what it names as newest, or how else it answers. */
function npm(): Npm {
  const n: Npm = {
    newest: { [CLAUDE]: "2.1.9", [CODEX]: "0.99.0" },
    answer: null,
    asked: [],
    fetch: async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      n.asked.push({ url, init });
      if (n.answer !== null) return n.answer(init!.signal!);
      const name = TOOL_PACKAGES.find((tool) => url === `https://registry.npmjs.org/${tool}/latest`);
      return Response.json({ name, version: n.newest[name ?? ""] });
    },
  };
  return n;
}

/** A host with the Podman stand-in; `start` starts the plugin's boxes on it, at `wall`. */
function host({ ownContainerfile = false } = {}) {
  const root = tempDir("av-newest-tools-");
  const run = join(root, "run");
  const project = (name: string) => join(root, "code", name);
  for (const dir of [run, join(root, "home"), project("web"), project("shop"), join(root, "paseo", "uploads")])
    mkdirSync(dir, { recursive: true });
  writeFileSync(join(run, "podman-images"), "");
  writeFileSync(join(run, "podman-ps.json"), "live");
  const daemonEnv: NodeJS.ProcessEnv = {
    PATH: `${podmanFolder()}:${nodeFolder()}`,
    XDG_RUNTIME_DIR: run,
    HOME: join(root, "home"),
    PASEO_HOME: join(root, "paseo"),
  };
  if (ownContainerfile) {
    const file = join(root, "Containerfile");
    writeFileSync(file, `ARG BOX_IMAGE\nFROM \${BOX_IMAGE}\nRUN npm install --global ${CLAUDE}@2.0.0\n`);
    daemonEnv.AGENTBOX_BOX_CONTAINERFILE = file;
  }
  const n = npm();
  let wall = Date.now();
  const logs: string[] = [];
  const start = () => {
    const time = manualClock({ wall });
    const lifetime = new Lifetime({ clock: time.clock });
    const data = new DataFolder(join(root, "data"), lifetime);
    const boxes = new Boxes({
      data,
      daemonEnv,
      profile: hostProfile(daemonEnv),
      lifetime,
      caFile: async () => null,
      npm: n.fetch,
      log: (line) => logs.push(line),
      now: () => time.clock.wall().getTime(),
      cgroup: async () => NO_UNIT,
    });
    void boxes.goOnUpdating();
    const p = {
      boxes,
      lifetime,
      /** Lets `ms` pass in steps of an hour, with what the plugin does by itself in each. */
      async pass(ms: number) {
        for (let left = ms; left > 0; left -= 3_600_000) {
          time.advance(Math.min(left, 3_600_000));
          wall += Math.min(left, 3_600_000);
          await boxes.settled();
        }
      },
      time,
      async create(name: string) {
        const projects = async () => [{ id: `prj_${name}`, rootPath: project(name) }];
        assert.deepEqual(boxes.act({ action: "new", name, project: `prj_${name}` }, projects), { ok: true });
        await boxes.settled();
      },
      async build() {
        assert.deepEqual(boxes.buildImage(), { ok: true });
        await boxes.settled();
      },
      /** The boxes that show *Update available*. */
      async old() {
        const answer = await boxes.answer();
        assert.equal(answer.available, true);
        return answer.boxes
          .filter((box) => !box.imageCurrent)
          .map(({ name }) => name)
          .sort();
      },
    };
    return p;
  };
  const builds = () => readFileSync(join(run, "podman-runs"), "utf8").split('"argv":["build"').length - 1;
  return { start, n, run, root, logs, builds, data: join(root, "data") };
}

/** A host with an agreed build and the boxes `shop` and `web` made from it. */
async function twoBoxes(options = {}) {
  const h = host(options);
  const p = h.start();
  await p.build();
  await p.create("shop");
  await p.create("web");
  assert.deepEqual(await p.old(), []);
  return { ...h, p };
}

test("B42: a newer version at npm shows Update available at every box, without a tool or a number, also over a restart", async () => {
  for (const tool of TOOL_PACKAGES) {
    const { p, n, start } = await twoBoxes();
    await p.pass(2 * DAY);
    assert.deepEqual(await p.old(), [], "nothing new");
    n.newest[tool] = "2.1.10";
    await p.pass(DAY);
    assert.deepEqual(await p.old(), ["shop", "web"], tool);
    const answer = await p.boxes.answer();
    assert.doesNotMatch(JSON.stringify(answer), /2\.1\.10|registry/);
    const view = JSON.stringify(boxesView([], { state: "read", value: answer }));
    assert.match(view, /Update available/);
    assert.doesNotMatch(view, /2\.1\.10|claude|codex/i);
    p.lifetime.begin();
    n.answer = () => Promise.reject(new Error("offline"));
    assert.deepEqual(await start().old(), ["shop", "web"], "after a restart");
  }
});

test("B42: nothing is asked before the user agreed to the image build, nor while there is no image to compare with", async () => {
  const { start, n, run, root } = host();
  const p = start();
  await p.pass(2 * DAY);
  assert.equal(n.asked.length, 0);
  p.lifetime.begin();
  // An image of whose build no versions are noted, and no agreement kept.
  writeFileSync(join(run, "podman-images"), `${BOX_IMAGE}\n`);
  const next = start();
  await next.pass(2 * DAY);
  assert.equal(n.asked.length, 0);
  assert.ok(!existsSync(join(root, "data", NEWEST_TOOLS_FILE)));
});

test("B42: after the agreement each package is asked for at most once a day, over restarts too, with nothing but its name", async () => {
  const h = await twoBoxes();
  let { p } = h;
  const { n, start } = h;
  const packages = () => n.asked.splice(0).map(({ url }) => url);
  const both = TOOL_PACKAGES.map((tool) => `https://registry.npmjs.org/${tool}/latest`);
  // The build's own look.
  for (const { init } of n.asked) {
    assert.deepEqual(Object.keys(init ?? {}).sort(), ["headers", "redirect", "signal"]);
    assert.deepEqual([init?.headers, init?.redirect], [{ accept: "application/json" }, "error"]);
  }
  assert.deepEqual(packages(), both);
  for (let i = 0; i < 5; i++) {
    p.lifetime.begin();
    p = start();
    await p.pass(DAY / 6);
  }
  assert.deepEqual(packages(), [], "within a day of the build");
  await p.pass(DAY / 6);
  assert.deepEqual(packages(), both);
  await p.pass(DAY - 3_600_000);
  assert.deepEqual(packages(), []);
  // Also a day npm gave no answer counts.
  n.answer = () => Promise.reject(new Error("offline"));
  await p.pass(3_600_000);
  p.lifetime.begin();
  p = start();
  await p.pass(DAY - 3_600_000);
  assert.deepEqual(packages(), both);
});

test("B42: a day that can't be noted is not asked for", async () => {
  const { p, n, data } = await twoBoxes();
  n.asked.length = 0;
  rmSync(join(data, NEWEST_TOOLS_FILE));
  mkdirSync(join(data, NEWEST_TOOLS_FILE, "in-the-way"), { recursive: true });
  await p.pass(3 * DAY);
  assert.equal(n.asked.length, 0);
});

test("B42: an update ends the hint at its box and Update All at every box, also with an own Containerfile that sets an older version", async () => {
  for (const ownContainerfile of [false, true]) {
    const { p, n, builds } = await twoBoxes({ ownContainerfile });
    const perBuild = ownContainerfile ? 2 : 1;
    const before = builds();
    n.newest[CLAUDE] = "2.2.0";
    await p.pass(DAY);
    assert.deepEqual(await p.old(), ["shop", "web"]);
    assert.deepEqual(await p.boxes.update({ ask: "update", name: "web" }), { ok: true });
    await p.boxes.settled();
    assert.equal(builds() - before, perBuild);
    assert.deepEqual(await p.old(), ["shop"], "the updated box has it");
    assert.deepEqual(await p.boxes.update({ ask: "updateAll" }), { ok: true });
    await p.pass(60_000);
    assert.deepEqual(await p.old(), []);
    await p.pass(2 * DAY);
    assert.deepEqual(await p.old(), [], "nor does it come back");
  }
});

test("B42: with the image younger than a day, a newer version alone has Update build", async () => {
  const { p, n, builds, data, start } = await twoBoxes();
  const before = builds();
  n.newest[CODEX] = "0.100.0";
  // As if npm had last been asked a day ago; the image is minutes old.
  p.lifetime.begin();
  const file = join(data, NEWEST_TOOLS_FILE);
  writeFileSync(file, readFileSync(file, "utf8").replace(/"askedAt":\d+/, '"askedAt":0'));
  const h = start();
  await h.pass(3_600_000);
  assert.deepEqual(await h.old(), ["shop", "web"]);
  assert.deepEqual(await h.boxes.update({ ask: "update", name: "web" }), { ok: true });
  await h.boxes.settled();
  assert.equal(builds() - before, 1);
});

test("B42: no answer or one that is no plain version changes nothing, in either direction", async () => {
  const text = (body: string, init?: ResponseInit) => async () => new Response(body, init);
  const answers: Record<string, (signal: AbortSignal) => Promise<Response>> = {
    offline: () => Promise.reject(new Error("offline")),
    "HTTP 500": text(JSON.stringify({ version: "9.9.9" }), { status: 500 }),
    "no JSON": text("9.9.9"),
    "no version": text("{}"),
    null: text("null"),
    "a prerelease": text(JSON.stringify({ version: "9.9.9-beta.1" })),
    "more than a version": text(JSON.stringify({ version: "9.9.9\n" })),
    "a huge number": text(JSON.stringify({ version: "9.9.99999999999999999999" })),
    "too large": text(JSON.stringify({ version: "9.9.9", more: "x".repeat(1 << 20) })),
    "too late": (signal) =>
      new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))),
  };
  const { p, n } = await twoBoxes();
  /** A day on which npm gives `answer`. */
  const day = async (answer: (signal: AbortSignal) => Promise<Response>, what: string) => {
    n.answer = answer;
    n.asked.length = 0;
    if (answer === answers["too late"]) {
      p.time.advance(DAY);
      await until(() => n.asked.length === 2, "npm is asked");
      p.time.advance(TOOLS_ANSWER_MS);
      await p.boxes.settled();
    } else await p.pass(DAY);
    assert.equal(n.asked.length, 2, what);
    n.answer = null;
  };
  for (const [what, answer] of Object.entries(answers)) {
    await day(answer, what);
    assert.deepEqual(await p.old(), [], what);
  }
  n.newest[CLAUDE] = "2.2.0";
  await p.pass(DAY);
  assert.deepEqual(await p.old(), ["shop", "web"]);
  for (const [what, answer] of Object.entries(answers)) {
    await day(answer, what);
    assert.deepEqual(await p.old(), ["shop", "web"], what);
  }
});

test("B42: an older version at npm than at the build, as after one taken back, is no update", async () => {
  const { p, n } = await twoBoxes();
  n.newest[CLAUDE] = "2.1.8";
  await p.pass(DAY);
  assert.deepEqual(await p.old(), []);
});

test("B42: the versions are read before the build: one that appears while it runs counts as new", async () => {
  const { start, n, run } = host();
  const p = start();
  writeFileSync(join(run, "podman-build"), "gate");
  p.boxes.buildImage();
  await until(
    () => existsSync(join(run, "podman-runs")) && readFileSync(join(run, "podman-runs"), "utf8").includes('["build"'),
    "the build runs",
  );
  assert.equal(n.asked.length, 2);
  n.newest[CODEX] = "0.99.1";
  writeFileSync(join(run, "podman-build-go"), "");
  await p.boxes.settled();
  await p.create("web");
  await p.pass(DAY);
  assert.deepEqual(await p.old(), ["web"]);
});

test("B42: a build npm gave no version for is made all the same, and nothing is taken for newer than it", async () => {
  const { start, n, data } = host();
  const p = start();
  n.answer = () => Promise.reject(new Error("offline"));
  await p.build();
  await p.create("web");
  assert.equal((await p.boxes.answer()).image?.job?.state, "done");
  assert.doesNotMatch(readFileSync(join(data, BOX_IMAGES_FILE), "utf8"), /0\.99|2\.1/);
  n.answer = null;
  n.newest[CLAUDE] = "3.0.0";
  await p.pass(2 * DAY);
  assert.deepEqual(await p.old(), []);
});

test("B42: the plugin asks npm itself, at the build the user agreed to and not before", async () => {
  const root = tempDir("av-newest-tools-plugin-");
  const run = join(root, "run");
  mkdirSync(run);
  writeFileSync(join(run, "podman-images"), "");
  const h = createHarness({ infisicalUrl: "http://127.0.0.1:9", projectId: "" });
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv: { PATH: `${podmanFolder()}:${nodeFolder()}`, XDG_RUNTIME_DIR: run, HOME: root },
    log: () => undefined,
    dataDir: join(h.dir, "data"),
    time: manualClock().clock,
  });
  try {
    npmAsked.length = 0;
    await h.rpc("agentbox.boxes", {});
    assert.deepEqual(npmAsked, []);
    await h.rpc("agentbox.boxes.image.build", {});
    await until(() => npmAsked.length === 2, "npm was asked");
    assert.deepEqual(
      npmAsked,
      TOOL_PACKAGES.map((tool) => `https://registry.npmjs.org/${tool}/latest`),
    );
  } finally {
    await stop();
  }
});
