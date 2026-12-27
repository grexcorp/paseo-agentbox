// The settings that name an address or a file of the host, as docs/security.md lists them: invariant S14. Every connected
// app can change each of them, so a new one must not slip in without being told there
// (docs/classes/place-named-by-a-setting.md).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { boxGroupsSchema } from "../shared/box-groups";
import { boxSettingsSchema } from "../shared/box-settings";
import { claudeSettingsSchema } from "../shared/claude-settings";
import { settingsSchema as vaultSchema } from "../shared/settings";
import { settingsSchema as messagesSchema } from "../shared/switchboard/settings";
import { nodesIn, parseSource } from "./source-code";
import { ROOT, sourcesIn } from "./sources";

/** The host's settings documents, each with its settings that name neither an address nor a file of the host. */
const DOCUMENTS = {
  vault: {
    schema: vaultSchema,
    others: [
      "projectId",
      "sessionTtlHours",
      "generalProxy",
      "includeProjectName",
      "onFailure",
      "defaultServices",
      "assignments",
    ],
  },
  "claude-accounts": {
    schema: claudeSettingsSchema,
    others: ["accounts", "probe", "activeAccount", "projectAccounts", "autoSwitch", "providers"],
  },
  messages: {
    schema: messagesSchema,
    // `messagesService` names a service of Agent Vault's list, `pairs` and `agentSchedules` projects and models of Paseo's.
    others: [
      "schedules",
      "pushLanguage",
      "stage2Enabled",
      "allowSameProject",
      "pairs",
      "rateLimitPerHour",
      "agentSchedules",
      "silentConfirmed",
      "activeIn",
      "messagesService",
    ],
  },
  boxes: {
    schema: boxSettingsSchema,
    others: ["previews", "updates", "memory", "ownMemory", "snapshots", "snapshotGb", "idleHours", "keepRunning"],
  },
  "box-groups": { schema: boxGroupsSchema, others: ["groups", "memberOf"] },
} as const;

const HEADING = "## Settings that name an address or a file";

/** The settings the first column of the section's table names. */
function told(): string[] {
  const page = readFileSync(join(ROOT, "docs/security.md"), "utf8");
  const section = page.split(`\n${HEADING}\n`)[1]?.split("\n## ")[0] ?? "";
  return section
    .split("\n")
    .filter((line) => line.startsWith("| `"))
    .flatMap((line) => [...(line.split("|")[1] ?? "").matchAll(/`([^`]+)`/g)].map(([, name = ""]) => name));
}

test("S14: every setting of the host is told in docs/security.md with what goes to the address or file it names, or names neither", () => {
  const places = Object.values(DOCUMENTS).flatMap(({ schema, others }) =>
    Object.keys(schema.shape).filter((name) => !(others as readonly string[]).includes(name)),
  );
  assert.deepEqual(told().sort(), places.sort());
  for (const [id, { schema, others }] of Object.entries(DOCUMENTS))
    for (const name of others) assert.ok(name in schema.shape, `${id} still has ${name}`);
  // The documents above are all there are: each is defined under its ID in shared/.
  const defined = sourcesIn(["shared"]).flatMap(([file, text]) =>
    nodesIn(parseSource(file, text))
      .filter((node) => ts.isCallExpression(node) && node.expression.getText() === "defineSettings")
      .map((call) => /\bid: "([^"]+)"/.exec(call.getText())?.[1]),
  );
  assert.deepEqual(defined.sort(), Object.keys(DOCUMENTS).sort());
});
