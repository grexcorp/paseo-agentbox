# Domain docs

This repo keeps no `GLOSSARY.md` and no `docs/adr/` (AGENTS.md): each term and each decision, with its reason,
stands in the doc of its topic.

## Before exploring, read these

- The "Read first" list in AGENTS.md.
- The doc under `docs/` that covers the area you work in; coding standards are in CONTRIBUTING.md, and the bug
  classes in `docs/classes/`, one file per class, listed in CONTRIBUTING.md.

## When a skill wants a glossary entry or an ADR

Write the term or the decision (also a rejected idea, with its reason) into the doc of its topic instead. Never
create `GLOSSARY.md`, `GLOSSARY-MAP.md` or `docs/adr/`.

## Use the docs' vocabulary

When your output names a domain concept (issue title, proposal, hypothesis, test name), use the term the docs use.
Don't drift to synonyms.

## Flag conflicts with a recorded decision

If your output contradicts a decision in the docs, say so explicitly with the doc and its reason instead of
silently overriding it.
