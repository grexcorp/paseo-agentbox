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
  // Which file is missing stays, and what Podman printed before does not push the step's own words out.
  assert.equal(
    buildExit({
      code: 125,
      stdout: "STEP 2/2: COPY a b\nown words\n",
      stderr:
        'pull 1\npull 2\npull 3\npull 4\nlevel=error msg="COPY a b"\nError: building at STEP "COPY a b": checking on sources: copier: stat: "/a": no such file or directory\n',
    }),
    'step 2/2 COPY, exit 125: checking on sources: copier: stat: "/a": no such file or directory; last output: own words | pull 3 | pull 4 | level=error msg="***"',
  );
  assert.match(
    buildExit({ code: 1, stdout: "[1/2] STEP 4/9: COPY a b\n", stderr: "Error: no such file\n" }),
    /^step 4\/9 COPY, /,
  );
});

test("B221: a host program's words about a box's files keep the cause, not the names", () => {
  const stderr = "rm: cannot remove '/homes/web/it'$'\\n''s mine': Permission denied\n";
  assert.equal(podmanExit({ code: 1, stderr }, "hidden"), "exit 1: rm: cannot remove ***: Permission denied");
});

test("B221: what looks like a secret is taken out of the reason", () => {
  const token = `${"a1b2c3d4".repeat(4)}`;
  const cases: Array<[string, string]> = [
    ["fetch https://me:hunter2@example.com/x failed", "fetch https://***@example.com/x failed"],
    ["at postgres://u:p@ss?w@h/db", "at postgres://***@h/db"],
    ["at https://u:p/w@example.com/x", "at https://***@example.com/x"],
    ["Get https://example.com/x?sig=abc failed", "Get https://example.com/x?*** failed"],
    ["NPM_TOKEN=hunter2 npm ci", "NPM_TOKEN= ***"],
    ["PASS=hunter2", "PASS= ***"],
    ["NPM_AUTH=hunter2", "NPM_AUTH= ***"],
    ["//example.com/:_auth=hunter2", "//example.com/:_auth= ***"],
    ["password = hunter2", "password = ***"],
    ['Password: "correct horse battery"', "Password: ***"],
    ["--password hunter2 refused", "--password ***"],
    ["Authorization: Bearer hunter2 refused", "Authorization: ***"],
    ["Authorization: token hunter2", "Authorization: ***"],
    ["Authorization:Bearer hunter2", "Authorization: ***"],
    ["Cookie: a=1; session=hunter2", "Cookie: ***"],
    ["got Bearer hunter2", "got Bearer ***"],
    [`{"token":"hunter2"}`, `{"token": ***`],
    [`got ${token} here`, "got *** here"],
    ["got ghp_abcdefghijkl here", "got *** here"],
    ["mytoken-ghp_abcdefghijkl", "mytoken-***"],
    ["Generated token:\nhunter2\nfailed", "Generated token:\n***\nfailed"],
    ["Authorization:\nBearer\nhunter2\nfailed", "Authorization:\n***\n***\nfailed"],
    // Words that only sound like it stay, and so do packages, paths, hosts and Podman's reason after such a word.
    [
      "unable to retrieve auth token: invalid username/password: unauthorized: authentication required",
      "unable to retrieve auth token: invalid username/password: unauthorized: authentication required",
    ],
    ["libssl3-3.0.15-1~deb12u1 at /usr/lib/x86_64-linux-gnu", "libssl3-3.0.15-1~deb12u1 at /usr/lib/x86_64-linux-gnu"],
    ["https://registry.npmjs.org/@acme%2fnosuch - Not found", "https://registry.npmjs.org/@acme%2fnosuch - Not found"],
    ["docker://localhost:5000/x@sha256:abc", "docker://localhost:5000/x@sha256:abc"],
  ];
  for (const [text, reads] of cases) assert.deepEqual(withoutSecrets(text.split("\n")), reads.split("\n"), text);
  // Taken out before the cut, so none is left in part.
  const cut = podmanExit({ code: 1, stderr: `Error: ${"x ".repeat(145)}${token}` });
  assert.ok(!cut.includes("a1b2"), cut);
  // Also when the line with its name is not among the last ones.
  const last = buildExit({ code: 1, stdout: "STEP 1/1: RUN x\nPassword:\nhunter2\na\nb\n", stderr: "" });
  assert.equal(last, "step 1/1 RUN, exit 1; last output: *** | a | b");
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
