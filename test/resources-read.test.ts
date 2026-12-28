import { test } from "node:test";
import assert from "node:assert/strict";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { ANSWER_MS } from "../client/hosts";
import { oldestRead, readFailed } from "../client/read-again";
import { hostQuery, hostRead, hostsTried, keepTries, keptTries, triesLeft, type Tries } from "../client/resources-read";
import { type AppHost, firstRead, hostLine, hostsView, type ShownHost } from "../client/resources-view";
import type { Resources } from "../shared/resources";
import { until } from "./harness";

/*
 * How the Resources screen asks a host again and again (invariant B50), with the query library itself: what stands there
 * while a host is silent, away and back. Each read is begun by hand, as the interval would. Then what it says of a host
 * the app tries to reach, with a time given by hand (`hostsTried`).
 */

const numbers = (at: number): Resources => ({
  start: 1,
  at,
  host: { memory: { uses: 1, all: 2 }, cores: 4, ran: at },
  boxes: [],
});

/** A host the screen shows; `read` asks it once with this answer, or this error, and says what the screen then holds. */
function shownHost(client: QueryClient) {
  let link: ShownHost["link"] = "on";
  let asked = 0;
  let next: Resources | "missing" | "version" | Error = new Error("no answer in time");
  const options = () =>
    hostQuery(client, { id: "srv-b", link }, true, async () => {
      asked++;
      if (next instanceof Error) throw next;
      return next;
    });
  const query = options();
  const observer = new QueryObserver(client, { ...query, refetchInterval: false });
  const close = observer.subscribe(() => undefined);
  const now = () => {
    const read = hostRead(observer.getCurrentResult());
    const host = { id: "srv-b", title: "server-b", own: false, link };
    return { read, line: hostLine(host, read), first: firstRead(host, read) };
  };
  return {
    close,
    now,
    asked: () => asked,
    async read(answer: typeof next, as: ShownHost["link"] = "on") {
      [next, link] = [answer, as];
      await until(() => !observer.getCurrentResult().isFetching, "the read before has ended");
      observer.setOptions({ ...options(), refetchInterval: false });
      const reading = observer.refetch();
      const during = { ...now(), unread: readFailed(client, [query.queryKey]) };
      await reading;
      return { during, after: now() };
    },
  };
}

const UNREAD = { look: "Can't be read right now; this page goes on asking" };

test("B50: a host that stays silent goes on saying that it can't be read, also while it is asked again, and the head says that not everything was", async (t) => {
  const client = new QueryClient();
  t.after(() => client.clear());
  const host = shownHost(client);
  t.after(host.close);
  const { queryKey } = hostQuery(client, { id: "srv-b", link: "on" }, true, async () => "missing");
  for (const failure of ["no answer in time", "no answer in time"]) {
    const { during, after } = await host.read(new Error(failure));
    assert.deepEqual([during.line, during.unread], [UNREAD, true], "asked again, it is no first read");
    assert.deepEqual([after.line, after.first], [UNREAD, false]);
    assert.deepEqual([oldestRead(client, [queryKey]), readFailed(client, [queryKey])], [null, true]);
  }
  const { after } = await host.read(numbers(1_000));
  assert.deepEqual([after.line, after.read.answers.length], [null, 1]);
  assert.equal(readFailed(client, [queryKey]), false);
});

test("B50: a host the app lost is asked nothing and holds no numbers that would look like now's; once it is back its bars go on", async (t) => {
  const client = new QueryClient();
  t.after(() => client.clear());
  const host = shownHost(client);
  t.after(host.close);
  await host.read(numbers(1_000));
  await host.read(numbers(3_000));
  const asked = host.asked();
  const away = await host.read(numbers(5_000), "off");
  assert.deepEqual([away.after.line?.state?.word, away.after.read.answers], ["Not connected", []]);
  await host.read(numbers(5_000), "coming");
  assert.equal(host.asked(), asked);
  // Back, but silent: nothing of before stands there under the time of the last look.
  const silent = await host.read(new Error("no answer in time"));
  assert.deepEqual([silent.after.line, silent.after.read.answers], [UNREAD, []]);
  const back = await host.read(numbers(60_000));
  assert.deepEqual(
    back.after.read.answers.map(({ at }) => at),
    [1_000, 3_000, 60_000],
  );
});

/**
 * What the screen says of a host whose state the app gives at these times (in seconds), and in how many ms it looks again
 * by itself. Nothing but the tries goes from one look to the next; at `closed` the screen is closed until the next look.
 */
function looks(steps: readonly (readonly [at: number, status: AppHost["status"] | "closed"])[]) {
  let tries: Tries = new Map();
  return steps.flatMap(([at, status]) => {
    if (status === "closed") {
      tries = triesLeft(tries);
      return [];
    }
    const known = [{ serverId: "srv-2", label: "server-b", status }];
    const tried = hostsTried(known, tries, 1_000_000 + Math.round(at * 1_000));
    tries = tried.tries;
    const { link } = hostsView(tried.hosts, { id: "srv-1", label: "server-a" }, "srv-2").shown[0]!;
    return [[link, tried.left]];
  });
}

test("B50: a host the app can't reach is being connected with only in its first try, for at most 10 seconds, and then not connected until it is", () => {
  assert.equal(ANSWER_MS, 10_000);
  // Each try fails and the next begins, without end.
  assert.deepEqual(
    looks([
      [0, "connecting"],
      [3, "error"],
      [4, "connecting"],
      [5, "offline"],
      [6, "connecting"],
      [3_600, "connecting"],
      [3_601, "online"],
    ]),
    [["coming", 10_000], ...Array.from({ length: 5 }, () => ["off", null]), ["on", null]],
  );
  // No try ever ends; the screen looks again when its time is up, and also after it was not drawn for long.
  const endless = [0, 4, 9.999, 10, 11, 3_600].map((at) => [at, "connecting"] as const);
  const waited = [
    ["coming", 10_000],
    ["coming", 6_000],
    ["coming", 1],
    ["off", null],
    ["off", null],
    ["off", null],
  ];
  assert.deepEqual(looks(endless), waited);
  assert.deepEqual(looks([endless[1]!, endless[5]!]), [waited[0], waited[3]]);
  // The device's clock set back gives it no new time.
  assert.deepEqual(
    looks([
      [100, "connecting"],
      [50, "connecting"],
      [101, "connecting"],
    ]),
    [waited[0], waited[3], waited[3]],
  );
});

test("B50: a host the app was connected with is given one try of 10 seconds again when it is lost", () => {
  assert.deepEqual(
    looks([
      [0, "error"],
      [1, "online"],
      [60, "connecting"],
      [69, "connecting"],
      [70, "connecting"],
      [71, "online"],
      [80, "error"],
      [81, "connecting"],
    ]),
    [
      ["off", null],
      ["on", null],
      ["coming", 10_000],
      ["coming", 1_000],
      ["off", null],
      ["on", null],
      ["off", null],
      ["off", null],
    ],
  );
});

test("B50: each host has a time of its own, the screen looks again at the first that is up, and one taken out of the app is forgotten", () => {
  const host = (serverId: string) => ({ serverId, label: serverId, status: "connecting" }) as const;
  const first = hostsTried([host("a")], new Map(), 1_000);
  const both = hostsTried([host("a"), host("b")], first.tries, 5_000);
  assert.equal(both.left, 6_000);
  const later = hostsTried([host("a"), host("b")], both.tries, 11_000);
  assert.deepEqual([later.hosts.map(({ status }) => status), later.left], [["offline", "connecting"], 4_000]);
  assert.deepEqual([...hostsTried([host("b")], later.tries, 12_000).tries.keys()], ["b"]);
});

test("B50: a host that was being tried when the screen was closed is not connected when it is opened again, until it is", () => {
  // The try fails and the next begins while nobody looks.
  assert.deepEqual(
    looks([
      [0, "connecting"],
      [1, "closed"],
      [5, "connecting"],
      [6, "online"],
      [7, "closed"],
      [60, "connecting"],
    ]),
    [
      ["coming", 10_000],
      ["off", null],
      ["on", null],
      ["coming", 10_000],
    ],
  );
});

test("B50: a host given up on the Resources screen of one host is so on another's, whose plugin the app runs apart", async (t) => {
  t.after(() => keepTries(new Map()));
  // The app evaluates the plugin once for each host: the module a second time, with variables of its own.
  const again = new URL("../client/resources-read.ts?srv-b", import.meta.url).href;
  const other = (await import(again)) as typeof import("../client/resources-read");
  assert.notEqual(other.hostsTried, hostsTried);
  const off = [{ serverId: "srv-off", label: "server-off", status: "connecting" }] as const;
  keepTries(hostsTried(off, keptTries(), 0).tries);
  keepTries(hostsTried(off, keptTries(), 10_000).tries);
  assert.equal(other.hostsTried(off, other.keptTries(), 11_000).hosts[0]!.status, "offline");
  // What another version of the plugin may keep there in another form is taken for nothing known.
  for (const form of [
    null,
    "tries",
    { "srv-off": null },
    new Map([["srv-off", "soon"]]),
    new Map([["srv-off", NaN]]),
  ]) {
    keepTries(form as unknown as Tries);
    assert.deepEqual([...other.keptTries()], []);
  }
});
