/**
 * MCP tools `list_tokens` and `list_components` (#589): hand an agent the
 * project's design system in one read-only call, so it reuses tokens and
 * shared components instead of inventing values. Discovery is `@inspa/core`.
 *
 * `list_tokens` is in the master doc's set (#143): its input schema comes from `@inspa/protocol`.
 * `list_components` is outside the set and keeps its own schema.
 */
import { countUsages, discoverComponents, loadConfig, readTokenModel, type TokenModelEntry, tokenUsageCounts } from "@inspa/core";
import { protocolTool } from "../protocol-tool.js";
import { clip, quote } from "../quote.js";
import type { McpTool, McpToolResult } from "../types.js";

/** Most rows returned by one call; the rest is summarised with a note. */
export const LIST_CAP = 200;
/** Usage counts are a full-tree scan per component: only when the list is this short. */
export const USAGE_COUNT_MAX = 30;

const QUERY_SCHEMA = {
  type: "object",
  properties: {
    query: {
      type: "string",
      description: "Case-insensitive substring filter.",
    },
  },
  additionalProperties: false,
} as const;

function errorResult(text: string): McpToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}

function textResult(text: string): McpToolResult {
  return { content: [{ type: "text", text }] };
}

/** `undefined` when absent, the lowercased query, or an error message. */
function readQuery(args: Record<string, unknown>): { query?: string } | { error: string } {
  const q = args?.query;
  if (q === undefined || q === null) return {};
  if (typeof q !== "string") return { error: `"query" must be a string, got ${typeof q}.` };
  const trimmed = q.trim().toLowerCase();
  return trimmed ? { query: trimmed } : {};
}

function capNote(total: number, shown: number): string[] {
  return total > shown ? [`… ${total - shown} more, narrow with query.`] : [];
}

/** The token's value in each mode where it differs from its base value: `dark: #1c1c1f`. */
function modeValues(t: TokenModelEntry): string[] {
  const base = t.values.base ?? "";
  return Object.keys(t.resolved)
    .filter((mode) => mode !== "base" && (mode in t.values ? t.values[mode] !== base : t.resolved[mode] !== t.resolved.base))
    .map((mode) => `${mode}: ${t.values[mode] ?? t.resolved[mode]}`);
}

function tokenLine(t: TokenModelEntry, uses: number): string {
  return [`${t.name}: ${t.values.base ?? ""}  (${t.file})`, ...modeValues(t), uses === 1 ? "1 use" : `${uses} uses`].join("; ");
}

export const listTokens: McpTool = protocolTool({
  name: "list_tokens",
  description:
    "List the project's design tokens (CSS custom properties / tokens.json): name, value, file, its value in each other " +
    "mode (such as dark), and how many places use it. " +
    "Use these instead of hard-coded colors, spacing or fonts. Optional `query` filters by name or value.",
  async run(args, ctx) {
    const q = readQuery(args);
    if ("error" in q) return errorResult(q.error);
    try {
      const tokens = readTokenModel(ctx.root);
      const matches = q.query ? tokens.filter((t) => [t.name, ...Object.values(t.values)].some((v) => v.toLowerCase().includes(q.query!))) : tokens;
      if (matches.length === 0) {
        return textResult(q.query ? `No tokens match ${quote(q.query)} (${tokens.length} tokens in total).` : "No design tokens found.");
      }
      const shown = matches.slice(0, LIST_CAP);
      const uses = new Map(tokenUsageCounts(ctx.root).tokens.map((t) => [t.token, t.count]));
      const lines = [
        `${matches.length} token${matches.length === 1 ? "" : "s"}${q.query ? ` matching ${quote(q.query)}` : ""}:`,
        ...shown.map((t) => tokenLine(t, uses.get(t.name) ?? 0)),
        ...capNote(matches.length, shown.length),
      ];
      return textResult(lines.join("\n"));
    } catch (err) {
      return errorResult(`Could not read tokens: ${clip((err as Error).message)}`);
    }
  },
});

export const listComponents: McpTool = {
  name: "list_components",
  description:
    "List the project's shared components (exports under src/components or the configured dirs): name, file and, " +
    `for lists of ${USAGE_COUNT_MAX} or fewer, how many JSX uses each has. Reuse these instead of rebuilding markup. ` +
    "Optional `query` filters by name or file.",
  inputSchema: QUERY_SCHEMA,
  async run(args, ctx) {
    const q = readQuery(args);
    if ("error" in q) return errorResult(q.error);
    try {
      const all = discoverComponents(ctx.root, loadConfig(ctx.root));
      const matches = q.query ? all.filter((c) => c.name.toLowerCase().includes(q.query!) || c.file.toLowerCase().includes(q.query!)) : all;
      if (matches.length === 0) {
        return textResult(q.query ? `No components match ${quote(q.query)} (${all.length} in total).` : "No shared components found.");
      }
      const shown = matches.slice(0, LIST_CAP);
      const withUses = matches.length <= USAGE_COUNT_MAX;
      const lines = [
        `${matches.length} component${matches.length === 1 ? "" : "s"}${q.query ? ` matching ${quote(q.query)}` : ""}:`,
        ...shown.map((c) => {
          const uses = withUses ? `, ${countUsages(ctx.root, c.name)} uses` : "";
          return `${c.name}  (${c.file}:${c.line}${uses})`;
        }),
        ...capNote(matches.length, shown.length),
      ];
      if (!withUses) lines.push(`Usage counts omitted for more than ${USAGE_COUNT_MAX} components; narrow with query.`);
      return textResult(lines.join("\n"));
    } catch (err) {
      return errorResult(`Could not list components: ${clip((err as Error).message)}`);
    }
  },
};

export const tools: McpTool[] = [listTokens, listComponents];
