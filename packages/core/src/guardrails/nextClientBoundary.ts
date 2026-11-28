/**
 * Next.js guardrail (#1174): flag a changed App Router file that is a Server Component
 * (no `"use client"` directive) but uses something that only works on the client: a React
 * hook, a JSX event handler on a host element, or `window`/`document`/storage access. Next
 * fails at runtime on these with an error designers can't read; this says what to do instead.
 *
 * Only files under `app/` or `src/app/` of a Next project (a `next.config.*` at the root) are
 * checked; the pages router is all client. Files are parsed with the TypeScript compiler API.
 * Advice only: unreadable or unparsable files are skipped, never thrown on.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import ts from "typescript";
import { isNextProject } from "../routes.js";
import type { Finding } from "./offSystem.js";

export interface ClientBoundaryFinding extends Finding {
  kind: "client-boundary";
  /** The client-only feature, as written: `useState`, `onClick`, `window`. */
  value: string;
  /** Plain-language explanation and fix. */
  message: string;
}

export interface CheckNextClientBoundaryInput {
  /** Project root (where `next.config.*` lives). */
  root: string;
  /** Changed files, relative to `root` (forward or back slashes). */
  files: readonly string[];
  /** Contents of a file after the change; default reads `root/file` from disk. `undefined` = skip. */
  read?: (file: string) => Promise<string | undefined>;
}

const SOURCE_EXT = /\.(tsx|ts|jsx|js|mjs)$/;
const APP_DIR = /^(src\/)?app\//;
/** Route handlers and other non-component special files under app/. */
const NOT_COMPONENT = /(^|\/)(route|middleware|instrumentation|sitemap|robots|manifest)\.[^/]+$/;
/** Modules whose `use*` exports are client-only hooks. */
const HOOK_MODULES = new Set(["react", "next/navigation"]);
const BROWSER_GLOBALS = new Set(["window", "document", "localStorage", "sessionStorage"]);

/** Findings for changed App Router files that need `"use client"`; one per file, sorted by file. */
export async function checkNextClientBoundary({
  root,
  files,
  read,
}: CheckNextClientBoundaryInput): Promise<ClientBoundaryFinding[]> {
  if (!isNextProject(root)) return [];
  const candidates = [...new Set(files.map((f) => f.replace(/\\/g, "/").replace(/^\.\//, "")))]
    .filter((f) => APP_DIR.test(f) && SOURCE_EXT.test(f) && !NOT_COMPONENT.test(f))
    .sort();
  const reader =
    read ??
    (async (f: string) => {
      const p = path.join(root, f);
      return existsSync(p) ? readFile(p, "utf8") : undefined;
    });
  const findings: ClientBoundaryFinding[] = [];
  for (const file of candidates) {
    let text: string | undefined;
    try {
      text = await reader(file);
    } catch {
      continue;
    }
    if (text === undefined) continue;
    const found = clientOnlyUse(file, text);
    if (found) findings.push({ file, line: found.line, kind: "client-boundary", value: found.name, message: clientBoundaryMessage(found.name) });
  }
  return findings;
}

/** The finding's sentence, e.g. for `useState`. */
export function clientBoundaryMessage(name: string): string {
  return `This file is a Server Component; \`${name}\` needs "use client" at the top of the file (or move it into a client component).`;
}

/**
 * The first client-only feature a module uses, unless it's marked `"use client"` (or is a
 * `"use server"` actions module). Undefined when there is none or the file doesn't parse.
 */
export function clientOnlyUse(file: string, text: string): { name: string; line: number } | undefined {
  let sf: ts.SourceFile;
  try {
    const kind = /\.(tsx|jsx|js|mjs)$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  } catch {
    return undefined;
  }
  // A file with syntax errors is mid-edit or broken; its AST can't be trusted.
  const diagnostics = (sf as unknown as { parseDiagnostics?: readonly unknown[] }).parseDiagnostics;
  if (diagnostics && diagnostics.length) return undefined;

  for (const stmt of sf.statements) {
    if (!ts.isExpressionStatement(stmt) || !ts.isStringLiteral(stmt.expression)) break;
    if (stmt.expression.text === "use client" || stmt.expression.text === "use server") return undefined;
  }

  // Hook names imported from react / next/navigation (aliases too), and namespace/default names.
  const hooks = new Set<string>();
  const namespaces = new Set<string>();
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    if (!HOOK_MODULES.has(stmt.moduleSpecifier.text)) continue;
    const clause = stmt.importClause;
    if (!clause || clause.isTypeOnly) continue;
    if (clause.name) namespaces.add(clause.name.text);
    const nb = clause.namedBindings;
    if (nb && ts.isNamespaceImport(nb)) namespaces.add(nb.name.text);
    if (nb && ts.isNamedImports(nb)) {
      for (const el of nb.elements) {
        if (el.isTypeOnly) continue;
        const imported = (el.propertyName ?? el.name).text;
        if (/^use[A-Z]\w*$/.test(imported)) hooks.add(el.name.text);
      }
    }
  }

  let first: { name: string; pos: number } | undefined;
  const note = (name: string, node: ts.Node) => {
    const pos = node.getStart(sf);
    if (!first || pos < first.pos) first = { name, pos };
  };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isIdentifier(callee) && hooks.has(callee.text)) note(callee.text, callee);
      else if (
        ts.isPropertyAccessExpression(callee) &&
        ts.isIdentifier(callee.expression) &&
        namespaces.has(callee.expression.text) &&
        /^use[A-Z]\w*$/.test(callee.name.text)
      )
        note(callee.name.text, callee);
    } else if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name) && /^on[A-Z]\w*$/.test(node.name.text)) {
      const tag = node.parent.parent.tagName;
      if (ts.isIdentifier(tag) && /^[a-z]/.test(tag.text)) note(node.name.text, node.name);
    } else if (ts.isIdentifier(node) && BROWSER_GLOBALS.has(node.text) && isGlobalRead(node)) {
      note(node.text, node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (!first) return undefined;
  return { name: first.name, line: sf.getLineAndCharacterOfPosition(first.pos).line + 1 };
}

/** An identifier used as a value (not a property name, declaration, or `typeof x` guard). */
function isGlobalRead(id: ts.Identifier): boolean {
  const p = id.parent;
  if (ts.isPropertyAccessExpression(p) && p.name === id) return false;
  if (ts.isTypeOfExpression(p)) return false;
  if ((ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p) || ts.isMethodDeclaration(p)) && p.name === id) return false;
  if ((ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isFunctionDeclaration(p)) && p.name === id) return false;
  if (ts.isImportSpecifier(p) || ts.isJsxAttribute(p)) return false;
  if (ts.isTypeReferenceNode(p) || ts.isQualifiedName(p)) return false;
  return true;
}
