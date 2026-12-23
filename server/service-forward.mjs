// How a service of a built-in box is reached at the port Paseo shows for it (invariant OS12): a listener on 127.0.0.1
// of the host, and one helper in the box that connects there over loopback, both ends of one stream of frames through
// `podman exec -i`. The one source for the plugin, which takes the port's rule (`servicePort`), for the own starter,
// whose text holds this file as it is (`SERVICE_FORWARD_SOURCE`, server/service-forward-source.ts, made from it by
// scripts/starter-sources.mjs), and for the helper, which the starter runs with this text as its program. So it is
// plain JavaScript that imports only node:net, and none of its names is defined again in the starter.
import { connect, createServer } from "node:net";

/** The port of a service as Paseo writes it, `PASEO_PORT`, when it may be forwarded: 1024 to 65535; else null. Pure. */
export function servicePort(value) {
  if (typeof value !== "string" || !/^[1-9][0-9]{3,4}$/.test(value)) return null;
  const port = Number(value);
  return port >= 1024 && port <= 65535 ? port : null;
}

/** The most connections forwarded at once; the listener closes further ones. */
export const SERVICE_CONNECTIONS_MAX = 64;

/** A frame: its type, its connection's number, its data's length, then the data. */
const FRAME_HEAD = 9;
const FRAME_DATA_MAX = 65_536;
/** How much of one connection's data may be under way unwritten; the other end grants more once it has written some. */
const RELAY_WINDOW = 262_144;
const FRAME = Object.freeze({ open: 1, data: 2, end: 3, close: 4, room: 5 });

/**
 * One end of the frames, read from `input` and written to `output`. `opened` hands over the socket of a connection the
 * other end opens, connected, or null when it cannot be; without it none is taken. Each way of a connection ends on its own, as TCP's do. The other end is not trusted: a
 * frame that breaks the rules ends all, and what it can make this end keep is bounded. `ended` is called once, when all
 * is over: by `end`, a broken frame, or either stream's end.
 */
function serviceRelay(input, output, opened, ended) {
  const streams = new Map();
  let parts = [];
  let size = 0;
  let over = false;
  const send = (type, id, data = Buffer.alloc(0)) => {
    if (over) return;
    const head = Buffer.alloc(FRAME_HEAD);
    head[0] = type;
    head.writeUInt32BE(id, 1);
    head.writeUInt32BE(data.length, 5);
    output.write(Buffer.concat([head, data]));
  };
  const end = () => {
    if (over) return;
    over = true;
    parts = [];
    for (const { socket } of streams.values()) socket?.destroy();
    streams.clear();
    ended();
  };
  /** A connection without a socket yet: the frames that come for it wait in `waiting`. */
  const add = (id) => {
    const stream = { socket: null, waiting: [], waited: 0, room: RELAY_WINDOW, held: 0, sentEnd: false, gotEnd: false };
    streams.set(id, stream);
    return stream;
  };
  const attach = (id, stream, socket) => {
    stream.socket = socket;
    socket.setNoDelay(true);
    socket.on("error", () => {});
    socket.on("data", (data) => {
      for (let at = 0; at < data.length; at += FRAME_DATA_MAX)
        send(FRAME.data, id, data.subarray(at, at + FRAME_DATA_MAX));
      stream.room -= data.length;
      if (stream.room <= 0) socket.pause();
    });
    socket.on("end", () => {
      stream.sentEnd = true;
      send(FRAME.end, id);
    });
    socket.on("close", () => {
      if (!streams.delete(id)) return;
      // Ended both ways, the other end closes by itself once it has written all; a close now would cut that off.
      if (!stream.sentEnd || !stream.gotEnd) send(FRAME.close, id);
    });
  };
  const take = (type, id, data) => {
    if (type === FRAME.open) {
      if (opened === null || streams.has(id)) return end();
      const stream = add(id);
      return opened((socket) => {
        // Closed by the other end meanwhile, or all is over.
        if (streams.get(id) !== stream) return socket?.destroy();
        if (socket === null) {
          streams.delete(id);
          return send(FRAME.close, id);
        }
        attach(id, stream, socket);
        for (const [type, data] of stream.waiting.splice(0)) take(type, id, data);
      });
    }
    const stream = streams.get(id);
    // A connection closed here while the frame was under way.
    if (stream === undefined) return;
    const { socket } = stream;
    if (socket === null && type !== FRAME.close) {
      // Bounded as a socket's data is: the other end sends no more than its room.
      stream.waiting.push([type, data]);
      stream.waited += FRAME_HEAD + data.length;
      if (stream.waited > 4 * RELAY_WINDOW) end();
    } else if (type === FRAME.data) {
      stream.held += data.length;
      if (stream.gotEnd || stream.held > 2 * RELAY_WINDOW) return end();
      socket.write(data, (error) => {
        if (error) return;
        stream.held -= data.length;
        const room = Buffer.alloc(4);
        room.writeUInt32BE(data.length);
        send(FRAME.room, id, room);
      });
    } else if (type === FRAME.room && data.length === 4) {
      stream.room = Math.min(stream.room + data.readUInt32BE(), RELAY_WINDOW);
      if (stream.room > 0 && socket.isPaused()) socket.resume();
    } else if (type === FRAME.end) {
      stream.gotEnd = true;
      socket.end();
    } else if (type === FRAME.close) {
      streams.delete(id);
      socket?.destroy();
    } else end();
  };
  input.on("data", (chunk) => {
    if (over) return;
    parts.push(chunk);
    size += chunk.length;
    while (!over && size >= FRAME_HEAD) {
      if (parts[0].length < FRAME_HEAD) parts = [Buffer.concat(parts)];
      const length = parts[0].readUInt32BE(5);
      if (length > FRAME_DATA_MAX) return end();
      if (size < FRAME_HEAD + length) return;
      const all = parts.length === 1 ? parts[0] : Buffer.concat(parts);
      parts = [all.subarray(FRAME_HEAD + length)];
      size = parts[0].length;
      take(all[0], all.readUInt32BE(1), all.subarray(FRAME_HEAD, FRAME_HEAD + length));
    }
  });
  for (const what of ["end", "close", "error"]) input.on(what, end);
  for (const what of ["close", "error"]) output.on(what, end);
  return {
    open(id, socket) {
      send(FRAME.open, id);
      attach(id, add(id), socket);
    },
    end,
  };
}

/**
 * The helper in the box: connects each connection the starter opens to `port` over the box's loopback, 127.0.0.1 or
 * else ::1. A connection nothing takes is closed. It ends with its input, so with the starter.
 */
export function serviceRelayInBox(port) {
  const opened = (done, [host, ...others] = ["127.0.0.1", "::1"]) => {
    const socket = connect({ host, port, allowHalfOpen: true });
    const failed = () => (others.length > 0 ? opened(done, others) : done(null));
    socket.once("error", failed);
    socket.once("connect", () => {
      socket.off("error", failed);
      done(socket);
    });
  };
  serviceRelay(process.stdin, process.stdout, opened, () => process.exit(0));
}

/**
 * Listens on 127.0.0.1:`port` of the host and forwards each connection through the helper `start` starts in the box (a
 * child process with its input and output as pipes): one for all, started at the first connection, and again at the
 * next one after it ended. Null when the port cannot be had; `close` frees it at once, with every connection.
 */
export function forwardService(port, start) {
  let relay = null;
  let last = 0;
  const run = () => {
    const child = start();
    const mine = serviceRelay(child.stdout, child.stdin, null, () => {
      if (relay === mine) relay = null;
      child.stdin.destroy();
    });
    child.on("error", mine.end);
    return mine;
  };
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    relay ??= run();
    last = (last % 0xffffffff) + 1;
    relay.open(last, socket);
  });
  server.maxConnections = SERVICE_CONNECTIONS_MAX;
  return new Promise((resolve) => {
    server.on("error", () => resolve(null));
    server.listen({ host: "127.0.0.1", port, exclusive: true }, () =>
      resolve({
        close() {
          server.close();
          relay?.end();
        },
      }),
    );
  });
}
