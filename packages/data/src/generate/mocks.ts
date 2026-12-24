/**
 * DA-4 step 1, "Reuse the repo's mocks" (no AI): fake data the team already wrote, read statically and converted to
 * fixtures for the endpoints it covers. Read: MSW handlers whose response is a literal (`http.get('/api/x', () =>
 * HttpResponse.json([...]))`, `rest`/`ctx.json` too), `__mocks__/*.json` and `*.mock.json` named after an endpoint, and
 * exported literals of seed / mocks / fixtures files named after one (`export const invoices = [...]`). Anything that
 * can't be read statically is skipped and listed. The app's code is only read.
 *
 * shortcut: test factories (functions) are not evaluated and Storybook args are only listed as skipped; add them when
 * a project needs it (that takes a sandboxed evaluator, not static reading).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { walkProjectFiles } from "@inspa/core";
import ts = require("typescript");
import { fixtureStem } from "../codec.js";

export interface RepoMock {
  /** The endpoint's manifest key, as the shape finder spells it. */
  key: string;
  body: unknown;
  /** Repo-relative file it was read from. */
  source: string;
}
export interface MockReport {
  mocks: RepoMock[];
  /** What was seen but not converted, with the reason. */
  skipped: string[];
}

const NO = Symbol("not-literal");
const norm = (key: string) => key.replace(/\[[^\]]*\]/g, "[]");
const stem = (w: string) => w.toLowerCase().replace(/ies$/, "y").replace(/s$/, "");
const isWrite = (k: string) => /^(?:POST|PUT|PATCH|DELETE) /.test(k);
const lastWord = (key: string) => {
  const segs = key
    .replace(/^\S+\s/, "")
    .split(".")
    .filter((s) => !s.startsWith("["));
  return stem(segs[segs.length - 1] ?? "");
};

/** The literal value of an expression, or NO. Identifiers resolve to top-level `const`s with a literal. */
function literal(n: ts.Node, consts: Map<string, ts.Expression>, depth = 0): unknown {
  if (depth > 20) return NO;
  if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isSatisfiesExpression(n)) return literal(n.expression, consts, depth + 1);
  if (ts.isStringLiteralLike(n)) return n.text;
  if (ts.isNumericLiteral(n)) return Number(n.text);
  if (n.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (n.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (n.kind === ts.SyntaxKind.NullKeyword) return null;
  if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.MinusToken) {
    const v = literal(n.operand, consts, depth + 1);
    return typeof v === "number" ? -v : NO;
  }
  if (ts.isIdentifier(n)) {
    const init = consts.get(n.text);
    return init ? literal(init, consts, depth + 1) : NO;
  }
  if (ts.isArrayLiteralExpression(n)) {
    const out: unknown[] = [];
    for (const e of n.elements) {
      const v = ts.isSpreadElement(e) ? NO : literal(e, consts, depth + 1);
      if (v === NO) return NO;
      out.push(v);
    }
    return out;
  }
  if (ts.isObjectLiteralExpression(n)) {
    const out: Record<string, unknown> = {};
    for (const p of n.properties) {
      if (ts.isShorthandPropertyAssignment(p)) {
        const init = consts.get(p.name.text);
        const v = init ? literal(init, consts, depth + 1) : NO;
        if (v === NO) return NO;
        out[p.name.text] = v;
        continue;
      }
      if (!ts.isPropertyAssignment(p) || !(ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name))) return NO;
      const v = literal(p.initializer, consts, depth + 1);
      if (v === NO) return NO;
      out[p.name.text] = v;
    }
    return out;
  }
  return NO;
}

const METHODS = new Set(["get", "post", "put", "patch", "delete"]);
const JSON_CALLS = new Set(["HttpResponse.json", "Response.json", "ctx.json"]);
const callName = (e: ts.Expression) => (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression) ? `${e.expression.text}.${e.name.text}` : "");

/** `https://api.x.com/api/invoices/:id` -> `/api/invoices/[id]`; undefined for a wildcard. */
function routeOf(raw: string): string | undefined {
  let p = raw;
  if (/^https?:\/\//.test(p)) {
    try {
      p = new URL(p).pathname;
    } catch {
      return undefined;
    }
  }
  if (!p.startsWith("/") || p.includes("*")) return undefined;
  return p.split("?")[0]!.replace(/:([A-Za-z_][\w-]*)/g, "[$1]");
}

/** Mocks in the repo for the endpoints `known` (manifest keys of the calls the app makes). */
export function readRepoMocks(root: string, known: readonly string[]): MockReport {
  const knownByNorm = new Map(known.map((k) => [norm(k), k]));
  const report: MockReport = { mocks: [], skipped: [] };
  const rel = (f: string) => path.relative(root, f).split(path.sep).join("/");
  const add = (key: string, body: unknown, source: string) => {
    const k = knownByNorm.get(norm(key));
    if (!k) return void report.skipped.push(`${source}: ${key} is not an endpoint the app calls`);
    if (!report.mocks.some((m) => m.key === k)) report.mocks.push({ key: k, body, source });
  };
  for (const file of walkProjectFiles(root)) {
    const r = rel(file);
    if (r.startsWith("inspa/") || r.startsWith(".inspa/") || r.includes("node_modules/")) continue;
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    if (r.endsWith(".json")) {
      if (!/(?:^|\/)(?:__mocks__|mocks?)\/|\.mock\.json$/.test(r)) continue;
      const base = stem(path.basename(r).replace(/(?:\.mock)?\.json$/, ""));
      const key = known.find((k) => lastWord(k) === base && !isWrite(k));
      try {
        const body = JSON.parse(text);
        if (key) add(key, body, r);
        else report.skipped.push(`${r}: no endpoint the app calls is named like it`);
      } catch {
        report.skipped.push(`${r}: not valid JSON`);
      }
      continue;
    }
    if (!/\.[cm]?[tj]sx?$/.test(r)) continue;
    const isHandlers = /\b(?:http|rest)\.(?:get|post|put|patch|delete)\(/.test(text);
    const isSeed = /(?:^|\/)(?:seed|mocks?|fixtures?|factories)[^/]*\.[cm]?[tj]sx?$|\.mock\.[cm]?[tj]sx?$/.test(r);
    if (!isHandlers && !isSeed) {
      if (/\.stories\.[tj]sx?$/.test(r) && /\bargs\s*:/.test(text)) report.skipped.push(`${r}: Storybook args are not read`);
      continue;
    }
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const consts = new Map<string, ts.Expression>();
    for (const st of sf.statements) {
      if (!ts.isVariableStatement(st)) continue;
      for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name) && d.initializer) consts.set(d.name.text, d.initializer);
    }
    if (isSeed) {
      for (const [name, init] of consts) {
        const key = known.find((k) => lastWord(k) === stem(name) && !isWrite(k));
        if (!key) continue;
        const v = literal(init, consts);
        if (v === NO) report.skipped.push(`${r}: ${name} is not a literal`);
        else add(key, v, r);
      }
    }
    const visit = (n: ts.Node): void => {
      if (
        ts.isCallExpression(n) &&
        ts.isPropertyAccessExpression(n.expression) &&
        METHODS.has(n.expression.name.text) &&
        /^(?:http|rest)$/.test(callName(n.expression).split(".")[0]!)
      ) {
        const first = n.arguments[0];
        const route = first && ts.isStringLiteralLike(first) ? routeOf(first.text) : undefined;
        const resolver = n.arguments[1];
        if (route && resolver) {
          let found: ts.CallExpression | undefined;
          const find = (m: ts.Node) => {
            if (!found && ts.isCallExpression(m) && JSON_CALLS.has(callName(m.expression))) found = m;
            else ts.forEachChild(m, find);
          };
          find(resolver);
          const key = fixtureStem({ kind: "rest", method: n.expression.name.text.toUpperCase(), path: route });
          const init = found?.arguments[1] ? literal(found.arguments[1], consts) : undefined;
          const code = init && typeof init === "object" && "status" in init ? (init as { status: unknown }).status : 200;
          if (!found?.arguments[0]) report.skipped.push(`${r}: ${key} has no JSON response to read`);
          else if (typeof code !== "number" || code < 200 || code > 299) report.skipped.push(`${r}: ${key} is an error response (${String(code)}), not data`);
          else {
            const body = literal(found.arguments[0], consts);
            if (body === NO) report.skipped.push(`${r}: ${key} builds its response at run time`);
            else add(key, body, r);
          }
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return report;
}
