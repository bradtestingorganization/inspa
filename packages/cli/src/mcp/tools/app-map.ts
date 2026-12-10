/**
 * MCP tools `get_canvas` and `find_usages` (#991): tell an agent which screens the
 * app has (so it screenshots the right route) and where a component or token is
 * used (its blast radius) before it edits one. Read-only; discovery is `@inspa/core`
 * (`discoverRoutes` from the Pages tab, `findTokenRefs` from Where used).
 *
 * `get_canvas` is in the master doc's set (#143): its input schema comes from `@inspa/protocol`.
 * It was `list_routes`; no alias is kept.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  discoverComponents,
  discoverRoutes,
  discoverTokens,
  findTokenRefs,
  loadConfig,
  walkProjectFiles,
} from "@inspa/core";
import { protocolTool } from "../protocol-tool.js";
import { clip, QUOTE_MAX } from "../quote.js";
import type { McpTool, McpToolResult } from "../types.js";

/** Most usages listed by one `find_usages` call; the rest is summarised as a count. */
export const USAGE_CAP = 100;

function errorResult(text: string): McpToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}

function textResult(text: string): McpToolResult {
  return { content: [{ type: "text", text }] };
}

export const getCanvas: McpTool = protocolTool({
  name: "get_canvas",
  description:
    "List the app's screens (its routes): path, label, where each is declared and the page file that draws it. Found from react-router config, " +
    "file-based route folders (src/pages, app/routes, ...) or nav links. Dynamic routes (`:id`, `*`) need a value " +
    "before they can be opened or screenshotted.",
  async run(_args, ctx) {
    try {
      const { router, routes } = discoverRoutes(ctx.root);
      if (routes.length === 0) return textResult("No routes found (no react-router config, route folders or nav links).");
      const lines = [
        `${routes.length} route${routes.length === 1 ? "" : "s"} (from ${router}):`,
        ...routes.map(
          (r) =>
            `${r.path}  "${r.label}"${r.dynamic ? " [dynamic]" : ""}  (${r.file}:${r.line})` +
            (r.page ? `  drawn by ${r.page.file}:${r.page.line}${r.page.component ? ` (${r.page.component})` : ""}` : "") +
            (r.layouts?.length ? `  in ${r.layouts.join(" > ")}` : ""),
        ),
      ];
      return textResult(lines.join("\n"));
    } catch (err) {
      return errorResult(`Could not list routes: ${clip((err as Error).message)}`);
    }
  },
});

const SOURCE_FILE = /\.(tsx|jsx|ts|js)$/;
const SKIP_FILE = /\.d\.ts$|\.(test|spec|stories)\.[jt]sx?$/;
const COMPONENT_NAME = /^[A-Z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*$/;

export interface CallSite { file: string; line: number; text: string }

/**
 * JSX call sites of `<component` under `root`: the same text scan and file filter as
 * core `countUsages`, so `callSites(root, X).length === countUsages(root, X)`.
 */
export function callSites(root: string, component: string): CallSite[] {
  const escaped = component.replace(/\./g, "\\.");
  const re = new RegExp(`<${escaped}(?=[\\s/>])`, "g");
  const abs = path.resolve(root);
  const out: CallSite[] = [];
  for (const f of walkProjectFiles(abs)) {
    if (!SOURCE_FILE.test(f) || SKIP_FILE.test(f)) continue;
    const rel = path.relative(abs, f).split(path.sep).join("/");
    // Match the whole file (not line by line) so a tag whose name ends its
    // line (`<Name` + props on the next lines) still counts, as in countUsages.
    const src = readFileSync(f, "utf8");
    const lines = src.split(/\r?\n/);
    const lineStarts = [0];
    for (let i = 0; i < src.length; i++) if (src[i] === "\n") lineStarts.push(i + 1);
    for (const m of src.matchAll(re)) {
      let lo = 0;
      let hi = lineStarts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (lineStarts[mid]! <= m.index!) lo = mid;
        else hi = mid - 1;
      }
      const t = (lines[lo] ?? "").trim();
      out.push({ file: rel, line: lo + 1, text: t.length > 120 ? `${t.slice(0, 117)}...` : t });
    }
  }
  return out.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

function editDistance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j]!;
      prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length]!;
}

/** Up to `n` names closest to `want` (substring matches first, then by edit distance). */
export function closestNames(want: string, names: string[], n = 3): string[] {
  const w = want.toLowerCase();
  const limit = Math.max(3, Math.floor(w.length / 2));
  return [...new Set(names)]
    .map((name) => {
      const l = name.toLowerCase();
      // Edit distance is at least the length difference: skip the O(n·m) work when it can't pass (#1062).
      const score = l.includes(w) || w.includes(l) ? 0 : Math.abs(w.length - l.length) > limit ? Infinity : editDistance(w, l);
      return { name, score };
    })
    .filter((x) => x.score <= limit)
    .sort((a, b) => a.score - b.score || a.name.localeCompare(b.name))
    .slice(0, n)
    .map((x) => x.name);
}

/** No real component or token name is this long; longer ones are not scanned for (#1062). */
const MAX_NAME = 500;

function notFound(kind: "component" | "token", name: string, known: string[]): McpToolResult {
  const near = closestNames(name, known);
  const hint = near.length ? `; did you mean ${near.join(", ")}?` : known.length ? "." : ` (the project has no ${kind}s).`;
  return textResult(`No ${kind} named ${clip(name, QUOTE_MAX)}${hint}`);
}

function capped<T>(items: T[], fmt: (x: T) => string): string[] {
  const shown = items.slice(0, USAGE_CAP).map(fmt);
  return items.length > USAGE_CAP ? [...shown, `… and ${items.length - USAGE_CAP} more.`] : shown;
}

export const findUsages: McpTool = {
  name: "find_usages",
  description:
    "Where a shared component or design token is used, to judge the blast radius of changing it. Pass exactly one of " +
    "`component` (e.g. \"Button\": lists each JSX call site file:line) or `token` (e.g. \"--color-accent\": lists " +
    `each referencing file:line, declarations last). At most ${USAGE_CAP} entries are listed.`,
  inputSchema: {
    type: "object",
    properties: {
      component: { type: "string", description: "Component name, e.g. Button." },
      token: { type: "string", description: "Token name, e.g. --color-accent." },
    },
    additionalProperties: false,
  },
  async run(args, ctx) {
    const component = args?.component;
    const token = args?.token;
    const has = (v: unknown) => v !== undefined && v !== null;
    if (has(component) === has(token)) return errorResult('Pass exactly one of "component" or "token".');
    const value = has(component) ? component : token;
    if (typeof value !== "string" || !value.trim()) return errorResult(`"${has(component) ? "component" : "token"}" must be a non-empty string.`);
    const name = value.trim();
    try {
      const config = loadConfig(ctx.root);
      if (has(component)) {
        const known = discoverComponents(ctx.root, config).map((c) => c.name);
        if (!COMPONENT_NAME.test(name) || name.length > MAX_NAME) return notFound("component", name, known);
        const sites = callSites(ctx.root, name);
        if (sites.length === 0) {
          if (!known.includes(name)) return notFound("component", name, known);
          return textResult(`<${name}> is declared but has no JSX uses.`);
        }
        return textResult(
          [`<${name}>: ${sites.length} use${sites.length === 1 ? "" : "s"}:`, ...capped(sites, (s) => `${s.file}:${s.line}  ${s.text}`)].join("\n"),
        );
      }
      const known = discoverTokens(ctx.root, config).tokens.map((t) => t.name);
      if (name.length > MAX_NAME) return notFound("token", name, known);
      const { refs, truncated } = findTokenRefs(ctx.root, name, USAGE_CAP + 1000);
      if (refs.length === 0) return notFound("token", name, known);
      const uses = refs.filter((r) => !r.definition).length;
      const head = `${name}: ${uses} use${uses === 1 ? "" : "s"}, ${refs.length - uses} declaration${refs.length - uses === 1 ? "" : "s"}${truncated ? " (scan truncated)" : ""}:`;
      return textResult([head, ...capped(refs, (r) => `${r.file}:${r.line}${r.definition ? " [declaration]" : ""}  ${r.text}`)].join("\n"));
    } catch (err) {
      return errorResult(`Could not find usages: ${clip((err as Error).message)}`);
    }
  },
};

export const tools: McpTool[] = [getCanvas, findUsages];
