# Assignment combinations that end in two services on one host

**How it is handled:**

`expandEntries` leaves clashing bundle members out.
No change the picker applies to the saved list adds a single entry that clashes with a service the list uses:
`setSingleService` leaves the list as it is then, and the picker says why.
A list written into the settings document by other means can still hold two clashing single entries; the project's
launches then fail and the panel names the clash.

**Covered by:**

- A1, A3, A4, A4-stale (property tests, `test/assignment.properties.test.ts`)
