// @ts-check
// The Boxes tab's texts write an ellipsis as one character (…), never three dots. This rule reports three dots in a
// string literal (double or single quotes, also a JSX attribute, a literal type or a quoted key), in the text of a
// template literal (head, middle and tail) and in JSX text. A spread (`[...x]`, also inside `${...}`) is code, not
// text, and comments are not texts. The files are the tab's text, view, group dialog and screen modules, with those of its
// actions and of a project's sheet.
const message = "Write an ellipsis as one character (…), not three dots.";

export default {
  files: [
    "client/boxes-texts.ts",
    "client/boxes-view.ts",
    "client/box-groups-dialogs.ts",
    "client/boxes-screen.tsx",
    "client/box-work.tsx",
    "client/project-messages.tsx",
    "client/project-sheet-view.ts",
    "client/project-sheet.tsx",
  ],
  selectors: ["Literal[value=/\\.\\.\\./]", "TemplateElement[value.raw=/\\.\\.\\./]", "JSXText[value=/\\.\\.\\./]"].map(
    (selector) => ({ selector, message }),
  ),
};
