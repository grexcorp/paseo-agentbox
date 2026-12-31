// Display against the code that runs (docs/classes/state-per-surface.md): what the screens call a working route and
// what the agent instructions name is what the request path reaches. The target of a message is the project Paseo lists exactly once under the name the
// message gives, and only one with a root path takes a message agent (SN1); a route whose target no message reaches
// has a note (MT2, N13), and the instructions name no such target and tell no such project how to reply (SM3).
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { connectionsModel } from "../client/connections-model";
import { checklist, messagesTile, type MessagesReads } from "../client/sb-messages-view";
import { instructionsAnswer } from "../server/switchboard/instructions";
import { pairNotes } from "../server/switchboard/pair-notes";
import type { PaseoProject } from "../server/switchboard/reads";
import {
  decideMessage,
  requestContext,
  type ContextFields,
  type RequestContext,
} from "../server/switchboard/request-decision";
import { pairNoteText } from "../server/switchboard/texts";
import { settingsSchema as vaultSchema } from "../shared/settings";
import type { Lists } from "../shared/switchboard/rpc";
import { settingsSchema, type Settings } from "../shared/switchboard/settings";
import { inputs, LISTENING, read, JOB_ACTIVE } from "./connections.fixtures";
import { hostReads, type HostReads } from "./switchboard/host-reads";
import { addAgent } from "./switchboard/stage2";
import { propertyOptions } from "./property";

/** A project as Paseo lists it: its ID, the name a message gives, and its root path. */
interface Listed {
  id: string;
  name: string;
  root: string;
}

const PROVIDERS: Lists["providers"] = [
  {
    provider: "claude",
    label: "Claude",
    models: [{ id: "opus", label: "Opus", isDefault: true }],
    modes: [{ id: "plan", label: "Plan" }],
  },
];

/** The one rule from `from` to `to`, messages on, the job here, an address for agents, a messages service chosen. */
const settingsFor = (from: string, to: string): Settings =>
  settingsSchema.parse({
    activeIn: "agentbox",
    stage2Enabled: true,
    // Where LISTENING listens.
    listenAddress: "192.0.2.10",
    listenPort: 8787,
    messagesService: "messages",
    pairs: [{ fromProject: from, toProject: to, provider: "claude", model: "opus", mode: "plan" }],
  });

/** Paseo's project list as `paseo.projects.list` answers it, with the fields the part reads. */
const paseoProjects = (projects: readonly Listed[]): PaseoProject[] =>
  projects.map(
    (p) =>
      ({
        projectId: p.id,
        projectDisplayName: p.name,
        projectCustomName: null,
        projectRootPath: p.root,
        projectKind: "git",
      }) as unknown as PaseoProject,
  );

/** The same list as `reads.lists()` gives it to the pair notes. */
const listsOf = (projects: readonly Listed[]): Lists => ({
  projects: projects.map((p) => ({ projectId: p.id, name: p.name, rootPath: p.root })),
  providers: PROVIDERS,
});

/**
 * A request from an agent open in `from`, with Paseo listing `projects` and the settings `values`, on the fake host of
 * `onHost` as it is set up anew here.
 */
async function requestFrom(
  { host, request }: HostReads,
  from: Listed,
  projects: readonly Listed[],
  values: Settings,
): Promise<RequestContext> {
  host.agents.clear();
  host.workspaces.clear();
  host.projects.clear();
  for (const p of projects) host.projects.set(p.id, { projectId: p.id, name: p.name, rootPath: p.root });
  addAgent(host, "agent-1", { id: from.id, name: from.name });
  await host.setSettings(values);
  const fields = {
    sender: { agentId: "agent-1", projectId: from.id, projectName: from.name },
    credentials: () => null,
    stopped: () => false,
    active: () => true,
    counted: { over: () => false },
    clock: () => new Date("2026-12-16T12:00:00.000Z"),
  };
  return requestContext(request, fields as unknown as ContextFields);
}

/** Whether some target a sender can give (any listed name, the project's ID or its root path) reaches `to` from `from`. */
async function reached(
  onHost: HostReads,
  from: Listed,
  to: string,
  projects: readonly Listed[],
  values: Settings,
): Promise<boolean> {
  const tries = new Set([
    ...projects.map((p) => p.name),
    to,
    ...projects.filter((p) => p.id === to).map((p) => p.root),
  ]);
  for (const name of tries) {
    const request = await requestFrom(onHost, from, projects, values);
    const decided = await decideMessage(request, name, { write: "create-agent" });
    if (decided.ok && decided.targetProject === to) return true;
  }
  return false;
}

const A: Listed = { id: "prj_a", name: "Alpha", root: "/srv/a/Alpha" };
const B: Listed = { id: "prj_b", name: "Beta", root: "/srv/b/Beta" };
const C = (name: string): Listed => ({ id: "prj_c", name, root: `/srv/c/${name}` });
const VAULT = vaultSchema.parse({ defaultServices: ["messages"] });
const STATUS = { state: "active" as const };

test("SN1, MT2: a route to a project whose name Paseo lists for another project too is not working on any surface, and its sender is told no target", async (t) => {
  const onHost = await hostReads(t);
  const values = settingsFor(A.id, B.id);
  for (const [third, works] of [
    ["Beta", false],
    ["Gamma", true],
  ] as const) {
    const projects = [A, B, C(third)];
    assert.equal(
      await reached(onHost, A, B.id, projects, values),
      works,
      `a message reaches Beta with the third project named ${third}`,
    );
    const notes = pairNotes(values.pairs, listsOf(projects));
    assert.deepEqual(notes[0]!.notes, works ? [] : [{ kind: "to-name-shared", text: pairNoteText["to-name-shared"] }]);

    const reads: MessagesReads = {
      status: read(STATUS),
      listener: read(LISTENING),
      token: read({ set: true, usable: true }),
      notes: read(notes),
      services: read(["messages"]),
      vault: read(VAULT),
    };
    const routes = checklist(values, reads).find((i) => i.step === "routes")!;
    assert.equal(
      routes.state,
      works ? "done" : "todo",
      `the checklist's routes item with the third project named ${third}`,
    );
    assert.equal(messagesTile(values, { ...reads, threads: read([]) }).pill, works ? "Active" : "Needs a look");
    const model = connectionsModel(
      inputs({
        projects: projects.map((p) => ({ id: p.id, rootPath: p.root, title: p.name })),
        vault: read(VAULT),
        messages: read(values),
        notes: read(notes),
        listener: read(LISTENING),
        jobStatus: JOB_ACTIVE,
      }),
    );
    const route = model.routes!.find((r) => r.from.id === A.id && r.to.id === B.id)!;
    assert.deepEqual(
      route.state,
      works
        ? { tone: "success", word: null, key: "working", reason: null }
        : { tone: "warning", word: "Not working", key: "not-working", reason: pairNoteText["to-name-shared"] },
    );

    // The sender is told the target, and the receiver how to reply, only where a message reaches it; else both are
    // told nothing, for the reason that no message reaches where their routes lead.
    for (const id of [A.id, B.id]) {
      const answer = instructionsAnswer(values, id, paseoProjects(projects));
      if (works) assert.equal(answer.told, "text", id);
      else assert.deepEqual(answer, { told: "none", why: "no-target" }, id);
    }
  }
});

/** Names a project may have: some shared, one blank, one not on one line, one too long for the instructions. */
const NAMES = ["Alpha", "Beta", "Gamma", "", " ", "two\nlines", "x".repeat(101)];
/** The names the instructions can give as they are: not blank, on one line, at most 100 characters. */
const NAMEABLE = new Set(["Alpha", "Beta", "Gamma"]);

const anyCase = fc
  .uniqueArray(
    fc.record({
      id: fc.constantFrom("p1", "p2", "p3", "p4", "p5"),
      name: fc.constantFrom(...NAMES),
      root: fc.constantFrom("/srv/x", ""),
    }),
    { minLength: 1, maxLength: 5, selector: (p) => p.id },
  )
  .chain((projects) =>
    fc.record({
      projects: fc.constant(projects),
      // The sender's project is listed; the target may be any other, listed or not.
      from: fc.constantFrom(...projects),
      to: fc.constantFrom("p1", "p2", "p3", "p4", "p5", "p9"),
    }),
  )
  .filter(({ from, to }) => from.id !== to);

test("SN1, MT2, SM3: where the request path refuses a route's target, the route has a note, and where a message reaches it, none; the instructions name a target only where a message reaches it", async (t) => {
  const onHost = await hostReads(t);
  await fc.assert(
    fc.asyncProperty(anyCase, async ({ projects, from, to }) => {
      const values = settingsFor(from.id, to);
      const reaches = await reached(onHost, from, to, projects, values);
      const notes = pairNotes(values.pairs, listsOf(projects))[0]!.notes;
      assert.equal(
        notes.length === 0,
        reaches,
        `notes ${JSON.stringify(notes.map((n) => n.kind))}, reached ${reaches}`,
      );

      const answer = instructionsAnswer(values, from.id, paseoProjects(projects));
      const target = projects.find((p) => p.id === to);
      if (!reaches) assert.deepEqual(answer, { told: "none", why: "no-target" });
      else if (NAMEABLE.has(target!.name)) {
        assert.equal(answer.told, "text");
        assert.ok(
          answer.told === "text" && answer.variables.SWITCHBOARD_PROJECTS === target!.name,
          "the instructions name the target",
        );
      } else assert.deepEqual(answer, { told: "none", why: "no-target" });
      // The receiving project's agents are told how to reply only where a message reaches them.
      if (target !== undefined) {
        const replies = instructionsAnswer(values, to, paseoProjects(projects));
        if (reaches) assert.equal(replies.told, "text", "the receiver is told how to reply");
        else assert.deepEqual(replies, { told: "none", why: "no-target" });
      }
    }),
    propertyOptions({ seed: 45, numRuns: 100 }),
  );
});
