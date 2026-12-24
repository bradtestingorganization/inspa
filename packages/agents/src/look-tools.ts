/**
 * The tools of Inspa's own MCP server that the chat's agent gets: the ones that only look (the running page, its
 * errors and styles, who uses what, the comments). Those that change or record something stay out: Inspa lands and
 * records a chat's edit itself. `resolve_element` stays out too, since it prints any file of the project.
 */
export const LOOK_TOOLS = ["screenshot", "get_page_errors", "get_styles", "find_usages", "get_comments", "compare_with_main"] as const;

/** The server's name in a Claude run; `inspa` is the in-process one that asks the designer (claude-ask.ts). */
export const LOOK_SERVER = "inspa_app";

/** Steps a scoped run gets on top of `SCOPED_MAX_TURNS` when it can look: a screenshot, the errors, and a fix. */
export const LOOK_TURNS = 3;

/** How to start Inspa's MCP server for a run, without the tools it offers. */
export interface LookServer {
  command: string;
  args: string[];
}

const LOOK_NAMES: ReadonlySet<string> = new Set(LOOK_TOOLS.map((t) => `mcp__${LOOK_SERVER}__${t}`));
export const isLookTool = (toolName: string): boolean => LOOK_NAMES.has(toolName);

const withTools = (s: LookServer, tools: readonly string[]) => ({ command: s.command, args: [...s.args, "--tools", tools.join(",")] });

/** Claude Code's `mcpServers` entry. */
export function claudeLookServer(s: LookServer): Record<string, unknown> {
  return { [LOOK_SERVER]: { type: "stdio", ...withTools(s, LOOK_TOOLS) } };
}

/**
 * Codex's `mcp_servers` entry. It takes the place of the `inspa` server the user may have added for Codex in their
 * terminal, whose every tool a run would see. Codex refuses a tool that needs approval in a run nobody can approve,
 * hence `approve`; `ask_designer` waits for a person, hence the long timeout.
 */
export function codexLookServer(s: LookServer, canAsk: boolean): Record<string, Record<string, string | number | string[]>> {
  const tools = [...LOOK_TOOLS, ...(canAsk ? ["ask_designer"] : [])];
  return { inspa: { ...withTools(s, tools), enabled_tools: tools, default_tools_approval_mode: "approve", tool_timeout_sec: 3600 } };
}
