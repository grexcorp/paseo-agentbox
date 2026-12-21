// The client's files as one program with the TypeScript checker, for the source checks that follow a name by its
// symbol (L1, L3, L6, L7, L12): the repo's compiler options, every file of client/, and files held in memory beside or
// in place of them, for checking a check against a source it must refuse. `programOf` (test/program-of.ts) makes such
// a program of other files.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { programOf } from "./program-of";
import { ROOT } from "./sources";

export const CLIENT = join(ROOT, "client");

/** The client's program as it is on disk, built once per process: a program is never changed once built. */
let onDisk: ts.Program | undefined;

/**
 * The client's program; `files` (absolute path to code) are added, or read instead of the file of that path, in a
 * program built anew for each such call.
 */
export function clientProgram(files: ReadonlyMap<string, string> = new Map()): ts.Program {
  if (files.size === 0 && onDisk !== undefined) return onDisk;
  const program = programOf(
    readdirSync(CLIENT)
      .filter((f) => /\.tsx?$/.test(f))
      .map((f) => join(CLIENT, f)),
    files,
  );
  if (files.size === 0) onDisk = program;
  return program;
}

/** A file of `client/` by its name in the folder, as the program read it. */
export function clientFile(program: ts.Program, name: string): ts.SourceFile {
  const file = program.getSourceFile(join(CLIENT, name));
  if (file === undefined) throw new Error(`no client/${name} in the program`);
  return file;
}

/** A symbol with its import aliases resolved: the declaration a name stands for. */
export function resolved(checker: ts.TypeChecker, symbol: ts.Symbol | undefined): ts.Symbol | undefined {
  return symbol !== undefined && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
}

/**
 * Where a declaration stands, as `file:Name.key.key`: a variable, an interface or a type by its name, a property by
 * the names around it (`shapes.ts:SMALL_RADIUS.dot`, `connections-layout.ts:MAP.node.gap`,
 * `connections-map.ts:Piece.size`); null for one in no such place (a parameter, a property of an object made in a
 * function).
 */
export function declaredAt(declaration: ts.Node): string | null {
  const names: string[] = [];
  for (let node: ts.Node = declaration; ; node = node.parent) {
    if (
      ts.isVariableDeclaration(node) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isFunctionDeclaration(node)
    ) {
      if (node.name === undefined || !ts.isIdentifier(node.name)) return null;
      if (ts.isVariableDeclaration(node) && !ts.isSourceFile(node.parent.parent.parent)) return null;
      names.unshift(node.name.text);
      return `${node.getSourceFile().fileName.replace(/^.*\//, "")}:${names.join(".")}`;
    }
    if (ts.isPropertyAssignment(node) || ts.isPropertySignature(node) || ts.isShorthandPropertyAssignment(node))
      names.unshift(node.name.getText().replace(/^["']|["']$/g, ""));
    else if (!(
      ts.isObjectLiteralExpression(node) ||
      ts.isTypeLiteralNode(node) ||
      ts.isUnionTypeNode(node) ||
      ts.isAsExpression(node) ||
      ts.isSatisfiesExpression(node) ||
      ts.isParenthesizedExpression(node)
    )) {
      return null;
    }
  }
}
