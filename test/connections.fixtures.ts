// Shared by the tests of the Connections tab (test/connections.*.test.ts): a host with four projects, generators
// for any host, with an address, a token-like value or a path in every field of the settings and the box list that
// is not a name, and the source of one component of the screen.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import type { BoxesAnswer, TabProject } from "../client/boxes-view";
import type { Inputs } from "../client/connections-model";
import { BOX_ACTIONS, BOX_JOB_FAILURES, BOX_JOB_STATES, type BoxJob } from "../shared/box-actions";
import type { Box } from "../shared/boxes";
import { claudeSettingsSchema, type ClaudeSettings } from "../shared/claude-settings";
import type { BoxesResult } from "../shared/rpc";
import { settingsSchema, type Settings } from "../shared/settings";

export const NOW = Date.UTC(2026, 11, 13, 12, 0);
export const CHECKED = NOW - 60_000;
export const iso = (at: number) => new Date(at).toISOString();

export const box = (name: string, state = "running"): Box => ({ name, state, imageCurrent: true, preview: null, role: null, profile: null, memory: null });
export const answer = (boxes: Box[], patch: Partial<BoxesResult> = {}): BoxesResult => ({
  available: true,
  boxes,
  skipped: 0,
  profiles: null,
  checkedAt: iso(CHECKED),
  jobs: [],
  ...patch,
});

const PROJECTS: TabProject[] = [
  { id: "p-shop", rootPath: "/home/user/projects/web-shop", title: "web-shop" },
  { id: "p-notes", rootPath: "/home/user/projects/research-notes", title: "research-notes" },
  { id: "p-billing", rootPath: "/home/user/projects/billing-api", title: "billing-api" },
  { id: "p-blog", rootPath: "/srv/blog", title: "blog" },
];
export const BOXES = answer([box("web-shop"), box("billing-api", "exited"), box("research-notes", "dead")]);
const VAULT: Settings = settingsSchema.parse({
  defaultServices: ["github"],
  assignments: { "p-shop": ["stripe", "github", "bundle:observability"], "p-notes": [], "p-billing": ["stripe"] },
});
const CLAUDE: ClaudeSettings = claudeSettingsSchema.parse({
  accounts: [
    { name: "work", label: "Work" },
    { name: "personal", label: "" },
    { name: "studio", label: "Studio" },
  ],
  activeAccount: "work",
  projectAccounts: { "p-notes": "personal", "p-billing": "gone" },
});

/** The example host. */
export const INPUTS: Inputs = { projects: PROJECTS, boxes: BOXES, vault: VAULT, claude: CLAUDE, now: NOW };
export const inputs = (patch: Partial<Inputs> = {}): Inputs => ({ ...INPUTS, ...patch });

export const NAMES = ["web-shop", "research-notes", "billing-api", "none", "docs"];
export const ENTRIES = ["github", "stripe", "sentry", "bundle:observability", "bundle:payments"];
const hex = fc.stringMatching(/^[0-9a-f]{12}$/);
/** Addresses, token-like strings and paths, one each per field that is not a name. */
const secrets = fc.record({
  url: hex.map((h) => `https://h${h}.example:8443/p`),
  proxy: hex.map((h) => `http://p${h}.example:17323`),
  gateway: hex.map((h) => `https://g${h}.example/account/{account}`),
  path: hex.map((h) => `/home/user/${h}/secret`),
  token: hex.map((h) => `tok_${h}${h}`),
  preview: hex.map((h) => `https://v${h}.example/`),
});
export type Secrets = { url: string; proxy: string; gateway: string; path: string; token: string; preview: string };

const anyProjects = (s: Secrets) =>
  fc.uniqueArray(
    fc.record({
      id: fc.constantFrom("p1", "p2", "p3", "p4", "p5", "p6", "p7"),
      rootPath: fc.oneof(fc.constantFrom(...NAMES.map((n) => `/srv/${n}`)), fc.constant(`${s.path}/web-shop`), fc.constant(s.path)),
      title: fc.oneof(fc.string({ maxLength: 6 }), fc.constantFrom("web-shop", "Blog", "API")),
    }),
    { maxLength: 7, selector: (p) => p.id },
  );
const anyBoxes = (s: Secrets): fc.Arbitrary<BoxesAnswer> =>
  fc.oneof(
    fc.constantFrom<BoxesAnswer>("loading", "failed", answer([], { available: false })),
    fc
      .tuple(
        fc.array(
          fc.record({
            name: fc.constantFrom(...NAMES),
            state: fc.constantFrom("running", "exited", "dead", "created"),
            imageCurrent: fc.boolean(),
            preview: fc.constantFrom(null, s.preview),
            role: fc.constantFrom(null, s.token),
          }),
          { maxLength: 6 },
        ),
        fc.array(
          fc.record({
            action: fc.constantFrom(...BOX_ACTIONS),
            name: fc.constantFrom(...NAMES),
            data: fc.boolean(),
            state: fc.constantFrom(...BOX_JOB_STATES),
            reason: fc.constantFrom(null, ...BOX_JOB_FAILURES),
            startedAt: fc.constant(iso(CHECKED - 30_000)),
            endedAt: fc.constantFrom(null, iso(CHECKED - 10_000), iso(CHECKED + 10_000)),
          }),
          { maxLength: 3 },
        ),
      )
      .map(([boxes, jobs]) => answer(boxes as Box[], { jobs: jobs as BoxJob[] })),
  );
/** A settings document as the screen has it: its values, still loading, or not readable. */
const NOT_READY = fc.constantFrom<"loading" | "unreadable">("loading", "unreadable");
const anyVault = (s: Secrets) =>
  fc.oneof(
    NOT_READY,
    fc
      .record({
        defaultServices: fc.subarray(ENTRIES),
        assignments: fc.dictionary(fc.constantFrom("p1", "p2", "p3", "p4", "p8"), fc.subarray(ENTRIES), { maxKeys: 5 }),
      })
      .map((v) =>
        settingsSchema.parse({
          ...v,
          infisicalUrl: s.url,
          projectId: s.token,
          clientIdFile: s.path,
          clientSecretFile: `${s.path}-2`,
          proxyUrl: s.proxy,
          caFile: `${s.path}-ca`,
          gitUrls: [s.url],
        }),
      ),
  );
const anyClaude = (s: Secrets) =>
  fc.oneof(
    NOT_READY,
    fc
      .record({
        accounts: fc.uniqueArray(
          fc.record({ name: fc.constantFrom("work", "personal", "studio", "x1"), label: fc.constantFrom("", "Work", "Ölfeld", "studio 2") }),
          { maxLength: 4, selector: (a) => a.name },
        ),
        activeAccount: fc.constantFrom("", "work", "personal", "gone"),
        projectAccounts: fc.dictionary(fc.constantFrom("p1", "p2", "p3", "p9"), fc.constantFrom("work", "studio", "gone"), { maxKeys: 4 }),
      })
      .map((c) => claudeSettingsSchema.parse({ ...c, gatewayUrl: s.gateway })),
  );
/** Any host, with the secrets put into it. */
export const anyHost = secrets.chain((s) =>
  fc.tuple(anyProjects(s), anyBoxes(s), anyVault(s), anyClaude(s)).map(([projects, boxes, vault, claude]) => ({ s, inputs: { projects, boxes, vault, claude, now: NOW } as Inputs })),
);
export const params = { seed: Number(process.env.FC_SEED ?? 20261215), numRuns: Number(process.env.FC_RUNS ?? 400) };

/** Every string anywhere in a value. */
export function stringsIn(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const item of value) stringsIn(item, out);
  else if (value instanceof Set || value instanceof Map) for (const item of value) stringsIn(item, out);
  else if (value !== null && typeof value === "object") for (const item of Object.values(value)) stringsIn(item, out);
  return out;
}

/** The source of one component of the screen (or of another file of `client/`), from its `function` line to the next top-level one. */
export function component(name: string, file = "connections-screen.tsx"): string {
  const screen = readFileSync(join(import.meta.dirname, "..", "client", file), "utf8");
  const start = screen.indexOf(`function ${name}(`);
  assert.ok(start >= 0, name);
  const next = screen.slice(start + 1).search(/\n(?:\/\*\*[^]*?\*\/\n)?(?:export )?function /);
  return next < 0 ? screen.slice(start) : screen.slice(start, start + 1 + next);
}
