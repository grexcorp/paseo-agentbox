// The client half of box mode's npm shim (bin/npm): sends one line to the host user's updater (paseo-updater.mjs)
// and makes its answer, { code, stdout, stderr } as JSON, this process's output and exit code.
// Usage: node update-client.mjs <socket> <line>
import { connect } from "node:net";

const [socket, line] = process.argv.slice(2);
const refuse = (text) => {
  process.stderr.write(`Box mode: ${text}; nothing was changed.\n`);
  process.exit(1);
};
if (!socket || !line) refuse("the npm shim named no updater socket or no request");

const client = connect(socket);
let reply = "";
client.setEncoding("utf8");
client.on("data", (chunk) => (reply += chunk));
client.on("error", (error) => refuse(`Paseo's updater is not reachable (${error.code ?? error.message})`));
client.on("end", () => {
  let answer;
  try {
    answer = JSON.parse(reply);
  } catch {
    refuse("Paseo's updater gave no answer");
  }
  if (typeof answer.stdout === "string") process.stdout.write(answer.stdout);
  if (typeof answer.stderr === "string") process.stderr.write(answer.stderr);
  process.exit(Number.isInteger(answer.code) ? answer.code : 1);
});
client.end(`${line}\n`);
