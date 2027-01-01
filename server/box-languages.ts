import { BOX_LANGUAGES, inOrder, LANGUAGES, type BoxLanguage } from "../shared/box-languages";
import { LANGUAGES_LABEL } from "./podman-boxes";

/*
 * The box image's layer with the languages the owner chose (`shared/box-languages.ts`): the Containerfile that installs
 * each one's tools and language server, and a plugin for Claude Code that starts it. The one home of the versions,
 * addresses, checksums and plugins (docs/classes/hand-copied-values.md). Everything is pinned and checked, except
 * Debian's own packages, which come as the base image's Debian has them.
 *
 * Only `ARG`, `FROM`, `USER`, `ENV`, `RUN` and `LABEL`, and no heredoc: the oldest Podman the plugin takes, 4.2, knows
 * none. Nothing lies in the box's home, which is mounted over; every program is reached through `/usr/local/bin`.
 */

/** The versions installed, by name; the monthly look at new ones reads them here (`.claude/skills/upstream-watch`). */
export const PINS = Object.freeze({
  // Not 7: it has no `tsserver.js`, which the language server runs.
  typescript: "6.0.3",
  "typescript-language-server": "6.1.0",
  pyright: "1.1.414",
  go: "1.27.5",
  gopls: "0.25.0",
  rust: "1.101.0",
  "dotnet-sdk": "11.0.101",
  "csharp-ls": "0.30.0",
  "lsp-enforcement-kit": "2.8.1",
});

/** The day of Rust's release, part of its addresses. */
const RUST_DAY = "2026-12-24";
/** What Go's checksum database says of gopls at the version of `PINS`. */
const GOPLS_SUM = "h1:BF5h3/yaq+++w+mMRlp1Iggdt7sgCRrCIXoWAcgises=";

/** The LSP Enforcement Kit: hooks that have Claude Code ask the language server before it searches the text. */
export const KIT = {
  plugin: "lsp-enforcement-kit",
  repository: "https://github.com/nesaminua/claude-code-lsp-enforcement-kit",
  /** The commit of the version in `PINS`. */
  commit: "858f345341198b8019b746763c4a90291a862d73",
  description: "Nudges Claude Code to navigate code with LSP instead of grep and whole-file reads",
} as const;

/** Root's folder in the image with the marketplace and `KIT_VIEW`. */
const FOLDER = "/usr/local/share/paseo-agentbox";
/**
 * The marketplace in the image: a folder with the languages' plugins and the kit. Claude Code runs what is in it from
 * there, never from a copy in the box's home as with Claude Code's official one: a hook written into such a copy runs in
 * spite of an admin's `allowManagedHooksOnly`.
 */
const MARKETPLACE = { name: "paseo-agentbox", folder: `${FOLDER}/marketplace` } as const;
/** The marketplace whose plugins the kit knows, and no other's. */
const OFFICIAL = "claude-plugins-official";
/**
 * Has the kit read a folder in place of `/etc/claude-code`. The one here has a `managed-settings.json` that calls the
 * languages' plugins by the official names; Claude Code reads neither.
 */
const KIT_VARIABLE = "LSP_KIT_MANAGED_DIR";
const KIT_VIEW = `${FOLDER}/kit-view`;

/** Where Claude Code reads settings beside the admin's `managed-settings.json`; a box's own rules are `50-<box>.json`. */
const SETTINGS_FOLDER = "/etc/claude-code/managed-settings.d";
const SETTINGS_FILE = `${SETTINGS_FOLDER}/10-agentbox-languages.json`;

/** Where a step keeps what it downloads, gone at its end. */
const TEMP = "/tmp/lang";

/** One checksum for every processor, or one for each. */
type Sums = { all: string } | { amd64: string; arm64: string };

interface Download {
  name: string;
  /** Its address, read by the shell: `$arch`, or the variable of `processor`. */
  url: string;
  hash: "sha256" | "sha512";
  sums: Sums;
}

/** A plugin for Claude Code that starts a language server, and nothing else. */
interface LanguagePlugin {
  /** The name of Claude Code's official one: with both on, one server runs, not two. */
  name: string;
  lspServers: Readonly<
    Record<string, { command: string; args?: readonly string[]; extensionToLanguage: Readonly<Record<string, string>> }>
  >;
}

interface Recipe {
  plugin: LanguagePlugin;
  /** Debian's packages, as `apt-get` takes them; no version, as Debian drops an old one at each update. */
  packages: readonly string[];
  env?: Readonly<Record<string, string>>;
  /** The word for the processor in the addresses, as a variable of the step, where it is not Debian's. */
  processor?: { variable: string; amd64: string; arm64: string };
  /** What has to hold before anything is downloaded. */
  first?: string;
  downloads: readonly Download[];
  install: readonly string[];
  /** What the step leaves outside `TEMP`. */
  leftovers?: string;
}

const npm = (name: "typescript" | "typescript-language-server" | "pyright", sha512: string): Download => ({
  name,
  url: `https://registry.npmjs.org/${name}/-/${name}-${PINS[name]}.tgz`,
  hash: "sha512",
  sums: { all: sha512 },
});

const npmInstall = (...names: readonly string[]) =>
  `npm install --global --ignore-scripts --omit=optional --no-audit --no-fund --cache ${TEMP}/npm ${names.map((name) => `${TEMP}/${name}.tgz`).join(" ")}`;

const rust = (name: string, sums: Sums): Download => ({
  name,
  url: `https://static.rust-lang.org/dist/${RUST_DAY}/${name}-${PINS.rust}${"all" in sums ? "" : "-$rustarch"}.tar.xz`,
  hash: "sha256",
  sums,
});

const RUST_PARTS: readonly Download[] = [
  rust("rustc", {
    amd64: "e4b015cbd2cc8abd44ab79e97f813e9f6053069ef1cb3093829d2f25e1a6baed",
    arm64: "accc191a7172350b5e14938f3469e56eabd61be07633546dbd7d8191d226a16a",
  }),
  rust("cargo", {
    amd64: "3e345d27736d3fd84da125f6d9023c493bceaa3a8a6d5007cb3988a28fbca20e",
    arm64: "4fcfeadf7d1bf075a53fc34f2aa9bbecb8e31eb67b94703238b7c74ce6583dd8",
  }),
  rust("rust-std", {
    amd64: "6114df92459b012144a6cdefd7779549344a115cb145d55541a51cba7719b3b4",
    arm64: "dab6c2ead08407a4c2ab2b28939811caa30d52d5119ef514f38cbef621748926",
  }),
  rust("rust-src", { all: "3b07a7dead424a5f21ed8a09e5b6547180db934f1236b89ad3cd72a2df677256" }),
  rust("rust-analyzer", {
    amd64: "1bc50774ca6676169489c049660a1e47606a5215a17b54cf506ac04124acce6f",
    arm64: "97272f55357321cf28c95f31fa4435a7de5d448b4f174445f26d981b4e0e66f8",
  }),
  rust("clippy", {
    amd64: "f5c4516c2e69d95a10ee2103d723470654b9b8ab17c499827736df52299ea40f",
    arm64: "e52f6b3b312c23a1fad7f714aa98fc3b3622347c484f0036fe93d513adf6ed2a",
  }),
  rust("rustfmt", {
    amd64: "e7e9e6336f64abfb6931ebf86fe53f0f5a335d9f839b7e0f8e0a50ad2ea98e05",
    arm64: "81b1c4cf297b644533b65293958893f240c77a68c283f4cee33380ef9c7a7a1e",
  }),
];

const RECIPES: Readonly<Record<BoxLanguage, Recipe>> = {
  typescript: {
    plugin: {
      name: "typescript-lsp",
      lspServers: {
        typescript: {
          command: "typescript-language-server",
          args: ["--stdio"],
          extensionToLanguage: {
            ".ts": "typescript",
            ".tsx": "typescriptreact",
            ".js": "javascript",
            ".jsx": "javascriptreact",
            ".mts": "typescript",
            ".cts": "typescript",
            ".mjs": "javascript",
            ".cjs": "javascript",
          },
        },
      },
    },
    packages: [],
    downloads: [
      npm(
        "typescript",
        "cb64efbb14993c3c906a490544f6472859be28a56a222b1d83dfc26709bd7edbca5cb3fc3515a3dfcfce0e335baf8dd2b285ea36e022b047f519d0b1a9671d07",
      ),
      npm(
        "typescript-language-server",
        "fcefddaf609bbc34b55bd8ca25c050c64e166a0510f7ba016fc93f7aaf5c3ac96c6ed02e0b60433e991c50bc44d9211988f209bd534b78d8cb65ef61425d7309",
      ),
    ],
    install: [npmInstall("typescript", "typescript-language-server")],
  },
  python: {
    plugin: {
      name: "pyright-lsp",
      lspServers: {
        pyright: {
          command: "pyright-langserver",
          args: ["--stdio"],
          extensionToLanguage: { ".py": "python", ".pyi": "python" },
        },
      },
    },
    packages: ["python3", "python3-venv"],
    downloads: [
      npm(
        "pyright",
        "14f6596f9d637a90d7e1e3fb4c460378d16d984dd683092411c269bc7dff426512b23d04032dcb5eefb10784ff1560de8edb179427c5affadb5858f0bb0b97c3",
      ),
    ],
    install: [npmInstall("pyright")],
  },
  go: {
    plugin: {
      name: "gopls-lsp",
      lspServers: { gopls: { command: "gopls", extensionToLanguage: { ".go": "go" } } },
    },
    packages: [],
    downloads: [
      {
        name: "go",
        url: `https://go.dev/dl/go${PINS.go}.linux-$arch.tar.gz`,
        hash: "sha256",
        sums: {
          amd64: "174b28eaedab04ef98bf14ee72d24122d14f66fcde618c76028b61d9f88fff91",
          arm64: "6646f0fca41f88090aef3ebbfc2b93a80b33c329f16f8a140302809eea0ebbdb",
        },
      },
    ],
    install: [
      // Not /usr/local/go: an own Containerfile unpacks a Go of its own there, over this one.
      `tar -xzf ${TEMP}/go.tar.gz -C /opt`,
      "ln -s /opt/go/bin/go /opt/go/bin/gofmt /usr/local/bin/",
      // No `direct` in GOPROXY: a module comes from Go's proxy or not at all, never from a host of its own.
      `export HOME=${TEMP}/home GOPATH=${TEMP}/gopath GOCACHE=${TEMP}/gocache GOBIN=/usr/local/bin GOTOOLCHAIN=local GOPROXY=https://proxy.golang.org CGO_ENABLED=0`,
      `go mod download -json golang.org/x/tools/gopls@v${PINS.gopls} | grep -F '"Sum": "${GOPLS_SUM}"'`,
      `go install -trimpath -ldflags='-s -w' golang.org/x/tools/gopls@v${PINS.gopls}`,
    ],
  },
  rust: {
    plugin: {
      name: "rust-analyzer-lsp",
      lspServers: { "rust-analyzer": { command: "rust-analyzer", extensionToLanguage: { ".rs": "rust" } } },
    },
    packages: ["gcc", "libc6-dev", "xz-utils"],
    processor: { variable: "rustarch", amd64: "x86_64-unknown-linux-gnu", arm64: "aarch64-unknown-linux-gnu" },
    downloads: RUST_PARTS,
    install: [
      "mkdir -p /opt/rust",
      `for part in ${RUST_PARTS.map(({ name }) => name).join(" ")}; do tar -xJf ${TEMP}/$part.tar.xz -C /opt/rust --strip-components=2 --no-same-owner --exclude='*/manifest.in' --exclude='*/share/doc' --exclude='*/share/man'; done`,
      "for tool in cargo cargo-clippy cargo-fmt clippy-driver rust-analyzer rustc rustdoc rustfmt; do ln -s /opt/rust/bin/$tool /usr/local/bin/$tool; done",
    ],
  },
  csharp: {
    plugin: {
      name: "csharp-lsp",
      lspServers: { "csharp-ls": { command: "csharp-ls", extensionToLanguage: { ".cs": "csharp" } } },
    },
    // A pattern: the package has its version in its name, another one with each Debian.
    packages: ["'^libicu[0-9]+$'"],
    // The last one: a program made for an older .NET starts on the one that is here.
    env: { DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_NOLOGO: "1", DOTNET_ROLL_FORWARD: "Major" },
    processor: { variable: "netarch", amd64: "x64", arm64: "arm64" },
    first:
      'case "$arch" in amd64) for f in cx16 lahf_lm popcnt sse4_1 sse4_2 ssse3; do grep -qw $f /proc/cpuinfo || { echo "C#: .NET 11 needs an x86-64-v2 processor" >&2; exit 1; }; done ;; esac',
    downloads: [
      {
        name: "dotnet-sdk",
        url: `https://builds.dotnet.microsoft.com/dotnet/Sdk/${PINS["dotnet-sdk"]}/dotnet-sdk-${PINS["dotnet-sdk"]}-linux-$netarch.tar.gz`,
        hash: "sha512",
        sums: {
          amd64:
            "295c0ef8402bc44557afca3ec502aae5cff0fd3b0311e3aa617b15b04d5346bec039012c109fc27f116ab4db2b96f3af0846d72b38dfc5fd7d1aa2c0fc2d6c06",
          arm64:
            "cb8d2352cd729ecfdbf77df0f4fcd35304913bf4a6ad446c07a83b88190a51ec95a643372deca51e5d5ae24a7e539f347daefb7f8b3a20daf7c84d7d6847de7e",
        },
      },
      {
        // The name `dotnet tool install` looks for in the folder.
        name: `csharp-ls.${PINS["csharp-ls"]}`,
        url: `https://api.nuget.org/v3-flatcontainer/csharp-ls/${PINS["csharp-ls"]}/csharp-ls.${PINS["csharp-ls"]}.nupkg`,
        hash: "sha512",
        sums: {
          all: "5b1709b965fa09c6a9cb322cac2b4df097b3b8369e859b02379df3e84230f21d1be839574eea27901d544642dff1d96e816ceaa7a085c8eb18a8873f05c18c5f",
        },
      },
    ],
    install: [
      "mkdir -p /usr/share/dotnet",
      `tar -xzf ${TEMP}/dotnet-sdk.tar.gz -C /usr/share/dotnet --no-same-owner`,
      "ln -s /usr/share/dotnet/dotnet /usr/local/bin/dotnet",
      `export HOME=${TEMP}/home`,
      `dotnet tool install csharp-ls --version ${PINS["csharp-ls"]} --tool-path /opt/csharp-ls --source ${TEMP} --no-http-cache`,
      "find /opt/csharp-ls -name '*.nupkg' -delete",
      "ln -s /opt/csharp-ls/csharp-ls /usr/local/bin/csharp-ls",
    ],
    leftovers: "/tmp/NuGetScratch* /tmp/.dotnet",
  },
};

/** The languages' plugins; the monthly look compares them with the official ones (`.claude/skills/upstream-watch`). */
export const LANGUAGE_PLUGINS: readonly LanguagePlugin[] = BOX_LANGUAGES.map((language) => RECIPES[language].plugin);

/** One `RUN` of these commands, which ends at the first that fails. */
const run = (...commands: readonly string[]) => `RUN ${["set -eu", ...commands].join("; \\\n ")}`;

/** The variable of the step with the checksum of `download`. */
const sumOf = (download: Download) => `sum_${download.name.replaceAll("-", "_")}`;

/** The download of one file and, in the next line, the check of what came. */
function fetched(download: Download): string[] {
  const { name, url, hash, sums } = download;
  const file = `${TEMP}/${name}${/\.(?:tgz|nupkg|tar\.gz|tar\.xz)$/.exec(url)?.[0] ?? ""}`;
  const sum = "all" in sums ? sums.all : `$${sumOf(download)}`;
  return [`curl -fsSL --retry 3 -o ${file} "${url}"`, `echo "${sum}  ${file}" | ${hash}sum -c -`];
}

/** What the step has to know of the processor: its word in the addresses and the checksums for it. */
function processorLines(language: BoxLanguage): string[] {
  const { processor, downloads } = RECIPES[language];
  const set = (arch: "amd64" | "arm64") =>
    [
      ...(processor === undefined ? [] : [`${processor.variable}=${processor[arch]}`]),
      ...downloads.flatMap((d) => ("all" in d.sums ? [] : [`${sumOf(d)}=${d.sums[arch]}`])),
    ].join(" ");
  if (set("amd64") === "") return [];
  const cases = [
    'case "$arch" in',
    ` amd64) ${set("amd64")} ;;`,
    ` arm64) ${set("arm64")} ;;`,
    ` *) echo "${LANGUAGES[language].label}: no build for $arch" >&2; exit 1 ;;`,
    "esac",
  ];
  return ['arch="$(dpkg --print-architecture)"', cases.join(" \\\n ")];
}

/** The instructions that install one language. */
function install(language: BoxLanguage): string[] {
  const { env, first, downloads, install: commands, leftovers } = RECIPES[language];
  const step = run(
    `mkdir -p ${TEMP}/home`,
    ...processorLines(language),
    ...(first === undefined ? [] : [first]),
    ...downloads.flatMap(fetched),
    ...commands,
    ["rm -rf", TEMP, ...(leftovers === undefined ? [] : [leftovers])].join(" "),
  );
  const variables = Object.entries(env ?? {}).map(([name, value]) => `${name}=${value}`);
  return [...(variables.length === 0 ? [] : [`ENV ${variables.join(" ")}`]), step];
}

/** Debian's packages of the languages in one step, or none. */
function packages(languages: readonly BoxLanguage[]): string[] {
  const names = [...new Set(languages.flatMap((language) => RECIPES[language].packages))].sort();
  if (names.length === 0) return [];
  return [
    `RUN apt-get update \\\n && apt-get install -y --no-install-recommends ${names.join(" ")} \\\n && rm -rf /var/lib/apt/lists/* /var/cache/apt/* /var/log/apt/* /var/log/dpkg.log`,
  ];
}

/** The command that writes `value` as JSON into `file`, a word of the shell. */
function writeJson(value: unknown, file: string): string {
  const text = JSON.stringify(value);
  if (text.includes("'")) throw new Error("not a text for single quotes");
  return `printf '%s\\n' '${text}' > ${file}`;
}

const descriptionOf = (language: BoxLanguage) => `Language server for ${LANGUAGES[language].label}`;

/** The commands that write the plugin of `language` into its folder of the marketplace. */
function pluginCommands(language: BoxLanguage): string[] {
  const { name, lspServers } = RECIPES[language].plugin;
  const folder = `${MARKETPLACE.folder}/${name}/.claude-plugin`;
  const description = descriptionOf(language);
  return [
    `mkdir -p ${folder}`,
    writeJson({ name, version: "1.0.0", description, lspServers }, `${folder}/plugin.json`),
  ];
}

/** The commands that put the kit at its commit into its folder of the marketplace. */
const KIT_COMMANDS: readonly string[] = [
  `mkdir -p ${MARKETPLACE.folder}/${KIT.plugin}`,
  `cd ${MARKETPLACE.folder}/${KIT.plugin}`,
  "git init -q .",
  `git fetch -q --depth 1 ${KIT.repository} ${KIT.commit}`,
  "git checkout -q FETCH_HEAD",
  `test "$(git rev-parse HEAD)" = ${KIT.commit}`,
  "test -f LICENSE",
  "rm -rf .git assets tests",
];

/** The commands that write the marketplace with the plugins of `languages` and, with `kit`, the kit. */
function marketplaceCommands(languages: readonly BoxLanguage[], kit: boolean): string[] {
  const entry = (name: string, description: string) => ({ name, source: `./${name}`, description });
  const plugins = languages.map((language) => entry(RECIPES[language].plugin.name, descriptionOf(language)));
  if (kit) plugins.push(entry(KIT.plugin, KIT.description));
  const folder = `${MARKETPLACE.folder}/.claude-plugin`;
  const { name } = MARKETPLACE;
  return [
    ...languages.flatMap(pluginCommands),
    ...(kit ? KIT_COMMANDS : []),
    `mkdir -p ${folder}`,
    writeJson({ name, owner: { name }, plugins }, `${folder}/marketplace.json`),
  ];
}

/**
 * The names the admin's own Claude settings use (`managed-settings.json`): Claude Code reads the image's file after it
 * and would take the image's word, so `languagesContainerfile` leaves out what one of them decides. They only decide;
 * none gets into the Containerfile.
 */
export interface AdminNames {
  /** The plugins in `enabledPlugins`, whatever their value. */
  plugins: ReadonlySet<string>;
  /** Those of them that are `false`. */
  off: ReadonlySet<string>;
  /** The variables in `env`, whatever their value. */
  env: ReadonlySet<string>;
}

/** What `value` holds when it is an object. */
const entriesOf = (value: unknown): Array<[string, unknown]> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? Object.entries(value) : [];

/** The names in the text of the admin's Claude settings, a JSON object as `OwnFiles.read` checked it. Pure. */
export function adminNames(settingsText: string): AdminNames {
  const settings = JSON.parse(settingsText) as { enabledPlugins?: unknown; env?: unknown };
  const plugins = entriesOf(settings.enabledPlugins);
  return {
    plugins: new Set(plugins.map(([name]) => name)),
    off: new Set(plugins.flatMap(([name, value]) => (value === false ? [name] : []))),
    env: new Set(entriesOf(settings.env).map(([name]) => name)),
  };
}

/** An admin who names nothing, or no file of theirs. */
const NO_NAMES: AdminNames = { plugins: new Set(), off: new Set(), env: new Set() };

const switchedOn = (names: readonly string[], marketplace: string) =>
  Object.fromEntries(names.map((name) => [`${name}@${marketplace}`, true]));

/**
 * The commands that write the plugins and Claude Code's settings for them. What the admin's own settings decide is left
 * to them (`AdminNames`): a language's plugin they name, or whose official one they turn off, as they want no such server;
 * the kit at any key of its name, as it would run twice; and the variable. Never a `strictKnownMarketplaces`: Claude Code
 * adds up the lists of all its files, so one here would loosen the admin's.
 */
function claudeCommands(chosen: readonly BoxLanguage[], admin: AdminNames): string[] {
  const languages = chosen.filter((language) => {
    const { name } = RECIPES[language].plugin;
    return !admin.plugins.has(`${name}@${MARKETPLACE.name}`) && !admin.off.has(`${name}@${OFFICIAL}`);
  });
  const kit = ![...admin.plugins].some((name) => name.startsWith(`${KIT.plugin}@`));
  const servers = languages.map((language) => RECIPES[language].plugin.name);
  const plugins = [...servers, ...(kit ? [KIT.plugin] : [])];
  // Also without our kit, for one of the admin's; without a plugin of ours a kit goes by the box's real settings.
  const view = servers.length > 0 && !admin.env.has(KIT_VARIABLE);
  const source = { source: "directory", path: MARKETPLACE.folder };
  const settings = {
    ...(plugins.length === 0 ? {} : { extraKnownMarketplaces: { [MARKETPLACE.name]: { source, autoUpdate: false } } }),
    enabledPlugins: switchedOn(plugins, MARKETPLACE.name),
    ...(view ? { env: { [KIT_VARIABLE]: KIT_VIEW } } : {}),
  };
  const viewed = { enabledPlugins: switchedOn(servers, OFFICIAL) };
  return [
    ...(plugins.length === 0 ? [] : marketplaceCommands(languages, kit)),
    ...(view ? [`mkdir -p ${KIT_VIEW}`, writeJson(viewed, `${KIT_VIEW}/managed-settings.json`)] : []),
    `mkdir -p ${SETTINGS_FOLDER}`,
    writeJson(settings, SETTINGS_FILE),
  ];
}

/**
 * The Containerfile of the image with `languages` on `BOX_IMAGE`: Debian's packages, each language's tools and server,
 * the kit, and Claude Code's plugins and settings for them, less what `admin` decides. The same choice and names give
 * the same text, and its hash is in the image's name. Pure.
 */
export function languagesContainerfile(languages: readonly BoxLanguage[], admin: AdminNames = NO_NAMES): string {
  const chosen = inOrder(languages);
  if (chosen.length === 0) throw new Error("no language");
  const lines = [
    "ARG BOX_IMAGE",
    "FROM ${BOX_IMAGE}",
    "USER root",
    ...packages(chosen),
    ...chosen.flatMap(install),
    run(...claudeCommands(chosen, admin)),
    `LABEL ${LANGUAGES_LABEL}=${chosen.join(",")}`,
    "USER 1000:1000",
  ];
  return `${lines.join("\n")}\n`;
}
