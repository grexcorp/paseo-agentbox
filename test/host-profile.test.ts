import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_PREVIEW_BASE } from "../shared/preview-base";
import { BOX_MODE_BOX_HOMES_VAR, BOX_MODE_ROOTS_VAR } from "../shared/setup-checklist";
import {
  BAD_BOX_HOMES,
  boxHomesRefusal,
  BOX_HOMES_VAR,
  BOX_MODE_PODMAN_ENV,
  DATA_ROOTS_VAR,
  hostProfile,
  type HostProfile,
  NO_BOX_HOMES,
  OWN_FILE_VARIABLES,
  PREVIEW_BASE_VAR,
  PROJECT_RULES_VARIABLE,
} from "../server/host-profile";

/*
 * The host profile (server/host-profile.ts; invariant BM34): host, box mode, box mode
 * refused, and each setting set or not, from the daemon's environment alone.
 */

/** Box mode as its starter sets the daemon up: two data roots beside the box homes' folder, the Podman socket. */
const BOX_MODE = Object.freeze({
  [BOX_HOMES_VAR]: "/srv/box-homes",
  [DATA_ROOTS_VAR]: "/srv/projects\n/srv/worktrees\n",
  CONTAINER_HOST: "unix:///home/user/.local/share/paseo-box/podman.sock",
});

const NO_SETTINGS = {
  preview: { variable: PREVIEW_BASE_VAR, base: DEFAULT_PREVIEW_BASE, named: null, refused: false },
  ownFiles: {
    containerfile: { variable: OWN_FILE_VARIABLES.containerfile, path: null },
    claudeSettings: { variable: OWN_FILE_VARIABLES.claudeSettings, path: null },
    codexRequirements: { variable: OWN_FILE_VARIABLES.codexRequirements, path: null },
  },
  projectRules: { variable: PROJECT_RULES_VARIABLE, path: null },
  setup: { roots: null, boxHomes: null },
};

for (const [what, env, profile, refusal] of [
  [
    "no variable of box mode: the host",
    { PATH: "/usr/bin", HOME: "/home/user" },
    { kind: "host", settings: NO_SETTINGS },
    null,
  ],
  [
    "a CONTAINER_HOST alone: still the host, Podman gets nothing of it",
    { CONTAINER_HOST: "unix:///run/podman.sock" },
    { kind: "host", settings: NO_SETTINGS },
    null,
  ],
  [
    "box mode complete",
    BOX_MODE,
    {
      kind: "boxMode",
      boxHomes: "/srv/box-homes",
      dataRoots: ["/srv/projects", "/srv/worktrees"],
      podmanVariables: BOX_MODE_PODMAN_ENV,
      caCopyFolder: "/home/user/.local/share/paseo-box/proxy-ca",
      gitSocket: null,
      filesVersion: null,
      settings: NO_SETTINGS,
    },
    null,
  ],
  [
    "box mode with the box homes' folder its only data root (the data roots set, empty)",
    { ...BOX_MODE, [DATA_ROOTS_VAR]: "" },
    {
      kind: "boxMode",
      boxHomes: "/srv/box-homes",
      dataRoots: [],
      podmanVariables: BOX_MODE_PODMAN_ENV,
      caCopyFolder: "/home/user/.local/share/paseo-box/proxy-ca",
      gitSocket: null,
      filesVersion: null,
      settings: NO_SETTINGS,
    },
    null,
  ],
  [
    "box mode without the box homes' folder: refused",
    { [DATA_ROOTS_VAR]: "/srv/projects\n", CONTAINER_HOST: BOX_MODE.CONTAINER_HOST },
    { kind: "refused", reason: NO_BOX_HOMES, podmanVariables: BOX_MODE_PODMAN_ENV, settings: NO_SETTINGS },
    "noBoxHomes",
  ],
  [
    "box mode with an empty box homes' folder: refused",
    { ...BOX_MODE, [BOX_HOMES_VAR]: "" },
    { kind: "refused", reason: NO_BOX_HOMES, podmanVariables: BOX_MODE_PODMAN_ENV, settings: NO_SETTINGS },
    "noBoxHomes",
  ],
  [
    "a box homes' folder that is one of the other data roots: refused",
    { ...BOX_MODE, [BOX_HOMES_VAR]: "/srv/projects" },
    { kind: "refused", reason: BAD_BOX_HOMES, podmanVariables: BOX_MODE_PODMAN_ENV, settings: NO_SETTINGS },
    "badBoxHomes",
  ],
  [
    "a box homes' folder in another data root: refused",
    { ...BOX_MODE, [BOX_HOMES_VAR]: "/srv/projects/homes" },
    { kind: "refused", reason: BAD_BOX_HOMES, podmanVariables: BOX_MODE_PODMAN_ENV, settings: NO_SETTINGS },
    "badBoxHomes",
  ],
  [
    "a box homes' folder above another data root: refused",
    { ...BOX_MODE, [BOX_HOMES_VAR]: "/srv" },
    { kind: "refused", reason: BAD_BOX_HOMES, podmanVariables: BOX_MODE_PODMAN_ENV, settings: NO_SETTINGS },
    "badBoxHomes",
  ],
  [
    "a relative box homes' folder: refused",
    { ...BOX_MODE, [BOX_HOMES_VAR]: "box-homes" },
    { kind: "refused", reason: BAD_BOX_HOMES, podmanVariables: BOX_MODE_PODMAN_ENV, settings: NO_SETTINGS },
    "badBoxHomes",
  ],
] as const) {
  test(`BM34: the host profile of a daemon with ${what}`, () => {
    assert.deepEqual(hostProfile(env), profile);
    // The checklist's line names the profile's reason (`boxHomesRefusal`).
    assert.equal(boxHomesRefusal(hostProfile(env)), refusal);
  });
}

test("BM34: in box mode Podman gets the socket, HOME and TMPDIR only for CONTAINER_HOST as unix:// with an absolute path; the copies' folder needs a socket folder other than /", () => {
  const boxMode = (env: Record<string, string>) => {
    const profile = hostProfile({ ...BOX_MODE, ...env });
    assert.equal(profile.kind, "boxMode");
    return [profile.podmanVariables, profile.caCopyFolder];
  };
  for (const host of ["", "tcp://127.0.0.1:8080", "unix://podman.sock", "ssh://user@host/run/podman.sock", "unix://"])
    assert.deepEqual(boxMode({ CONTAINER_HOST: host }), [[], null], host);
  assert.deepEqual(boxMode({ CONTAINER_HOST: "unix:///podman.sock" }), [BOX_MODE_PODMAN_ENV, null]);
  const without: Record<string, string | undefined> = { ...BOX_MODE };
  delete without.CONTAINER_HOST;
  const profile = hostProfile(without);
  assert.deepEqual(profile.kind === "boxMode" && [profile.podmanVariables, profile.caCopyFolder], [[], null]);
});

const SETTINGS_ENV = Object.freeze({
  [PREVIEW_BASE_VAR]: "https://box.example.com",
  [OWN_FILE_VARIABLES.containerfile]: "/etc/agentbox/Containerfile",
  [OWN_FILE_VARIABLES.claudeSettings]: "/etc/agentbox/managed-settings.json",
  [OWN_FILE_VARIABLES.codexRequirements]: "/etc/agentbox/requirements.toml",
  [PROJECT_RULES_VARIABLE]: "/etc/agentbox/rules",
  [BOX_MODE_ROOTS_VAR]: "/srv/projects:/srv/box-homes",
  [BOX_MODE_BOX_HOMES_VAR]: "/srv/box-homes",
});

for (const [kind, base] of [
  ["host", {}],
  ["boxMode", BOX_MODE],
  ["refused", { [DATA_ROOTS_VAR]: "" }],
] as const) {
  test(`BM34: each setting of the boxes, set or not, reads the same in the profile of ${kind}`, () => {
    const all = hostProfile({ ...base, ...SETTINGS_ENV });
    assert.equal(all.kind, kind);
    assert.deepEqual(all.settings, {
      preview: {
        variable: PREVIEW_BASE_VAR,
        base: "https://box.example.com",
        named: "https://box.example.com",
        refused: false,
      },
      ownFiles: {
        containerfile: { variable: OWN_FILE_VARIABLES.containerfile, path: "/etc/agentbox/Containerfile" },
        claudeSettings: { variable: OWN_FILE_VARIABLES.claudeSettings, path: "/etc/agentbox/managed-settings.json" },
        codexRequirements: { variable: OWN_FILE_VARIABLES.codexRequirements, path: "/etc/agentbox/requirements.toml" },
      },
      projectRules: { variable: PROJECT_RULES_VARIABLE, path: "/etc/agentbox/rules" },
      setup: { roots: "/srv/projects:/srv/box-homes", boxHomes: "/srv/box-homes" },
    });
    // Each one alone set, and each one empty, which counts as not set.
    for (const variable of Object.keys(SETTINGS_ENV)) {
      const one = hostProfile({ ...base, [variable]: SETTINGS_ENV[variable as keyof typeof SETTINGS_ENV] });
      const empty = hostProfile({ ...base, [variable]: "" });
      assert.equal(one.kind, kind, variable);
      assert.deepEqual(empty.settings, NO_SETTINGS, variable);
      assert.notDeepEqual(one.settings, NO_SETTINGS, variable);
    }
  });
}

test("BM34: a preview base the plugin's rule does not take is named and refused, and the default stands", () => {
  for (const named of ["box.example.com", "https://box.example.com:8443", "https://u:p@box.example.com"]) {
    const profile: HostProfile = hostProfile({ [PREVIEW_BASE_VAR]: named });
    assert.deepEqual(profile.settings.preview, {
      variable: PREVIEW_BASE_VAR,
      base: DEFAULT_PREVIEW_BASE,
      named,
      refused: true,
    });
  }
});
