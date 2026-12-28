// @ts-check
// The words of the Claude accounts texts (docs/claude-accounts.md, "Words"): the texts on the page, in the usage
// cards and in notifications say "account", "limit", "check", "share used", "move, switch" and "free again", for
// readers who are not technical. This rule reports, in the eight files that hold those texts, an avoided word in a
// string (double or single quotes), in the text of a template literal (also one with `${...}`) and in the text
// between JSX tags, in any case. A name in `${...}` or elsewhere in the code (the setting `probe`) is no text and
// stays as it is; comments are not texts.
const AVOID = [
  ["account", String.raw`\b(?:profiles?|seats?)\b`],
  ["limit", String.raw`\b(?:quotas?|rate[- ]?limit(?:s|ed)?|throttl\w*)\b`],
  ["check", String.raw`\b(?:prob(?:e|es|ed|ing)|ping(?:s|ed)?|poll(?:s|ed|ing)?)\b`],
  ["share used", String.raw`\butili[sz]ation\b`],
  ["move, switch", String.raw`\b(?:failover|overrid(?:e|es|den))\b`],
  ["free again", String.raw`\b(?:reset window|cooldown)\b`],
];

export default {
  files: [
    "shared/claude-texts.ts",
    "client/claude-account.ts",
    "client/claude-view.ts",
    "client/claude-screen.tsx",
    "client/project-account.tsx",
    "client/order-view.ts",
    "client/order-dialog.tsx",
    "client/overview.tsx",
  ],
  selectors: AVOID.flatMap(([say, words]) =>
    [`Literal[value=/${words}/i]`, `TemplateElement[value.raw=/${words}/i]`, `JSXText[value=/${words}/i]`].map(
      (selector) => ({
        selector,
        message: `Claude accounts texts say "${say}" (docs/claude-accounts.md, Words).`,
      }),
    ),
  ),
};
