/**
 * An MCP tool from the master doc's set (#143), built on its `@inspa/protocol` schema: the JSON Schema the
 * server lists is `mcpToolJsonSchema(name)`, and every call's arguments are checked with `mcpToolInput(name, …)`
 * before the tool runs, so a tool in the set has one shape and no hand-written copy of it. The tool's own `run`
 * gets the parsed arguments (defaults filled in) and keeps only the checks a schema can't say (non-empty,
 * one line, inside the project root, on the local dev server, not locked).
 */
import { mcpToolInput, mcpToolJsonSchema, type McpToolInput, type McpToolName } from "@inspa/protocol";
import { clip } from "./quote.js";
import type { McpTool, McpToolContext, McpToolResult } from "./types.js";

export interface ProtocolToolDef<N extends McpToolName> {
  name: N;
  description: string;
  run(args: McpToolInput<N>, ctx: McpToolContext): Promise<McpToolResult>;
}

/**
 * The refusal for arguments that don't fit the tool's protocol schema. zod's message can quote the caller's
 * input (a strict object names every unknown key, a record names the bad key in its path), so it is clipped
 * like any other message passed through to a result (#1062).
 */
export function invalidArguments(name: string, error: string): McpToolResult {
  return { isError: true, content: [{ type: "text", text: `Invalid arguments for ${name}: ${clip(error)}` }] };
}

/** An `McpTool` whose input schema and argument check come from `@inspa/protocol`. */
export function protocolTool<N extends McpToolName>(def: ProtocolToolDef<N>): McpTool {
  return {
    name: def.name,
    description: def.description,
    inputSchema: mcpToolJsonSchema(def.name),
    async run(args, ctx) {
      const parsed = mcpToolInput(def.name, args);
      if (!parsed.ok) return invalidArguments(def.name, parsed.error);
      return def.run(parsed.value, ctx);
    },
  };
}
