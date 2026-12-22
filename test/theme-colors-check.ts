// Where a source takes one of the theme's colours for a style, read with the type checker: the card line check (L7,
// `test/visuals.test.ts`) and the hand fill check of a pressable (L14, `test/look.test.ts`).
import ts from "typescript";
import { resolved } from "./client-program";
import { nodesIn } from "./source-code";

/** Whether a type is the theme's colours, by its shape: what `theme.colors` gives, however it is passed on or copied. */
const isThemeColors = (type: ts.Type) =>
  ["border", "surface1", "foregroundMuted", "accent"].every((key) => type.getProperty(key) !== undefined);

export const unwrap = (e: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e)
    ? unwrap(e.expression)
    : e;

/**
 * The lines under `root` where a style (or prop) whose name matches `keys` takes one of the theme's colours `names`,
 * each branch of a condition apart, read with the type checker: `.name` or `["name"]` of anything whose type is the
 * theme's colours (a `theme.colors`, a prop `colors`, a parameter they are passed to, a copy), a name destructured
 * from them, and a const or a shorthand that holds one of these. A pill's or a button's colour set has colours of its
 * own and another type, so they are not the theme's.
 */
export function themeColorsAt(program: ts.Program, root: ts.Node, keys: RegExp, names: ReadonlySet<string>): number[] {
  const checker = program.getTypeChecker();
  const file = root.getSourceFile();
  const colorsOf = (e: ts.Node) => isThemeColors(checker.getNonNullableType(checker.getTypeAtLocation(e)));
  const fromSymbol = (symbol: ts.Symbol | undefined, depth: number): boolean => {
    const d = resolved(checker, symbol)?.declarations?.[0];
    if (d === undefined || depth > 20) return false;
    if (ts.isBindingElement(d)) {
      const key = d.propertyName ?? d.name;
      return (ts.isIdentifier(key) || ts.isStringLiteral(key)) && names.has(key.text) && colorsOf(d.parent);
    }
    return ts.isVariableDeclaration(d) && d.initializer !== undefined && isTheirs(d.initializer, depth + 1);
  };
  const isTheirs = (e: ts.Expression, depth: number): boolean => {
    const x = unwrap(e);
    if (ts.isPropertyAccessExpression(x)) return names.has(x.name.text) && colorsOf(x.expression);
    if (ts.isElementAccessExpression(x))
      return (
        ts.isStringLiteralLike(x.argumentExpression) && names.has(x.argumentExpression.text) && colorsOf(x.expression)
      );
    return ts.isIdentifier(x) && fromSymbol(checker.getSymbolAtLocation(x), depth);
  };
  const branches = (e: ts.Expression): ts.Expression[] =>
    ts.isParenthesizedExpression(e)
      ? branches(e.expression)
      : ts.isConditionalExpression(e)
        ? [...branches(e.whenTrue), ...branches(e.whenFalse)]
        : ts.isBinaryExpression(e) &&
            [
              ts.SyntaxKind.QuestionQuestionToken,
              ts.SyntaxKind.BarBarToken,
              ts.SyntaxKind.AmpersandAmpersandToken,
            ].includes(e.operatorToken.kind)
          ? [...branches(e.left), ...branches(e.right)]
          : [e];
  const lines: number[] = [];
  const at = (node: ts.Node) => lines.push(file.getLineAndCharacterOfPosition(node.getStart()).line + 1);
  for (const node of nodesIn(root)) {
    const key =
      ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node) || ts.isJsxAttribute(node)
        ? node.name.getText().replace(/["']/g, "")
        : "";
    if (!keys.test(key)) continue;
    if (ts.isShorthandPropertyAssignment(node)) {
      if (fromSymbol(checker.getShorthandAssignmentValueSymbol(node), 0)) at(node);
      continue;
    }
    const value = ts.isPropertyAssignment(node)
      ? node.initializer
      : ts.isJsxAttribute(node) && node.initializer !== undefined && ts.isJsxExpression(node.initializer)
        ? node.initializer.expression
        : undefined;
    for (const branch of value === undefined ? [] : branches(value)) if (isTheirs(branch, 0)) at(branch);
  }
  return lines;
}
