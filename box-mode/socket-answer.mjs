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
    // The answer is whole: what happens to the connection from here on is no loss.
    client.destroy();
    const text = (part) => (typeof part === "string" ? part : "");
    const code = Number.isInteger(answer?.code) ? answer.code : 1;
    // Ends only once both outputs are written, as an exit drops what a pipe has not taken yet. A reader that is gone
    // is no error of its own: the write then ends too.
    for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});
    process.stdout.write(text(answer?.stdout), () =>
      process.stderr.write(text(answer?.stderr), () => process.exit(code)),
    );
  });
}
