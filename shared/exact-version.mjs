/*
 * Exact versions and their order: the one rule of `setup.sh update` (box-mode/plugin-version.mjs) and of the setup
 * checklist, which says when the host's files are older than the plugin. Plain JavaScript without imports: setup.sh
 * copies it into LIB beside box mode's files, so node runs it as it is.
 */
const NUMBER = "(?:0|[1-9]\\d{0,8})";
const WORD = `(?:${NUMBER}|\\d*[A-Za-z-][0-9A-Za-z-]*)`;
const VERSION = new RegExp(`^(${NUMBER})\\.(${NUMBER})\\.(${NUMBER})(?:-(${WORD}(?:\\.${WORD})*))?$`);

/** `value` when it is one exact version (semver, without build metadata), else undefined. */
export function exactVersion(value) {
  return typeof value === "string" && value.length <= 64 && VERSION.test(value) ? value : undefined;
}

/** Below 0 when the exact version `a` is older than `b`, 0 when equal, above 0 when newer (semver's precedence). */
export function compareExact(a, b) {
  const [x, y] = [a, b].map((version) => {
    const match = VERSION.exec(version);
    if (!match) throw new Error("not a version");
    return { numbers: match.slice(1, 4).map(Number), words: match[4]?.split(".") ?? [] };
  });
  for (let i = 0; i < 3; i++) if (x.numbers[i] !== y.numbers[i]) return x.numbers[i] - y.numbers[i];
  // A release is newer than its prereleases.
  if (x.words.length === 0 || y.words.length === 0) return y.words.length - x.words.length;
  for (let i = 0; i < Math.min(x.words.length, y.words.length); i++) {
    const [v, w] = [x.words[i], y.words[i]];
    if (v === w) continue;
    const [m, n] = [/^\d+$/.test(v), /^\d+$/.test(w)];
    if (m && n) return Number(v) - Number(w);
    if (m !== n) return m ? -1 : 1;
    return v < w ? -1 : 1;
  }
  return x.words.length - y.words.length;
}
