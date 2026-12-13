// Reading a request body with a cap (Switchboard's spec #1 "Stage 2: listener", body cap; endpoint check 2). A
// declared length over the cap is refused before a byte is read; an undeclared or understated one
// stops being read as soon as the running count passes the cap. Then checks 6 and 7 of a message or a
// reply: the body is a JSON object with a string `text` of at most `TEXT_CAP` bytes.
import type { IncomingMessage } from "node:http";
import { requestError } from "./texts";

/** The body cap: 16 KB. */
export const BODY_CAP = 16 * 1024;

/** The longest text in a body: a message's or a reply's text and a schedule's prompt, 4096 UTF-8 bytes each. */
export const TEXT_CAP = 4096;

export type Body = { kind: "read"; bytes: Buffer } | { kind: "too-large" };

/** Reads the whole body up to `cap` bytes. Rejects when the client goes away before the end. */
export function readBody(req: IncomingMessage, cap: number = BODY_CAP): Promise<Body> {
  const declared = req.headers["content-length"];
  if (declared !== undefined && !(Number(declared) <= cap)) return Promise.resolve({ kind: "too-large" });
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const stop = () => {
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onFail);
      req.off("close", onClose);
    };
    function onData(chunk: Buffer) {
      size += chunk.length;
      if (size > cap) {
        stop();
        req.pause();
        resolve({ kind: "too-large" });
        return;
      }
      chunks.push(chunk);
    }
    function onEnd() {
      stop();
      resolve({ kind: "read", bytes: Buffer.concat(chunks) });
    }
    function onFail(error: Error) {
      stop();
      reject(error);
    }
    function onClose() {
      stop();
      reject(requestError.clientClosed());
    }
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onFail);
    req.on("close", onClose);
  });
}

/** Check 6, first half: the body is a JSON object, or null. Its fields are left to the route. */
export function parseObject(bytes: Buffer): Record<string, unknown> | null {
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString("utf8"));
  } catch {
    return null;
  }
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/**
 * A message's or a reply's body after checks 6 and 7: its fields, or why it is refused with which status.
 * `textBytes` is the text's size in UTF-8 bytes once the text is a string, for the request's log line.
 */
export type BodyFields =
  | {
      ok: true;
      /** The message's target project name as sent; the route checks it. Never read for a reply. */
      to: unknown;
      text: string;
      textBytes: number;
      /** The message's subject (GLOSSARY "Subject"), null without one; always null for a reply. */
      subject: string | null;
      /** Whether a reply said its work is done; always false for a message. */
      done: boolean;
    }
  | { ok: false; reason: "bad-body"; status: 400; textBytes: null }
  | { ok: false; reason: "text-too-large"; status: 413; textBytes: number };

/**
 * Checks 6 and 7 of `POST /message` and `POST /reply`: a JSON object with a string `text`; for a message, a
 * `subject` that is a string when given; for a reply, a `done` that is `true` or `false` when given; then
 * the text at most `TEXT_CAP` UTF-8 bytes.
 */
export function bodyFields(route: "message" | "reply", bytes: Buffer): BodyFields {
  const bad = { ok: false, reason: "bad-body", status: 400, textBytes: null } as const;
  const fields = parseObject(bytes);
  if (fields === null || typeof fields.text !== "string") return bad;
  if (route === "reply" && fields.done !== undefined && typeof fields.done !== "boolean") return bad;
  if (route === "message" && fields.subject !== undefined && typeof fields.subject !== "string") return bad;
  const text = fields.text;
  const textBytes = Buffer.byteLength(text, "utf8");
  if (textBytes > TEXT_CAP) return { ok: false, reason: "text-too-large", status: 413, textBytes };
  return {
    ok: true,
    to: route === "message" ? fields.to : undefined,
    text,
    textBytes,
    subject: route === "message" && typeof fields.subject === "string" ? fields.subject : null,
    done: route === "reply" && fields.done === true,
  };
}
