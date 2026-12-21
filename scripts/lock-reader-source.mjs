// Writes server/lock-reader-source.ts: the text of server/lock-reader.mjs as a constant, which the own starter's text
// holds as it is (server/own-starter.ts). Run after a change of server/lock-reader.mjs and commit both; the test
// "OS2: the own starter holds server/lock-reader.mjs as it is ..." (test/own-starter.test.ts) fails while they differ.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { format, resolveConfig } from "prettier";

const server = join(import.meta.dirname, "..", "server");
const source = readFileSync(join(server, "lock-reader.mjs"), "utf8");
const target = join(server, "lock-reader-source.ts");
// Formatted as `npm run format:check` wants it, so the made file passes the repo's check as it is.
const text = await format(
  `// Made by scripts/lock-reader-source.mjs from server/lock-reader.mjs; do not change it by hand.

/** The text of server/lock-reader.mjs, as the own starter's text holds it (\`OWN_STARTER_SOURCE\`). */
export const LOCK_READER_SOURCE =
  ${JSON.stringify(source)};
`,
  { ...(await resolveConfig(target)), filepath: target },
);
writeFileSync(target, text);
