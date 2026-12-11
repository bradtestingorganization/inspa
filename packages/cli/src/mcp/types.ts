export interface McpToolContent {
  type: "text";
  text: string;
}
export interface McpImageContent {
  type: "image";
  data: string;
  mimeType: string;
}
export interface McpToolResult {
  content: Array<McpToolContent | McpImageContent>;
  isError?: boolean;
}
export interface McpToolContext {
  root: string;
  /** The connected client's name from MCP `initialize` (`clientInfo.name`, e.g. `claude-code`), when it sent one. */
  client?: string;
  /** Aborted when the client cancels the call or goes away (a tool that waits, like `ask_designer`, stops waiting). */
  signal?: AbortSignal;
}
export interface McpTool {
  name: string;
  description: string;
  /** JSON Schema for the arguments object. */
  inputSchema: Record<string, unknown>;
  run(args: Record<string, unknown>, ctx: McpToolContext): Promise<McpToolResult>;
}
