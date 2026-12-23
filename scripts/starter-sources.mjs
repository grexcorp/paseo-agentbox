// Writes the plain JavaScript modules the own starter's text holds as they are (server/own-starter.ts), each as a
// constant in its own TypeScript file: server/lock-reader.mjs as LOCK_READER_SOURCE, server/net-guard-reader.mjs as
// NET_GUARD_READER_SOURCE, server/start-env.mjs as START_ENV_SOURCE, server/service-forward.mjs as SERVICE_FORWARD_SOURCE.
// Run after a change of one of them and commit both files; the tests "OS2: the own starter holds
// server/lock-reader.mjs as it is ..." and "B129: the own starter holds server/net-guard-reader.mjs as it is ..."
// and "OS10 B165: the own starter holds server/start-env.mjs as it is ..." and "OS12 B160: the own starter holds
// server/service-forward.mjs as it is ..." (test/own-starter.test.ts) fail while they differ.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { format, resolveConfig } from "prettier";

const server = join(import.meta.dirname, "..", "server");
const MODULES = [
  { module: "lock-reader", constant: "LOCK_READER_SOURCE" },
  { module: "net-guard-reader", constant: "NET_GUARD_READER_SOURCE" },
  { module: "start-env", constant: "START_ENV_SOURCE" },
  { module: "service-forward", constant: "SERVICE_FORWARD_SOURCE" },
];

for (const { module, constant } of MODULES) {
  const source = readFileSync(join(server, `${module}.mjs`), "utf8");
  const target = join(server, `${module}-source.ts`);
  // Formatted as `npm run format:check` wants it, so the made file passes the repo's check as it is.
  const text = await format(
    `// Made by scripts/starter-sources.mjs from server/${module}.mjs; do not change it by hand.

/** The text of server/${module}.mjs, as the own starter's text holds it (\`OWN_STARTER_SOURCE\`). */
export const ${constant} =
  ${JSON.stringify(source)};
`,
    { ...(await resolveConfig(target)), filepath: target },
  );
  writeFileSync(target, text);
}
