/*
 * The languages the boxes can get: the five names the setting `languages` takes, and what the app says of each. The
 * build steps, versions and checksums are the server's alone (`server/box-languages.ts`): no app names one.
 */

/** The languages in their fixed order, in which the image, its label and every text have them. */
export const BOX_LANGUAGES = ["typescript", "python", "go", "rust", "csharp"] as const;
export type BoxLanguage = (typeof BOX_LANGUAGES)[number];

export interface LanguageFacts {
  label: string;
  /** How much its steps add to the box image, in MB (10^6 bytes), measured on x86_64; on the disk about twice that. */
  layerMb: number;
  /** The hosts its build downloads from, as `server/box-languages.ts` has them (a test compares the two). */
  hosts: readonly string[];
}

const DEBIAN = "deb.debian.org";
const NPM = "registry.npmjs.org";

export const LANGUAGES: Readonly<Record<BoxLanguage, LanguageFacts>> = Object.freeze({
  typescript: { label: "TypeScript and JavaScript", layerMb: 27, hosts: [NPM] },
  python: { label: "Python", layerMb: 66, hosts: [DEBIAN, NPM] },
  // go.dev sends the download on to dl.google.com; Go checks each module against sum.golang.org.
  go: { label: "Go", layerMb: 290, hosts: ["go.dev", "dl.google.com", "proxy.golang.org", "sum.golang.org"] },
  rust: { label: "Rust", layerMb: 923, hosts: [DEBIAN, "static.rust-lang.org"] },
  csharp: { label: "C#", layerMb: 654, hosts: [DEBIAN, "builds.dotnet.microsoft.com", "api.nuget.org"] },
});

/** The host the LSP Enforcement Kit comes from at the build, and Claude's official plugins in the box. */
export const KIT_HOST = "github.com";

/** The languages of `list` in the fixed order, each once. Pure. */
export function inOrder(list: readonly BoxLanguage[]): BoxLanguage[] {
  return BOX_LANGUAGES.filter((language) => list.includes(language));
}
