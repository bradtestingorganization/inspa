/**
 * MCP tool `get_component` (#1220): one component's props, the design tokens it
 * uses and a few real call sites, so an agent reuses it correctly instead of
 * rebuilding its markup. The detail is `componentDetail` from `@inspa/core`.
 */
import { componentCatalog, componentDetail, loadConfig, resolveInside, type CallSite, type ComponentProp } from "@inspa/core";
import type { McpTool, McpToolResult } from "../types.js";
import { LIST_CAP } from "./design-system.js";

/** Call sites shown per component. */
export const CALL_SITE_CAP = 5;
/** Suggestions for an unknown name. */
export const SUGGESTION_CAP = 5;
/** Longest prop type / call-site value printed before it is cut with "…". */
const TEXT_CAP = 120;

function errorResult(text: string): McpToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}

function textResult(text: string): McpToolResult {
  return { content: [{ type: "text", text }] };
}

function clip(s: string, max = TEXT_CAP): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

function capNote(total: number, shown: number, what: string): string[] {
  return total > shown ? [`… ${total - shown} more ${what}.`] : [];
}

/** Levenshtein distance, case-insensitive. */
function distance(a: string, b: string): number {
  a = a.toLowerCase();
  b = b.toLowerCase();
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length]!;
}

/** True if the letters of `q` appear in `n` in order, e.g. "btn" in "button". */
function isSubsequence(q: string, n: string): boolean {
  let i = 0;
  for (const ch of n) if (ch === q[i]) i++;
  return i === q.length;
}

/** How alike: 0 substring either way, 1 abbreviation (subsequence), 2 otherwise. */
function tier(q: string, n: string): number {
  if (n.includes(q) || q.includes(n)) return 0;
  return isSubsequence(q, n) ? 1 : 2;
}

/** Up to `SUGGESTION_CAP` distinct names closest to `name`: substrings, then abbreviations, then by edit distance. */
export function closestNames(name: string, names: string[]): string[] {
  const q = name.toLowerCase();
  return [...new Set(names)]
    .map((n) => ({ n, sub: tier(q, n.toLowerCase()), d: distance(name, n) }))
    .sort((a, b) => a.sub - b.sub || a.d - b.d || a.n.localeCompare(b.n))
    .slice(0, SUGGESTION_CAP)
    .map((x) => x.n);
}

function propLine(p: ComponentProp): string {
  const type = p.inherited ? "(inherited)" : clip(p.type || "unknown");
  const parts = [`- ${p.name}${p.optional ? "?" : ""}: ${type}`, p.optional ? "optional" : "required"];
  if (p.default !== undefined) parts.push(`default ${clip(p.default, 60)}`);
  if (p.values?.length) parts.push(`values ${p.values.map((v) => JSON.stringify(v)).join(" | ")}`);
  const desc = p.description ? ` — ${clip(p.description)}` : "";
  return `${parts.join(", ")}${desc}`;
}

function callSiteLine(s: CallSite): string {
  const props = s.props.map((p) => `${p.name}=${clip(p.value, 40)}`);
  for (const sp of s.spreads) props.push(`{...${clip(sp, 40)}}`);
  return `- ${s.file}:${s.line}  ${props.length ? props.join(" ") : "(no props)"}`;
}

export const getComponent: McpTool = {
  name: "get_component",
  description:
    "Get one shared component's detail so you can reuse it instead of rebuilding its markup: file:line, props " +
    "(type, required, default, allowed union values), the design tokens it uses, and up to " +
    `${CALL_SITE_CAP} real call sites with the props they pass. Pass \`file\` when several components share the name.`,
  inputSchema: {
    type: "object",
    properties: {
      name: { type: "string", description: "Component name, e.g. Button (case-sensitive; see list_components)." },
      file: { type: "string", description: "Project-relative file that declares it, to pick one of several with the same name." },
    },
    required: ["name"],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const name = typeof args?.name === "string" ? args.name.trim() : "";
    if (!name) return errorResult(`"name" must be a non-empty string.`);
    const fileArg = args?.file;
    if (fileArg !== undefined && fileArg !== null && typeof fileArg !== "string") {
      return errorResult(`"file" must be a string, got ${typeof fileArg}.`);
    }
    let file: string | undefined;
    if (typeof fileArg === "string" && fileArg.trim()) {
      try {
        file = resolveInside(ctx.root, fileArg.trim()).rel;
      } catch (e) {
        return errorResult(`${(e as Error).message}. Only files inside ${ctx.root} can be read.`);
      }
    }
    try {
      const config = loadConfig(ctx.root);
      const all = componentCatalog(ctx.root, config);
      const named = all.filter((c) => c.name === name);
      if (named.length === 0) {
        const near = closestNames(name, all.map((c) => c.name));
        return errorResult(
          `No component named "${name}" (${all.length} in total).` +
            (near.length ? ` Closest: ${near.join(", ")}.` : "") +
            " Use list_components to browse.",
        );
      }
      let pick = named;
      if (file !== undefined) {
        pick = named.filter((c) => c.file === file);
        if (pick.length === 0) {
          return errorResult(
            `No component "${name}" in ${file}. It is declared in: ${named.map((c) => `${c.file}:${c.line}`).join(", ")}.`,
          );
        }
      }
      if (pick.length > 1) {
        const shown = pick.slice(0, LIST_CAP);
        return errorResult(
          [
            `${pick.length} components are named "${name}"; pass \`file\` to pick one:`,
            ...shown.map((c) => `- ${c.file}:${c.line}  (${c.uses} uses)`),
            ...capNote(pick.length, shown.length, "candidates"),
          ].join("\n"),
        );
      }
      const d = componentDetail(ctx.root, `${pick[0]!.file}#${name}`, config);
      if (!d) return errorResult(`Component "${name}" disappeared while reading it; try again.`);

      const props = d.props.slice(0, LIST_CAP);
      const tokens = d.tokens.slice(0, LIST_CAP);
      const sites = d.callSites.slice(0, CALL_SITE_CAP);
      const lines = [
        `${d.name}  (${d.file}:${d.line}${d.shared ? ", shared" : ""}, ${d.uses} use${d.uses === 1 ? "" : "s"})`,
        ...(d.description ? [clip(d.description, 400)] : []),
        ...(d.extends.length ? [`Also accepts the props of: ${d.extends.map((e) => clip(e, 80)).join(", ")}`] : []),
        "",
        `Props (${d.props.length}):`,
        ...(props.length ? props.map(propLine) : ["(none)"]),
        ...capNote(d.props.length, props.length, "props"),
        "",
        `Tokens (${d.tokens.length}):`,
        ...(tokens.length ? tokens.map((t) => `- ${t}`) : ["(none)"]),
        ...capNote(d.tokens.length, tokens.length, "tokens"),
        "",
        `Call sites (${d.callSites.length}${d.callSites.length > sites.length ? `, first ${sites.length}` : ""}):`,
        ...(sites.length ? sites.map(callSiteLine) : ["(none)"]),
      ];
      return textResult(lines.join("\n"));
    } catch (err) {
      return errorResult(`Could not read component "${name}": ${(err as Error).message}`);
    }
  },
};

export const tools: McpTool[] = [getComponent];
