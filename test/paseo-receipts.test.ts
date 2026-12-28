// What the fake host keeps of creations and messages (`paseo-receipts.ts`) against Paseo's own classes of the pinned
// `@getpaseo/server`: each case runs on both and must end the same, so the tests of the queue's start
// (`queue-start.test.ts`) refuse and recognise again as Paseo does.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { createHost } from "./fake-host";
import { until } from "./harness";
import { creations, messages, type CreationRequest, type MessageRequest, type Snapshot } from "./paseo-receipts";
import { tempDir } from "./temp-dir";

const creationModule = () => import("../node_modules/@getpaseo/server/dist/server/server/creation/index.js");
const receiptsTableModule = () =>
  import("../node_modules/@getpaseo/server/dist/server/server/creation/receipts-table.js");
const messageTableModule = () =>
  import("../node_modules/@getpaseo/server/dist/server/server/message-receipts/receipts-table.js");
const databaseModule = () => import("../node_modules/@getpaseo/server/dist/server/server/database/index.js");
const receiptModule = () => import("../node_modules/@getpaseo/server/dist/server/server/message-receipts/index.js");
const deliveryModule = () =>
  import("../node_modules/@getpaseo/server/dist/server/server/agent/agent-messages/index.js");

const ID = "0a0a0a0a-0000-4000-8000-000000000001";
const OTHER_ID = "0a0a0a0a-0000-4000-8000-000000000002";

const quietLog: any = { child: () => quietLog, info: () => {}, warn: () => {}, debug: () => {}, error: () => {} };

/** Paseo's database with the tables of `schema`, in a file that outlives a daemon (as `openDaemonDatabase` in bootstrap.js). */
async function databaseFor(t: TestContext, schema: unknown) {
  const { openDaemonDatabase } = await databaseModule();
  const path = join(tempDir("paseo-db-"), "paseo.db");
  let open = openDaemonDatabase({ path, modules: [schema], logger: quietLog } as any);
  // Its checkpoints would keep the test's process alive.
  t.after(() => open.close());
  return {
    get now() {
      return open;
    },
    /** The daemon's end and next start: what was not written is gone. */
    reopen() {
      open.close();
      open = openDaemonDatabase({ path, modules: [schema], logger: quietLog } as any);
      return open;
    },
  };
}

// ---- Creations ----

/** A Paseo that makes agents: the fake's, or the real class with what `session.ts` hands it. */
interface Maker {
  agents: Set<string>;
  /** What came of a create: `made`, or the error with what the last event said of the outcome. */
  create(asked: Omit<CreationRequest, "make" | "onEvent">, make?: () => Promise<void>): Promise<string>;
  daemonDies(): void;
  /** As once `RECEIPT_RETENTION_MS` (14 days) have passed and Paseo has pruned (`receipt-lifecycle.js`). */
  forget(): void;
}

const told = (error: unknown, last: { phase?: string; outcomeUnknown?: boolean } | null) =>
  `${(error as Error).message}, ${last?.phase === "failed" ? (last.outcomeUnknown ? "unknown" : "over") : "nothing said"}`;

function fakeMaker(): Maker {
  const agents = new Set<string>();
  const kept = creations((id) => agents.has(id));
  return {
    agents,
    async create(asked, make = () => Promise.resolve()) {
      let last: Snapshot | null = null;
      const save = async (alive: () => boolean) => {
        await make();
        if (alive()) agents.add(asked.agentId);
      };
      return kept.create({ ...asked, onEvent: (s: Snapshot) => (last = s), make: save }).then(
        () => "made",
        (error: unknown) => told(error, last),
      );
    },
    daemonDies: () => kept.daemonDies(),
    forget: () => kept.forget(),
  };
}

/** An agent as Paseo's session answers with it: the least its protocol takes. */
const savedAgent = (id: string): any => ({
  id,
  provider: "claude",
  cwd: "/srv/project",
  model: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  lastUserMessageAt: null,
  status: "idle",
  capabilities: {
    supportsStreaming: true,
    supportsSessionPersistence: true,
    supportsDynamicModes: true,
    supportsMcpServers: true,
    supportsReasoningStream: true,
    supportsToolInvocations: true,
  },
  currentModeId: null,
  availableModes: [],
  pendingPermissions: [],
  persistence: null,
  title: null,
  labels: {},
});

async function realMaker(t: TestContext): Promise<Maker> {
  const { CreationService, creationStoreSchema } = await creationModule();
  const { CreationReceiptsTable } = await receiptsTableModule();
  const database = await databaseFor(t, creationStoreSchema);
  const legacyDirectory = join(tempDir("creations-"), "none");
  const agents = new Set<string>();
  // As websocket-server.ts `validateCompletedCreation`.
  const validate = async ({ agentId }: { agentId: string | null }) => {
    if (agentId !== null && !agents.has(agentId)) throw new Error("Previously created agent no longer exists");
  };
  const open = () =>
    new CreationService({
      database: database.now,
      legacyDirectory,
      logger: quietLog,
      findLegacyAgentCreation: async () => null,
      validateCompleted: validate,
    } as any);
  let service = open();
  let daemon = 0;
  return {
    agents,
    async create({ key, agentId, request }, make = () => Promise.resolve()) {
      const mine = daemon;
      let last: any = null;
      const agent = savedAgent(agentId);
      try {
        // As session.ts `createRequestedAgent`, then client `createAgent`, which throws the creation's error.
        const snapshot = await service.create(
          {
            kind: "agent",
            key,
            request,
            agentId,
            hasAgent: true,
            hasPrompt: false,
            exists: async (_kind: string, id: string) => agents.has(id),
            readAgent: async (id: string) => (agents.has(id) ? agent : null),
            createAgent: async () => {
              await make();
              if (mine !== daemon) return new Promise<never>(() => undefined);
              agents.add(agentId);
              return { agent, initialPromptStarted: false };
            },
          } as any,
          (s: any) => (last = s),
        );
        last = snapshot;
        if (snapshot.error) throw new Error(snapshot.error);
        return "made";
      } catch (error) {
        return told(error, last);
      }
    },
    daemonDies() {
      daemon++;
      service.close();
      database.reopen();
      service = open();
    },
    forget() {
      new CreationReceiptsTable(database.now).pruneExpired(Date.now() + 1, 100);
    },
  };
}

const ask = (model = "a", agentId = ID, key = "key-1") => ({ key, agentId, request: { model, agentId } });
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
/** Waits until `make` was called, on the disk of the real class too. */
function held() {
  let begun = () => {};
  let release = () => {};
  const began = new Promise<void>((resolve) => (begun = resolve));
  const gate = new Promise<void>((resolve) => (release = resolve));
  return {
    began,
    release: () => release(),
    make: () => {
      begun();
      return gate;
    },
  };
}

type Story = (paseo: Maker) => Promise<string[]>;
const CREATIONS: { name: string; run: Story; ends: string[] }[] = [
  {
    name: "the same key and request once more: the chat it made, no second one",
    run: async (paseo) => {
      let made = 0;
      const make = async () => void made++;
      return [await paseo.create(ask(), make), await paseo.create(ask(), make), String(made)];
    },
    ends: ["made", "made", "1"],
  },
  {
    name: "the same key with another request is refused",
    run: async (paseo) => [await paseo.create(ask("a")), await paseo.create(ask("b"))],
    ends: ["made", "agent_request_key_conflict, nothing said"],
  },
  {
    name: "an agent ID asked for with another key is refused, also when nothing came of the first",
    run: async (paseo) => [
      await paseo.create(ask(), () => Promise.reject(new Error("no such mode"))),
      await paseo.create(ask("a", ID, "key-2")),
    ],
    ends: ["no such mode, over", "agent_id_conflict, nothing said"],
  },
  {
    name: "an agent ID Paseo already has is refused under a key it does not know",
    run: async (paseo) => {
      paseo.agents.add(ID);
      return [await paseo.create(ask())];
    },
    ends: ["agent_id_conflict, nothing said"],
  },
  {
    name: "one still under way is joined",
    run: async (paseo) => {
      const { began, make, release } = held();
      const first = paseo.create(ask(), make);
      await began;
      const second = paseo.create(ask(), () => assert.fail("made twice"));
      await turn();
      release();
      return [await first, await second];
    },
    ends: ["made", "made"],
  },
  {
    name: "one that failed without a chat is over, and is made only when asked again",
    run: async (paseo) => [
      await paseo.create(ask(), () => Promise.reject(new Error("no such mode"))),
      await paseo.create(ask()),
    ],
    ends: ["no such mode, over", "made"],
  },
  {
    name: "one the daemon died in, before the chat was there, is never made again under its key",
    run: async (paseo) => {
      const { began, make } = held();
      void paseo.create(ask(), make);
      await began;
      paseo.daemonDies();
      const never = () => assert.fail("made after all");
      return [
        await paseo.create(ask(), never),
        await paseo.create(ask(), never),
        await paseo.create(ask("a", ID, "key-2"), never),
        await paseo.create(ask("a", OTHER_ID, "key-3")),
      ];
    },
    ends: [
      "agent_request_outcome_unknown, unknown",
      "agent_request_outcome_unknown, unknown",
      "agent_id_conflict, nothing said",
      "made",
    ],
  },
  {
    name: "one the daemon died in, once the chat was saved, answers with that chat",
    run: async (paseo) => {
      const { began, make } = held();
      void paseo.create(ask(), make);
      await began;
      paseo.daemonDies();
      paseo.agents.add(ID);
      return [await paseo.create(ask(), () => assert.fail("made twice"))];
    },
    ends: ["made"],
  },
  {
    name: "one that failed with its chat there is open, and answers with that chat when asked again",
    run: async (paseo) => {
      const broken = async () => {
        paseo.agents.add(ID);
        throw new Error("went wrong after it");
      };
      return [await paseo.create(ask(), broken), await paseo.create(ask(), () => assert.fail("made twice"))];
    },
    ends: ["went wrong after it, unknown", "made"],
  },
  {
    name: "one whose chat was deleted since is refused",
    run: async (paseo) => {
      const first = await paseo.create(ask());
      paseo.agents.clear();
      return [first, await paseo.create(ask(), () => assert.fail("made twice"))];
    },
    ends: ["made", "Previously created agent no longer exists, nothing said"],
  },
  {
    name: "one refused for its agent ID is not kept: its key takes another request",
    run: async (paseo) => {
      paseo.agents.add(ID);
      return [await paseo.create(ask()), await paseo.create(ask("b", OTHER_ID))];
    },
    ends: ["agent_id_conflict, nothing said", "made"],
  },
  {
    name: "one that ended is forgotten after a while: refused while its chat is there, made again once that is gone",
    run: async (paseo) => {
      const first = await paseo.create(ask());
      paseo.forget();
      const second = await paseo.create(ask(), () => assert.fail("made twice"));
      paseo.agents.clear();
      return [first, second, await paseo.create(ask())];
    },
    ends: ["made", "agent_id_conflict, nothing said", "made"],
  },
  {
    name: "one the daemon died in is never forgotten",
    run: async (paseo) => {
      const { began, make } = held();
      void paseo.create(ask(), make);
      await began;
      paseo.daemonDies();
      paseo.forget();
      const never = () => assert.fail("made after all");
      const words = [await paseo.create(ask(), never)];
      paseo.forget();
      return [...words, await paseo.create(ask(), never)];
    },
    ends: ["agent_request_outcome_unknown, unknown", "agent_request_outcome_unknown, unknown"],
  },
];

for (const { name, run, ends } of CREATIONS)
  test(`Paseo and the fake, a creation: ${name}`, async (t) => {
    assert.deepEqual(await run(await realMaker(t)), ends, "Paseo itself");
    assert.deepEqual(await run(fakeMaker()), ends, "the fake");
  });

// ---- Messages ----

/** A Paseo that delivers messages to one agent. */
interface Post {
  /** The IDs of the messages the agent got, in order. */
  got: string[];
  busy: boolean;
  send(messageId: string, text?: string): Promise<string>;
  turnEnds(): Promise<void>;
  /** Ends the daemon and starts the next; `inHand` ends it while the next message sent is handed over. */
  daemonDies(): Promise<void>;
  /** Awaited in a send of a message without a receipt, before Paseo looks whether it keeps the message already. */
  admitting: () => Promise<void>;
  /** The daemon stops right after the agent got the next message, before it writes that down. */
  diesHandingOver: boolean;
  forget(): Promise<void>;
}

const wordOf = (sent: Promise<unknown>) =>
  sent.then(
    () => "taken",
    (error: unknown) => (error as Error).message,
  );

function fakePost(): Post {
  const kept = messages({
    ready: () => !post.busy,
    deliver: ({ messageId }) => void post.got.push(messageId),
    shows: ({ messageId }) => post.got.includes(messageId),
    before: () => post.admitting(),
    after: () => (post.diesHandingOver ? new Promise(() => undefined) : Promise.resolve()),
  });
  const post: Post = {
    got: [],
    busy: false,
    admitting: () => Promise.resolve(),
    diesHandingOver: false,
    async send(messageId, text = "Build it.") {
      const request: MessageRequest = { agentId: ID, messageId, text, activeTurnBehavior: "queue" };
      const word = await wordOf(kept.accept(request));
      await turn();
      return word;
    },
    async turnEnds() {
      post.busy = false;
      await kept.deliver(ID);
    },
    async daemonDies() {
      post.diesHandingOver = false;
      await kept.daemonDies();
    },
    forget: async () => kept.forget(),
  };
  return post;
}

async function realPost(t: TestContext): Promise<Post> {
  const { MessageReceipts, fingerprintRequest, messageReceiptsSchema } = await receiptModule();
  const { MessageReceiptsTable } = await messageTableModule();
  const { createAgentMessageDelivery, createMemoryAgentMessageQueueStore } = await deliveryModule();
  const legacyDirectory = join(tempDir("receipts-"), "none");
  const database = await databaseFor(t, messageReceiptsSchema);
  const store = createMemoryAgentMessageQueueStore();
  let ended = () => {};
  /** The messages kept whose receipt is not written yet. */
  const undelivered = new Set<string>();
  const quiet = () =>
    until(
      () => post.busy || [...undelivered].every((id) => post.diesHandingOver && post.got.includes(id)),
      "what Paseo kept is delivered and written down",
    );
  const open = () => {
    const receipts = new MessageReceipts({ database: database.now, legacyDirectory, logger: quietLog } as any);
    // As websocket-server.ts hands it over.
    const delivery = createAgentMessageDelivery({
      store,
      isRunning: () => post.busy,
      recipientStatus: async () => ({ status: "active" }),
      readDeliveryEvidence: async () => ({
        matches: post.got.map((id) => ({ type: "user_message", text: "?", clientMessageId: id })),
        lastPrompt: null,
      }),
      onDelivered: async ({ recipientId, id, fingerprint }: any) => {
        await receipts.complete({ agentId: recipientId, messageId: id, fingerprint });
        undelivered.delete(id);
      },
      dispatch: async ({ messageIds }: any) => {
        post.got.push(...messageIds);
        if (post.diesHandingOver) await new Promise(() => undefined);
        return "turn_started";
      },
      onError: () => undefined,
      // Its next try at a delivery must not keep the test's process alive.
      schedule: (delayMs: number, callback: () => void) => {
        const timer = setTimeout(callback, delayMs).unref();
        return () => clearTimeout(timer);
      },
    } as any);
    ended = () => delivery.notifyTurnEnded(ID);
    return { receipts, delivery };
  };
  let daemon: ReturnType<typeof open>;
  const post: Post = {
    got: [],
    busy: false,
    admitting: () => Promise.resolve(),
    diesHandingOver: false,
    async send(messageId, text = "Build it.") {
      const { receipts, delivery } = daemon;
      // As session.ts `handleSendAgentMessageRequest` with `activeTurnBehavior: "queue"`.
      const request = { prompt: text, activeTurnBehavior: "queue" };
      const admit = async () => {
        await post.admitting();
        const fingerprint = fingerprintRequest(request);
        undelivered.add(messageId);
        const receipt = await delivery.enqueue({
          recipientId: ID,
          messageId,
          fingerprint,
          text,
          activeTurnBehavior: "queue",
          clearPendingPermissions: false,
        } as any);
        receipt.dispatched.catch(() => undefined);
      };
      const word = await wordOf(receipts.accept({ agentId: ID, messageId, request, admit }));
      await quiet();
      return word;
    },
    async turnEnds() {
      post.busy = false;
      ended();
      await quiet();
    },
    async daemonDies() {
      post.diesHandingOver = false;
      daemon.receipts.close();
      database.reopen();
      daemon = open();
      await daemon.delivery.start();
      await quiet();
    },
    async forget() {
      new MessageReceiptsTable(database.now).pruneCompleted(Date.now() + 1, 100);
    },
  };
  daemon = open();
  return post;
}

const MESSAGES: { name: string; run: (paseo: Post) => Promise<string[]>; ends: string[] }[] = [
  {
    name: "one sent twice is delivered once",
    run: async (paseo) => [await paseo.send("m1"), await paseo.send("m1"), ...paseo.got],
    ends: ["taken", "taken", "m1"],
  },
  {
    name: "its ID with another text is refused, once delivered and while it waits",
    run: async (paseo) => {
      const words = [await paseo.send("m1"), await paseo.send("m1", "Other.")];
      paseo.busy = true;
      words.push(await paseo.send("m2"), await paseo.send("m2", "Other."));
      return [...words, ...paseo.got];
    },
    ends: ["taken", "agent_request_key_conflict", "taken", "agent_request_key_conflict", "m1"],
  },
  {
    name: "one behind a running turn is taken at once, delivered once after it, and known again meanwhile",
    run: async (paseo) => {
      paseo.busy = true;
      const words = [await paseo.send("m1"), await paseo.send("m1"), String(paseo.got.length)];
      await paseo.turnEnds();
      return [...words, await paseo.send("m1"), ...paseo.got];
    },
    ends: ["taken", "taken", "0", "taken", "m1"],
  },
  {
    name: "one sent again while it is handed over, the second send still on its way, is delivered once",
    run: async (paseo) => {
      paseo.busy = true;
      const first = await paseo.send("m1");
      const gate = held();
      paseo.admitting = gate.make;
      const second = paseo.send("m1");
      await gate.began;
      const ended = paseo.turnEnds();
      await until(() => paseo.got.length > 0, "the message is handed over");
      gate.release();
      await ended;
      return [first, await second, ...paseo.got];
    },
    ends: ["taken", "taken", "m1"],
  },
  {
    name: "one that waited when the daemon died is delivered by the next, without being sent again",
    run: async (paseo) => {
      paseo.busy = true;
      const word = await paseo.send("m1");
      paseo.busy = false;
      await paseo.daemonDies();
      return [word, ...paseo.got, await paseo.send("m1"), ...paseo.got];
    },
    ends: ["taken", "m1", "taken", "m1"],
  },
  {
    name: "one the daemon died handing over is not handed over again when the history shows it",
    run: async (paseo) => {
      paseo.diesHandingOver = true;
      const word = await paseo.send("m1");
      await paseo.daemonDies();
      return [word, ...paseo.got, await paseo.send("m1"), ...paseo.got];
    },
    ends: ["taken", "m1", "taken", "m1"],
  },
  {
    name: "one whose receipt is forgotten is delivered a second time",
    run: async (paseo) => {
      const word = await paseo.send("m1");
      await paseo.forget();
      return [word, await paseo.send("m1"), ...paseo.got];
    },
    ends: ["taken", "taken", "m1", "m1"],
  },
];

for (const { name, run, ends } of MESSAGES)
  test(`Paseo and the fake, a message: ${name}`, async (t) => {
    assert.deepEqual(await run(await realPost(t)), ends, "Paseo itself");
    assert.deepEqual(await run(fakePost()), ends, "the fake");
  });

test("Paseo and the fake: the history of a chat that isn't there fails with the one sentence for its ID", async () => {
  const { loadAgentHistory } =
    await import("../node_modules/@getpaseo/server/dist/server/server/agent/agent-loading.js");
  const nobody = { agentManager: { getAgent: () => null }, agentStorage: { get: async () => null } };
  const sentence = { message: `Agent not found: ${ID}` };
  await assert.rejects(loadAgentHistory(ID, nobody as any), sentence, "Paseo itself");
  await assert.rejects(createHost().paseo.agents.ref(ID).timeline.refetch(), sentence, "the fake");
});
