// @ts-check
// The Connections page's texts write an ellipsis as one character (…), never three dots. This rule reports three dots
// in a string literal (double or single quotes, also a JSX attribute, a literal type or a quoted key), in the text of
// a template literal (head, middle and tail) and in JSX text. A spread (`[...x]`, also inside `${...}`) is code, not
// text, and comments are not texts. The files are the page's own, each named client/connections-*.
const message = "Write an ellipsis as one character (…), not three dots.";

export default {
  files: ["client/connections-*.{ts,tsx}"],
  selectors: ["Literal[value=/\\.\\.\\./]", "TemplateElement[value.raw=/\\.\\.\\./]", "JSXText[value=/\\.\\.\\./]"].map(
    (selector) => ({ selector, message }),
  ),
};
