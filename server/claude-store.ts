import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  DAY,
  HISTORY_LENGTH,
  historyOf,
  keepLimitChecks,
  type ModelChecks,
  type Move,
  type MadeUnder,
  type Override,
  type Place,
  type Reading,
  SWITCH_COOLDOWN_MS,
  type Waiting,
} from "../shared/claude-model";
import { accountNameSchema, MAX_ORDER } from "../shared/claude-settings";
import {
  modelIdSchema,
  projectIdSchema,
  PROJECT_NAME_KEPT,
  readingSchema,
  switchEventSchema,
  type SwitchEvent,
} from "../shared/claude-rpc";
import { sameData } from "../shared/same-data";
import type { DataFolder } from "./data-dir";
import { failure, logLine, outside, type LogText } from "./log-text";

export type { SwitchEvent };

/** At most this many automatic switches are kept for the settings page. */
export const SWITCH_LOG_LENGTH = 100;

const name = accountNameSchema;
/** A project's own account and the order for all can make one longer than `MAX_ORDER`. */
const madeUnder = { order: z.array(name).max(MAX_ORDER + 1), own: z.boolean(), fixed: z.boolean() };
/** An earlier plugin version reads one with an order as it does its own, and ends the move at `until`. */
const overrideSchema = z.object({
  account: name,
  from: name,
  until: z.number(),
  at: z.number(),
  model: modelIdSchema.optional(),
  order: madeUnder.order.optional(),
  own: madeUnder.own.optional(),
  fixed: madeUnder.fixed.optional(),
  projectId: projectIdSchema.nullable().optional(),
});
/** How long an agent's own move is kept, as an agent deleted while the plugin was off never says so. */
const MOVE_KEPT_MS = 30 * DAY;

/**
 * The projects moved to another account (agents without a project under `NO_PROJECT`), and the accounts each agent was
 * moved off lately, with when. In a file of their own (`claude-places.json`), so an earlier plugin version still reads
 * `claude-accounts.json` after going back.
 */
const placesSchema = z
  .object({
    version: z.literal(1),
    places: z.record(projectIdSchema, z.object({ account: name, from: name, at: z.number(), ...madeUnder }).strict()),
    left: z.record(z.string().max(128), z.record(name, z.number())),
  })
  .strict();
type Places = z.output<typeof placesSchema>;
/** Where the place of the agents without a project stands: no project has this ID. */
const NO_PROJECT = "";

/** Checks kept per account and model made with an agent's model. */
export const MODEL_HISTORY_LENGTH = 12;
/** A model's checks are dropped once its newest is this old: no agent has used it for a while. */
const MODEL_CHECKS_KEPT_MS = 7 * 24 * 60 * 60 * 1000;
/** How long after a failed write of the waiting agents it is tried again. */
export const WAITING_AGAIN_MS = 5_000;

/**
 * The record kept on disk: the checks of each account, the agents moved to another account and
 * the automatic switches. Numbers, account names, agent IDs and project names only; `.strict()`
 * drops a record that holds anything else, so no text of an answer or a prompt is ever kept.
 */
const recordSchema = z
  .object({
    version: z.literal(1),
    readings: z.record(name, z.array(readingSchema).max(HISTORY_LENGTH)),
    overrides: z.record(z.string().max(128), overrideSchema),
    switches: z.array(switchEventSchema).max(SWITCH_LOG_LENGTH),
  })
  .strict();
type Record_ = z.output<typeof recordSchema>;

/**
 * The agents waiting for an account with room, in a file of their own (`claude-waiting.json`), so
 * an earlier plugin version still reads `claude-accounts.json` after going back.
 */
const waitingSchema = z.record(
  z.string().max(128),
  z
    .object({
      projectId: projectIdSchema.nullable(),
      projectName: z.string().max(PROJECT_NAME_KEPT).nullable(),
      from: name,
      since: z.number(),
      model: modelIdSchema.optional(),
    })
    .strict(),
);

/**
 * The checks made with agents' models, in a file of their own (`claude-model-checks.json`), so an
 * earlier plugin version still reads `claude-accounts.json` after going back.
 */
const modelChecksSchema = z
  .object({
    version: z.literal(1),
    readings: z.record(name, z.record(modelIdSchema, z.array(readingSchema).max(MODEL_HISTORY_LENGTH))),
  })
  .strict();

/**
 * The gateway address the checks are made at, and since when: a check from before is of another one (0: none is known to
 * be). In a file of its own (`claude-gateway.json`), so an earlier plugin version still reads the other two after going
 * back.
 */
const gatewaySchema = z.object({ version: z.literal(1), gatewayUrl: z.string().max(512), since: z.number() }).strict();

/**
 * `claude-accounts.json` in the plugin's data folder. A record that cannot be read is set aside
 * (the log says why): it holds no decision about access, only checks that the next round makes
 * again, and switches the page shows. Writes run one after another.
 */
export class ClaudeStore {
  readonly path: string;
  readonly waitingPath: string;
  readonly modelChecksPath: string;
  readonly gatewayPath: string;
  readonly placesPath: string;
  private record: Record_ = { version: 1, readings: {}, overrides: {}, switches: [] };
  private waitingAgents: Record<string, Waiting> = {};
  private moved: Places = { version: 1, places: {}, left: {} };
  private modelReadings: Record<string, Record<string, Reading[]>> = {};
  /** The address the checks here were made at (`gatewaySchema`); null when that isn't known. */
  private gateway: z.output<typeof gatewaySchema> | null = null;
  private gatewayUnsaved = false;
  /** Whether the last write of the waiting agents failed, so the file is older than the record here. */
  private waitingUnsaved = false;
  /** Whether that write is to be tried again. */
  private waitingAgain = false;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly folder: DataFolder,
    private readonly log: (text: LogText) => void,
    /** Runs `task` after `ms`, unless the plugin stops before (`Lifetime.later`). */
    private readonly later: (ms: number, task: () => void) => void = () => undefined,
  ) {
    this.path = join(folder.dir, "claude-accounts.json");
    this.waitingPath = join(folder.dir, "claude-waiting.json");
    this.modelChecksPath = join(folder.dir, "claude-model-checks.json");
    this.gatewayPath = join(folder.dir, "claude-gateway.json");
    this.placesPath = join(folder.dir, "claude-places.json");
  }

  async load(): Promise<void> {
    this.record = (await this.read(this.path, recordSchema, "earlier Claude account checks")) ?? this.record;
    this.waitingAgents =
      (await this.read(this.waitingPath, waitingSchema, "agents waiting for a Claude account")) ?? {};
    this.moved = (await this.read(this.placesPath, placesSchema, "the projects' moves")) ?? this.moved;
    this.modelReadings =
      (await this.read(this.modelChecksPath, modelChecksSchema, "earlier checks with agents' models"))?.readings ?? {};
    this.gateway = await this.read(this.gatewayPath, gatewaySchema, "the address of the earlier checks");
    const since = this.gateway?.since ?? 0;
    const ofIt = (byName: Record<string, Reading[]>) =>
      Object.fromEntries(Object.entries(byName).map(([key, list]) => [key, list.filter(({ at }) => at >= since)]));
    this.record = { ...this.record, readings: ofIt(this.record.readings) };
    this.modelReadings = Object.fromEntries(
      Object.entries(this.modelReadings).map(([account, models]) => [account, ofIt(models)]),
    );
  }

  private async read<T>(path: string, schema: z.ZodType<T>, what: string): Promise<T | null> {
    try {
      return schema.parse(JSON.parse(await readFile(path, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        this.log(logLine`could not read ${outside(path)}; starting without ${outside(what)}`);
      return null;
    }
  }

  histories(): Readonly<Record<string, readonly Reading[]>> {
    return this.record.readings;
  }

  history(account: string): readonly Reading[] {
    return historyOf(this.record.readings, account);
  }

  /** Keeps a general check of `account`: the newest few, and the newest that told its limit (`keepLimitChecks`). */
  addReading(account: string, reading: Reading): Promise<void> {
    const list = keepLimitChecks([...this.history(account), reading], HISTORY_LENGTH);
    this.record = { ...this.record, readings: { ...this.record.readings, [account]: list } };
    return this.save();
  }

  /** The checks made with agents' models, per account and model. */
  modelChecks(): ModelChecks {
    return this.modelReadings;
  }

  /**
   * Keeps a check made with `model` (the newest few, and the newest that told its limit, see
   * `keepLimitChecks`); drops the checks of models whose newest check is a week old, as no agent
   * has used them since.
   */
  addModelReading(account: string, model: string, reading: Reading): Promise<void> {
    const next: Record<string, Record<string, Reading[]>> = {};
    for (const [name, models] of Object.entries({
      ...this.modelReadings,
      [account]: this.modelReadings[account] ?? {},
    })) {
      const kept: Record<string, Reading[]> = {};
      for (const [m, list] of Object.entries(models)) {
        if (reading.at - (list.at(-1)?.at ?? 0) < MODEL_CHECKS_KEPT_MS) kept[m] = list;
      }
      if (name === account) kept[model] = keepLimitChecks([...(models[model] ?? []), reading], MODEL_HISTORY_LENGTH);
      if (Object.keys(kept).length > 0) next[name] = kept;
    }
    this.modelReadings = next;
    return this.saveModelChecks();
  }

  /**
   * Whose checks are kept from now on, `now`: those made at `gatewayUrl`. The ones of another address say nothing of this
   * one's accounts and are dropped in the same run of code. They stay when it isn't known where they were made, as after
   * the update from a version that did not note it. Answers whether there was another address.
   */
  keepGateway(gatewayUrl: string, now: number): boolean {
    if (gatewayUrl === this.gateway?.gatewayUrl) return false;
    const moved = this.gateway !== null;
    const made = [
      ...Object.values(this.record.readings),
      ...Object.values(this.modelReadings).flatMap((models) => Object.values(models)),
    ];
    // Later than each check there is, also one of this very moment or from before the clock was set back.
    const since = moved ? made.flat().reduce((latest, { at }: Reading) => Math.max(latest, at + 1), now) : 0;
    this.gateway = { version: 1, gatewayUrl, since };
    this.gatewayUnsaved = true;
    if (moved) {
      this.record = { ...this.record, readings: {} };
      this.modelReadings = {};
      void this.save();
      void this.saveModelChecks();
    } else void this.turn(this.gatewayPath, () => this.saveGateway());
    return moved;
  }

  /** Drops the checks of accounts no longer listed. */
  async keepAccounts(names: readonly string[]): Promise<void> {
    const listed = <T>(record: Record<string, T>) =>
      Object.fromEntries(Object.entries(record).filter(([n]) => names.includes(n)));
    const models = listed(this.modelReadings);
    const readings = listed(this.record.readings);
    const writes: Promise<void>[] = [];
    if (Object.keys(models).length !== Object.keys(this.modelReadings).length) {
      this.modelReadings = models;
      writes.push(this.saveModelChecks());
    }
    if (Object.keys(readings).length !== Object.keys(this.record.readings).length) {
      this.record = { ...this.record, readings };
      writes.push(this.save());
    }
    await Promise.all(writes);
  }

  override(agentId: string): Override | null {
    return this.record.overrides[agentId] ?? null;
  }

  /** The agents moved to another account, by agent ID. */
  overrides(): Readonly<Record<string, Override>> {
    return this.record.overrides;
  }

  setOverride(agentId: string, override: Override | null): Promise<void> {
    const overrides = { ...this.record.overrides };
    if (override) {
      const { order, ...rest } = override;
      overrides[agentId] = order === undefined ? rest : { ...rest, order: [...order] };
    } else if (!(agentId in overrides)) return Promise.resolve();
    else delete overrides[agentId];
    this.record = { ...this.record, overrides };
    return this.save();
  }

  /** The account a project (null: the agents without one) was moved to, or null. */
  place(projectId: string | null): Place | null {
    const key = projectId ?? NO_PROJECT;
    return Object.hasOwn(this.moved.places, key) ? this.moved.places[key]! : null;
  }

  /** Every project moved to another account; its ID is null for the agents without one. */
  places(): { projectId: string | null; place: Place }[] {
    return Object.entries(this.moved.places).map(([id, place]) => ({
      projectId: id === NO_PROJECT ? null : id,
      place,
    }));
  }

  /** The accounts an agent was moved off lately, each with when. */
  left(agentId: string): Readonly<Record<string, number>> {
    return Object.hasOwn(this.moved.left, agentId) ? this.moved.left[agentId]! : {};
  }

  /**
   * Keeps the move of an agent of `projectId`: its project's new account, its own, or that it follows its project again
   * (`Move.goes`), and the account it left. All of it in the same run of code; answers once the files are written.
   */
  async addMove(agentId: string, projectId: string | null, move: Move): Promise<void> {
    const { goes, from, at, leaves = from } = move;
    const away = (leftAt: number) => leftAt <= at && at - leftAt < SWITCH_COOLDOWN_MS;
    const left = Object.entries(this.moved.left).flatMap(([id, accounts]) => {
      const kept = Object.entries(accounts).filter(([, leftAt]) => away(leftAt));
      return kept.length === 0 ? [] : [[id, Object.fromEntries(kept)] as const];
    });
    const all: Places["left"] = Object.fromEntries(left);
    if (leaves !== null) all[agentId] = { ...all[agentId], [leaves]: at };
    const places =
      goes.with === "project"
        ? { ...this.moved.places, [projectId ?? NO_PROJECT]: { ...goes.place, order: [...goes.place.order] } }
        : this.moved.places;
    this.moved = { ...this.moved, places, left: all };
    const own = this.setOverride(agentId, goes.with === "agent" ? { ...goes.override, projectId } : null);
    await Promise.all([own, this.savePlaces()]);
  }

  /**
   * Keeps each move as made under what `under` says of it by its project (null: of agents without one), or forgets it where
   * that is null: the moves of projects (`agentId` null), and those of single agents made under an order. Asks `under` of
   * all of them before it answers.
   */
  async keepMoves(
    under: (projectId: string | null, move: Place, agentId: string | null) => MadeUnder | null,
  ): Promise<void> {
    const kept = <T extends object>(move: T, by: MadeUnder) => {
      const { own, fixed } = by;
      return { ...move, own, fixed, order: [...by.order] };
    };
    const places = this.places().flatMap(({ projectId, place }) => {
      const by = under(projectId, place, null);
      return by === null ? [] : [[projectId ?? NO_PROJECT, kept(place, by)] as const];
    });
    const overrides = Object.entries(this.record.overrides).flatMap(([id, override]) => {
      const { order, own, fixed, projectId, account, from, at } = override;
      if (order === undefined || projectId === undefined) return [[id, override] as const];
      const move = { account, from, at, order, own: own === true, fixed: fixed === true };
      const by = under(projectId, move, id);
      return by === null ? [] : [[id, kept(override, by)] as const];
    });
    const writes: Promise<void>[] = [];
    const next = { places: Object.fromEntries(places), overrides: Object.fromEntries(overrides) };
    if (!sameData(next.places, this.moved.places)) {
      this.moved = { ...this.moved, places: next.places };
      writes.push(this.savePlaces());
    }
    if (!sameData(next.overrides, this.record.overrides)) {
      this.record = { ...this.record, overrides: next.overrides };
      writes.push(this.save());
    }
    await Promise.all(writes);
  }

  /** Forgets which accounts the agents `ids` were moved off, so they may get each of them again. */
  forgetLeft(ids: readonly string[]): Promise<void> {
    const gone = new Set(ids);
    const left = Object.fromEntries(Object.entries(this.moved.left).filter(([id]) => !gone.has(id)));
    if (Object.keys(left).length === Object.keys(this.moved.left).length) return Promise.resolve();
    this.moved = { ...this.moved, left };
    return this.savePlaces();
  }

  /** Drops the agents' own moves that hold no more by their time alone (`overrideHolds`), and those of long ago. */
  pruneOverrides(now: number): Promise<void> {
    const kept = Object.fromEntries(
      Object.entries(this.record.overrides).filter(([, o]) =>
        o.order === undefined ? o.until > now : now - o.at < MOVE_KEPT_MS,
      ),
    );
    if (Object.keys(kept).length === Object.keys(this.record.overrides).length) return Promise.resolve();
    this.record = { ...this.record, overrides: kept };
    return this.save();
  }

  switches(): readonly SwitchEvent[] {
    return this.record.switches;
  }

  addSwitch(event: SwitchEvent): Promise<void> {
    this.record = { ...this.record, switches: [...this.record.switches, event].slice(-SWITCH_LOG_LENGTH) };
    return this.save();
  }

  waiting(): Readonly<Record<string, Waiting>> {
    return this.waitingAgents;
  }

  /** The wait of `agentId`, the record itself, or undefined when it does not wait. */
  waitingOf(agentId: string): Waiting | undefined {
    return Object.hasOwn(this.waitingAgents, agentId) ? this.waitingAgents[agentId] : undefined;
  }

  /**
   * The one writer of the waiting agents, a compare and set: replaces the wait of `agentId` with `next` (null
   * takes it off) only while the record there is `expected`, the same object (undefined: none), and does
   * nothing when another is there, so a wait written since the caller read it stays. Decided in the same run of
   * code as the compare; answers, once the file is written, whether the record changed.
   */
  replaceWaiting(agentId: string, expected: Waiting | undefined, next: Waiting | null): Promise<boolean> {
    if (this.waitingOf(agentId) !== expected || (expected === undefined && next === null))
      return Promise.resolve(false);
    const agents = { ...this.waitingAgents };
    if (next) agents[agentId] = next;
    else delete agents[agentId];
    this.waitingAgents = agents;
    return this.saveWaiting().then(() => true);
  }

  /**
   * Resolves once every write handed in so far has ended. Waiting agents whose last write failed are written once
   * more: the plugin's stop waits for this, and an agent told to go on must not be found waiting by the next start.
   */
  async idle(): Promise<void> {
    await this.chain;
    if (this.waitingUnsaved) await this.saveWaiting();
  }

  /** Writes the waiting agents; a write that fails is tried again (`saveWaitingAgain`). */
  private saveWaiting(): Promise<void> {
    let failedBefore = false;
    return this.turn(
      this.waitingPath,
      async () => {
        [failedBefore, this.waitingUnsaved] = [this.waitingUnsaved, true];
        await this.put(this.waitingPath, this.waitingAgents);
        this.waitingUnsaved = false;
      },
      (say) => {
        // Said once, however often it is tried again.
        if (!failedBefore) say();
        this.saveWaitingAgain();
      },
    );
  }

  /**
   * Writes the waiting agents again `WAITING_AGAIN_MS` after a write that failed, until one works: an agent told to go on
   * meanwhile must not be found waiting after an end of the process without a stop.
   */
  private saveWaitingAgain(): void {
    if (this.waitingAgain) return;
    this.waitingAgain = true;
    this.later(WAITING_AGAIN_MS, () => {
      this.waitingAgain = false;
      if (this.waitingUnsaved) void this.saveWaiting();
    });
  }

  private save(): Promise<void> {
    return this.saveChecks(this.path, () => this.record);
  }

  private savePlaces(): Promise<void> {
    return this.turn(this.placesPath, () => this.put(this.placesPath, this.moved));
  }

  private saveModelChecks(): Promise<void> {
    return this.saveChecks(this.modelChecksPath, () => ({ version: 1, readings: this.modelReadings }));
  }

  /** Writes a file with checks, `content()` as it is when the write's turn comes. */
  private saveChecks(path: string, content: () => unknown): Promise<void> {
    return this.turn(path, async () => {
      // First, and without it no checks either: so a start can tell the ones on disk that are of another address.
      await this.saveGateway();
      await this.put(path, content());
    });
  }

  /** Writes the address the checks are made at, unless its file holds it. Only in a turn of the writes. */
  private async saveGateway(): Promise<void> {
    while (this.gatewayUnsaved) {
      const written = this.gateway;
      await this.put(this.gatewayPath, written);
      if (this.gateway === written) this.gatewayUnsaved = false;
    }
  }

  private put(path: string, record: unknown): Promise<void> {
    return this.folder.write(path, JSON.stringify(record) + "\n", 0o600);
  }

  /**
   * Runs `work`, a write of `path`, once those before it have ended. When it fails `failed` decides about the log line:
   * `say` writes it.
   */
  private turn(path: string, work: () => Promise<void>, failed = (say: () => void) => say()): Promise<void> {
    const next = this.chain.then(work);
    this.chain = next.catch((error: unknown) =>
      failed(() => this.log(logLine`could not write ${outside(path)}: ${failure(error)}`)),
    );
    return this.chain as Promise<void>;
  }
}
