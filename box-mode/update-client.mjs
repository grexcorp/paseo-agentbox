// The client half of box mode's npm shim (bin/npm): sends one line to the host user's updater (paseo-updater.mjs)
// and makes its answer, { code, stdout, stderr } as JSON, this process's output and exit code.
// Usage: node update-client.mjs <socket> <line>
import { connect } from "node:net";
import { relayAnswer } from "./socket-answer.mjs";

const [socket, line] = process.argv.slice(2);
const refuse = (text) => {
  process.stderr.write(`Box mode: ${text}; nothing was changed.\n`);
  process.exit(1);
};
if (!socket || !line) refuse("the npm shim named no updater socket or no request");

const client = connect(socket);
relayAnswer(client, (code) =>
  refuse(code === null ? "Paseo's updater gave no answer" : `Paseo's updater is not reachable (${code})`),
);
client.end(`${line}\n`);
