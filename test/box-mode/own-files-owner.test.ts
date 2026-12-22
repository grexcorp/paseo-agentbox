// B76 with a real rootless Podman: an own Containerfile or agent rules file that belongs to the boxes' uid (a sub-uid
// of the host user, made so with `podman unshare chown`, no root needed) could be rewritten by a box and so reach every
// box. Box mode's starter refuses each with exit 78 before the daemon starts (`box-mode/paseo-daemon.sh`), and the
// plugin outside box mode refuses it before any use (`server/own-files.ts`). Not part of `npm test`:
// `npm run test:box-mode`, and CI's job `box-mode-tests`.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Deadline } from "../../server/deadline";
import { OwnFiles, OWN_FILES, type OwnFile } from "../../server/own-files";
import { hostProfile, OWN_FILE_VARIABLES, PROJECT_RULES_VARIABLE } from "../../server/host-profile";
import { ProjectRules } from "../../server/project-rules";
import { NS_UID_OF_BOX_USER, sh, startBoxDaemon } from "./daemon";

const folders: string[] = [];

after(() => {
  for (const folder of folders) spawnSync("podman", ["unshare", "rm", "-rf", folder]);
});

/** A file with `text`, 0644, in a fresh folder of the host user's (0755), then given to the boxes' uid. */
function boxOwned(text: string): string {
  const folder = mkdtempSync(join(tmpdir(), "b76-owner-"));
  folders.push(folder);
  chmodSync(folder, 0o755);
  const file = join(folder, "own");
  writeFileSync(file, text, { mode: 0o644 });
  sh("podman", ["unshare", "chown", `${NS_UID_OF_BOX_USER}:${NS_UID_OF_BOX_USER}`, file]);
  assert.notEqual(statSync(file).uid, process.getuid?.(), "the file is still the host user's");
  assert.notEqual(statSync(file).uid, 0);
  return file;
}

const OPTIONS: Record<OwnFile, string> = {
  containerfile: "--box-containerfile",
  claudeSettings: "--box-claude-settings",
  codexRequirements: "--box-codex-requirements",
};
const TEXTS: Record<OwnFile, string> = {
  containerfile: "ARG BOX_IMAGE\nFROM ${BOX_IMAGE}\n",
  claudeSettings: "{}\n",
  codexRequirements: 'approval_policy = "on-request"\n',
};

for (const file of Object.keys(OWN_FILES) as OwnFile[]) {
  test(`B76 box mode: a ${OPTIONS[file]} the boxes' uid owns refuses the start with exit 78, nothing started`, async () => {
    const path = boxOwned(TEXTS[file]);
    let output = "";
    try {
      const daemon = await startBoxDaemon(`b76-owner-${file.toLowerCase()}`, { starterArgs: [OPTIONS[file], path] });
      // A starter that lets it through: the daemon goes at once, so the run never waits on it.
      await daemon.stop();
    } catch (error) {
      output = (error as Error).message;
    }
    assert.match(output, /the starter exited 78 before the daemon answered/, "the daemon started");
    assert.ok(
      output.includes(
        `Box mode: ${OPTIONS[file]} ${path} is not root's or the host user's alone to change; nothing was started.`,
      ),
      output,
    );
  });

  test(`B76: outside box mode the plugin refuses ${OWN_FILE_VARIABLES[file]} when the boxes' uid owns the file`, async () => {
    const path = boxOwned(TEXTS[file]);
    const own = new OwnFiles({
      command: { podman: () => Promise.reject(new Error("no Podman call outside box mode")) },
      daemonEnv: { PASEO_HOME: join(tmpdir(), "b76-no-paseo-home") },
      profile: hostProfile({ [OWN_FILE_VARIABLES[file]]: path }),
      dataDir: join(tmpdir(), "b76-no-data"),
    });
    const read = await own.read(file);
    assert.ok(read !== null && !read.ok, JSON.stringify(read));
    assert.equal(String(read.detail), "belongs to another user");
  });
}

/** The admin's folder of rules per box (B95), 0755, whose subfolder `web` holds a file the boxes' uid owns. */
function boxOwnedRules(): string {
  const folder = mkdtempSync(join(tmpdir(), "b95-owner-"));
  folders.push(folder);
  chmodSync(folder, 0o755);
  const rules = join(folder, "rules");
  mkdirSync(join(rules, "web"), { recursive: true, mode: 0o755 });
  const file = join(rules, "web", "CLAUDE.md");
  writeFileSync(file, "# Role\n", { mode: 0o644 });
  sh("podman", ["unshare", "chown", `${NS_UID_OF_BOX_USER}:${NS_UID_OF_BOX_USER}`, file]);
  assert.notEqual(statSync(file).uid, process.getuid?.(), "the file is still the host user's");
  return rules;
}

test("B95 box mode: a --box-project-rules folder holding a file the boxes' uid owns refuses the start with exit 78, nothing started", async () => {
  const rules = boxOwnedRules();
  let output = "";
  try {
    const daemon = await startBoxDaemon("b95-owner", { starterArgs: ["--box-project-rules", rules] });
    await daemon.stop();
  } catch (error) {
    output = (error as Error).message;
  }
  assert.match(output, /the starter exited 78 before the daemon answered/, "the daemon started");
  assert.ok(
    output.includes(
      `Box mode: --box-project-rules ${rules} holds what is no file or folder, or what is not root's or the host user's alone to change; nothing was started.`,
    ),
    output,
  );
});

test("B95: outside box mode the plugin refuses AGENTBOX_BOX_PROJECT_RULES when the boxes' uid owns a file in a box's subfolder", async () => {
  const rules = boxOwnedRules();
  const projectRules = new ProjectRules({
    command: { podman: () => Promise.reject(new Error("no Podman call outside box mode")) },
    daemonEnv: { PASEO_HOME: join(tmpdir(), "b95-no-paseo-home") },
    profile: hostProfile({ [PROJECT_RULES_VARIABLE]: rules }),
    dataDir: join(tmpdir(), "b95-no-data"),
  });
  const read = await projectRules.read("web", Deadline.start(30_000), null);
  assert.ok(!read.ok, JSON.stringify(read));
  assert.equal(String(read.detail), `${join(rules, "web", "CLAUDE.md")} belongs to another user`);
});
