#!/usr/bin/env node
// A stand-in for Claude Code behind Paseo's own Claude client (test/agent-starts.test.ts): it answers the SDK's
// requests and ends each turn at once. Every start is noted as one JSON line in `claude-starts` beside this file, with
// its variables. The message `work` starts a turn it never ends. A turn on the account `full` ends at that one's limit.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const VERSION = "2.1.354";
if (process.argv.includes("--version")) {
  console.log(`${VERSION} (Claude Code)`);
  process.exit(0);
}
/** The conversation's ID: the one Paseo goes on with, else a new one. */
const resumed = process.argv.indexOf("--resume");
const id = resumed < 0 ? "11111111-1111-4111-8111-111111111111" : process.argv[resumed + 1];
appendFileSync(
  join(import.meta.dirname, "claude-starts"),
  `${JSON.stringify({ pid: process.pid, env: process.env })}\n`,
);
const say = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
let turns = 0;
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  if (message.type === "control_request") {
    const response = { commands: [], models: [], account: {}, agents: [], output_style: "default" };
    say({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response } });
  } else if (message.type === "user") {
    const text = JSON.stringify(message.message.content);
    const of = { session_id: id, uuid: `22222222-2222-4222-8222-${String(++turns).padStart(12, "0")}` };
    const about = { cwd: process.cwd(), tools: [], mcp_servers: [], model: "claude", claude_code_version: VERSION };
    say({ type: "command_lifecycle", command_uuid: message.uuid, state: "started", ...of });
    say({ type: "system", subtype: "init", ...about, ...of });
    if (text.includes("work")) continue;
    const full = process.env.CLAUDE_GATEWAY_ACCOUNT === "full";
    const result = full ? "You've hit your session limit" : "done";
    say({ type: "result", subtype: "success", is_error: full, result, num_turns: 1, usage: {}, ...of });
    say({ type: "system", subtype: "session_state_changed", state: "idle", ...of });
  }
}
