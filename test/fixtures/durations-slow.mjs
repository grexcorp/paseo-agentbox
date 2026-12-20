// Run through `node --test` by test/gh-durations.test.ts: a slow before hook, then two tests that wait.
import { before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

before(() => sleep(400));
test("waits after a slow before", () => sleep(100));
test("waits too", () => sleep(100));
