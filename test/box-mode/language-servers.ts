// A small project in each language of the boxes, and the one question its language server is asked there, over stdio as
// Claude Code does: where `greet`, used in one file, comes from in the other. The server starts as the plugin for
// Claude Code starts it (`LANGUAGE_PLUGINS`), in the box, as the box's user.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { LANGUAGE_PLUGINS } from "../../server/box-languages";
import { BOX_LANGUAGES, LANGUAGES, type BoxLanguage } from "../../shared/box-languages";
import { until } from "../harness";

interface Sample {
  files: Readonly<Record<string, string>>;
  /** The file with the name asked for, at the end of `needle`, and the one it comes from. */
  file: string;
  needle: string;
  answer: string;
}

const SAMPLES: Readonly<Record<BoxLanguage, Sample>> = {
  typescript: {
    files: {
      "greet.ts": "export function greet(name: string): string {\n  return name;\n}\n",
      "main.ts": 'import { greet } from "./greet";\n\nconsole.log(greet("box"));\n',
    },
    file: "main.ts",
    needle: "console.log(greet",
    answer: "greet.ts",
  },
  python: {
    files: {
      "greet.py": 'def greet(name: str) -> str:\n    return "Hello " + name\n',
      "main.py": 'from greet import greet\n\nprint(greet("box"))\n',
    },
    file: "main.py",
    needle: "print(greet",
    answer: "greet.py",
  },
  go: {
    files: {
      "go.mod": "module example.com/sample\n\ngo 1.27\n",
      "greet.go": 'package main\n\nfunc greet(name string) string { return "Hello " + name }\n',
      "main.go": 'package main\n\nimport "fmt"\n\nfunc main() { fmt.Println(greet("box")) }\n',
    },
    file: "main.go",
    needle: "Println(greet",
    answer: "greet.go",
  },
  rust: {
    files: {
      "Cargo.toml": '[package]\nname = "sample"\nversion = "0.1.0"\nedition = "2024"\n',
      "src/greet.rs": 'pub fn greet(name: &str) -> String {\n    format!("Hello {name}")\n}\n',
      "src/main.rs": 'mod greet;\n\nfn main() {\n    println!("{}", greet::greet("box"));\n}\n',
    },
    file: "src/main.rs",
    needle: "greet::greet",
    answer: "src/greet.rs",
  },
  csharp: {
    files: {
      "App.csproj":
        '<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup>\n    <OutputType>Exe</OutputType>\n    <TargetFramework>net11.0</TargetFramework>\n  </PropertyGroup>\n</Project>\n',
      "Greeter.cs":
        'namespace Sample;\n\npublic static class Greeter\n{\n    public static string Greet(string name) => "Hello " + name;\n}\n',
      "Program.cs": 'using Sample;\n\nSystem.Console.WriteLine(Greeter.Greet("box"));\n',
    },
    file: "Program.cs",
    needle: "Greeter.Greet",
    answer: "Greeter.cs",
  },
};

/** Writes the sample in `language` into its folder of `project`, before the box is made. */
export function writeSample(project: string, language: BoxLanguage): void {
  for (const [name, text] of Object.entries(SAMPLES[language].files)) {
    const file = join(project, language, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
}

/** A message of the Language Server Protocol, as far as it is read here. */
interface Message {
  id?: number;
  method?: string;
  params?: { items?: unknown[] };
  result?: unknown;
  error?: { message: string };
}

/**
 * Starts the language server `argv` (with what runs it in the box), ended after `timeoutMs`. `ask` sends a question and
 * gives its answer; it rejects, as every one still open, once the server has ended, with what it last said on stderr.
 */
function serverOn([program = "", ...args]: readonly string[], timeoutMs: number) {
  const child = spawn(program, args, { timeout: timeoutMs, killSignal: "SIGKILL" });
  const open = new Map<number, { resolve: (answer: Message) => void; reject: (error: Error) => void }>();
  let ended: Error | undefined;
  let complaints = "";
  const end = (why: string) => {
    ended ??= new Error(
      complaints === "" ? why : `${why}; it said: ${complaints.trim().replaceAll(/\s*\n\s*/g, " | ")}`,
    );
    for (const { reject } of open.values()) reject(ended);
    open.clear();
  };
  child.on("error", (error) => end(error.message));
  child.on("close", (code, signal) => end(`the server ended (${signal ?? code})`));
  child.stdin.on("error", () => undefined);
  child.stderr.on("data", (chunk: Buffer) => (complaints = (complaints + chunk.toString()).slice(-500)));
  const send = (message: object) => {
    const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }));
    child.stdin.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]));
  };
  const take = (message: Message) => {
    if (message.method === undefined) {
      open.get(message.id!)?.resolve(message);
      open.delete(message.id!);
    } else if (message.id !== undefined) {
      // A question of the server's: it has no setting here, and nothing else to hear.
      const settings =
        message.method === "workspace/configuration" ? message.params?.items?.map(() => null) : undefined;
      send({ id: message.id, result: settings ?? null });
    }
  };
  let read = Buffer.alloc(0);
  child.stdout.on("data", (chunk: Buffer) => {
    read = Buffer.concat([read, chunk]);
    for (;;) {
      const head = read.indexOf("\r\n\r\n");
      const length = Number(/Content-Length: *(\d+)/i.exec(read.subarray(0, Math.max(head, 0)).toString())?.[1]);
      if (head < 0 || !(read.length >= head + 4 + length)) return;
      const body = read.subarray(head + 4, head + 4 + length).toString();
      read = read.subarray(head + 4 + length);
      take(JSON.parse(body) as Message);
    }
  });
  let last = 0;
  const ask = (method: string, params: object) =>
    new Promise<Message>((resolve, reject) => {
      if (ended !== undefined) return reject(ended);
      open.set(++last, { resolve, reject });
      send({ id: last, method, params });
    });
  return { ask, tell: (method: string, params: object) => send({ method, params }), stop: () => child.kill("SIGKILL") };
}

/**
 * Asks the server of `language`, which has its sample in `folder` of the box, until it names the file `greet` comes from,
 * for at most `seconds`: a server finds nothing, or only the import, until it has read the project. `inBox` gives the
 * call that runs a program there. A failure's first line says the language, the step it failed at and why.
 */
export async function askServer(
  language: BoxLanguage,
  folder: string,
  seconds: number,
  inBox: (argv: readonly string[]) => readonly string[],
): Promise<void> {
  const { files, file, needle, answer } = SAMPLES[language];
  const { lspServers } = LANGUAGE_PLUGINS[BOX_LANGUAGES.indexOf(language)]!;
  const { command, args = [], extensionToLanguage } = Object.values(lspServers)[0]!;
  const uriOf = (path: string) => pathToFileURL(path).href;
  const [uri, rootUri, text] = [uriOf(join(folder, file)), uriOf(folder), files[file]!];
  const before = text.slice(0, text.indexOf(needle) + needle.length - 1).split("\n");
  const position = { line: before.length - 1, character: before.at(-1)!.length };

  const server = serverOn(inBox([command, ...args]), (seconds + 30) * 1000);
  let step = "initialize";
  let found = "";
  try {
    const begun = await server.ask(step, {
      // Not this process's: the server is in the box, where that number is none of its own or another's.
      processId: null,
      rootUri,
      rootPath: folder,
      workspaceFolders: [{ uri: rootUri, name: language }],
      initializationOptions: {},
      capabilities: { textDocument: { definition: { linkSupport: true } } },
    });
    if (begun.error !== undefined) throw new Error(begun.error.message);
    server.tell("initialized", {});
    const languageId = extensionToLanguage[extname(file)];
    server.tell("textDocument/didOpen", { textDocument: { uri, languageId, version: 1, text } });
    step = "textDocument/definition";
    const knows = async () => {
      const { result, error } = await server.ask(step, { textDocument: { uri }, position });
      const places = [result ?? []].flat() as Array<{ uri?: string; targetUri?: string }>;
      found = error?.message ?? JSON.stringify(places.map((place) => place.targetUri ?? place.uri));
      return places.some((place) => (place.targetUri ?? place.uri) === uriOf(join(folder, answer)));
    };
    await until(knows, `it names ${answer}`, { timeoutMs: seconds * 1000, everyMs: 500 });
  } catch (error) {
    const why = `${(error as Error).message}${found === "" ? "" : `; its last answer: ${found}`}`;
    assert.fail(`${LANGUAGES[language].label}: ${command}: ${step}: ${why}`);
  } finally {
    server.stop();
  }
}
