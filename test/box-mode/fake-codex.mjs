// A stand-in for Codex in the box-mode tests (not a test file): box mode runs only Claude and Codex (BM33), so the tests
// run their agent as the provider codex. It speaks just enough of `codex app-server` (JSON-RPC lines on stdio) for
// Paseo to list its model, start a thread and run a turn, and needs no account. `--version` prints a version as Codex
// does. On each turn it runs the steps the prompt names, with the Paseo MCP server Paseo handed it in `thread/start`
// (its config's `mcp_servers.<name>`, or `mcp_servers`), as the uid it runs as.
// The prompt is JSON: { "out": <file>, "steps": [ ... ] }; the result of each step goes to `out` as JSON. A step is
// { "tool": <name>, "args": {...} }: it calls a Paseo MCP tool; { "list": true } lists the tools.
// A request it does not know it answers with an empty result and names on stderr.
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.99.0\n");
  process.exit(0);
}

let mcp = null;
let rpcId = 0;
let threads = 0;
let turns = 0;
let items = 0;
const send = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
const notify = (method, params) => send({ method, params });

const MODEL = {
  id: "fake-model",
  model: "fake-model",
  displayName: "Fake model (test)",
  description: "The box-mode tests' stand-in for Codex",
  isDefault: true,
  defaultReasoningEffort: "medium",
  supportedReasoningEfforts: [{ reasoningEffort: "medium", description: "medium" }],
};

/** The first MCP server with a URL in `thread/start`'s config, in either form Paseo writes. */
function mcpOf(config) {
  if (config === null || typeof config !== "object") return null;
  const servers = [
    ...Object.entries(config)
      .filter(([key]) => key.startsWith("mcp_servers."))
      .map(([, value]) => value),
    ...Object.values(config.mcp_servers ?? {}),
  ];
  return servers.find((server) => typeof server?.url === "string") ?? null;
}

async function mcpPost(method, params) {
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  for (const [name, value] of Object.entries(mcp.http_headers ?? {})) headers[name.toLowerCase()] = value;
  const res = await fetch(mcp.url, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
  });
  const text = await res.text();
  if (!res.ok) return { httpStatus: res.status, body: text.slice(0, 300) };
  return res.headers.get("content-type")?.includes("text/event-stream")
    ? text
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => JSON.parse(l.slice(5)))
        .pop()
    : JSON.parse(text);
}

async function mcpCall(method, params) {
  if (!mcp) return { error: "Paseo handed this agent no MCP server" };
  await mcpPost("initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "fake-codex", version: "1" },
  });
  return mcpPost(method, params);
}

async function step(s) {
  try {
    if (s.tool) return await mcpCall("tools/call", { name: s.tool, arguments: s.args ?? {} });
    if (s.list) return await mcpCall("tools/list", {});
    return { error: "unknown step" };
  } catch (error) {
    return { error: error.code ?? String(error) };
  }
}

/** Runs the turn's prompt and reports it as Codex does: started, one agent message, completed. */
async function turn(threadId, turnId, input) {
  const text = (input ?? [])
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("");
  notify("turn/started", { threadId, turn: { id: turnId, status: "inProgress", items: [] } });
  let summary = "done";
  try {
    const job = JSON.parse(text);
    const results = [];
    for (const s of job.steps ?? []) results.push(await step(s));
    writeFileSync(job.out, JSON.stringify({ uid: process.getuid(), results }));
    summary = `ran ${results.length} steps`;
  } catch (error) {
    summary = `bad prompt: ${String(error)}`;
  }
  const item = { id: `item${++items}`, type: "agentMessage", text: summary };
  notify("item/started", { threadId, turnId, item: { ...item, text: "" } });
  notify("item/completed", { threadId, turnId, item });
  notify("turn/completed", { threadId, turn: { id: turnId, status: "completed", items: [], error: null } });
}

createInterface({ input: process.stdin }).on("line", async (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.id === undefined || !msg.method) return; // notifications and answers
  const reply = (result) => send({ id: msg.id, result });
  switch (msg.method) {
    case "initialize":
      return reply({ userAgent: "fake-codex/0.99.0" });
    case "model/list":
      return reply({ data: [MODEL], nextCursor: null });
    case "thread/start": {
      mcp = mcpOf(msg.params?.config) ?? mcp;
      const id = `thread${++threads}`;
      return reply({ thread: { id }, model: MODEL.id, cwd: msg.params?.cwd ?? null });
    }
    case "turn/start": {
      const turnId = `turn${++turns}`;
      reply({ turn: { id: turnId, status: "inProgress", items: [] } });
      return turn(msg.params?.threadId, turnId, msg.params?.input);
    }
    default:
      process.stderr.write(`fake-codex: answered ${msg.method} with an empty result\n`);
      return reply({});
  }
});
