/**
 * MCP tool `resolve_element` (#587): turn a `data-inspa-src` value (or file + line) into
 * the exact source context an agent needs: file, line, enclosing component, surrounding
 * source and the project's design tokens. Reuses `buildContext` from @inspa/core.
 */
import { buildContext, PathOutsideRootError } from "@inspa/core";
import type { McpTool, McpToolResult } from "../types.js";

const fail = (text: string): McpToolResult => ({ isError: true, content: [{ type: "text", text }] });

const isPositiveInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0;

/** Turn the tool's arguments into a `file:line[:column]` string, or an error message. */
export function toSrc(args: Record<string, unknown>): string | { error: string } {
  if (args.src !== undefined) {
    if (typeof args.src !== "string" || !/^.+:\d+(?::\d+)?$/.test(args.src.trim())) {
      return { error: `"src" must look like "src/billing/InvoiceTable.tsx:42:5" (got ${JSON.stringify(args.src)}).` };
    }
    const line = Number(/:(\d+)(?::\d+)?$/.exec(args.src.trim())![1]);
    if (line < 1) return { error: `Line numbers start at 1 (got ${JSON.stringify(args.src)}).` };
    return args.src.trim();
  }
  if (typeof args.file !== "string" || !args.file) {
    return { error: 'Pass either "src" (a data-inspa-src value like "src/App.tsx:12:5") or "file" and "line".' };
  }
  if (!isPositiveInt(args.line)) return { error: `"line" must be a whole number from 1 (got ${JSON.stringify(args.line)}).` };
  if (args.column !== undefined && !isPositiveInt(args.column)) {
    return { error: `"column" must be a whole number from 1 (got ${JSON.stringify(args.column)}).` };
  }
  return `${args.file}:${args.line}${args.column !== undefined ? `:${args.column}` : ""}`;
}

export const tool: McpTool = {
  name: "resolve_element",
  description:
    "Find the exact source of a UI element in this React project. Pass the element's data-inspa-src " +
    'attribute (e.g. "src/billing/InvoiceTable.tsx:42:5") or a file and line. Returns the file (relative to ' +
    "the project root), line, column, the enclosing component, the surrounding source with its start line, " +
    "and the project's design tokens.",
  inputSchema: {
    type: "object",
    properties: {
      src: { type: "string", description: 'A data-inspa-src value: "<file>:<line>[:<column>]".' },
      file: { type: "string", description: "Source file relative to the project root (when not passing src)." },
      line: { type: "integer", minimum: 1, description: "1-based line (with file)." },
      column: { type: "integer", minimum: 1, description: "1-based column (optional, with file)." },
    },
    additionalProperties: false,
  },
  async run(args, ctx) {
    const src = toSrc(args ?? {});
    if (typeof src !== "string") return fail(src.error);
    let context;
    try {
      context = buildContext({ root: ctx.root, src });
    } catch (e) {
      if (e instanceof PathOutsideRootError) return fail(`${e.message}. Only files inside ${ctx.root} can be resolved.`);
      return fail((e as Error).message);
    }
    const result = {
      file: context.file,
      line: context.line,
      ...(context.column !== undefined ? { column: context.column } : {}),
      component: context.componentSource
        ? {
            name: context.componentSource.name,
            startLine: context.componentSource.startLine,
            endLine: context.componentSource.endLine,
          }
        : null,
      surroundingSource: context.surroundingSource,
      surroundingStartLine: context.surroundingStartLine,
      tokens: context.tokens.tokens.map((t) => ({ name: t.name, value: t.value, file: t.file })),
      tokenFiles: context.tokens.files,
    };
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
  },
};
