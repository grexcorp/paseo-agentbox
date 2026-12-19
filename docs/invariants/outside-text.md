# Text from outside

Code: `shared/outside-text.ts`

Text the plugin gets from outside (an agent's answer, a model name or a folder from Paseo, an address from a
settings document) is trimmed and bounded by one module, `shared/outside-text.ts`, at a cost linear in its length.
Where a part reads it is in that part's invariants (SR9, C10, B6); lists from outside are SN7 and SN8, and for the
views of the Connections tab N1, N4, N10 and N11.

### OT1

`trimAscii` takes exactly the ASCII whitespace `\s` takes at both ends, `withoutTrailing` every given character at the
end, and `boundText` cuts text to its bound without half a character; each is linear up to a million characters.

**Test:**

- "trimAscii takes exactly the ASCII whitespace `\s` takes at both ends, and nothing else"
- "withoutTrailing takes every given character at the end, and only there"
- "boundText keeps text up to its bound as it is, and cuts longer text to its start without half a character" (each
  against the regex it replaces) and "the helpers are linear: up to 1e6 characters of what each takes, between two
  words, alone and before the first word" in `test/outside-text.test.ts`

### OT2

No regex in the shipped code or the scripts has an alternative that ends at `$`, does not start at `^` and has a
quantifier without an upper bound, or a run of `.` directly before a run of whitespace (each with a quantifier without
an upper bound, inside a group too): the two shapes that try every start position or every split of a run of characters.
Nor does one cost more than linear time on a run of a piece it repeats, such as `/ +y/` or `/(\d+)([smhd])/g`: the check
runs each pattern with its flags on texts grown to 20,000 characters within a budget, each a run of one piece (the
sample of an atom with a quantifier without an upper bound, or a character another atom takes that it takes too) after a
sample of the atoms before it, then nothing, a NUL or a line break; slow text of another kind (pieces mixed, other
characters, another prefix or end) it does not find.
A source check reads each regex literal and each pattern given to `RegExp` as a string, template or `String.raw`, as the
compiler parses the code, with a name declared once in the file as such a `const` and each substitution read as its
value, and fails on a `RegExp` built from anything else, a substitution or its flags it cannot read too; what it does
not read is in its comment.

**Test:**

- "no regex in the shipped code or the scripts has either backtracking shape or costs more than linear time on a run of
  a piece it repeats", with its self-tests "the regex check finds each shape, inside a group, a string or a template
  too, and passes the linear ones" and "the cost check finds a regex that costs more than linear time on a run it
  repeats, anchored at $ or not, before or after another atom, and passes the linear ones"
  (`test/regex-source.test.ts`); the Infisical client's cuts, made without a regex, in `test/infisical-client.test.ts`
