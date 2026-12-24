import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { nodeFolder, podmanFolder } from "./box-fixtures";
import { tempDir } from "./temp-dir";

const run = promisify(execFile);

test("Podman's stand-in keeps every change of its containers when several calls run at once, as Podman does", async () => {
  const dir = tempDir("av-podman-stand-in-");
  const file = join(dir, "podman-containers");
  const env = { PATH: `${podmanFolder()}:${nodeFolder()}`, XDG_RUNTIME_DIR: dir };
  const boxes = Array.from({ length: 6 }, (_, i) => `paseo-agentbox-box${i}`);
  writeFileSync(file, boxes.map((name, i) => `${JSON.stringify({ id: `a${i}`, name, state: "running" })}\n`).join(""));
  const names = () =>
    readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => (JSON.parse(line) as { name: string }).name)
      .sort();
  for (let round = 0; round < 4; round++) {
    const [from, to] = round % 2 === 0 ? ["", ".old"] : [".old", ""];
    await Promise.all(boxes.map((name) => run("podman", ["rename", `${name}${from}`, `${name}${to}`], { env })));
    assert.deepEqual(
      names(),
      boxes.map((name) => `${name}${to}`),
      `round ${round}`,
    );
  }
});
