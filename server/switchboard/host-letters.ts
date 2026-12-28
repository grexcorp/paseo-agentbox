// What a host and one paired with it send each other: the call `hello`, the letter (a message or a reply) and the
// answer to either. This module alone builds and reads them, from the fixed fields below and no others, so what may
// leave this process for another host is what stands here (invariant SH5). No network: the bytes go out and come in
// elsewhere.
//
// Each has one byte form: JSON without spaces, its fields in the order given here. A body that is not exactly the bytes
// this module would build of its fields (a field more, one twice, another order) is refused, also with a valid
// signature. The signature of a request goes beside its body (`X-Switchboard-Signature`), an answer's in it.
import { z } from "zod";
import { REPLY_LIMIT } from "../../shared/switchboard/rpc";
import { parseObject, TEXT_CAP } from "./body";
import { HEX_16, type HostLink } from "./host-keys";
import { hostError, SUBJECT_LIMIT } from "./texts";

/** The largest body of a request: a text of `TEXT_CAP` bytes at its longest in JSON, and the other fields. */
export const LETTER_CAP = 32 * 1024;
/** The largest answer. */
export const ANSWER_CAP = 1024;

/** The version of the fields; a letter of another one is answered `version`. */
const VERSION = 1;

const number = z.string().regex(HEX_16);
/** A Paseo project ID, of whatever form Paseo gives it. */
const projectId = z.string().min(1).max(200);
const text = z
  .string()
  .max(TEXT_CAP)
  .refine((value) => Buffer.byteLength(value, "utf8") <= TEXT_CAP);
/** At most `SUBJECT_LIMIT` characters (code points, each at most two units). */
const subject = z
  .string()
  .max(2 * SUBJECT_LIMIT)
  .refine((value) => [...value].length <= SUBJECT_LIMIT);

const helloSchema = z.strictObject({
  v: z.literal(VERSION),
  pairing: number,
  /** New in each call, so an answer to one is none to another. */
  random: number,
});

const LETTER_HEAD = {
  pairing: number,
  /** The one-time word the receiver gave out. */
  once: number,
  /** The letter's own number: the same for the same letter sent again. */
  letter: number,
  thread: number,
};
const letterSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    v: z.literal(VERSION),
    kind: z.literal("message"),
    ...LETTER_HEAD,
    fromProject: projectId,
    toProject: projectId,
    subject: subject.nullable(),
    text,
  }),
  z.strictObject({
    v: z.literal(VERSION),
    kind: z.literal("reply"),
    ...LETTER_HEAD,
    number: z.number().int().min(1).max(REPLY_LIMIT),
    done: z.boolean(),
    text,
  }),
]);

export type Hello = z.output<typeof helloSchema>;
export type Letter = z.output<typeof letterSchema>;

/** What a host answers to a letter. */
export const LETTER_RESULTS = [
  "accepted",
  "working",
  "unclear",
  "not-allowed",
  "too-many",
  "not-ready",
  "unknown-once",
  "version",
  "failed",
] as const;
/** What a host answers to a `hello` it gives no one-time word for. */
export const HELLO_REFUSALS = ["too-many", "not-ready", "version", "failed"] as const;

const helloAnswerSchema = z.union([
  z.strictObject({ once: number }),
  z.strictObject({ result: z.enum(HELLO_REFUSALS) }),
]);
const letterAnswerSchema = z.strictObject({ result: z.enum(LETTER_RESULTS) });

export type HelloAnswer = z.output<typeof helloAnswerSchema>;
export type LetterAnswer = z.output<typeof letterAnswerSchema>;

/** The bytes of `value`, which must have exactly the fields of `schema`; anything else is never sent. */
function bytesOf(schema: z.ZodType, value: unknown): Buffer {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw hostError.notSendable();
  return Buffer.from(JSON.stringify(parsed.data), "utf8");
}

/** The fields of `body` when it is exactly the bytes `bytesOf` builds of them, else null. */
function fieldsOf<S extends z.ZodType>(schema: S, body: Buffer): z.output<S> | null {
  const parsed = schema.safeParse(parseObject(body));
  return parsed.success && Buffer.from(JSON.stringify(parsed.data), "utf8").equals(body) ? parsed.data : null;
}

// ---- Requests ----

/** A signed request: the body to send, its signature, and what its answer is checked with. */
export interface Signed {
  readonly link: HostLink;
  readonly body: Buffer;
  readonly signature: string;
  readonly digest: string;
}

/** The fields the caller gives: the version and the pairing are the link's. */
type Given<Fields> = Fields extends unknown ? Omit<Fields, "v" | "pairing"> : never;

function signed(link: HostLink, purpose: "hello" | "letter", body: Buffer): Signed {
  return { link, body, ...link.sign(purpose, body) };
}

/** The call that asks the paired host whether it is there. */
export const signedHello = (link: HostLink, given: Given<Hello>): Signed =>
  signed(link, "hello", bytesOf(helloSchema, { ...given, v: VERSION, pairing: link.pairing }));

/** A message or a reply to the paired host. */
export const signedLetter = (link: HostLink, given: Given<Letter>): Signed =>
  signed(link, "letter", bytesOf(letterSchema, { ...given, v: VERSION, pairing: link.pairing }));

/**
 * A request as received. `unsigned`: nothing says it is from a paired host, so it gets no signed answer and counts
 * against no host. The others are signed by the host of `link` for this one: `refused` when its version is not known
 * here or its body is not one this module builds, else `read` with its fields.
 */
export type Received<Fields> =
  | { state: "unsigned"; reason: "too-large" | "no-pairing" | "signature" }
  | { state: "refused"; reason: "version" | "malformed"; link: HostLink; digest: string }
  | { state: "read"; fields: Fields; link: HostLink; digest: string };

function received<S extends z.ZodType>(
  schema: S,
  purpose: "hello" | "letter",
  linkOf: (pairing: string) => HostLink | null,
  body: Buffer,
  signature: unknown,
): Received<z.output<S>> {
  if (body.length > LETTER_CAP) return { state: "unsigned", reason: "too-large" };
  // Read before the signature is checked, only to find the key it is checked with.
  const claimed = parseObject(body);
  const link = typeof claimed?.pairing === "string" ? linkOf(claimed.pairing) : null;
  if (link === null) return { state: "unsigned", reason: "no-pairing" };
  const digest = link.check(purpose, body, signature);
  if (digest === null) return { state: "unsigned", reason: "signature" };
  if (Number.isInteger(claimed?.v) && claimed?.v !== VERSION)
    return { state: "refused", reason: "version", link, digest };
  const fields = fieldsOf(schema, body);
  return fields === null
    ? { state: "refused", reason: "malformed", link, digest }
    : { state: "read", fields, link, digest };
}

/** Reads a `hello` with the signature sent beside it; `linkOf` finds the paired host (`HostKeys.link`). */
export const readHello = (
  linkOf: (pairing: string) => HostLink | null,
  body: Buffer,
  signature: unknown,
): Received<Hello> => received(helloSchema, "hello", linkOf, body, signature);

/** Reads a letter with the signature sent beside it; `linkOf` finds the paired host (`HostKeys.link`). */
export const readLetter = (
  linkOf: (pairing: string) => HostLink | null,
  body: Buffer,
  signature: unknown,
): Received<Letter> => received(letterSchema, "letter", linkOf, body, signature);

// ---- Answers ----

/** The request an answer is for, as `readHello` or `readLetter` gave it. */
type Answered = Pick<Signed, "link" | "digest">;

function answerBytes(schema: z.ZodType, { link, digest }: Answered, answer: unknown): Buffer {
  const content = bytesOf(schema, answer);
  const { signature } = link.sign("answer", content, digest);
  return Buffer.from(JSON.stringify({ ...parseObject(content), signature }), "utf8");
}

/**
 * The answer in `body` when the paired host signed it for this very request, else null: then it is not known what the
 * other host did, which is neither a refusal nor an arrival.
 */
function answerIn<S extends z.ZodType>(schema: S, request: Signed, body: Buffer): z.output<S> | null {
  if (body.length > ANSWER_CAP) return null;
  const { signature, ...content } = parseObject(body) ?? {};
  const bytes = Buffer.from(JSON.stringify(content), "utf8");
  if (request.link.check("answer", bytes, signature, request.digest) === null) return null;
  if (!Buffer.from(JSON.stringify({ ...content, signature }), "utf8").equals(body)) return null;
  return fieldsOf(schema, bytes);
}

/** The body that answers a `hello`: a one-time word, or why there is none. */
export const helloAnswer = (request: Answered, answer: HelloAnswer): Buffer =>
  answerBytes(helloAnswerSchema, request, answer);

/** The body that answers a letter. */
export const letterAnswer = (request: Answered, answer: LetterAnswer): Buffer =>
  answerBytes(letterAnswerSchema, request, answer);

/** What the other host answered to the `hello` `request`; null when `body` is no answer of it to this request. */
export const readHelloAnswer = (request: Signed, body: Buffer): HelloAnswer | null =>
  answerIn(helloAnswerSchema, request, body);

/** What the other host answered to the letter `request`; null when `body` is no answer of it to this request. */
export const readLetterAnswer = (request: Signed, body: Buffer): LetterAnswer | null =>
  answerIn(letterAnswerSchema, request, body);
