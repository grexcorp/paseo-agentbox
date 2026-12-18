# Secrets in messages (errors, logs, RPC answers)

**How it is handled:**

Errors are built in one place (`toError` in `server/infisical.ts`), which removes secrets before shortening.
A log line describes an error through `server/log-text.ts`: `failure` gives its code or class name, never its
message; `infisicalFailure` gives an error from Infisical as the text `toError` left of it.
The type holds it: the sink and the `log` of every part take only a `LogText`, which only `server/log-text.ts` makes,
so a message, a request or a response object placed in a log line without one of its builders fails the typecheck.
The Switchboard part describes an error in a log line only through `failureOf` in `server/switchboard/texts.ts` (that `failure`): its
code or class name, never its message, and it never throws, so a log line built in a catch handler cannot raise a new
error with any text.
A failure of Paseo's CLI, whose output can repeat an argument such as a prompt, is made of fixed words, codes and
Paseo's error code of a fixed shape, never its output (`outcome` in `server/paseo-cli.ts`).
Switchboard's *Error text outside texts.ts* is the same class for the part: its errors are built only in
`server/switchboard/texts.ts`, every error it raises by a factory there, and nowhere in the part is an error's
`message` or `stack` read or a literal thrown (SC5, a source check read as the compiler parses the code).
Its log lines are built in `texts.ts` too; the type holds only that each is a `LogText` made by the builders, not
where it is built.

**Covered by:**

- S6 (session model and the tests listed under it)
- SB5 (`test/sb-texts.test.ts`)
- PC6 (`test/sb-paseo-cli.test.ts`)
- SC5 (`test/sb-rules.test.ts`)
