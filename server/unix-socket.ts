import { randomBytes } from "node:crypto";
import { rename } from "node:fs/promises";
import type { Server } from "node:net";

/** The longest path Linux takes for a Unix socket, in bytes, and what `serveAt` adds to `socket` for a moment. */
const PATH_MAX = 107;
const OWN_NAME = 9;

/**
 * Lets `server` listen at `socket`, and resolves once it can be reached there. It listens under a name of its own and
 * moves that to `socket`: a plugin loaded again takes the place of the one before, whose server removes only its own
 * name as it closes. The folder must be one only the daemon's user reaches.
 */
export async function serveAt(server: Server, socket: string): Promise<void> {
  const own = `${socket}.${randomBytes(OWN_NAME - 1)
    .toString("hex")
    .slice(0, OWN_NAME - 1)}`;
  if (Buffer.byteLength(own) > PATH_MAX) throw new Error("the path of the socket is too long");
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(own, () => {
      server.off("error", reject);
      resolve();
    });
    server.unref();
  });
  await rename(own, socket);
}
