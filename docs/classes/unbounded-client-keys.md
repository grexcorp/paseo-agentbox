# Bookkeeping keyed by client input without a bound

**How it is handled:**

What the daemon keeps per value a request names has a hard cap, enforced where an entry is added and where it changes,
not only when it is read: the box jobs keep those under way (at most `BOX_JOB_LIMIT`) and at most `BOX_JOBS_KEPT`
finished ones, the oldest dropped first (`trim` in `server/box-actions.ts`).
Per-project state in `server/sessions.ts` is made only by launches; the status and revoke calls read it without making
any.
The same holds for what a connected app keeps in a settings document per value it names: the Boxes tab's groups hold
at most `MAX_GROUPS` groups and `MAX_MEMBERSHIPS` memberships, checked where one is added (`canAddGroup` and
`canMoveKey` in `shared/box-groups.ts`, which the dialogs ask too) and by the document's schema, a device keeps at
most `MAX_COLLAPSED` folded sections, the oldest dropped first (`setCollapsed` in `client/collapsed.ts`), and both
settings documents keep their own lists and own Claude accounts for at most `MAX_PROJECTS` projects (one schema,
`projectRecord` in `shared/settings.ts`), checked where a project is added (`canAddProject`, asked by `setAssignment`
and `setProjectAccount`) and by the schema; the list of Claude accounts holds at most `MAX_ACCOUNTS`, checked where
one is added (`canAddAccount`, asked by `addAccount` in `shared/claude-settings.ts` and by the screen) and by the
schema.
The messages document (`shared/switchboard/settings.ts`) keeps its records by project with the same schema and refuses
the whole document past any of its caps; leniency is never around a cap.
A cap must stop the work, not only the result: a schema checks it before any item is read (`cappedArray`,
`cappedRecord`, and `cappedListIn` for a list inside an entry read leniently, all in `shared/capped.ts`), so a
document past it costs no parsing, refinement or comparison per item, and checks across items (each name once) take
one pass with a set.
The settings documents cap their lists and records only this way, and the lint rule `invariant/sb2-r1-caps`
([lint-rules/sb2-r1-caps.mjs](../../lint-rules/sb2-r1-caps.mjs)) reports a list, record or cap written there by hand
in the usual forms (`z.array`, `.array()`, `z.record`, `z.custom`, `z.map`, `z.set`, `z.tuple`,
`z.preprocess`, `.check`, a refinement that counts).
The bound before the work also holds for text and lists from Paseo and Infisical, which no schema caps: text through
one module (`shared/outside-text.ts`), checked by a source check of every regex (`test/regex-source.test.ts`), and
lists looked up through a map made once; [more-than-linear-work.md](more-than-linear-work.md) says how, and what is still open.
The messages' serial queue (`createSerialQueue` in `server/switchboard/serial.ts`), keyed by agent and by project,
drops a key once its work is done, also after a failure.
The paired hosts and their offers, which a connected app names, are at most `MAX_HOSTS`, checked where one is added and
when the file is read (`server/switchboard/host-keys.ts`).

**Covered by:**

- B20 (`test/boxes-interface.test.ts`)
- G1-G4 (`test/box-groups.test.ts`)
- R1, R2 and "a huge groups document is refused at the cost of listing its keys: 20k groups, 100k memberships, 200k
  collapsed sections" in `test/caps.test.ts`
- SB2 (`test/sb-settings.test.ts`)
- "serial queue: for any keys and outcomes, each key's work runs in order without overlap, and once all is done no key
  is left" and the two examples beside it (`test/sb-serial.test.ts`)
- the lint rule `invariant/sb2-r1-caps` ([lint-rules/sb2-r1-caps.mjs](../../lint-rules/sb2-r1-caps.mjs)), run by
  `npm run lint`
- SH3 (`test/sb-host-keys.test.ts`)
