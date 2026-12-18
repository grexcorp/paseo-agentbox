// The text module (`server/log-text.ts`): the one maker of `LogText`, the type of a log line's text. Its builders
// keep every text on one line and short (LG1), and an error from Infisical only as `toError` left it, without the
// secrets of its request (S6).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { failure, infisicalFailure, logLine, outside, type LogText } from "../server/log-text";
import { logSink } from "../server/plugin";
import type { BoxSourceOptions } from "../server/box-source";
import type { SwitchboardDeps } from "../server/switchboard/index";
import type { ListenerDeps } from "../server/switchboard/listener";
import type { RequestContext } from "../server/switchboard/request-decision";
import type { Stage1Deps } from "../server/switchboard/stage1";
import type { Stage2Deps } from "../server/switchboard/stage2";
import { InfisicalClient, InfisicalError } from "../server/infisical";
import { LOG_LINE_MAX, LOG_PART_MAX, oneLine } from "../shared/one-line";
import { CLIENT_ID, CLIENT_SECRET, MockInfisical, PROJECT_ID } from "./mock-infisical";
import { BREAKS_A_LINE } from "./breaks-a-line";
import { propertyOptions } from "./property";

const params = propertyOptions({ seed: 20261218, numRuns: 400 });

const MARKER = "...";

const awkward = fc.constantFrom(
  "\n",
  "\r",
  "\u0000",
  "\t",
  "\u0085",
  "\u2028",
  "\u2029",
  "\u202E",
  "\u2066",
  "\u200F",
  " ",
  "a",
  "😀",
);
// Longer than the default cap, so the cut by default is reached too.
const text = fc.oneof(
  fc.string({ unit: "binary", maxLength: LOG_PART_MAX + 200 }),
  fc.string({ unit: awkward, maxLength: LOG_PART_MAX + 200 }),
);

test("LogText: a string is no LogText, and a log line takes only LogText values", () => {
  // @ts-expect-error a string is not a LogText; only the builders of server/log-text.ts make one.
  const plain: LogText = "fixed words";
  const value = "a value from outside";
  // @ts-expect-error a value in a log line is a LogText, not a string.
  const line = logLine`agent ${value} started`;
  assert.equal(typeof plain, "string");
  assert.equal(typeof line, "string");
});

test("LogText: the Switchboard part's log takes only LogText, so a string handed to it fails the typecheck", () => {
  const lines: string[] = [];
  const log = (line: LogText): void => void lines.push(line);
  const part: SwitchboardDeps["log"] = log;
  const stage1: Stage1Deps["log"] = log;
  const stage2: Stage2Deps["log"] = log;
  const listener: ListenerDeps["log"] = log;
  const request: RequestContext["log"] = log;
  // @ts-expect-error the part's log takes a LogText built in server/switchboard/texts.ts, not a string.
  part("switchboard: started");
  // @ts-expect-error a stage's log takes a LogText, not a string.
  stage1(`switchboard: run ${"a"}`);
  // @ts-expect-error a stage's log takes a LogText, not a string.
  stage2("switchboard: started");
  // @ts-expect-error the listener's log takes a LogText, not a string.
  listener("switchboard: started");
  // @ts-expect-error a request's log takes a LogText, not a string.
  request("switchboard: started");
  part(logLine`switchboard: started`);
  assert.equal(lines.length, 6);
});

test("LG1 for the builders: outside keeps a value within the cap whole; past it, cut with a plain ... marker", () => {
  assert.equal(LOG_PART_MAX, 600);
  assert.equal(LOG_LINE_MAX, 1000);
  assert.equal(outside("a".repeat(LOG_PART_MAX)), "a".repeat(LOG_PART_MAX));
  assert.equal(outside("a".repeat(LOG_PART_MAX + 1)), `${"a".repeat(LOG_PART_MAX)}${MARKER}`);
  assert.equal(outside("abcdef", 3), `abc${MARKER}`);
  assert.equal(outside("abc", 3), "abc");
  assert.equal(outside(42), "42");
  assert.equal(outside(0), "0");
  assert.equal(outside("a\nb"), "a b");
  assert.equal(outside("x\ny\u2028z"), "x y z");
  // The cap counts what is left once the value is on one line.
  assert.equal(outside("\n\n\nabc\n\n\n", 3), "abc");
  // A character of two UTF-16 units is never split in half.
  assert.equal(outside("a😀b", 2), `a${MARKER}`);
  assert.equal(outside("a😀b", 3), `a😀${MARKER}`);
});

test("LG1 for the builders: outside keeps a value on one line, never past its cap plus the marker", () => {
  fc.assert(
    fc.property(text, fc.integer({ min: 1, max: 300 }), (value, max) => {
      for (const [made, cap] of [
        [outside(value), LOG_PART_MAX],
        [outside(value, max), max],
      ] as const) {
        assert.ok(!BREAKS_A_LINE.test(made), JSON.stringify(made));
        assert.ok(made.length <= cap + MARKER.length, JSON.stringify(made));
        const line = oneLine(value);
        if (line.length <= cap) assert.equal(made, line);
        else assert.ok(made.endsWith(MARKER) && line.startsWith(made.slice(0, -MARKER.length)), JSON.stringify(made));
      }
    }),
    params,
  );
});

test("LG1 for the builders: a log line of fixed words and values is one line, its values as outside made them", () => {
  assert.equal(logLine`plain words`, "plain words");
  assert.equal(logLine`agent ${outside("ws\n[agent-vault] fake")} started`, "agent ws [agent-vault] fake started");
  assert.equal(logLine`${outside("a")} and ${outside(1)}`, "a and 1");
  fc.assert(
    fc.property(text, text, (a, b) => {
      const line = logLine`first ${outside(a)}, then ${outside(b)}: ${failure(new Error(b))}`;
      assert.ok(!BREAKS_A_LINE.test(line), JSON.stringify(line));
      assert.equal(line, oneLine(`first ${String(outside(a))}, then ${String(outside(b))}: error (Error)`));
    }),
    params,
  );
});

test("failure: an error as its code or class name, never its message, and it never throws", () => {
  assert.equal(failure(Object.assign(new Error("secret text"), { code: "EACCES" })), "error (EACCES)");
  assert.equal(failure(Object.assign(new Error("secret text"), { code: 7 })), "error (7)");
  assert.equal(failure(new TypeError("secret text")), "error (TypeError)");
  assert.equal(failure(Object.assign(new Error("x"), { code: "two\nlines" })), "error (Error)");
  assert.equal(failure("secret text"), "error");
  assert.equal(failure(undefined), "error");
  const hostile = new Proxy(
    {},
    {
      get() {
        throw new Error("secret text");
      },
      getPrototypeOf() {
        throw new Error("secret text");
      },
    },
  );
  assert.equal(failure(hostile), "error");
  fc.assert(
    fc.property(fc.anything(), text, (value, message) => {
      // Only a fixed word with a plain code or class name: no room for the message.
      assert.match(failure(value), /^error( \((-?[0-9]+|[A-Za-z][A-Za-z0-9_]{0,63})\))?$/);
      const made = failure(Object.assign(new Error(message), { code: value }));
      assert.ok(made === "error (Error)" || made === `error (${String(value)})`, JSON.stringify(made));
    }),
    params,
  );
});

let mock: MockInfisical;
before(async () => {
  mock = await new MockInfisical().start();
});
after(async () => {
  await mock.stop();
});

/** The error of a login Infisical refuses with a text that repeats the request, secret included. */
async function echoedLoginError(secret: string): Promise<unknown> {
  mock.loginEcho = true;
  const client = new InfisicalClient({
    baseUrl: mock.url,
    projectId: PROJECT_ID,
    readCredentials: async () => ({ id: CLIENT_ID, secret }),
  });
  try {
    await client.checkLogin();
  } catch (error) {
    return error;
  } finally {
    mock.loginEcho = false;
  }
  assert.fail("the login was refused");
}

test("S6 against the builder: an Infisical error that repeats the login keeps neither the secret nor the client ID", async () => {
  const error = await echoedLoginError(CLIENT_SECRET);
  assert.ok(error instanceof InfisicalError);
  const made = infisicalFailure(error);
  assert.ok(!made.includes(CLIENT_SECRET), made);
  assert.ok(!made.includes(CLIENT_ID), made);
  assert.match(made, /\*\*\*/);
  assert.ok(made.startsWith("Login to Infisical failed"), made);
  assert.ok(!BREAKS_A_LINE.test(made), JSON.stringify(made));
});

test("S6 against the builder: a long echoed secret does not reach the text in part", async () => {
  const secret = Array.from({ length: 60 }, (_, i) => `s${i}x`.padEnd(10, "q")).join("");
  const made = infisicalFailure(await echoedLoginError(secret));
  assert.ok(!made.includes(secret.slice(0, 20)), made);
  assert.ok(made.length <= LOG_PART_MAX + MARKER.length, made);
});

test("infisicalFailure: another error than Infisical's is its code or class name, as failure gives it", () => {
  assert.equal(infisicalFailure(new Error("secret text")), "error (Error)");
  assert.equal(infisicalFailure(Object.assign(new Error("secret text"), { code: "ENOENT" })), "error (ENOENT)");
  assert.equal(
    infisicalFailure(new InfisicalError("Infisical refused GET /x\n[agent-vault] fake", 403, "Forbidden")),
    "Infisical refused GET /x [agent-vault] fake",
  );
});

test("LG2: the sink takes only a LogText: a string handed to it fails the typecheck, and would give the same line", () => {
  const lines: string[] = [];
  const log = logSink((line) => lines.push(line));
  const value = `ws\n${"x".repeat(LOG_LINE_MAX)}`;
  const made = logLine`agent ${outside(value, LOG_LINE_MAX + 10)} started`;
  log(made);
  // @ts-expect-error a string is no LogText; only the builders of server/log-text.ts make one.
  log(String(made));
  log(logLine`plain words`);
  // @ts-expect-error a string is no LogText, also when it holds fixed words.
  log("plain words");
  assert.equal(lines[0], lines[1]);
  assert.equal(lines[2], lines[3]);
  assert.equal(lines[0]!.length, LOG_LINE_MAX + MARKER.length);
});

test("a part's log takes only a LogText: a string handed to it fails the typecheck", () => {
  const lines: string[] = [];
  const log: BoxSourceOptions["log"] = (line) => lines.push(line);
  // @ts-expect-error a string is no LogText; only the builders here make one
  log("box command: plain");
  log(logLine`box command: ${outside("built")}`);
  assert.deepEqual(lines, ["box command: plain", "box command: built"]);
});
