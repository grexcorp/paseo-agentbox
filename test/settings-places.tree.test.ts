// The settings that name an address or a file of the host, as docs/security.md lists them: invariant S14. Every connected
// app can change each of them, so a new one must not slip in without being told there
// (docs/classes/place-named-by-a-setting.md).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { z } from "zod";
import { boxGroupsSchema } from "../shared/box-groups";
import { boxSettingsSchema } from "../shared/box-settings";
import { claudeSettingsSchema } from "../shared/claude-settings";
import { queueSettingsSchema } from "../shared/queue-settings";
import { settingsSchema as vaultSchema } from "../shared/settings";
import { settingsSchema as messagesSchema } from "../shared/switchboard/settings";
import { nodesIn, parseSource } from "./source-code";
import { ROOT, sourcesIn } from "./sources";

/** The settings kept in a file of the plugin's own instead of a document of Paseo's (`server/queue/settings.ts`). */
const OWN_FILES = ["queue"];

/** The host's settings, by document or file, each with those that name neither an address nor a file of the host. */
const DOCUMENTS = {
  vault: {
    schema: vaultSchema,
    others: [
      "projectId",
      "notNeeded",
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
    others: [
      "accounts",
      "accounts.name",
      "accounts.label",
      "accounts.tokenCreated",
      "accounts.autoSelect",
      "probe",
      "activeAccount",
      "projectAccounts",
      "accountOrder",
      "projectOrders",
      "autoSwitch",
      "providers",
    ],
  },
  messages: {
    schema: messagesSchema,
    // `messagesService` names a service of Agent Vault's list, `pairs` and `agentSchedules` projects and models of Paseo's.
    others: [
      "schedules",
      "schedules.scheduleId",
      "schedules.push",
      "schedules.since",
      "pushLanguage",
      "stage2Enabled",
      "allowSameProject",
      "pairs",
      "pairs.fromProject",
      "pairs.toProject",
      "pairs.provider",
      "pairs.model",
      "pairs.mode",
      "pairs.archiveWhenDone",
      "rateLimitPerHour",
      "agentSchedules",
      "agentSchedules.enabled",
      "agentSchedules.cap",
      "agentSchedules.minIntervalMinutes",
      "agentSchedules.maxExpiryDays",
      "agentSchedules.allowed",
      "agentSchedules.allowed.provider",
      "agentSchedules.allowed.mode",
      "silentConfirmed",
      "activeIn",
      "messagesService",
    ],
  },
  boxes: {
    schema: boxSettingsSchema,
    others: [
      "previews",
      "updates",
      "memory",
      "ownMemory",
      "snapshots",
      "snapshotGb",
      "gitName",
      "gitEmail",
      "idleHours",
      "keepRunning",
      "fileLimitMb",
      "languages",
    ],
  },
  queue: { schema: queueSettingsSchema, others: ["on", "projectId", "model", "mode", "chats", "memoryGb"] },
  "box-groups": { schema: boxGroupsSchema, others: ["groups", "groups.id", "groups.name", "memberOf"] },
} as const;

const HEADING = "## Settings that name an address or a file";

const isSchema = (value: unknown): value is z.ZodType => typeof value === "object" && value !== null && "_zod" in value;

/** The settings `schema` holds, those inside a list, a record or an object too, as `list.name`. */
function settingsIn(schema: z.ZodType, at = ""): string[] {
  const shape: Record<string, z.ZodType> = schema instanceof z.ZodObject ? schema.shape : {};
  const own = Object.entries(shape).flatMap(([name, value]) => [`${at}${name}`, ...settingsIn(value, `${at}${name}.`)]);
  const inside: unknown[] = Object.values(schema._zod.def).flat();
  return [...new Set([...own, ...inside.filter(isSchema).flatMap((part) => settingsIn(part, at))])];
}

/** The settings the first column of the section's table names, each in a row that says what goes there. */
function told(): string[] {
  const page = readFileSync(join(ROOT, "docs/security.md"), "utf8");
  const section = page.split(`\n${HEADING}\n`)[1]?.split("\n## ")[0] ?? "";
  return section
    .split("\n")
    .map((line) => line.split("|"))
    .filter(([, , what = ""]) => /[a-z]/i.test(what))
    .flatMap(([, names = ""]) => [...names.matchAll(/`([^`]+)`/g)].map(([, name = ""]) => name));
}

test("S14: every setting of the host is told in docs/security.md with what goes to the address or file it names, or names neither", () => {
  const places = Object.values(DOCUMENTS).flatMap(({ schema, others }) =>
    settingsIn(schema).filter((name) => !(others as readonly string[]).includes(name)),
  );
  assert.deepEqual(told().sort(), places.sort());
  for (const [id, { schema, others }] of Object.entries(DOCUMENTS))
    for (const name of others) assert.ok(settingsIn(schema).includes(name), `${id} still has ${name}`);
  // The documents above are all the host has.
  const defined = sourcesIn(["shared", "server", "client"]).flatMap(([file, text]) =>
    nodesIn(parseSource(file, text))
      .filter((node) => ts.isCallExpression(node) && node.expression.getText() === "defineSettings")
      .map((call) => call.getText())
      .filter((call) => !/\bscope: "device"/.test(call))
      .map((call) => /\bid: "([^"]+)"/.exec(call)?.[1]),
  );
  assert.deepEqual([...defined, ...OWN_FILES].sort(), Object.keys(DOCUMENTS).sort());
});
