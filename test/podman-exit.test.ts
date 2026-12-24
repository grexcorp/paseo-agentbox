// B221: how a Podman run that did not end with 0 reads in the log (server/podman-exit.ts), on errors in the words of
// Podman 5.4.2.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { buildExit, podmanExit, withoutSecrets } from "../server/podman-exit";
import { BREAKS_A_LINE } from "./breaks-a-line";
import { propertyOptions } from "./property";

test("B221: a failed run reads as its exit code and Podman's own reason, on one line", () => {
  const reads = (stderr: string, code = 125) => podmanExit({ code, stderr });
  assert.equal(
    reads("Error: /tmp/storage-run-1001 exists and it is not writeable only by the current user\n", 1),
    "exit 1: /tmp/storage-run-1001 exists and it is not writeable only by the current user",
  );
  assert.equal(reads(""), "exit 125");
  // The last error with what follows it, not what Podman warned of before.
  assert.equal(
    reads('time="2026-12-24T10:00:00Z" level=warning msg="slow"\nError: pasta failed with exit code 1:\nno route\n'),
    "exit 125: pasta failed with exit code 1: no route",
  );
  // Without one, the last lines, and no time that would make each line another one.
  assert.equal(reads('time="2026-12-24T10:00:00Z" level=error msg="no space left"\n'), 'exit 125: "no space left"');
});

test("B221: a failed build names its step without the step's text, Podman's reason and the step's last lines", () => {
  const stdout = [
    "STEP 1/3: FROM localhost/base",
    "STEP 2/3: RUN echo earlier",
    "earlier",
    "--> 1a2b3c",
    "STEP 3/3: RUN curl -u me:hunter2 https://example.com && false",
    "+ curl -u me:hunter2 https://example.com",
    "E: Unable to locate package nosuch",
  ].join("\n");
  assert.equal(
    buildExit({
      code: 100,
      stdout,
      stderr:
        'Error: building at STEP "RUN curl -u me:hunter2 https://example.com && false": while running runtime: exit status 100\n',
    }),
    "step 3/3 RUN, exit 100: while running runtime: exit status 100; last output: E: Unable to locate package nosuch",
  );
  // Podman itself failed, not a command of the step; its error repeats the image's variables.
  assert.equal(
    buildExit({
      code: 125,
      stdout: "STEP 1/3: FROM localhost/base\nSTEP 2/3: ENV WORD=hunter2\n",
      stderr:
        "Error: committing container for step {Env:[WORD=hunter2] Command:env Original:ENV WORD=hunter2}: copying layers: no space left on device\n",
    }),
    "step 2/3 ENV, exit 125: committing container copying layers: no space left on device",
  );
  // The step's own line fell out of the output kept: the instruction from Podman's error.
  assert.equal(
    buildExit({
      code: 2,
      stdout: "",
      stderr: 'Error: building at STEP "RUN make": while running runtime: exit status 2',
    }),
    "step RUN, exit 2: while running runtime: exit status 2",
  );
  assert.equal(buildExit({ code: 125, stdout: "", stderr: "" }), "exit 125");
  assert.match(
    buildExit({ code: 1, stdout: "[1/2] STEP 4/9: COPY a b\n", stderr: "Error: no such file\n" }),
    /^step 4\/9 COPY, /,
  );
});

test("B221: what looks like a secret is taken out of the reason", () => {
  const token = `${"a1b2c3d4".repeat(4)}`;
  const cases: Array<[string, string]> = [
    ["fetch https://me:hunter2@example.com/x failed", "fetch https://***@example.com/x failed"],
    ["Get https://example.com/x?sig=abc failed", "Get https://example.com/x?*** failed"],
    ["NPM_TOKEN=hunter2 npm ci", "NPM_TOKEN=*** npm ci"],
    ["Password: hunter2 refused", "Password: *** refused"],
    ["--password hunter2 refused", "--password *** refused"],
    ["Authorization: Bearer hunter2 refused", "Authorization: Bearer *** refused"],
    [`"token":"hunter2"`, `"token":***`],
    [`got ${token} here`, "got *** here"],
    ["got ghp_abcdefghijkl here", "got *** here"],
    // Words that only sound like it stay, and so do packages and paths.
    ["unauthorized: authentication required", "unauthorized: authentication required"],
    ["libssl3-3.0.15-1~deb12u1 at /usr/lib/x86_64-linux-gnu", "libssl3-3.0.15-1~deb12u1 at /usr/lib/x86_64-linux-gnu"],
  ];
  for (const [text, reads] of cases) assert.equal(withoutSecrets(text), reads);
  // Taken out before the cut, so none is left in part.
  const cut = podmanExit({ code: 1, stderr: `Error: ${"x ".repeat(145)}${token}` });
  assert.ok(!cut.includes("a1b2"), cut);
});

test("B221: a long output of many lines with control characters gives one short line", () => {
  fc.assert(
    fc.property(
      fc.array(
        fc.oneof(fc.string({ unit: "binary" }), fc.constantFrom("\n", "\r\n", "\u0000", "Error: ", "x".repeat(900))),
        {
          maxLength: 60,
        },
      ),
      (parts) => {
        const text = parts.join("");
        for (const line of [
          podmanExit({ code: 1, stderr: text }),
          buildExit({ code: 1, stdout: text, stderr: text }),
        ]) {
          assert.ok(line.length <= 800, String(line.length));
          assert.ok(!BREAKS_A_LINE.test(line), JSON.stringify(line));
        }
      },
    ),
    propertyOptions({ seed: 20261224, numRuns: 300 }),
  );
});
