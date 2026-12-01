/**
 * The Figma MCP tools a Claude run may use (#738), moved byte-identical from core's src/figma.ts (#200, part 2), which
 * re-exports it. The rest of figma.ts (links, `.mcp.json`, the component inventory) reads the project and stays in core.
 */

/**
 * True for a read-only tool of the given Figma MCP server (`mcp__<server>__get_*`, e.g.
 * `get_design_context`, `get_screenshot`, `get_variable_defs`). Anything else stays denied.
 */
export function isFigmaReadTool(toolName: string, server: string): boolean {
  const prefix = `mcp__${server}__`;
  return toolName.startsWith(prefix) && /^get_[a-z0-9_]+$/.test(toolName.slice(prefix.length));
}
