# Triage Labels

The skills speak in terms of five canonical triage roles. This file maps those roles to the actual label strings used in this repo's issue tracker.

| Label in mattpocock/skills | Label in our tracker | Meaning                                  |
| -------------------------- | -------------------- | ---------------------------------------- |
| `needs-triage`             | `needs-triage`       | Maintainer needs to evaluate this issue  |
| `needs-info`               | `needs-info`         | Waiting on reporter for more information |
| `ready-for-agent`          | `ready-for-agent`    | Fully specified, ready for an AFK agent  |
| `ready-for-human`          | `ready-for-human`    | Requires human implementation            |
| `wontfix`                  | `wontfix`            | Will not be actioned                     |

When a skill mentions a role (e.g. "apply the AFK-ready triage label"), use the corresponding label string from this table.

Edit the "Label in our tracker" column to match whatever vocabulary you actually use.

With the local markdown tracker ([issue-tracker.md](issue-tracker.md)), the label string is written as the `Status:` line of the ticket file.

## Triage with the owner

- Ask in the user's words: describe who reaches the case and how (which click, which message, which setup), and ask
  whether that path should exist at all. A question names the visible behavior, never an internal state or code name.
- End every triage with the exact next command: `/to-spec <path>`, `/implement <path>`, or "nothing, wontfix".
- A rejected ticket stays in place with `Status: wontfix`; there is no `.out-of-scope/` folder.
