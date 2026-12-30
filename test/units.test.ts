import { test } from "node:test";
import assert from "node:assert/strict";
import { findConflicts, hostKeys, conflictsWith, keyCovered, urlHostKey } from "../shared/hosts";
import { cleanText } from "../server/sessions";
import { buildEnv, proxyWithToken } from "../server/env";
import { expandPath, readSecretFile } from "../server/credentials";
import {
  assignedServices,
  connectAddress,
  gitUrlProblem,
  infisicalUrlProblem,
  proxyUrlProblem,
  settingsSchema,
  sshProxyProblem,
} from "../shared/settings";
import { nth } from "./harness";

test("host keys: default port, comma list, case, trailing dot, ipv6", () => {
  assert.deepEqual(hostKeys("API.github.com"), ["api.github.com:443"]);
  assert.deepEqual(hostKeys("a.example, b.example:8443 ,a.example."), ["a.example:443", "b.example:8443"]);
  assert.deepEqual(hostKeys("[::1]:9000,[::1]"), ["[::1]:9000", "[::1]:443"]);
  assert.deepEqual(hostKeys(""), []);
  assert.deepEqual(hostKeys(null), []);
});

test("conflicts only on identical host:port keys", () => {
  const services = [
    { name: "a", hostPattern: "httpbin.org" },
    { name: "a2", hostPattern: "other.org,httpbin.org:443" },
    { name: "b", hostPattern: "postman-echo.com" },
    { name: "w", hostPattern: "*.httpbin.org" },
    { name: "p", hostPattern: "httpbin.org:8443" },
  ] as const;
  const conflicts = findConflicts(services);
  assert.equal(conflicts.length, 1);
  assert.deepEqual(conflicts[0], { a: "a", b: "a2", keys: ["httpbin.org:443"] });
  assert.equal(conflictsWith(services[0], [services[1], services[2]]).length, 1);
  assert.equal(conflictsWith(services[2], [services[0]]).length, 0);
});

test("proxy url gets the session user and token, no trailing slash", () => {
  assert.equal(proxyWithToken("http://vault:17323", "agv_x-y_z"), "http://x-agent-vault:agv_x-y_z@vault:17323");
  assert.equal(proxyWithToken("https://vault.example/", "t"), "https://x-agent-vault:t@vault.example");
});

test("env: own names only, deterministic, git entries continue the count", () => {
  const options = {
    proxyUrl: "http://vault:17323",
    token: "agv_tok",
    caFile: "/ca.pem",
    gitUrls: ["https://git.example/", "https://github.com/acme/", "https://not-in-session.example/"],
    generalProxy: false,
    hostKeys: ["git.example:443", "*.github.com:443", "github.com:443"],
  };
  const incoming = {
    KEEP: "1",
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "a",
    GIT_CONFIG_VALUE_0: "b",
    GIT_CONFIG_KEY_1: "c",
    GIT_CONFIG_VALUE_1: "d",
  };
  const a = buildEnv(options, incoming, { GIT_CONFIG_COUNT: "7" });
  const b = buildEnv(options, incoming, { GIT_CONFIG_COUNT: "7" });
  assert.deepEqual(a, b);
  assert.equal(a.warning, null);
  const env = a.env;
  assert.equal(env.KEEP, "1");
  assert.equal(env.GIT_CONFIG_KEY_0, "a");
  assert.equal(env.AGENT_VAULT_PROXY, "http://x-agent-vault:agv_tok@vault:17323");
  assert.equal(env.INFISICAL_AGENT_VAULT_URL, env.AGENT_VAULT_PROXY);
  assert.equal(env.AGENT_VAULT_CA_FILE, "/ca.pem");
  assert.equal(env.GIT_CONFIG_COUNT, "8");
  assert.equal(env.GIT_CONFIG_KEY_2, "http.https://git.example/.proxy");
  assert.equal(env.GIT_CONFIG_VALUE_2, env.AGENT_VAULT_PROXY);
  assert.equal(env.GIT_CONFIG_KEY_3, "http.https://git.example/.sslCAInfo");
  assert.equal(env.GIT_CONFIG_KEY_4, "http.https://git.example/.proxyAuthMethod");
  assert.equal(env.GIT_CONFIG_VALUE_4, "basic");
  assert.equal(env.GIT_CONFIG_KEY_7, "http.https://github.com/acme/.proxyAuthMethod");
  for (let i = 0; i < 8; i++) {
    assert.ok(`GIT_CONFIG_KEY_${i}` in env && `GIT_CONFIG_VALUE_${i}` in env, `pair ${i}`);
  }
  assert.equal(env.HTTPS_PROXY, undefined);
  assert.equal(env.NODE_EXTRA_CA_CERTS, undefined);
});

test("env: daemon count when the request has none; bad count skips git", () => {
  const options = {
    proxyUrl: "http://v:1",
    token: "t",
    caFile: "",
    gitUrls: ["https://g/"],
    generalProxy: false,
    hostKeys: ["g:443"],
  };
  const fromDaemon = buildEnv(options, {}, { GIT_CONFIG_COUNT: "3" }).env;
  assert.equal(fromDaemon.GIT_CONFIG_KEY_3, "http.https://g/.proxy");
  assert.equal(fromDaemon.GIT_CONFIG_KEY_4, "http.https://g/.proxyAuthMethod");
  assert.equal(fromDaemon.GIT_CONFIG_COUNT, "5");
  assert.equal(fromDaemon.AGENT_VAULT_CA_FILE, undefined);
  const bad = buildEnv(options, { GIT_CONFIG_COUNT: "x" }, {});
  assert.ok(bad.warning);
  assert.equal(bad.env.GIT_CONFIG_COUNT, "x");
  assert.equal(bad.env.GIT_CONFIG_KEY_0, undefined);
});

test("env: general proxy option", () => {
  const env = buildEnv(
    { proxyUrl: "http://v:1", token: "t", caFile: "/ca", gitUrls: ["https://g/"], generalProxy: true, hostKeys: [] },
    {},
    {},
  ).env;
  assert.equal(env.HTTPS_PROXY, "http://x-agent-vault:t@v:1");
  assert.equal(env.HTTP_PROXY, env.HTTPS_PROXY);
  assert.equal(env.https_proxy, env.HTTPS_PROXY);
  assert.equal(env.http_proxy, env.HTTPS_PROXY);
  assert.equal(env.NODE_EXTRA_CA_CERTS, "/ca");
  assert.equal(env.SSL_CERT_FILE, "/ca");
  assert.equal(env.GIT_SSL_CAINFO, "/ca");
  assert.equal(env.GIT_CONFIG_COUNT, undefined);
});

test("settings: defaults, assignment semantics", () => {
  const s = settingsSchema.parse({ defaultServices: ["b", "a"], assignments: { p1: [], p2: ["x", "x"] } });
  assert.equal(s.infisicalUrl, "https://app.infisical.com");
  assert.equal(s.sessionTtlHours, 24);
  assert.equal(s.onFailure, "start-without");
  assert.equal(s.generalProxy, false);
  assert.deepEqual(assignedServices(s, "p0"), ["a", "b"]);
  assert.deepEqual(assignedServices(s, "p1"), []);
  assert.deepEqual(assignedServices(s, "p2"), ["x"]);
  assert.deepEqual(assignedServices(settingsSchema.parse({}), "p"), []);
  assert.throws(() => settingsSchema.parse({ defaultServices: ["Bad Name"] }));
});

test("url checks", () => {
  assert.equal(proxyUrlProblem("http://vault:17323"), null);
  assert.ok(proxyUrlProblem("vault:17323"));
  assert.ok(proxyUrlProblem("http://u:p@vault:1"));
  assert.ok(proxyUrlProblem("http://vault:1/path"));
  assert.ok(proxyUrlProblem("socks5://vault:1"));
  assert.equal(gitUrlProblem("https://git.example/"), null);
  assert.ok(gitUrlProblem("git@github.com:x/y"));
});

test("B296: a proxy at localhost, 127.0.0.1 or [::1] is refused, as no box reaches it", () => {
  const said = "No box reaches localhost; enter the proxy's address in your network";
  const here = [
    "localhost",
    "LOCALHOST",
    "localhost.",
    "vault.localhost",
    "127.0.0.1",
    "127.0.1.1",
    "127.1",
    "0x7f000001",
    "2130706433",
  ];
  for (const host of [
    ...here,
    "0.0.0.0",
    "[::1]",
    "[0:0:0:0:0:0:0:1]",
    "[::]",
    "[::ffff:127.0.0.1]",
    "[::ffff:0.0.0.0]",
  ]) {
    assert.equal(proxyUrlProblem(`http://${host}:17323`), said, host);
    assert.equal(sshProxyProblem(`${host}:17323`), said, `${host}, for SSH`);
  }
  for (const host of [
    "192.0.2.10",
    "10.0.0.127",
    "vault",
    "localhost.example",
    "[2001:db8::1]",
    "[::ffff:192.0.2.1]",
  ]) {
    assert.equal(proxyUrlProblem(`http://${host}:17323`), null, host);
    assert.equal(sshProxyProblem(`${host}:17323`), null, `${host}, for SSH`);
  }
  // Infisical itself is asked by the daemon alone.
  assert.equal(infisicalUrlProblem("http://localhost:8080"), null);
});

test("credential paths: CREDENTIALS_DIRECTORY and errors without content", async () => {
  assert.equal(expandPath("$CREDENTIALS_DIRECTORY/id", { CREDENTIALS_DIRECTORY: "/run/creds/x" }), "/run/creds/x/id");
  assert.equal(expandPath("${CREDENTIALS_DIRECTORY}/id", { CREDENTIALS_DIRECTORY: "/c" }), "/c/id");
  assert.throws(() => expandPath("$CREDENTIALS_DIRECTORY/id", {}), /not set/);
  await assert.rejects(readSecretFile("client secret", "/nonexistent/secret"), /ENOENT/);
  await assert.rejects(readSecretFile("client secret", ""), /No client secret file/);
});

test("git addresses only for hosts the session covers", () => {
  assert.equal(urlHostKey("https://GitHub.com/acme/"), "github.com:443");
  assert.equal(urlHostKey("http://git.local/"), "git.local:80");
  assert.equal(urlHostKey("https://git.local:8443/x"), "git.local:8443");
  assert.ok(keyCovered("a.example.com:443", ["*.example.com:443"]));
  assert.ok(!keyCovered("example.com:443", ["*.example.com:443"]));
  assert.ok(!keyCovered("a.example.com:8443", ["*.example.com:443"]));
  const env = buildEnv(
    {
      proxyUrl: "http://v:1",
      token: "t",
      caFile: "/ca",
      gitUrls: ["https://a.example/", "https://b.example/"],
      generalProxy: false,
      hostKeys: ["b.example:443"],
    },
    {},
    {},
  ).env;
  assert.equal(env.GIT_CONFIG_COUNT, "3");
  assert.equal(env.GIT_CONFIG_KEY_0, "http.https://b.example/.proxy");
  const none = buildEnv(
    {
      proxyUrl: "http://v:1",
      token: "t",
      caFile: "",
      gitUrls: ["https://a.example/"],
      generalProxy: false,
      hostKeys: [],
    },
    {},
    {},
  ).env;
  assert.equal(none.GIT_CONFIG_COUNT, undefined);
});

test("labels and metadata values are cleaned for Infisical", () => {
  assert.equal(cleanText("👩\u200d💻 Tools", 100), "👩 💻 Tools");
  assert.equal(cleanText("a\tb\u2028c\ue000d", 100), "a b c d");
  assert.equal(cleanText("  \u200d ", 100), "");
  assert.equal(cleanText("😀😀😀", 2), "😀😀");
  assert.equal(cleanText("ab\ud800cd", 10), "ab cd");
});

test("bundles: expand, describe, whole and single switches", async () => {
  const { expandEntries, describeAssignment, setWholeBundle, setSingleService } = await import("../shared/assignment");
  const svc = (name: string, bundles: string[], hostPattern = `${name}.example`) => ({
    name,
    type: "http" as const,
    description: null,
    hostPattern,
    allowedMethods: null,
    allowedPathPrefixes: null,
    bundles,
  });
  const catalog = [svc("a", ["one"]), svc("b", ["one", "two"]), svc("c", ["two"]), svc("d", [])];
  assert.deepEqual(expandEntries(["bundle:one"], catalog), { services: ["a", "b"], dropped: [], leftOut: [] });
  assert.deepEqual(expandEntries(["bundle:gone", "x", "c"], catalog), {
    services: ["c"],
    dropped: ["x", "bundle:gone"],
    leftOut: [],
  });

  assert.equal(describeAssignment([], catalog), "No services");
  assert.equal(describeAssignment(["bundle:one"], catalog), "one (whole bundle) · two: 1 of 2 (b)");
  assert.match(describeAssignment(["c"], catalog), /two: 1 of 2 \(c\)/, "single services are visible collapsed");
  assert.match(describeAssignment(["d"], catalog), /other: 1 of 1 \(d\)/);
  assert.match(describeAssignment(["x"], catalog), /not granted any more: x/);

  assert.deepEqual(setWholeBundle(["a", "c"], "one", true, catalog), ["bundle:one", "c"]);
  assert.deepEqual(setWholeBundle(["b"], "one", true, catalog), ["b", "bundle:one"], "b is also in bundle two");
  assert.deepEqual(setWholeBundle(["b", "bundle:one"], "one", false, catalog), ["b"], "bundle two keeps b");
  assert.deepEqual(setWholeBundle(["bundle:one", "a", "c"], "one", false, catalog), ["c"]);
  assert.deepEqual(setSingleService(["bundle:one"], "a", false, catalog), ["b"], "the rest of the bundle stays");
  assert.deepEqual(setSingleService(["bundle:one", "bundle:two"], "b", false, catalog), ["a", "c"]);
  assert.deepEqual(setSingleService([], "c", true, catalog), ["c"]);
});

test("settings accept bundle entries and refuse malformed ones", () => {
  const s = settingsSchema.parse({ defaultServices: ["bundle:team-a", "svc"], assignments: { p: ["bundle:x"] } });
  assert.deepEqual(assignedServices(s, "p"), ["bundle:x"]);
  assert.throws(() => settingsSchema.parse({ assignments: { p: ["bundle:"] } }));
  assert.throws(() => settingsSchema.parse({ assignments: { p: ["bundles:x"] } }));
});

test("hardening: the Infisical URL takes plain http only for this machine", async () => {
  const { infisicalUrlProblem } = await import("../shared/settings");
  assert.equal(infisicalUrlProblem("https://eu.infisical.com"), null);
  assert.equal(infisicalUrlProblem("http://127.0.0.1:8080"), null);
  assert.equal(infisicalUrlProblem("http://localhost:8080"), null);
  assert.equal(infisicalUrlProblem("http://[::1]:8080"), null);
  assert.match(infisicalUrlProblem("http://infisical.internal") ?? "", /https/);
});

test("final review: a later request without an answer does not put off the check for an earlier one", async () => {
  const { LeftoverChecks } = await import("../server/leftovers");
  let clock = 0;
  const runs: number[] = [];
  const checks = new LeftoverChecks(
    async () => {
      runs.push(clock);
      return { revoked: 0, failed: 0 };
    },
    () => clock,
    5 * 60_000,
    () => {},
    () => true,
  );
  const vault = {} as import("../server/connection").Vault;
  const passes = async (minutes: number) => {
    clock = minutes * 60_000;
    checks.tick();
    await new Promise((r) => setImmediate(r));
  };
  checks.note(vault, "later"); // due at 5 minutes
  await passes(4);
  checks.note(vault, "later"); // due at 9 minutes
  await passes(5);
  assert.deepEqual(runs, [5 * 60_000], "the first is looked for when it is due");
  await passes(6);
  assert.equal(runs.length, 1, "the second is too recent: Infisical may still be creating it");
  await passes(9);
  assert.deepEqual(runs, [5 * 60_000, 9 * 60_000], "then it is looked for too");
  await passes(20);
  assert.equal(runs.length, 2, "nothing left to look for");
});

test("final review: building the variables again from an earlier result replaces this plugin's entries", () => {
  const options = {
    proxyUrl: "http://vault.internal:17323",
    token: "tok-1",
    caFile: "/ca.pem",
    gitUrls: ["https://git.example/"],
    generalProxy: true,
    hostKeys: ["git.example:443"],
  };
  // An entry of the user's own, and two the daemon's environment holds.
  const incoming = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.editor", GIT_CONFIG_VALUE_0: "vi" };
  const first = buildEnv(options, incoming, { GIT_CONFIG_COUNT: "2" }).env;
  assert.equal(first.GIT_CONFIG_COUNT, "4");
  // Paseo may hand an agent's earlier variables back when it reopens it.
  assert.deepEqual(buildEnv(options, first, { GIT_CONFIG_COUNT: "2" }).env, first, "the same, not appended again");
  // A new token and settings without Git or the general proxy: nothing of the old session stays.
  const next = buildEnv({ ...options, token: "tok-2", gitUrls: [], generalProxy: false, caFile: "" }, first, {}).env;
  assert.ok(!JSON.stringify(next).includes("tok-1"), JSON.stringify(next));
  assert.equal(next.GIT_CONFIG_COUNT, "1");
  assert.equal(next.GIT_CONFIG_KEY_0, "core.editor");
  assert.equal(next.AGENT_VAULT_CA_FILE, undefined);
  assert.equal(next.HTTPS_PROXY, undefined);
  // Starting from the daemon's numbering, the entries keep their place there too.
  const fromDaemon = buildEnv(options, {}, { GIT_CONFIG_COUNT: "2" }).env;
  assert.equal(fromDaemon.GIT_CONFIG_KEY_2, "http.https://git.example/.proxy");
  assert.deepEqual(buildEnv(options, fromDaemon, { GIT_CONFIG_COUNT: "2" }).env, fromDaemon);
});

const SSH_SESSION = {
  proxyUrl: "https://vault.example.com:17324",
  token: "agv_tok",
  caFile: "/ca.pem",
  gitUrls: [],
  generalProxy: false,
  hostKeys: [],
  connect: { address: "vault.example.com:17323", infisicalUrl: "https://infisical.example.com" },
};

test("S16: a session with an SSH service gives what `infisical agent-vault connect` reads, Infisical's address among it", () => {
  const { env } = buildEnv(SSH_SESSION, {}, {});
  assert.equal(env.INFISICAL_AGENT_VAULT_SESSION_TOKEN, "agv_tok");
  assert.equal(env.INFISICAL_AGENT_VAULT_PROXY_ADDRESS, "vault.example.com:17323");
  assert.equal(env.INFISICAL_AGENT_VAULT_CA_FILE, "/ca.pem");
  assert.equal(env.INFISICAL_DOMAIN, "https://infisical.example.com");
  assert.deepEqual(buildEnv(SSH_SESSION, env, {}).env, env, "built again, the same");
});

test("S16: without an SSH service, an address or a CA none of connect's variables is set, nor left from an earlier start", () => {
  const before = buildEnv(SSH_SESSION, { KEEP: "1" }, {}).env;
  const names = (env: object) =>
    Object.keys(env).filter((n) => /^INFISICAL_(DOMAIN|AGENT_VAULT_(SESSION|PROXY|CA))/.test(n));
  assert.equal(names(before).length, 4);
  for (const over of [{ connect: null }, { caFile: "" }]) {
    const { env } = buildEnv({ ...SSH_SESSION, ...over, token: "agv_next" }, before, {});
    assert.deepEqual(names(env), []);
    assert.equal(env.KEEP, "1");
  }
});

test("S16: the address for connect is the proxy's own when nothing stands before it, else the one set for SSH", () => {
  const at = (proxyUrl: string, sshProxy = "") => connectAddress({ proxyUrl, sshProxy });
  assert.equal(at("https://vault.example.com:17324", "192.0.2.10:17323"), "192.0.2.10:17323");
  assert.equal(at("http://vault.example.com:17323"), "vault.example.com:17323");
  assert.equal(at("http://vault.example.com"), "vault.example.com:80");
  assert.equal(at("http://[2001:db8::1]:17323"), "[2001:db8::1]:17323");
  assert.equal(at("http://vault.example.com:17323", "192.0.2.10:17323"), "vault.example.com:17323", "left from before");
  for (const none of [at("https://vault.example.com:17324"), at(""), at("nonsense"), at("https://v:1", "no-port")])
    assert.equal(none, null);
});

test("the proxy's address for SSH is a host and a port, nothing else", () => {
  for (const good of ["", "192.0.2.10:17323", "agent-vault.internal:1", "[2001:db8::1]:65535"])
    assert.equal(sshProxyProblem(good), null, good);
  for (const bad of [
    "vault",
    "vault:",
    "vault:0",
    "vault:65536",
    "http://vault:1",
    "u:p@vault:1",
    "a b:1",
    "v:1/x",
    "::1:80",
    // Shaped like an address, but none.
    "[127.0.0.1]:17323",
    "127.0.0.256:17323",
    "[:::]:17323",
    // A URL reads another host here than the one handed on.
    "vault\\localhost:17323",
    "agent%2Dvault:17323",
  ])
    assert.ok(sshProxyProblem(bad), bad);
});
