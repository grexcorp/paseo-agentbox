// What Paseo keeps of the creations and the messages it was asked for, so that it makes and delivers none twice: the
// part of the fake host (`fake-host.ts`) behind `agents.create` with an `idempotencyKey` and `agent.send` with a
// `messageId`. Read in Paseo 0.23.0 (paths under `packages/server/src/server/`): `CreationService` in
// `creation/index.ts`, `MessageReceipts` in `message-receipts/index.ts` and `createAgentMessageDelivery` in
// `agent/agent-messages/delivery.ts`. `test/paseo-receipts.test.ts` runs the same cases against those classes
// themselves, as the package ships them, so a Paseo that decides otherwise fails there.
//
// What is kept outlives the daemon (`daemonDies`); what is under way does not. A test holds, fails or ends a creation
// or a delivery at the points `Points` names.
import { isDeepStrictEqual } from "node:util";

/** What a creation looks like from outside: Paseo's `CreationSnapshot`, as far as the plugin reads it. */
export interface Snapshot {
  kind: "agent";
  idempotencyKey: string;
  revision: number;
  phase: "accepted" | "agent_ready" | "completed" | "failed";
  agentId: string;
  workspaceId: null;
  error: string | null;
  failedStage?: "agent";
  outcomeUnknown?: boolean;
}

interface Creation {
  request: unknown;
  /** It was begun and has not ended: still so after the daemon died. */
  inFlight: boolean;
  snapshot: Snapshot;
}

export interface CreationRequest {
  key: string;
  agentId: string;
  /** All it is asked with but the key. */
  request: unknown;
  onEvent?: ((snapshot: any) => void) | undefined;
  /** Makes the agent and saves it; `alive` says whether the daemon it began in still runs. */
  make(alive: () => boolean): Promise<void>;
}

/** Never settles: what a daemon that died answers. */
const never = <T>() => new Promise<T>(() => undefined);

export function creations(exists: (agentId: string) => boolean) {
  const records = new Map<string, Creation>();
  /** Which key an agent ID was asked for with. */
  const claims = new Map<string, string>();
  const running = new Map<string, Promise<Snapshot>>();
  let daemon = 0;

  async function run(record: Creation, asked: CreationRequest, publish: (update: Partial<Snapshot>) => void) {
    const mine = daemon;
    const alive = () => mine === daemon;
    const { key } = asked;
    record.inFlight = true;
    try {
      await asked.make(alive);
      if (!alive()) return never<Snapshot>();
      record.inFlight = false;
      publish({ phase: "completed" });
    } catch (error) {
      if (!alive()) return never<Snapshot>();
      const unknown = exists(asked.agentId);
      if (!unknown) record.inFlight = false;
      const message = error instanceof Error ? error.message : String(error);
      publish({ phase: "failed", error: message, failedStage: "agent", outcomeUnknown: unknown });
    }
    running.delete(key);
    return record.snapshot;
  }

  /** What Paseo does with a request before it runs it: `create` up to the run. */
  function admitted(asked: CreationRequest): Promise<Snapshot> | Snapshot {
    const { key, agentId, request, onEvent } = asked;
    let record = records.get(key);
    if (record && !isDeepStrictEqual(record.request, request)) throw new Error("agent_request_key_conflict");
    const under = running.get(key);
    if (under) return under;
    const kept = record;
    const publish = (update: Partial<Snapshot>) => {
      const of = records.get(key)!;
      of.snapshot = { ...of.snapshot, ...update, revision: of.snapshot.revision + 1 };
      onEvent?.(of.snapshot);
    };
    if (kept && (kept.inFlight || kept.snapshot.outcomeUnknown) && exists(agentId)) {
      // The agent was saved before the daemon died: it is what the creation came to.
      kept.inFlight = false;
      publish({ phase: "completed", error: null, outcomeUnknown: undefined, failedStage: undefined });
    }
    if (kept?.snapshot.phase === "completed") {
      if (!exists(agentId)) throw new Error("Previously created agent no longer exists");
      return kept.snapshot;
    }
    if (kept?.snapshot.outcomeUnknown) return kept.snapshot;
    if (kept?.inFlight) {
      const error = "agent_request_outcome_unknown";
      publish({ phase: "failed", error, failedStage: "agent", outcomeUnknown: true });
      return kept.snapshot;
    }
    if (!record) {
      const snapshot: Snapshot = {
        kind: "agent",
        idempotencyKey: key,
        revision: 0,
        phase: "accepted",
        agentId,
        workspaceId: null,
        error: null,
      };
      record = { request: structuredClone(request), inFlight: false, snapshot };
    }
    const owner = claims.get(agentId);
    if (owner !== undefined ? owner !== key : exists(agentId)) throw new Error("agent_id_conflict");
    // Kept with its claim or not at all.
    records.set(key, record);
    claims.set(agentId, key);
    if (record.snapshot.phase === "failed")
      publish({ phase: "accepted", error: null, failedStage: undefined, outcomeUnknown: undefined });
    const result = run(record, asked, publish);
    running.set(key, result);
    return result;
  }

  return {
    /** Paseo's answer to `agent.create.request`, as its client passes it on: the creation's events, then an error. */
    async create(asked: CreationRequest): Promise<void> {
      const snapshot = await admitted(asked);
      asked.onEvent?.(snapshot);
      if (snapshot.error !== null) throw new Error(snapshot.error);
    },
    /** The daemon ends, whatever it was making; its next start knows the creations it kept. */
    daemonDies(): void {
      daemon++;
      running.clear();
    },
    /** Paseo forgets the creations that ended 14 days after they ended (`RECEIPT_RETENTION_MS`, receipt-lifecycle.js). */
    forget(): void {
      for (const [key, { inFlight, snapshot }] of records)
        if (!inFlight && !snapshot.outcomeUnknown) {
          records.delete(key);
          claims.delete(snapshot.agentId);
        }
    },
  };
}

export interface MessageRequest {
  agentId: string;
  messageId: string;
  text: string;
  activeTurnBehavior: string | undefined;
}

interface Kept {
  request: MessageRequest;
  /** Handed to the agent, its receipt not written yet. */
  dispatching: boolean;
}

export interface Delivery {
  /** Whether the agent takes a message now. */
  ready(agentId: string): boolean;
  /** Puts the message into the agent's history. */
  deliver(request: MessageRequest): void;
  /** Whether the agent's history shows the message. */
  shows(request: MessageRequest): boolean;
  /** Awaited once a message was asked for, before it is kept. */
  before(request: MessageRequest): Promise<void>;
  /** Awaited once a message is in the history, before its receipt is written. */
  after(request: MessageRequest): Promise<void>;
}

export function messages(delivery: Delivery) {
  /** The messages delivered, by agent and message ID. */
  const receipts = new Map<string, MessageRequest>();
  /** Those kept for delivery, in their order. */
  let queue: Kept[] = [];
  /** What is under way for a message: one thing at a time. */
  const under = new Map<string, Promise<void>>();
  let daemon = 0;
  const keyOf = ({ agentId, messageId }: MessageRequest) => `${agentId} ${messageId}`;
  const conflict = () => new Error("agent_request_key_conflict");

  /** One thing at a time for a message, in the order asked. */
  function alone(key: string, action: () => Promise<void>): Promise<void> {
    const result = (under.get(key)?.catch(() => undefined) ?? Promise.resolve()).then(action);
    under.set(key, result);
    return result;
  }
  function receive(kept: Kept): void {
    receipts.set(keyOf(kept.request), kept.request);
    queue = queue.filter((k) => k !== kept);
  }
  async function dispatch(kept: Kept): Promise<void> {
    const mine = daemon;
    if (kept.dispatching || !delivery.ready(kept.request.agentId)) return;
    kept.dispatching = true;
    delivery.deliver(kept.request);
    await delivery.after(kept.request);
    // Written down only behind a send of the same message that is still under way, as Paseo's `complete` waits for it:
    // that send finds the message kept or its receipt, never neither. Not awaited, as such a send may stay for long.
    const written = async () => {
      if (mine === daemon) receive(kept);
    };
    if (mine === daemon) void alone(keyOf(kept.request), written);
  }
  async function accept(request: MessageRequest): Promise<void> {
    const mine = daemon;
    const delivered = receipts.get(keyOf(request));
    if (delivered) {
      if (!isDeepStrictEqual(delivered, request)) throw conflict();
      return;
    }
    await delivery.before(request);
    if (mine !== daemon) return never();
    const waiting = queue.find((k) => keyOf(k.request) === keyOf(request));
    if (waiting) {
      if (!isDeepStrictEqual(waiting.request, request)) throw conflict();
      return;
    }
    const kept: Kept = { request, dispatching: false };
    queue.push(kept);
    // Answered once it is kept, whatever its delivery comes to.
    void dispatch(kept);
  }

  return {
    /** Paseo's answer to a send with a message ID and `activeTurnBehavior: "queue"`. */
    accept(request: MessageRequest): Promise<void> {
      return alone(keyOf(request), () => accept(request));
    },
    /** Delivers what waits for `agentId`, once it is ready. */
    async deliver(agentId: string): Promise<void> {
      for (const kept of queue.filter((k) => k.request.agentId === agentId)) await dispatch(kept);
    },
    /** Paseo drops what waits for an agent archived now. */
    withdraw(agentId: string): void {
      queue = queue.filter((k) => k.dispatching || k.request.agentId !== agentId);
    },
    /** The messages kept and not delivered. */
    waiting: (): MessageRequest[] => queue.filter((k) => !k.dispatching).map((k) => k.request),
    /**
     * The daemon ends and starts again: it delivers what it had kept, and one it was handing over only when the
     * history does not show it.
     */
    async daemonDies(): Promise<void> {
      daemon++;
      under.clear();
      for (const kept of [...queue]) {
        if (kept.dispatching && delivery.shows(kept.request)) receive(kept);
        else {
          kept.dispatching = false;
          await dispatch(kept);
        }
      }
    },
    /** Paseo forgets its receipts 14 days after the delivery (`RECEIPT_RETENTION_MS`, receipt-lifecycle.js). */
    forget(): void {
      receipts.clear();
    },
  };
}
