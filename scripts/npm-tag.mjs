// The npm tag the publish workflow (.github/workflows/publish.yml) stages a version under, chosen in this one place:
// a version with a prerelease part (`1.0.0-rc.1`) goes to `next`, one without (`1.0.0`) to `latest`. Since npm 11 a
// prerelease needs an explicit `--tag`, and the tag of a staged version cannot be changed later.
// Run as a command (`node scripts/npm-tag.mjs`), it prints the tag of package.json's version.
import { readFileSync } from "node:fs";

/** A SemVer 2.0.0 version: core, optional prerelease part (group 1), optional build metadata. */
const SEMVER =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/;

/** `next` for a version with a prerelease part, `latest` for one without; throws for a string that is no version. */
export function npmTag(version) {
  const match = SEMVER.exec(version);
  if (!match) throw new Error(`not a SemVer version: ${JSON.stringify(version)}`);
  return match[1] === undefined ? "latest" : "next";
}

if (import.meta.main) {
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  console.log(npmTag(version));
}
