# Secrets in messages (errors, logs, RPC answers)

**How it is handled:**

Errors are built in one place (`toError` in `server/infisical.ts`), which removes secrets before shortening.
A log line describes an error through `server/log-text.ts`: `failure` gives its code or class name, never its
message; `infisicalFailure` gives an error from Infisical as the text `toError` left of it.
Why a Podman run failed is read from its output in one place, `server/podman-exit.ts`, which logs no output of the
host's own Containerfile and of a box, and takes what looks like a secret out of the rest (LG4).
The type holds it: the sink and the `log` of every part take only a `LogText`, which only `server/log-text.ts` makes,
so a message, a request or a response object placed in a log line without one of its builders fails the typecheck.
An RPC's error reaches the client only as an `RpcError` (`server/stop.ts`), whose text is a `LogText`: every RPC is
registered through `PluginHost.handle`, which passes an `RpcError` on, answers an error of Infisical with the text
`infisicalFailure` gives it, and answers anything else a handler throws with the fixed text `RPC_FAILED` and a log line
of its code or class name (`rpcFailedText`), never its message.
The plugin's own errors whose text the app shows (`VaultUnavailableError`, `ProxyError`, the credential files' and the
untrusted record's errors) are `RpcError`s, their texts built with the builders. An error field of an answer (the
catalog's error, a session's last error, the proxy CA's error, a connection test step's detail) is a `LogText`:
`shared/rpc.ts` declares it so for the daemon's handler (the app reads a string), and `errorText` in `server/stop.ts`
gives an error as such a field shows it: an `RpcError`'s text, an Infisical error's as `infisicalFailure` gives it,
anything else as `failure` does.
The host holds the same on the other two ways to Paseo: what a hook handler (`PluginHost.addHook`) or a usage read
(`discover`, `fetch` of `PluginHost.registerUsageSource`) throws reaches Paseo only with a text `shownText` gives (an
`RpcError`, among them `PluginLateLaunchError`, an error of Infisical, a `DeadlineError`); anything else becomes a
fixed text (`HOOK_LAUNCH_FAILED` for a launch hook, `RPC_FAILED` otherwise) and a log line of the hook's or the
read's name and the error's code or class name (`rpcFailedText`). `shownText` is the one place that decides it for
all three ways. A launch hook in block mode refuses the start on purpose with an `RpcError` of `Agentbox: ` and
`errorText` of what failed, and a usage read of an account no longer listed names it through `outside`.
The Switchboard part describes an error in a log line only through `failureOf` in `server/switchboard/texts.ts` (that `failure`): its
code or class name, never its message, and it never throws, so a log line built in a catch handler cannot raise a new
error with any text.
A failure of Paseo's CLI, whose output can repeat an argument such as a prompt, is made of fixed words, codes and
Paseo's error code of a fixed shape, never its output (`outcome` in `server/paseo-cli.ts`).
Switchboard's *Error text outside texts.ts* is the same class for the part: its errors are built only in
`server/switchboard/texts.ts`, every error it raises by a factory there (an RPC's on purpose an `RpcError` of
`rpcError`), and nowhere in the part is an error's `message` or `stack` read or a literal thrown (SC5, a source check
read as the compiler parses the code). The host now filters a hook of the part (`agent.open.before`) too, so a
literal it throws no longer reaches Paseo; the ban stays for the part's own rule that its texts live in `texts.ts`.
The private keys of paired hosts are held by `server/switchboard/host-keys.ts` alone, which hands out signatures and
public keys, never a private one (SH1).
Its log lines are built in `texts.ts` too; the type holds only that each is a `LogText` made by the builders, not
where it is built.

**Covered by:**

- LG4
- S6 (session model and the tests listed under it, the RPC path and the error fields of answers among them)
- SB5 (`test/sb-texts.test.ts`)
- PC6 (`test/sb-paseo-cli.test.ts`)
- SC5 (`test/sb-rules.test.ts`)
- SH1 (`test/sb-host-keys.test.ts`)
