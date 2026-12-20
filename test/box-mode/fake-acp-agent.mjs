// A stand-in agent for the box-mode tests (not a test file): speaks just enough ACP (JSON-RPC lines on stdio) for
// Paseo to run it as a custom provider, and on each prompt runs the steps the prompt names, as the daemon's uid and in
// the daemon's mount namespace, with the Paseo MCP server Paseo handed it in session/new. It needs no provider account.
// The prompt is JSON: { "out": <file>, "steps": [ ... ] }; the result of each step goes to `out` as JSON. A step is
// { "tool": <name>, "args": {...} }: it calls a Paseo MCP tool; { "list": true } lists the tools.
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

let mcp = null;
let rpcId = 0;
const send = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);

async function mcpPost(method, params) {
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  for (const h of mcp.headers ?? []) headers[h.name.toLowerCase()] = h.value;
  const res = await fetch(mcp.url, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
  });
  const text = await res.text();
  if (!res.ok) return { httpStatus: res.status, body: text.slice(0, 300) };
  const json = res.headers.get("content-type")?.includes("text/event-stream")
    ? text
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => JSON.parse(l.slice(5)))
        .pop()
    : JSON.parse(text);
  return json;
}

async function mcpCall(method, params) {
  if (!mcp) return { error: "Paseo handed this agent no MCP server" };
  await mcpPost("initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "fake-acp", version: "1" },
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

async function prompt(sessionId, params) {
  const text = (params.prompt ?? [])
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("");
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
  send({
    method: "session/update",
    params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: summary } } },
  });
  return { stopReason: "end_turn" };
}

let sessions = 0;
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
      return reply({
        protocolVersion: 1,
        agentCapabilities: { loadSession: false, mcpCapabilities: { http: true, sse: false }, promptCapabilities: {} },
        authMethods: [],
      });
    case "session/new": {
      const http = (msg.params?.mcpServers ?? []).find((s) => s.url);
      if (http) mcp = http;
      return reply({ sessionId: `s${++sessions}` });
    }
    case "session/prompt":
      return reply(await prompt(msg.params.sessionId, msg.params));
    default:
      return send({ id: msg.id, error: { code: -32601, message: `not supported: ${msg.method}` } });
  }
});
