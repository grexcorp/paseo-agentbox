// Where the one sheet of a project (client/project-sheet.tsx) is opened, over every file of the client.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sourcesIn } from "./sources";

test("one sheet for a project: Boxes opens it at its box, Agent Vault at its services, Claude accounts at its account, the Connections page at what Change… stands at", () => {
  const opens = sourcesIn(["client"]).flatMap(([file, code]) =>
    [...code.matchAll(/sheet\.open\(id, "(\w+)"\)/g)].map((m) => [file, m[1]]),
  );
  assert.deepEqual(opens, [
    ["client/boxes-screen.tsx", "box"],
    ["client/claude-screen.tsx", "account"],
    ["client/project-services.tsx", "services"],
  ]);
  const [page] = sourcesIn(["client"]).filter(([file]) => file === "client/connections-page.tsx");
  assert.match(page![1], /onChange=\{\(part\) => sheet\.open\(middle\.thing\.key, part\)\}/);
  assert.match(page![1], /go: \(\) => sheet\.openLeft\(id\)/);
});
