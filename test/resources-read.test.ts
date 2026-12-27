import { test } from "node:test";
import assert from "node:assert/strict";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { oldestRead, readFailed } from "../client/read-again";
import { hostQuery, hostRead } from "../client/resources-read";
import { firstRead, hostLine, type ShownHost } from "../client/resources-view";
import type { Resources } from "../shared/resources";
import { until } from "./harness";

/*
 * How the Resources screen asks a host again and again (invariant B50), with the query library itself: what stands there
 * while a host is silent, away and back. Each read is begun by hand, as the interval would.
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
