// @ts-check
// The Connections tab's texts write an ellipsis as one character (…), never three dots. This rule reports three dots
// in a string literal (double or single quotes, also a JSX attribute, a literal type or a quoted key), in the text of
// a template literal (head, middle and tail) and in JSX text. A spread (`[...x]`, also inside `${...}`) is code, not
// text, and comments are not texts. The files are the tab's text, model, list, state, map, choice and sheet modules.
const message = "Write an ellipsis as one character (…), not three dots.";

export default {
  files: [
    "client/connections-texts.ts",
    "client/connections-model.ts",
    "client/connections-list.ts",
    "client/connections-state.ts",
    "client/connections-map.ts",
    "client/connections-choice.ts",
    "client/connections-screen.tsx",
    "client/connections-sheet.tsx",
    "client/connections-sheet-view.ts",
    "client/connections-sheet-reads.ts",
  ],
  selectors: [
    "Literal[value=/\\.\\.\\./]",
    "TemplateElement[value.raw=/\\.\\.\\./]",
    "JSXText[value=/\\.\\.\\./]",
  ].map((selector) => ({ selector, message })),
};
