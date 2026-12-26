// Types for server/box-files.mjs, so the TypeScript code can import it.
export function filesInBox(world: {
  limitMs: number;
  input: Iterable<Buffer> | AsyncIterable<Buffer>;
  end: (line: string) => void;
  after: (then: () => void, ms: number) => unknown;
  now: () => number;
  start: (command: string, args: string[], options: object) => unknown;
  umask: number;
}): void;
