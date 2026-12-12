import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import type { PluginRpcContract } from "@getpaseo/plugin";
import type { ZodType, input as ZodInput, output as ZodOutput } from "zod";

/** A value as it crosses the wire; the SDK's `PluginWireInput`, which its root does not export. */
type Wire<Value> = Value extends Uint8Array ? Uint8Array : Value;

/** What every RPC answers once the plugin's stop has begun. A fixed text: nothing of the call is in it. */
export class PluginStoppedError extends Error {
  constructor() {
    super("The plugin stopped");
    this.name = "PluginStoppedError";
  }
}

/** Registers an RPC handler, as `PluginServerContext.handle` does for RPCs. */
export type RpcHandle = <I extends ZodType, O extends ZodType>(
  contract: PluginRpcContract<I, O>,
  handler: (input: ZodOutput<I>, context: PluginHandlerContext) => Wire<ZodInput<O>> | Promise<Wire<ZodInput<O>>>,
) => void;

/**
 * The one way the plugin's RPC handlers are registered. Once `close` has been called (the stop has
 * begun), no handler starts: every call answers `PluginStoppedError` before its handler runs,
 * whatever Paseo still dispatches. Handlers under way are counted, so the stop can wait for them.
 */
export class StopGate {
  private closed = false;
  private readonly running = new Set<Promise<unknown>>();

  /** `handle` for the plugin's RPCs, each handler behind this gate. */
  handle(server: PluginServerContext): RpcHandle {
    return (contract, handler) =>
      server.handle(contract, (input, context) => this.run(() => handler(input, context)));
  }

  /** Runs `work` unless the gate is closed, and counts it as under way until it settles. */
  run<T>(work: () => T | Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(new PluginStoppedError());
    let result: Promise<T>;
    try {
      result = Promise.resolve(work());
    } catch (error) {
      return Promise.reject(error);
    }
    const tracked = result.then(
      () => undefined,
      () => undefined,
    );
    this.running.add(tracked);
    void tracked.then(() => this.running.delete(tracked));
    return result;
  }

  /** From now on, no handler starts. */
  close(): void {
    this.closed = true;
  }

  /** Resolves once every handler under way has ended. */
  async idle(): Promise<void> {
    await Promise.all([...this.running]);
  }
}
