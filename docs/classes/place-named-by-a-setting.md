# A place named by a setting

A setting names an address or a file of the host, every connected app can change it, and what no app may read goes there
or comes from there.

**How it is handled:**

The rule and the table of all such settings stand in one place, [Security](../security.md#settings-that-name-an-address-or-a-file).
The client ID and secret stored in the app count only for the Infisical they were entered for (`server/credential-store.ts`).
Of a file the user manages only content of the form of a client ID or secret is sent.
Of the proxy's CA file a box gets the certificates in it, written anew, never the file (`server/ca-file.ts`).
A new setting is classed by the test, also one inside another and one of a new settings document: it stands in the table
with what goes there, or in the test's list of those that name no such place.

**Covered by:**

- S9
- B29
- S14 (`test/settings-places.tree.test.ts`)
