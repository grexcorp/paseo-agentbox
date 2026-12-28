# Messages between hosts

Code: `server/switchboard/host-keys.ts`, `host-letters.ts`, `key-folder.ts` (`readHosts`, `writeHosts`)

The keys two paired hosts sign with, and the letters they sign.
Nothing uses them yet: no route takes a letter, no call sends one and no screen pairs hosts.
Tests in `test/sb-host-keys.test.ts`, `test/sb-host-letters.test.ts` and, over random sequences of events,
`test/sb-hosts.model.test.ts`, on the helper `test/switchboard/hosts.ts`.

### SH1

Each pairing has an Ed25519 key pair of its own on each host, made there from 32 random bytes.
The private half is in `switchboard/hosts.json` and in memory, nowhere else: `HostKeys` hands out public keys and
signatures, and no log line, error, answer, JSON or inspected value shows a private one.

**Test:**

- "opening makes no file; the first offer makes hosts.json, 0600 in a folder of 0700, with a key of its own per pairing
  and host"
- "a private key shows in nothing the keys hand out, log, turn into text or refuse with; only hosts.json holds it"

### SH2

`hosts.json` is one file written whole and moved into place once, so after a cut at any point it holds the entries from
before the change or after it, never a mix.
A file cut short, with a field not known or a value of another form, with a pairing or a host twice, past its limits, or
not this user's alone is refused and left as it is: then there are no `HostKeys`, so nothing is signed, taken or
written, and the other keys of the folder (SK3) stay in use.
What a cut write left beside the file is removed at the next start, as it holds private keys.

**Test:**

- "a hosts.json cut short anywhere, or not as the part writes it, is refused and left as it is"
- "a hosts.json that is a link, open to others or another user's is refused; the messages' own keys stay usable"
- "the copy a write cut off left beside hosts.json, which holds private keys, is gone after the next start"
- "the longest entries the part takes can be read back: the file's limit holds them all"
- "SH2, SH3, SH4: after any offers, pairings, unpairs, restarts, cut writes and half files, each host holds what its
  file holds, and a letter is read exactly where both hosts are paired with each other's keys"
  (`test/sb-hosts.model.test.ts`)

### SH3

A pairing starts with an offer: this host's key, stored at once, so a restart does not end it, and good for
`OFFER_LIFETIME_MS` (10 minutes); asked for again meanwhile, it answers the same public key.
An offer that ran out counts as none at once and leaves the file with the next change.
The other host's key is taken only on a living offer; the same key a second time changes nothing, another key or a host
paired under another number is refused as already paired.
An unpair deletes the keys of whatever the file holds under that pairing, also of an offer that ran out, and a
`HostLink` taken before signs and checks nothing from then on.
Paired hosts and living offers together are at most `MAX_HOSTS` (20).
Changes run one after another, each after its `KeyCheck` at its turn (SK7); one that is refused or fails leaves the file
and the entries held as they were, and once the stop is over nothing is written (P3).

**Test:**

- "an offer answers the same key while it lives, also after a restart, and is gone after 10 minutes"
- "the same key a second time changes nothing; another key, or the same host under another number, is already paired"
- "what the app shows of a pairing is its state, both public keys, both host IDs, name, address, service and time"
- "an unpair deletes the keys from the file at once, and a paired host taken before signs and checks nothing any more"
- "an unpair deletes the key of an offer that ran out from the file too, after its check, and a clock set back does not
  bring it back"
- "at most … hosts are paired and offered together; offers that ran out make room"
- "a host that cannot be stored is refused and nothing changes: a value malformed, too long or missing, a field more,
  the host itself"
- "changes run one after another, each asking its check at its turn; a refused check or a failed write changes nothing"
- "P3: once the stop is over, the hosts' keys create or change no file, and the ones held stay"
- the random test named under SH2

### SH4

A request counts as the paired host's only when that host signed exactly these bytes, for this host, in this pairing and
for this purpose (`hello` or `letter`).
The signature covers one line of JSON (the form's name, the purpose, the pairing, the host it is from, the host it is
for, and for an answer the digest of its request) and then the body as sent; the line holds no line break of its own, so
no two requests share their signed bytes.
A body has one byte form: signed or not, it is refused unless it is exactly what the module would build of its fields.
A request without a valid signature says so apart from one the paired host signed but this version can't read
(`version`, `malformed`), so only the second kind may count against that host.
The byte form is a contract between hosts of different plugin versions, held by fixed vectors made with OpenSSL.

**Test:**

- "the file, the bytes and the signatures of a hello, a message, a reply and their answers are the fixed vectors"
- "a hello, a message and a reply arrive with the fields they were sent with"
- "one bit changed anywhere in the body or the signature is not from the paired host"
- "a letter is valid for its one receiver, sender, pairing and purpose only"
- "a body signed by the paired host is still refused when it has a field more, one less, one twice, another order or
  form"
- "a signed request of another version says so, whatever else it holds"
- "a body that is too large, no JSON object or names no pairing known here is refused before any signature is checked"
- the random test named under SH2

### SH5

Only the fields listed in `server/switchboard/host-letters.ts` leave for another host, and only that module builds them:
a `hello` holds version, pairing and a random value; a message version, kind, pairing, one-time word, letter number,
thread number, both project IDs, subject and text; a reply the same up to the thread number, then its number, `done` and
its text; an answer a one-time word or one of the fixed results, and its signature.
A field more, or a value out of its bounds, is not sent. No name, address, agent ID or path is among them.

**Test:**

- "SH5: a request and an answer hold exactly the fields allowed to leave for another host, and no more can be put in"
- "the longest letter fits its limit, and the longest answer its own"

### SH6

What the paired host did not sign as the answer to this very request is no answer of it: an error page, an answer to
another request or by another host, a changed or longer one all read as null, which means not known, never a refusal
and never an arrival.

**Test:**

- "an answer counts only when the paired host signed it for this very request; anything else is unknown, never a refusal"
