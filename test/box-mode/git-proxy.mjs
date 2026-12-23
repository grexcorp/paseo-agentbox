// A stand-in for the Agent Vault proxy with a Git server behind it, for test/box-mode/own-starter.test.ts: it runs in
// the box, answers Git's plain http requests for any host from the bare repositories in <folder> (`git http-backend`),
// and refuses each without a session's token (407). It writes each token it saw into <folder>/tokens, a line each, and
// a request for /slow.git, which it never answers, into <folder>/slow. Usage: node git-proxy.mjs <folder> <port>
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const [folder = "", port = ""] = process.argv.slice(2);

createServer((req, res) => {
  const basic = /^Basic (.+)$/.exec(req.headers["proxy-authorization"] ?? "")?.[1] ?? "";
  const token = /^x-agent-vault:(agv_.+)$/.exec(Buffer.from(basic, "base64").toString())?.[1];
  if (token === undefined) {
    res.writeHead(407, { "proxy-authenticate": 'Basic realm="vault"' }).end();
    return;
  }
  appendFileSync(join(folder, "tokens"), `${token}\n`);
  const url = new URL(req.url ?? "/", "http://localhost");
  if (url.pathname.startsWith("/slow.git")) {
    appendFileSync(join(folder, "slow"), "asked\n");
    return;
  }
  const backend = spawn("git", ["http-backend"], {
    stdio: ["pipe", "pipe", "inherit"],
    env: {
      ...process.env,
      GIT_PROJECT_ROOT: folder,
      GIT_HTTP_EXPORT_ALL: "1",
      REMOTE_USER: "box",
      REQUEST_METHOD: req.method,
      PATH_INFO: url.pathname,
      QUERY_STRING: url.search.slice(1),
      CONTENT_TYPE: req.headers["content-type"] ?? "",
      HTTP_CONTENT_ENCODING: String(req.headers["content-encoding"] ?? ""),
      GIT_PROTOCOL: String(req.headers["git-protocol"] ?? ""),
    },
  });
  req.pipe(backend.stdin);
  backend.stdin.on("error", () => undefined);
  const chunks = [];
  backend.stdout.on("data", (chunk) => chunks.push(chunk));
  backend.on("close", () => {
    const all = Buffer.concat(chunks);
    const end = all.indexOf("\r\n\r\n");
    const headers = all
      .subarray(0, end)
      .toString()
      .split("\r\n")
      .map((line) => line.split(/: (.*)/s).slice(0, 2));
    const status = headers.find(([name]) => name === "Status")?.[1] ?? "200";
    res.writeHead(Number(status.slice(0, 3)), Object.fromEntries(headers.filter(([name]) => name !== "Status")));
    res.end(all.subarray(end + 4));
  });
}).listen(Number(port), "127.0.0.1");
