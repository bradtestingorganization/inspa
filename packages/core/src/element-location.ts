/**
 * Where the JSX element an agent names really starts. An agent reads the file and knows the line; the page's stamps
 * also carry the column of the element's `<`, which it often leaves out or miscounts.
 */
import { readFileSync } from "node:fs";
import ts = require("typescript");
import { resolveInsideRoot } from "./context.js";

/**
 * `src` (`file:line[:column]`) with the column of the element on that line. Left as it is when an element starts
 * exactly there, when the line starts none or several (which one is meant isn't certain), or it can't be read.
 */
export function elementLocation(root: string, src: string): string {
  if (src.length > 4096) return src; // no path is this long, and a pattern over megabytes overflows the stack
  const m = /^([^:]+\.[jt]sx):(\d+)(?::(\d+))?$/.exec(src);
  if (!m) return src;
  let code: string;
  try {
    code = readFileSync(resolveInsideRoot(root, m[1]!), "utf8");
  } catch {
    return src;
  }
  const sf = ts.createSourceFile(m[1]!, code, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX);
  const columns: number[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const at = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      if (at.line === Number(m[2]) - 1) columns.push(at.character + 1);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return columns.length === 1 && columns[0] !== Number(m[3]) ? `${m[1]}:${m[2]}:${columns[0]}` : src;
}
