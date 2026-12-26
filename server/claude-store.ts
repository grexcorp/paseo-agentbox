import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  HISTORY_LENGTH,
  historyOf,
  keepLimitChecks,
  type ModelChecks,
  type Override,
  type Reading,
  type Waiting,
} from "../shared/claude-model";
import { accountNameSchema } from "../shared/claude-settings";
import { modelIdSchema, readingSchema, switchEventSchema, type SwitchEvent } from "../shared/claude-rpc";
import type { DataFolder } from "./data-dir";
import { failure, logLine, outside, type LogText } from "./log-text";

export type { SwitchEvent };

/** At most this many automatic switches are kept for the settings page. */
export const SWITCH_LOG_LENGTH = 100;

const name = accountNameSchema;
const overrideSchema = z.object({
  account: name,
  from: name,
  until: z.number(),
  at: z.number(),
  model: modelIdSchema.optional(),
});

/** Checks kept per account and model made with an agent's model. */
export const MODEL_HISTORY_LENGTH = 12;
/** A model's checks are dropped once its newest is this old: no agent has used it for a while. */
const MODEL_CHECKS_KEPT_MS = 7 * 24 * 60 * 60 * 1000;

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
      projectId: z.string().max(128).nullable(),
      projectName: z.string().max(200).nullable(),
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
 * The gateway address the checks were made at, in a file of its own (`claude-gateway.json`), so an earlier plugin
 * version still reads the other two after going back.
 */
const gatewaySchema = z.object({ version: z.literal(1), gatewayUrl: z.string().max(512) }).strict();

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
  private record: Record_ = { version: 1, readings: {}, overrides: {}, switches: [] };
  private waitingAgents: Record<string, Waiting> = {};
  private modelReadings: Record<string, Record<string, Reading[]>> = {};
  /** The address the checks here were made at; null when that isn't known. */
  private gateway: string | null = null;
  /** The files whose last write failed or is under way, so they are older than the record here. */
  private readonly unsaved = new Set<string>();
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly folder: DataFolder,
    private readonly log: (text: LogText) => void,
  ) {
    this.path = join(folder.dir, "claude-accounts.json");
    this.waitingPath = join(folder.dir, "claude-waiting.json");
    this.modelChecksPath = join(folder.dir, "claude-model-checks.json");
    this.gatewayPath = join(folder.dir, "claude-gateway.json");
  }

  async load(): Promise<void> {
    this.record = (await this.read(this.path, recordSchema, "earlier Claude account checks")) ?? this.record;
    this.waitingAgents =
      (await this.read(this.waitingPath, waitingSchema, "agents waiting for a Claude account")) ?? {};
    this.modelReadings =
      (await this.read(this.modelChecksPath, modelChecksSchema, "earlier checks with agents' models"))?.readings ?? {};
    this.gateway =
      (await this.read(this.gatewayPath, gatewaySchema, "the address of the earlier checks"))?.gatewayUrl ?? null;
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
   * Whose checks are kept from now on: those made at `gatewayUrl`. The ones of another address say nothing of this one's
   * accounts and are dropped in the same run of code. They stay when it isn't known where they were made, as after the
   * update from a version that did not note it. Answers whether there was another address.
   */
  keepGateway(gatewayUrl: string): boolean {
    if (gatewayUrl === this.gateway) return false;
    const moved = this.gateway !== null;
    this.gateway = gatewayUrl;
    if (moved) {
      this.record = { ...this.record, readings: {} };
      this.modelReadings = {};
      void this.save();
      void this.saveModelChecks();
    }
    // Last, and only once the others are written: else the next start finds the address from before, and drops them then.
    void this.write(
      this.gatewayPath,
      () => ({ version: 1, gatewayUrl: this.gateway }),
      () => !this.unsaved.has(this.path) && !this.unsaved.has(this.modelChecksPath),
    );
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
    if (override) overrides[agentId] = override;
    else if (!(agentId in overrides)) return Promise.resolve();
    else delete overrides[agentId];
    this.record = { ...this.record, overrides };
    return this.save();
  }

  /** Drops overrides whose account left is free again. */
  pruneOverrides(now: number): Promise<void> {
    const kept = Object.fromEntries(Object.entries(this.record.overrides).filter(([, o]) => o.until > now));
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
    if (this.unsaved.has(this.waitingPath)) await this.saveWaiting();
  }

  private saveWaiting(): Promise<void> {
    return this.write(this.waitingPath, () => this.waitingAgents);
  }

  private save(): Promise<void> {
    return this.write(this.path, () => this.record);
  }

  private saveModelChecks(): Promise<void> {
    return this.write(this.modelChecksPath, () => ({ version: 1, readings: this.modelReadings }));
  }

  /**
   * Writes `content()` as it is when the write's turn comes, unless `when` says no by then; writes run one after another.
   */
  private write(path: string, content: () => unknown, when: () => boolean = () => true): Promise<void> {
    const next = this.chain.then(async () => {
      if (!when()) return;
      this.unsaved.add(path);
      await this.folder.write(path, JSON.stringify(content()) + "\n", 0o600);
      this.unsaved.delete(path);
    });
    this.chain = next.catch((error: unknown) => this.log(logLine`could not write ${outside(path)}: ${failure(error)}`));
    return this.chain as Promise<void>;
  }
}
