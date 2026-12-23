// The client half of box mode's git wrapper (bin/git): hands Paseo's fetch, pull or push, its folder and arguments as
// one line of JSON, to the plugin (server/app-git.ts), which runs it in the project's box, and makes the answer this
// process's output and exit code. It decides nothing and gets no token. It keeps its side of the connection open until
// the answer is there: the plugin takes its end as the end of the call and ends git in the box.
// Usage: BOX_MODE_GIT_SOCKET=<socket> node git-client.mjs <git's arguments>
import { connect } from "node:net";
import { relayAnswer } from "./socket-answer.mjs";

const lost = () => {
  process.stderr.write(
    "Agentbox: the plugin does not answer, so nothing was fetched or sent. Check that it is turned on, then try again.\n",
  );
  process.exit(128);
};
const socket = process.env.BOX_MODE_GIT_SOCKET;
if (!socket) lost();
const client = connect(socket);
relayAnswer(client, lost);
client.write(`${JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) })}\n`);
