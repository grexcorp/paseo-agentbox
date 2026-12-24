// B221: how a Podman run that did not end with 0 reads in the log (server/podman-exit.ts), on errors in the words of
// Podman 5.4.2.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { boxFilesExit, buildExit, podmanExit } from "../server/podman-exit";
import { BREAKS_A_LINE } from "./breaks-a-line";
import { propertyOptions } from "./property";

test("B221: a failed run reads as its exit code and Podman's own reason, on one line", () => {
  const cases: Array<[string, string]> = [
    ["", "exit 125"],
    ["Error: no space left on device\n", "exit 125: no space left on device"],
    // The last error with what follows it, whatever stands before it.
    [
      'time="2026-12-24T10:00:00Z" level=warning msg="log in using a user session"\nError: pasta failed with exit code 1:\nno route\n',
      "exit 125: pasta failed with exit code 1: no route",
    ],
    // Without one the last lines, and no time that would make each line another one.
    ['time="2026-12-24T10:00:00Z" level=error msg="no space left"\n', 'exit 125: "no space left"'],
    // A registry's refusal keeps its reason.
    [
      "Error: Requesting bearer token: invalid status code from registry 403 (Forbidden)",
      "exit 125: Requesting bearer token: invalid status code from registry 403 (Forbidden)",
    ],
    [
      "Error: unable to retrieve auth token: invalid username/password: unauthorized: authentication required",
      "exit 125: unable to retrieve auth token: invalid username/password: unauthorized: authentication required",
    ],
  ];
  for (const [stderr, reads] of cases) assert.equal(podmanExit({ code: 125, stderr }), reads);
});

const failedRun = {
  code: 100,
  stdout: [
    "STEP 1/3: FROM localhost/base",
    "STEP 2/3: RUN echo earlier",
    "earlier",
    'STEP 3/3: RUN curl -u "me": hunter2 && false',
    "E: Unable to locate package nosuch",
  ].join("\n"),
  stderr:
    'API key: hunter2\nError: building at STEP "RUN curl -u "me": hunter2 && false": while running runtime: exit status 100\n',
};

test("B221: a failed build of the own image says only its step's number and instruction and the exit code", () => {
  const reads = (run: Parameters<typeof buildExit>[0]) => buildExit(run, { printed: false });
  assert.equal(reads(failedRun), "step 3/3 RUN, exit 100");
  assert.equal(reads({ ...failedRun, stdout: "[1/2] STEP 2/3: ENV WORD=hunter2\n" }), "step 2/3 ENV, exit 100");
  // Without the step's own line, with one a command made up, and when a long line left nothing of the output.
  for (const stdout of ["words\n", "STEP 9/9: hunter2\n", ""])
    assert.equal(reads({ ...failedRun, stdout, stderr: "Error: password is hunter2" }), "exit 100");
});

test("B221: Podman's reason for a failed build of the plugin's image leaves the step's text out", () => {
  const reads = (instruction: string, stderr: string) =>
    buildExit({ code: 125, stdout: `STEP 2/2: ${instruction}\n`, stderr }, { printed: true });
  // Which file is missing stays.
  assert.equal(
    reads(
      "COPY a b",
      'Error: building at STEP "COPY a b": checking on sources: copier: stat: "/a": no such file or directory\n',
    ),
    'step 2/2 COPY, exit 125: checking on sources: copier: stat: "/a": no such file or directory',
  );
  // Podman itself failed, not a command of the step; its error repeats the image's variables and a heredoc's lines.
  assert.equal(
    reads(
      "COPY <<EOF /x (line1...)",
      "Error: committing container for step {Env:[A=b] Heredocs:[{Content:line1\nline2\nEOF}]}: copying layers: no space\n",
    ),
    "step 2/2 COPY, exit 125: committing container copying layers: no space",
  );
});

test("B221: a failed build of the plugin's image also says the last lines of each output since its step began", () => {
  const stderr = `${"pull ".repeat(200)}\n`.repeat(4) + "Error: exit status 100\n";
  const line = buildExit({ ...failedRun, stderr }, { printed: true });
  assert.ok(
    line.startsWith("step 3/3 RUN, exit 100: exit status 100; last output: E: Unable to locate package nosuch | "),
  );
  assert.ok(line.endsWith("pull pull ...") && !line.includes("earlier"), line);
});

test("B221: a host program's words about a box's files give only the cause, never a name", () => {
  const reads = (stderr: string, own = true) => boxFilesExit({ code: 1, stderr }, { own });
  assert.equal(reads("rm: cannot remove '/homes/web/a: B': Permission denied\n"), "exit 1: Permission denied");
  assert.equal(reads(`rm: cannot remove "/homes/web/it's mine": Permission denied\n`), "exit 1: Permission denied");
  assert.equal(reads("rm: cannot remove '/homes/web/a: Name'\n"), "exit 1");
  assert.equal(reads("Error: cannot set up namespace\n"), "exit 1: cannot set up namespace");
  // Podman's own removal of a container names the files itself.
  assert.equal(
    reads(
      "Error: removing container ab: 1 error occurred:\n\t* unlinkat /s/diff/home/my-file: permission denied\n",
      false,
    ),
    "exit 1: permission denied",
  );
});

test("B221: what looks like a secret is taken out of the reason", () => {
  const token = "a1b2c3d4".repeat(4);
  const cases: Array<[string, string]> = [
    ["Get https://me:hunter2@example.com/x failed", "Get https://***@example.com/x failed"],
    ["Get https://example.com/x?sig=abc failed", "Get https://example.com/x?*** failed"],
    ["NPM_TOKEN=hunter2 npm ci", "NPM_TOKEN=***"],
    ["--password=two words", "--password=***"],
    ["Authorization: Bearer hunter2 refused", "Authorization: ***"],
    [`got ${token} here`, "got *** here"],
    ["got ghp_abcdefghijkl here", "got *** here"],
    ["https://registry.npmjs.org/@acme%2fnosuch - Not found", "https://registry.npmjs.org/@acme%2fnosuch - Not found"],
    ["libssl3-3.0.15-1~deb12u1 at /usr/lib/x86_64-linux-gnu", "libssl3-3.0.15-1~deb12u1 at /usr/lib/x86_64-linux-gnu"],
  ];
  for (const [text, reads] of cases)
    assert.equal(podmanExit({ code: 1, stderr: `Error: ${text}` }), `exit 1: ${reads}`);
  // None is left in part by a cut: not of the line, nor of the reason.
  for (const before of [145, 245]) {
    const cut = podmanExit({ code: 1, stderr: `Error: ${"x ".repeat(before)}https://me:${token}@example.com` });
    assert.ok(!cut.includes("a1b2"), cut);
  }
});

test("B221: a long output of many lines with control characters gives one short line", () => {
  fc.assert(
    fc.property(
      fc.array(
        fc.oneof(fc.string({ unit: "binary" }), fc.constantFrom("\n", "\r\n", "\u0000", "Error: ", "x".repeat(900))),
        { maxLength: 60 },
      ),
      (parts) => {
        const text = parts.join("");
        const run = { code: 1, stdout: text, stderr: text };
        for (const line of [podmanExit(run), boxFilesExit(run, { own: true }), buildExit(run, { printed: true })]) {
          assert.ok(line.length <= 800, String(line.length));
          assert.ok(!BREAKS_A_LINE.test(line), JSON.stringify(line));
        }
      },
    ),
    propertyOptions({ seed: 20261224, numRuns: 300 }),
  );
});
