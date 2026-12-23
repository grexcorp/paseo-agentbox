// The answer of a server on a Unix socket, { code, stdout, stderr } as JSON up to its end, as this process's output and
// exit code: the half the clients of box mode's npm shim (update-client.mjs) and git wrapper (git-client.mjs) share.
// `lost` ends the process when there is no such answer, with the error's code when the socket gave one.

/** @param {import("node:net").Socket} client @param {(code: string | null) => never} lost */
export function relayAnswer(client, lost) {
  let reply = "";
  client.setEncoding("utf8");
  client.on("data", (chunk) => (reply += chunk));
  client.on("error", (error) => lost(error.code ?? error.message));
  client.on("end", () => {
    let answer;
    try {
      answer = JSON.parse(reply);
    } catch {
      lost(null);
    }
    if (typeof answer?.stdout === "string") process.stdout.write(answer.stdout);
    if (typeof answer?.stderr === "string") process.stderr.write(answer.stderr);
    process.exit(Number.isInteger(answer?.code) ? answer.code : 1);
  });
}
