// Shared by the tests of the Connections tab (test/connections.*.test.ts): a host with four projects, generators
// for any host, with an address, a token-like value or a path in every field of the settings and the box list that
// is not a name, the source of one component of the screen, and a model at the schema's limits for the cost tests.
import { jobKnown, type JobRead } from "../client/sb-job-reads";
import { ROUTE_LOOKS } from "../client/sb-routes";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import type { Pending } from "../client/box-state";
import type { TabProject } from "../client/boxes-view";
import type { ConnectionsModel, Inputs, ModelRoute } from "../client/connections-model";
import { BOX_ACTIONS, BOX_JOB_FAILURES, BOX_JOB_STATES, type BoxJob } from "../shared/box-actions";
import { GB } from "../shared/box-memory";
import { boxNameOf, type Box } from "../shared/boxes";
import { claudeSettingsSchema, MAX_ACCOUNTS, type ClaudeSettings } from "../shared/claude-settings";
import type { BoxesResult, CatalogService } from "../shared/rpc";
import { MAX_ENTRIES, settingsSchema, type Settings } from "../shared/settings";
import {
  NOT_LISTENING_REASONS,
  PAIR_NOTE_KINDS,
  JOB_STATES,
  type PairNotes,
  type JobStatus,
} from "../shared/switchboard/rpc";
import { settingsSchema as messagesSchema, type Settings as MessagesSettings } from "../shared/switchboard/settings";
import { pairNoteText } from "../server/switchboard/texts";
import type { Known } from "../client/known";
import type { ListenerStatus } from "../client/sb-routes";
import { propertyOptions } from "./property";
import { DEFAULT_PREVIEW_BASE } from "../shared/preview-base";

export const NOW = Date.UTC(2026, 11, 13, 12, 0);
export const CHECKED = NOW - 60_000;
export const iso = (at: number) => new Date(at).toISOString();

export const box = (name: string, state = "running"): Box => ({
  name,
  state,
  imageCurrent: true,
  preview: null,
});
/** A box list as read: the answer of the boxes call. */
export const answer = (boxes: Box[], patch: Partial<BoxesResult> = {}): Known<BoxesResult> => ({
  state: "read",
  value: {
    available: true,
    boxes,
    skipped: 0,
    checkedAt: iso(CHECKED),
    jobs: [],
    starter: false,
    image: null,
    attachmentsOld: [],
    caMissing: [],
    homesWithoutRecord: [],
    updates: { run: null, waiting: [], cannot: [], failures: [] },
    weekly: null,
    memory: { host: 64 * GB, running: [], moving: false },
    idleStopped: [],
    projectOwners: null,
    previewBase: DEFAULT_PREVIEW_BASE,
    ...patch,
  },
});

/** A service Infisical gave, in `bundles` (`listedServices`). */
export const service = (name: string, bundles: string[] = []): CatalogService => ({
  name,
  type: "http",
  description: null,
  hostPattern: null,
  allowedMethods: null,
  allowedPathPrefixes: null,
  bundles,
});
/** The services while Infisical has not answered yet. */
export const UNLISTED = { state: "reading" } as const;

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

/** The messages document of the example host: messages on and done here, no route yet. */
const MESSAGES: MessagesSettings = messagesSchema.parse({ activeIn: "agentbox", stage2Enabled: true });
export const read = <T>(value: T): Known<T> => ({ state: "read", value });
/** The value of a document or a read the test knows is read. */
export function valueOf<T>(known: Known<T> | undefined): T {
  assert.equal(known?.state, "read");
  return (known as { value: T }).value;
}
export const LISTENING: ListenerStatus = {
  state: "listening",
  address: "192.0.2.10",
  port: 8787,
  text: "Listening on 192.0.2.10:8787.",
};
/** Where the job is, as the part answers where it does the job. */
export const JOB_ACTIVE: Known<JobRead> = read({ state: "active" });

/** The example host. */
export const INPUTS: Inputs = {
  projects: PROJECTS,
  boxes: BOXES,
  boxesSent: new Map(),
  vault: read(VAULT),
  claude: read(CLAUDE),
  claudeStatus: null,
  messages: read(MESSAGES),
  notes: read([]),
  listener: read(LISTENING),
  jobStatus: JOB_ACTIVE,
  now: NOW,
};

/** A pair rule from one project to another, by their IDs, with an agent the form offers. */
export const pair = (
  fromProject: string,
  toProject: string,
  patch: Partial<MessagesSettings["pairs"][number]> = {},
) => ({
  fromProject,
  toProject,
  provider: "claude",
  model: "sonnet",
  mode: "plan",
  archiveWhenDone: false,
  ...patch,
});
/** The rules of the example host with routes: each worded below by what it shows. */
const RULES = [
  // Working both ways: both have the messages service.
  pair("p-shop", "p-notes"),
  pair("p-notes", "p-shop"),
  // To a project Paseo no longer lists: the server's note says so.
  pair("p-shop", "p-gone"),
  // A doubled rule: two rules for one route, so none applies.
  pair("p-billing", "p-notes"),
  pair("p-billing", "p-notes", { model: "opus" }),
  // Within web-shop, switched on.
  pair("p-shop", "p-shop", { model: "haiku" }),
  // From a project without the messages service.
  pair("p-blog", "p-shop"),
];
/**
 * The example host with routes between web-shop and research-notes, a route to a removed project, a doubled rule, a
 * route within web-shop and one from a project without the messages service; the listener listening on an address
 * and a port the tab never shows.
 */
export const ROUTES: Partial<Inputs> = {
  vault: read(
    settingsSchema.parse({
      defaultServices: ["github"],
      assignments: {
        "p-shop": ["stripe", "github", "bundle:observability", "messages"],
        "p-notes": ["messages"],
        "p-billing": ["stripe"],
      },
    }),
  ),
  messages: read(
    messagesSchema.parse({
      activeIn: "agentbox",
      stage2Enabled: true,
      messagesService: "messages",
      allowSameProject: { "p-shop": true },
      listenAddress: "192.0.2.10",
      listenPort: 8787,
      pairs: RULES,
    }),
  ),
  notes: read(
    RULES.map(({ fromProject, toProject, provider, model, mode }) => ({
      rule: { fromProject, toProject, provider, model, mode },
      notes:
        toProject === "p-gone"
          ? [{ kind: "to-unlisted" as const, text: "Paseo no longer lists the receiving project." }]
          : [],
    })),
  ),
  listener: read(LISTENING),
};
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
  listen: hex.map((h) => `l${h}.example`),
  agent: hex.map((h) => `http://a${h}.example:18787`),
  port: fc.integer({ min: 40_000, max: 65_000 }).map(String),
});
export type Secrets = {
  url: string;
  proxy: string;
  gateway: string;
  path: string;
  token: string;
  preview: string;
  listen: string;
  agent: string;
  port: string;
};

/** The project IDs of the generated hosts, as many as a crowded one has. */
const LISTED = Array.from({ length: 16 }, (_, i) => `p${i + 1}`);
const anyProjects = (s: Secrets) =>
  fc.uniqueArray(
    fc.record({
      id: fc.constantFrom(...LISTED),
      rootPath: fc.oneof(
        fc.constantFrom(...NAMES.map((n) => `/srv/${n}`)),
        fc.constant(`${s.path}/web-shop`),
        fc.constant(s.path),
      ),
      title: fc.oneof(fc.string({ maxLength: 6 }), fc.constantFrom("web-shop", "Blog", "API")),
    }),
    { maxLength: LISTED.length, selector: (p) => p.id },
  );
const anyBoxes = (s: Secrets): fc.Arbitrary<Known<BoxesResult>> =>
  fc.oneof(
    fc.constantFrom<Known<BoxesResult>>(
      { state: "reading" },
      { state: "failed" },
      answer([], { available: false }),
      answer([], { available: false, imageWork: true }),
    ),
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
/** A settings document as the screen has it while it is not read: still being read, or not readable. */
const NOT_READY = fc.constantFrom<{ state: "reading" } | { state: "failed" }>(
  { state: "reading" },
  { state: "failed" },
);
const anyVault = (s: Secrets) =>
  fc.oneof(
    NOT_READY,
    fc
      .record({
        defaultServices: fc.subarray(ENTRIES),
        assignments: fc.dictionary(fc.constantFrom("p1", "p2", "p3", "p4", "gone"), fc.subarray(ENTRIES), {
          maxKeys: 5,
        }),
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
      )
      .map((v) => read(v)),
  );
const anyClaude = (s: Secrets) =>
  fc.oneof(
    NOT_READY,
    fc
      .record({
        accounts: fc.uniqueArray(
          fc.record({
            name: fc.constantFrom("work", "personal", "studio", "x1"),
            label: fc.constantFrom("", "Work", "Ölfeld", "studio 2"),
          }),
          { maxLength: 4, selector: (a) => a.name },
        ),
        activeAccount: fc.constantFrom("", "work", "personal", "gone"),
        projectAccounts: fc.dictionary(
          fc.constantFrom("p1", "p2", "p3", "gone"),
          fc.constantFrom("work", "studio", "gone"),
          { maxKeys: 4 },
        ),
      })
      .map((c) => read(claudeSettingsSchema.parse({ ...c, gatewayUrl: s.gateway }))),
  );
/** Its status with the projects moved at a limit: each names accounts of the document, or ones taken off it since. */
const anyClaudeStatus = fc.option(
  fc
    .uniqueArray(
      fc.record({
        projectId: fc.constantFrom("p1", "p2", "p3", "gone", null),
        account: fc.constantFrom("work", "personal", "studio", "gone"),
        from: fc.constantFrom("work", "personal", "studio", "gone"),
        at: fc.constant(NOW - 60_000),
        order: fc.constantFrom([], ["work"], ["personal"], ["studio"]),
        own: fc.boolean(),
      }),
      { maxLength: 4, selector: (place) => place.projectId },
    )
    .map((places) => ({
      histories: {},
      models: {},
      agents: [],
      switches: [],
      waiting: [],
      places,
      checking: false,
      now: NOW,
    })),
  { nil: null },
);
/** Those, and two of projects Paseo no longer lists. */
const ROUTE_ENDS = [...LISTED, "gone", "gone-2"];
const anyRule = (from: fc.Arbitrary<string>, to: fc.Arbitrary<string>) =>
  fc.record({
    fromProject: from,
    toProject: to,
    provider: fc.constantFrom("claude", "", "a/b"),
    model: fc.constantFrom("sonnet", ""),
  });
/** One project that may message every other, or be messaged by each. */
const anyHub = fc.tuple(fc.constantFrom(...LISTED), fc.boolean()).chain(([hub, sends]) => {
  const middle = fc.constant(hub);
  return fc.tuple(
    ...ROUTE_ENDS.map((id) => (sends ? anyRule(middle, fc.constant(id)) : anyRule(fc.constant(id), middle))),
  );
});
const anyMessages = (s: Secrets) =>
  fc.oneof(
    NOT_READY,
    fc
      .record({
        activeIn: fc.constantFrom("not-here", "agentbox", null),
        stage2Enabled: fc.boolean(),
        messagesService: fc.constantFrom(null, "github", "stripe", "messages"),
        allowSameProject: fc.dictionary(fc.constantFrom(...ROUTE_ENDS), fc.boolean(), { maxKeys: 4 }),
        pairs: fc.oneof(
          {
            weight: 3,
            arbitrary: fc.array(anyRule(fc.constantFrom(...ROUTE_ENDS, ""), fc.constantFrom(...ROUTE_ENDS)), {
              maxLength: 12,
            }),
          },
          { weight: 1, arbitrary: anyHub },
        ),
      })
      .map((m) =>
        read(
          messagesSchema.parse({ ...m, listenAddress: s.listen, listenPort: Number(s.port), agentAddress: s.agent }),
        ),
      ),
  );
/** A read of a route's reads: still read, failed, or read. */
const anyRead = <T>(value: fc.Arbitrary<T>): fc.Arbitrary<Known<T>> =>
  fc.oneof(
    fc.constantFrom<Known<T>>({ state: "reading" }, { state: "failed" }),
    value.map((v) => read(v)),
  );
/** The notes on the rules of `messages`, each with any kinds and the text the server sends for its kind. */
const anyNotes = (s: Secrets, messages: Inputs["messages"]): fc.Arbitrary<Known<PairNotes>> => {
  const pairs = messages.state === "read" ? messages.value.pairs : [];
  return anyRead(
    fc.tuple(...pairs.map(() => fc.subarray([...PAIR_NOTE_KINDS]))).map((kinds) =>
      pairs.map(({ fromProject, toProject, provider, model, mode }, i) => ({
        rule: { fromProject, toProject, provider, model, mode },
        notes: kinds[i]!.map((kind) => ({ kind, text: pairNoteText[kind] })),
      })),
    ),
  );
};
/** The listener, with the address and the port in its fields and its text. */
const anyListener = (s: Secrets): fc.Arbitrary<Known<ListenerStatus>> =>
  anyRead(
    fc.oneof(
      fc.constant<ListenerStatus>({ state: "off", text: `Off, would listen on ${s.listen}:${s.port}` }),
      fc.constant<ListenerStatus>({
        state: "listening",
        address: s.listen,
        port: Number(s.port),
        text: `Listening on ${s.listen}:${s.port}`,
      }),
      fc.constantFrom(...NOT_LISTENING_REASONS).map((reason): ListenerStatus => ({
        state: "not-listening",
        reason,
        code: s.token,
        text: `Not on ${s.agent}`,
      })),
    ),
  );
/** Where the job is, as the part answers it (MT6): any state. */
const anyJobStatus: fc.Arbitrary<Known<JobRead>> = anyRead(fc.record({ state: fc.constantFrom(...JOB_STATES) })).map(
  (status) => (status.state === "read" ? jobKnown(status.value, false) : status),
);
/** Actions sent at some of the projects' box names (by their folder) that the list does not show yet. */
const anySent = (projects: ReadonlyArray<{ rootPath: string }>): fc.Arbitrary<Pending> =>
  fc
    .array(
      fc.tuple(fc.constantFrom(...projects.map((p) => boxNameOf(p.rootPath) ?? "")), fc.constantFrom(...BOX_ACTIONS)),
    )
    .map((entries) => new Map(entries.filter(([name]) => name !== "")));
/** Any host, with the secrets put into it. */
export const anyHost = secrets.chain((s) =>
  fc
    .tuple(
      anyProjects(s),
      anyBoxes(s),
      anyVault(s),
      anyClaude(s),
      anyMessages(s),
      anyListener(s),
      anyJobStatus,
      anyClaudeStatus,
    )
    .chain(([projects, boxes, vault, claude, messages, listener, jobStatus, claudeStatus]) =>
      fc
        .tuple(anyNotes(s, messages), projects.length > 0 ? anySent(projects) : fc.constant(new Map()))
        .map(([notes, boxesSent]) => ({
          s,
          inputs: {
            projects,
            boxes,
            boxesSent,
            vault,
            claude,
            claudeStatus,
            messages,
            notes,
            listener,
            jobStatus,
            now: NOW,
          } as Inputs,
        })),
    ),
);
export const params = propertyOptions({ seed: 20261215, numRuns: 400 });

/** Every string anywhere in a value. */
export function stringsIn(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const item of value) stringsIn(item, out);
  else if (value instanceof Set || value instanceof Map) for (const item of value) stringsIn(item, out);
  else if (value !== null && typeof value === "object") for (const item of Object.values(value)) stringsIn(item, out);
  return out;
}

/** The source of one component of a file of `client/`, from its `function` line to the next top-level one. */
export function component(name: string, file: string): string {
  const screen = readFileSync(join(import.meta.dirname, "..", "client", file), "utf8");
  // A generic component too: `function Segments<T extends string>(`.
  const start = screen.search(new RegExp(`function ${name}[(<]`));
  assert.ok(start >= 0, name);
  const next = screen.slice(start + 1).search(/\n(?:\/\*\*[^]*?\*\/\n)?(?:export )?function /);
  return next < 0 ? screen.slice(start) : screen.slice(start, start + 1 + next);
}

/**
 * The host the model is made from: `projects` projects, each with a list of `entries` services, every second one
 * shared by all projects and the others its own, the list given twice, and an account of its own out of `accounts`,
 * each with a token date, the first one active. By default the lists per project
 * are at their caps (`MAX_ENTRIES`, `MAX_ACCOUNTS`); a cost test grows them past their caps, and the projects past
 * `MAX_PROJECTS`, as the model reads the settings as given: they are parsed empty, then given the lists.
 */
export function bigInputs(projects: number, accounts = MAX_ACCOUNTS, entries = MAX_ENTRIES): Inputs {
  const ids = Array.from({ length: projects }, (_, p) => `p${p}`);
  const claude = claudeSettingsSchema.parse({ accounts: [{ name: "a0", label: "A0", tokenCreated: "2026-11-02" }] });
  const [account] = claude.accounts;
  return inputs({
    projects: ids.map((id) => ({ id, rootPath: `/srv/projects/${id}`, title: id })),
    vault: read({
      ...settingsSchema.parse({}),
      defaultServices: Array.from({ length: entries }, (_, s) => `d${s}`),
      assignments: Object.fromEntries(
        ids.map((id, p) => {
          const list = Array.from({ length: entries }, (_, s) => (s % 2 === 0 ? `shared${s}` : `s${p * entries + s}`));
          return [id, [...list, ...list]];
        }),
      ),
    }),
    claude: read({
      ...claude,
      accounts: Array.from({ length: accounts }, (_, a) => ({ ...account!, name: `a${a}`, label: `A${a}` })),
      activeAccount: "a0",
      projectAccounts: Object.fromEntries(ids.map((id, p) => [id, `a${p % accounts}`])),
    }),
  });
}

/**
 * A model of `projects` projects with `MAX_ENTRIES` services each, none shared, all in the catalog, and the accounts
 * at their cap (`MAX_ACCOUNTS`), each project on one of them: what the list and the map are made from at the schema's
 * limits.
 */
export function bigModel(projects: number): ConnectionsModel {
  const accounts = Array.from({ length: MAX_ACCOUNTS }, (_, slot) => ({
    name: `a${slot}`,
    label: `A${slot}`,
    initial: "A",
    slot,
    active: slot === 0,
  }));
  const entries = Array.from({ length: projects * MAX_ENTRIES }, (_, s) => ({ entry: `s${s}`, label: `s${s}` }));
  return {
    projects: Array.from({ length: projects }, (_, p) => ({
      id: `p${p}`,
      title: `p${p}`,
      box: null,
      account: accounts[p % accounts.length]!,
      how: "",
      entries: entries.slice(p * MAX_ENTRIES, (p + 1) * MAX_ENTRIES),
      routes: { out: [], in: [], within: null },
    })),
    boxes: "none",
    claude: "read",
    vault: "read",
    messages: "read",
    accounts,
    entries,
    routes: [],
    applying: false,
    job: { settingsWritable: true, connections: null },
    counts: { projects, accounts: accounts.length, services: entries.length, routes: 0 },
  };
}

/**
 * `model` with `n` routes, the first `out` of them from its first project to the next ones in turn, the rest between
 * projects spread over the list, each to the one some rows on, all working: the same host with that many routes.
 */
export function withRoutes(model: ConnectionsModel, n: number, out = 0): ConnectionsModel {
  const ps = model.projects.map((p) => ({
    ...p,
    routes: { out: [] as ModelRoute[], in: [] as ModelRoute[], within: null },
  }));
  const end = (i: number) => ({ id: ps[i]!.id, title: ps[i]!.title, listed: true });
  const routes: ModelRoute[] = [];
  const keys = new Set<string>();
  for (let k = 0; k < n; k++) {
    const [a, b] =
      k < out && k + 1 < ps.length ? [0, 1 + k] : [(k * 7) % ps.length, (k * 7 + 1 + (k % 13)) % ps.length];
    if (a === b || keys.has(`${ps[a]!.id}>${ps[b]!.id}`)) continue;
    keys.add(`${ps[a]!.id}>${ps[b]!.id}`);
    const route: ModelRoute = {
      key: `${ps[a]!.id}>${ps[b]!.id}`,
      from: end(a),
      to: end(b),
      within: false,
      state: { ...ROUTE_LOOKS.working, key: "working", reason: null },
    };
    routes.push(route);
    ps[a]!.routes.out.push(route);
    ps[b]!.routes.in.push(route);
  }
  return { ...model, projects: ps, routes, counts: { ...model.counts, routes: routes.length } };
}
