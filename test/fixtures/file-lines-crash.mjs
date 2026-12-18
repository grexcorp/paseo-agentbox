// Run by test/file-lines.test.ts through `node --test`: a file whose process ends before its test reports, after
// writing to stderr.
import { test } from "node:test";

console.error("out of memory, say");
test("never reports", () => {});
process.exit(3);
