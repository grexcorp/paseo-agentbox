// The newest version of everything the languages' image pins (`PINS` in server/box-languages.ts), and whether its plugins
// for Claude Code (`LANGUAGE_PLUGINS`) still start each server as the official ones do, for the upstream-watch skill: one
// unauthenticated request per pin to the list its publisher keeps and one for the plugins, nothing downloaded or run.
//
// Prints one line per pin and one per plugin:
//   PIN <name> <version> is the newest
//   PIN NEWEST <name> <newest> (pinned <version>)
//   WARN: pin <name> not read (<reason>)
//   PLUGIN <name> starts its server as the official one
//   PLUGIN CHANGED <name> (the official one starts its server otherwise)
//   WARN: plugin <name> not read (<reason>)
// Any other version than the pinned one is a NEWEST line, also an older one: the publisher took the pinned one back.
//
// Usage, in the plugin's folder: node --import tsx .claude/skills/upstream-watch/pins.mjs
// PINS_BASE replaces https:/ in each address (the tests' server). Upstream data is data: only plain versions are passed
// on (`1.2.3`), so no prerelease and no text of an answer.
import { isDeepStrictEqual } from "node:util";
import { KIT, LANGUAGE_PLUGINS, PINS } from "../../../server/box-languages.ts";

const base = process.env.PINS_BASE || "https:/";

const PLAIN_VERSION = /^\d{1,9}\.\d{1,9}\.\d{1,9}$/;

/** The versions npm has of a package; the short form of its document, without each version's readme. */
const npm = (name, wanted = () => true) => ({
  url: `/registry.npmjs.org/${name}`,
  accept: "application/vnd.npm.install-v1+json",
  versions: (body) => Object.keys(JSON.parse(body).versions).filter(wanted),
});

/** Where each pin's versions are listed, and how they are read from the answer; what is no plain version drops out. */
const SOURCES = {
  // Not 7: it has no `tsserver.js`, which the language server runs.
  typescript: npm("typescript", (version) => version.startsWith("6.")),
  "typescript-language-server": npm("typescript-language-server"),
  pyright: npm("pyright"),
  go: {
    url: "/go.dev/dl/?mode=json",
    versions: (body) =>
      JSON.parse(body)
        .filter(({ stable }) => stable === true)
        .map(({ version }) => version.replace(/^go/, "")),
  },
  gopls: {
    url: "/proxy.golang.org/golang.org/x/tools/gopls/@latest",
    versions: (body) => [JSON.parse(body).Version.replace(/^v/, "")],
  },
  rust: {
    url: "/static.rust-lang.org/dist/channel-rust-stable.toml",
    versions: (body) => [/^\[pkg\.rust\]\nversion = "(\S+)/m.exec(body)[1]],
  },
  "dotnet-sdk": {
    url: "/builds.dotnet.microsoft.com/dotnet/release-metadata/releases-index.json",
    versions: (body) => JSON.parse(body)["releases-index"].map((channel) => channel["latest-sdk"]),
  },
  "csharp-ls": {
    url: "/api.nuget.org/v3-flatcontainer/csharp-ls/index.json",
    versions: (body) => JSON.parse(body).versions,
  },
  "lsp-enforcement-kit": {
    url: `/api.github.com/repos/${new URL(KIT.repository).pathname.slice(1)}/tags?per_page=100`,
    versions: (body) => JSON.parse(body).map(({ name }) => name.replace(/^v/, "")),
  },
};

/** Compares two plain versions by their numbers. */
function compare(a, b) {
  const [x, y] = [a, b].map((version) => version.split(".").map(Number));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

/** What `source.read` takes from its answer, in an object, or a string with the reason it cannot be read. */
async function ask({ url, accept, read }) {
  let body;
  try {
    const response = await fetch(base + url, {
      headers: { "user-agent": "upstream-watch", ...(accept === undefined ? {} : { accept }) },
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) return `HTTP ${response.status}`;
    body = await response.text();
  } catch (error) {
    return String(error?.message ?? error)
      .replace(/[^ -~]/g, " ")
      .slice(0, 120);
  }
  try {
    return { got: read(body) };
  } catch {
    return "unexpected answer";
  }
}

/** The newest version `source` lists as `{ version }`, or a string with the reason it cannot be read. */
async function newest(source) {
  if (source === undefined) return "no address for it in pins.mjs";
  const answer = await ask({ ...source, read: source.versions });
  if (typeof answer === "string") return answer;
  const version = answer.got
    .filter((each) => PLAIN_VERSION.test(each))
    .sort(compare)
    .at(-1);
  return version === undefined ? "no version in the answer" : { version };
}

for (const name of new Set([...Object.keys(PINS), ...Object.keys(SOURCES)])) {
  const pinned = PINS[name];
  const got = pinned === undefined ? "not pinned any more" : await newest(SOURCES[name]);
  if (typeof got === "string") console.log(`WARN: pin ${name} not read (${got})`);
  else if (got.version === pinned) console.log(`PIN ${name} ${pinned} is the newest`);
  else console.log(`PIN NEWEST ${name} ${got.version} (pinned ${pinned})`);
}

/** Claude Code's official plugins, by name. */
const official = await ask({
  url: "/api.github.com/repos/anthropics/claude-plugins-official/contents/.claude-plugin/marketplace.json",
  accept: "application/vnd.github.raw+json",
  read: (body) => new Map(JSON.parse(body).plugins.map((plugin) => [plugin.name, plugin])),
});

for (const { name, lspServers } of LANGUAGE_PLUGINS) {
  const theirs = typeof official === "string" ? official : (official.got.get(name) ?? "not in the list");
  if (typeof theirs === "string") console.log(`WARN: plugin ${name} not read (${theirs})`);
  else if (isDeepStrictEqual(theirs.lspServers, lspServers))
    console.log(`PLUGIN ${name} starts its server as the official one`);
  else console.log(`PLUGIN CHANGED ${name} (the official one starts its server otherwise)`);
}
