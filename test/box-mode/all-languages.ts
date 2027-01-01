// B53 with everything a build of the languages downloads: the plugin's own Containerfile, all five languages and the kit
// on it, and in a box the plugin made each language server, asked once. Some GB and some minutes, and red when a
// publisher takes a file away, which is no pull request's fault: not a `*.test.ts` file, so `npm run test:box-mode`
// leaves it out. `npm run test:box-mode:languages`, and CI's job `box-languages`, every night on x86-64 and ARM: a
// warning, not a gate. A failure's first line, which is the annotation, says the language and the step.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";
import { languagesContainerfile } from "../../server/box-languages";
import { BOX_LANGUAGES, LANGUAGES, type BoxLanguage } from "../../shared/box-languages";
import { tempDir } from "../temp-dir";
import { sh } from "./daemon";
import { askServer, writeSample } from "./language-servers";
import { lastStep, ownPodman, pluginOn, removeOwnPodman } from "./own-podman";

const NAME = `b53-${process.pid}`;
const BUILD_MS = 25 * 60_000;
const ASK_SECONDS = 180;

// In the home: the system's temp folder can lie in memory, which these images would fill.
const base = tempDir("b53-", homedir());
let podman = "";
after(() => removeOwnPodman(base, podman, [NAME]));

/** The instructions of the Containerfile for `languages`, each in one text, from `FROM` on, as Podman counts its steps. */
function steps(languages: readonly BoxLanguage[]): string[] {
  const all = languagesContainerfile(languages)
    .split(/(?<!\\)\n/)
    .filter((text) => text !== "");
  return all.slice(all.findIndex((text) => text.startsWith("FROM ")));
}

/**
 * Whose step the build that logged `line` failed at, by the instruction only one language's own Containerfile has; with
 * the step where the line has none, as the build was ended at its limit.
 */
function failedAt(line: string): string {
  const [, layer, end] = /failed \((languages image: )?(step \d+|timeout after )/.exec(line) ?? [];
  const last = end === "timeout after " ? lastStep(base) : "";
  const number = /\d+/.exec(last || (end ?? ""))?.[0];
  if (number === undefined) return "";
  const at = last === "" ? ": " : `, step ${last}: `;
  if (layer === undefined) return `the plugin's image${at}`;
  const text = steps(BOX_LANGUAGES)[Number(number) - 1];
  const whose = BOX_LANGUAGES.filter((language) => text !== undefined && steps([language]).includes(text));
  return whose.length === 1 ? `${LANGUAGES[whose[0]!].label}${at}` : `a step for several languages${at}`;
}

test("B53 with every language: the plugin's image with all five builds, and in a box of the plugin's each language server answers", async (t) => {
  podman = ownPodman(base);
  const plugin = pluginOn(base, podman, NAME, BUILD_MS, () => BOX_LANGUAGES);
  for (const language of BOX_LANGUAGES) writeSample(plugin.project, language);
  await plugin.build();
  const failed = plugin.logs.find((line) => line.startsWith("box image: build: failed")) ?? "";
  assert.equal(plugin.image.job()?.state, "done", `${failedAt(failed)}${failed}\n${plugin.said()}`);
  await plugin.create();
  t.diagnostic(sh("df", ["-h", base]));
  for (const language of BOX_LANGUAGES) {
    const folder = join(plugin.project, language);
    await t.test(`B53: the language server for ${LANGUAGES[language].label} answers in the box`, () =>
      askServer(language, folder, ASK_SECONDS, (argv) => plugin.execIn(folder, argv)),
    );
  }
});
