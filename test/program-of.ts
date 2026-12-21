// A TypeScript program of files named by the test, with the repo's compiler options: for the checks that read one
// file and what it imports by the checker (C12, RB2), and for test/client-program.ts. It lists no folder, so a test
// that imports only this is no tree check (scripts/tree-checks.mjs).
import { join } from "node:path";
import ts from "typescript";

const ROOT = join(import.meta.dirname, "..");

/**
 * A program of `roots` (absolute paths) with the repo's compiler options; `files` (absolute path to code) are
 * added, or read instead of the file of that path.
 */
export function programOf(roots: readonly string[], files: ReadonlyMap<string, string> = new Map()): ts.Program {
  const config = ts.getParsedCommandLineOfConfigFile(
    join(ROOT, "tsconfig.json"),
    {},
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} },
  )!;
  const host = ts.createCompilerHost(config.options);
  const getSourceFile = host.getSourceFile;
  host.getSourceFile = (name, version, ...rest) => {
    const held = files.get(name);
    return held !== undefined
      ? ts.createSourceFile(name, held, version, true, name.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
      : getSourceFile(name, version, ...rest);
  };
  const fileExists = host.fileExists;
  host.fileExists = (name) => files.has(name) || fileExists(name);
  const readFile = host.readFile;
  host.readFile = (name) => files.get(name) ?? readFile(name);
  return ts.createProgram([...new Set([...roots, ...files.keys()])], config.options, host);
}
