// Writes the plain JavaScript modules whose text runs as a program of its own, each as a constant in its own TypeScript
// file: those the own starter's text holds as they are (server/own-starter.ts), server/lock-reader.mjs as
// LOCK_READER_SOURCE, server/net-guard-reader.mjs as NET_GUARD_READER_SOURCE, server/start-env.mjs as START_ENV_SOURCE
// and server/service-forward.mjs as SERVICE_FORWARD_SOURCE; server/box-files.mjs as BOX_FILES_SOURCE, which runs in a box
// for the Files screen, and server/box-snapshots.mjs as BOX_SNAPSHOTS_SOURCE, which runs in a container of its own for the
// Snapshots screen (server/podman-boxes.ts).
// Run after a change of one of them and commit both files; the tests "OS2: the own starter holds
// server/lock-reader.mjs as it is ..." and "B129: the own starter holds server/net-guard-reader.mjs as it is ..."
// and "OS10 B165: the own starter holds server/start-env.mjs as it is ..." and "OS12 B160: the own starter holds
// server/service-forward.mjs as it is ..." (test/own-starter.test.ts), "B43: the program for a box's files is
// server/box-files.mjs as it is" (test/box-files.test.ts) and "B46: the program for a box's snapshots is
// server/box-snapshots.mjs as it is" (test/box-snapshots.test.ts) fail while they differ.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { format, resolveConfig } from "prettier";

const server = join(import.meta.dirname, "..", "server");
const IN_STARTER = "as the own starter's text holds it (`OWN_STARTER_SOURCE`)";
const MODULES = [
  { module: "lock-reader", constant: "LOCK_READER_SOURCE", use: IN_STARTER },
  { module: "net-guard-reader", constant: "NET_GUARD_READER_SOURCE", use: IN_STARTER },
  { module: "start-env", constant: "START_ENV_SOURCE", use: IN_STARTER },
  { module: "service-forward", constant: "SERVICE_FORWARD_SOURCE", use: IN_STARTER },
  { module: "box-files", constant: "BOX_FILES_SOURCE", use: "as a box runs it (`filesProgram`)" },
  { module: "box-snapshots", constant: "BOX_SNAPSHOTS_SOURCE", use: "as its container runs it (`SNAPSHOTS_PROGRAM`)" },
];

for (const { module, constant, use } of MODULES) {
  const source = readFileSync(join(server, `${module}.mjs`), "utf8");
  const target = join(server, `${module}-source.ts`);
  // Formatted as `npm run format:check` wants it, so the made file passes the repo's check as it is.
  const text = await format(
    `// Made by scripts/starter-sources.mjs from server/${module}.mjs; do not change it by hand.

/** The text of server/${module}.mjs, ${use}. */
export const ${constant} =
  ${JSON.stringify(source)};
`,
    { ...(await resolveConfig(target)), filepath: target },
  );
  writeFileSync(target, text);
}
