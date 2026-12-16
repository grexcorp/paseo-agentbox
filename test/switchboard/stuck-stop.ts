// A run whose stop never ends, for the request model test that checks the test process ends then. Started as its own
// process: `node --import tsx test/switchboard/stuck-stop.ts own|restart`.
import fc from "fast-check";
import { World, installModelHooks } from "./request-model";

const mode = process.argv[2];
installModelHooks();
const [s] = fc.sample(fc.scheduler(), { seed: 1, numRuns: 1 });
const world = new World(s!, { paseo: [], cli: [] });
await world.begin();
const inner = world as unknown as { stopPlugin: (() => Promise<void>) | null; restart(): Promise<void> };
inner.stopPlugin = () => new Promise<void>(() => undefined);
if (mode === "restart") void inner.restart();
await world.dispose();
console.log("dispose returned");
