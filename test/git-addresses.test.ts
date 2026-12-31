// Which requests Git sends through the proxy for the *Git addresses* of the settings (server/env.ts, `buildEnv`): the
// real Git with the variables a start gets, against stand-ins for the proxy and for Git's servers.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { buildEnv } from "../server/env";
import { wrapEnvNames } from "../server/own-starter";
import { MAX_GIT_URLS } from "../shared/settings";
import { tempDir } from "./temp-dir";

/** A server that knows no repository; `asked` holds the address of each request as it was sent. */
async function standIn() {
  const asked: string[] = [];
  const server = createServer((request, response) => {
    asked.push(request.url ?? "");
    response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  after(() => server.close());
  return { asked, port: (server.address() as AddressInfo).port };
}

const proxy = await standIn();
const host = await standIn();
const otherPort = await standIn();
const HOST = `http://127.0.0.1:${host.port}`;
const home = tempDir("av-git-addresses-");

/** The variables Git gets for `gitUrls`, in a session that covers every host of these tests. */
const envFor = (gitUrls: readonly string[]) =>
  buildEnv(
    {
      proxyUrl: `http://127.0.0.1:${proxy.port}`,
      token: "tok",
      caFile: "",
      gitUrls,
      generalProxy: false,
      hostKeys: [`127.0.0.1:${host.port}`, `127.0.0.1:${otherPort.port}`, `localhost:${host.port}`],
    },
    {},
    {},
  ).env;

/** Whether Git asks for the repository at `url` through the proxy, with `gitUrls` in the settings. */
async function proxied(gitUrls: readonly string[], url: string): Promise<boolean> {
  for (const server of [proxy, host, otherPort]) server.asked.length = 0;
  const env = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
  await new Promise<void>((resolve) => {
    execFile("git", ["ls-remote", url], { cwd: home, env: { ...env, ...envFor(gitUrls) } }, () => resolve());
  });
  const direct = host.asked.length + otherPort.asked.length;
  assert.equal(proxy.asked.length + direct, 1, `one request for ${url}`);
  return direct === 0;
}

test("a Git address of a repository holds with and without .git, whichever of the two is entered", async () => {
  for (const entered of [["repo"], ["repo.git"], ["repo", "repo.git"], ["repo.git", "repo"]]) {
    const gitUrls = entered.map((name) => `${HOST}/acme/${name}`);
    for (const url of [`${HOST}/acme/repo`, `${HOST}/acme/repo.git`])
      assert.equal(await proxied(gitUrls, url), true, `${entered.join(" and ")}: ${url}`);
    assert.equal(envFor(gitUrls).GIT_CONFIG_COUNT, "4", "each form once");
  }
});

test("a Git address of a repository catches no other repository, account, port or host", async () => {
  const others = [
    `${HOST}/acme/repo-two`,
    `${HOST}/acme/repo-two.git`,
    `${HOST}/acme/repo.git-two`,
    `${HOST}/acme/repo.github`,
    `${HOST}/acme/other.git`,
    `${HOST}/acme`,
    `${HOST}/other/repo.git`,
    `${HOST}/repo.git`,
    `http://127.0.0.1:${otherPort.port}/acme/repo.git`,
    `http://localhost:${host.port}/acme/repo.git`,
  ];
  for (const name of ["repo", "repo.git"])
    for (const url of others) assert.equal(await proxied([`${HOST}/acme/${name}`], url), false, `${name}: ${url}`);
});

test("a Git address of a folder holds for what is in it, with and without a slash at its end", async () => {
  for (const folder of [`${HOST}/acme`, `${HOST}/acme/`]) {
    assert.equal(await proxied([folder], `${HOST}/acme/repo.git`), true, folder);
    assert.equal(await proxied([folder], `${HOST}/acme-two/repo.git`), false, folder);
  }
});

test("a Git address that ends in a slash, names a host alone or has nothing before .git is given to Git as it stands", () => {
  const same = [
    "https://git.example.com",
    "https://git.example.com/",
    "https://git.example.com:443",
    "https://git.example.com/acme/",
    "https://git.example.com/acme/repo.git/",
    // Without .git these would be the whole host or the whole folder.
    "https://git.example.com/.git",
    "https://git.example.com/acme/.git",
    "https://git.example.com/acme/..git",
    "https://git.example.com/acme/...git",
    "https://git.example.com/acme/%2e%2e.git",
    "https://git.example.com/acme/..",
  ];
  for (const address of same) {
    const { env } = buildEnv(
      {
        ...{ proxyUrl: "http://v:1", token: "t", caFile: "", generalProxy: false },
        gitUrls: [address],
        hostKeys: ["git.example.com:443"],
      },
      {},
      {},
    );
    assert.equal(env.GIT_CONFIG_COUNT, "2", address);
    assert.equal(env.GIT_CONFIG_KEY_0, `http.${address}.proxy`);
  }
});

test("every entry of as many Git addresses as the settings take reaches a built-in box", () => {
  const gitUrls = Array.from({ length: MAX_GIT_URLS }, (_, i) => `https://git.example.com/acme/repo-${i}`);
  const { env } = buildEnv(
    {
      proxyUrl: "http://v:1",
      token: "t",
      caFile: "/ca",
      gitUrls,
      generalProxy: false,
      hostKeys: ["git.example.com:443"],
    },
    {},
    {},
    true,
  );
  assert.equal(env.GIT_CONFIG_COUNT, String(gitUrls.length * 2 * 3));
  const passed = wrapEnvNames(env, {}, { kind: "neutral", workspace: false })!;
  assert.deepEqual(
    Object.keys(env).filter((name) => name.startsWith("GIT_CONFIG_") && !passed.includes(name)),
    [],
    "Git ends with an error when an entry its count names is missing",
  );
});
