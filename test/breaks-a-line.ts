/**
 * What must not be on one line, spelled out rather than by Unicode property: the control characters (Cc),
 * the line and paragraph separators (Zl, Zp) and the bidi controls (Bidi_Control). The tests of the one-line rule
 * (`test/one-line.test.ts`) and of the log text builders (`test/log-text.test.ts`) check their results against it.
 */
export const BREAKS_A_LINE = /[\u0000-\u001F\u007F-\u009F\u2028\u2029\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
