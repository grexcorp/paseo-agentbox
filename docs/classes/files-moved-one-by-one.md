# Files that belong together, moved into place one after another, so an end of the process between them leaves a mixed set

**How it is handled:**

`DataFolder.writeTogether` cannot make files land at once, so whoever reads such files checks a fingerprint written
with them and refuses a set that does not match: the credential pair against `credentials/fingerprint` (`read` in
`server/credential-store.ts`; when it is written and removed is in P4), the CA against the fingerprint in its record
(`load` in `server/proxy-ca.ts`; the record of a changed CA also names the one before, so when only its file did not
land, the one before stays in use and the change is told), the Switchboard part's secret and token hash against `switchboard/fingerprint`
(`SwitchboardKeys.open` in `server/switchboard/keys.ts`).
A refused set stays refused at every start, so what it says names what to do and promises no start: the credential
pair "store them again" (P4), the Switchboard keys "until they are stored again", with what to do in
`docs/reference.md` (SC3).
What can lie in one file does, and then needs no fingerprint: for each pairing, this host's own private key and the
other host's public key and address in `switchboard/hosts.json`, written whole in one move (`KeyFolder.writeHosts`, SH2).

**Covered by:**

- P4 (`test/credentials.test.ts`)
- "a CA file its record does not describe is not used after a restart", "a changed CA whose record cannot be written
  leaves the file launches use as it was", "a changed CA whose record cannot be moved into place leaves the file launches
  use as it was", "a changed CA whose file could not be moved into place is still told as changed after a restart", "a
  changed CA whose file did not land beside its record is told as changed after a restart, also when the record from
  before could not be brought back or the process ended in between" in
  `test/proxy-ca.test.ts`
- SK3 (`test/sb-keys.test.ts`)
- SC3 (`test/sb-core.test.ts`)
- SH2 (`test/sb-host-keys.test.ts`)
