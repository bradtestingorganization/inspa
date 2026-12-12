import { mcpConfiguredIn, readMcpPresence } from "../mcp/presence.js";
import { isRead, reply, type RouteFactory } from "./types.js";
import { inspaHere } from "../inspa-command.js";

/** What an agent runs to start inspa's MCP server (as `inspa init` writes it into `.mcp.json`). */
export const mcpCommand = (): string => inspaHere("mcp");

/** `GET /api/mcp/status` (#314, C10 Settings › Connections): whether `inspa mcp` is running for this project. */
export function mcpStatus(root: string, alive?: (pid: number) => boolean) {
  const processes = readMcpPresence(root, alive);
  const clients = [...new Set(processes.flatMap((p) => (p.client ? [p.client] : [])))];
  return {
    state: processes.length > 0 ? ("running" as const) : ("stopped" as const),
    clients,
    processes,
    configured: mcpConfiguredIn(root),
    command: mcpCommand(),
  };
}

export const createMcpStatusRoutes: RouteFactory = (ctx) => (req, res, path) => {
  if (path !== "/api/mcp/status") return false;
  if (!isRead(req)) return reply(res, { error: "method not allowed" }, 405);
  const root = ctx.projectRoot;
  if (!root) return reply(res, { error: "no project root" }, 404);
  return reply(res, mcpStatus(root));
};
