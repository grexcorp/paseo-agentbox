// Text from outside the plugin (an agent's answer, a model name or a folder path Paseo gives, an address from a
// settings document) read at a cost linear in its length, and bounded before more is done with it. No regex here:
// a regex anchored only at its end, such as `/\s+$/`, tries every start position and reads to the end from each,
// which is quadratic on a long run of the characters it takes (docs/classes/more-than-linear-work.md;
// `test/regex-source.test.ts` fails on that shape).

/** ASCII whitespace: space, tab, line feed, vertical tab, form feed and carriage return; what `\s` takes in ASCII. */
function isAsciiSpace(code: number): boolean {
  return code === 0x20 || (code >= 0x09 && code <= 0x0d);
}

/** `text` without the ASCII whitespace at its start and end; every other character, invisible or not, stays. */
export function trimAscii(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && isAsciiSpace(text.charCodeAt(start))) start++;
  while (end > start && isAsciiSpace(text.charCodeAt(end - 1))) end--;
  return start === 0 && end === text.length ? text : text.slice(start, end);
}

/** `text` without every `char` (one UTF-16 code unit) at its end. */
export function withoutTrailing(text: string, char: string): string {
  if (char.length !== 1) throw new Error("withoutTrailing takes one character");
  let end = text.length;
  while (end > 0 && text[end - 1] === char) end--;
  return end === text.length ? text : text.slice(0, end);
}

/**
 * `text` cut to at most `max` UTF-16 code units, without half a character at the cut: a surrogate pair the cut
 * would split is left out whole. Shorter text stays as it is.
 */
export function boundText(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}
