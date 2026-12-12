/**
 * `inspa mcp`'s bridge to the daemon's scope coordinator (#556, master doc › AG-Runtime "MCP tools agents get for
 * working together"). `inspa mcp` is a process of its own, started by the coding agent in the user's terminal; the
 * leases its agent asks for must be on the daemon's run scheduler, beside inspa's own runs. So its coordination tools
 * (`claim_scope`, `release_scope`, `report_progress`, `post_comment`, `list_runs`) are these: the same names,
 * descriptions and input schemas as the daemon's (coordination-tools.ts), each call forwarded to the daemon's
 * `POST /api/coordination/call` (protocol `coordinationCallCommand`) with the MCP client's name, and the daemon's
 * answer returned as it is. Every other tool call renews the client's leases (`POST /api/coordination/touch`).
 *
 * The daemon is found per call (`.inspa/server.json`, like `record_step`), so one started after `inspa mcp`, or
 * restarted, is still reached. None running, or one with no design session: an error result saying so, nothing held.
 *
 * `ask_designer` is not bridged: `inspa mcp` keeps the runs desk's (`tools/ask-designer.ts`), because the editor does
 * not render the coordinator's `question.asked` card yet (protocol `BRIDGED_COORDINATION_TOOLS`).
 */
import {
  BRIDGED_COORDINATION_TOOLS,
  coordinationCallCommand,
  coordinationTouchCommand,
  mcpCoordinationInput,
  mcpCoordinationJsonSchema,
  type BridgedCoordinationTool,
} from "@inspa/protocol";
import { TOKEN_HEADER } from "../guard.js";
import { readServerInfo } from "../selection-api.js";
import { COORDINATION_TOOL_DESCRIPTIONS } from "./coordination-tools.js";
import { invalidArguments } from "./protocol-tool.js";
import type { McpTool, McpToolResult } from "./types.js";

/** A coordination call answers at once (no tool here waits on the designer). */
const CALL_TIMEOUT_MS = 10_000;
/** A heartbeat is best effort: a slow one is dropped, the next call renews the lease. */
const TOUCH_TIMEOUT_MS = 2_000;

const error = (text: string): McpToolResult => ({
  isError: true,
  content: [{ type: "text", text }],
});

/** POST `body` to the daemon serving `root`: the response, or why there is none. */
async function postDaemon(root: string, path: string, body: unknown, timeoutMs: number): Promise<Response | "not-running" | "unreachable"> {
  const info = readServerInfo(root);
  if (!info) return "not-running";
  try {
    return await fetch(new URL(path, info.url), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(info.token ? { [TOKEN_HEADER]: info.token } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return "unreachable";
  }
}

function bridgedTool(name: BridgedCoordinationTool): McpTool {
  return {
    name,
    description: COORDINATION_TOOL_DESCRIPTIONS[name],
    inputSchema: mcpCoordinationJsonSchema(name),
    async run(args, ctx) {
      // Checked here too, so a bad call is answered in the same words without a daemon.
      const parsed = mcpCoordinationInput(name, args);
      if (!parsed.ok) return invalidArguments(name, parsed.error);
      const res = await postDaemon(
        ctx.root,
        coordinationCallCommand.path,
        {
          ...(ctx.client ? { client: ctx.client } : {}),
          tool: name,
          args: parsed.value,
        },
        CALL_TIMEOUT_MS,
      );
      if (res === "not-running")
        return error("Inspa isn't running in this project, so no other agents are coordinated here. Go ahead without a lease, or start Inspa.");
      if (res === "unreachable") return error("Inspa isn't reachable, so no lease could be asked for. Try again in a moment.");
      const body = (await res.json().catch(() => ({}))) as unknown;
      const ok = coordinationCallCommand.response.safeParse(body);
      if (res.ok && ok.success) return ok.data.result as McpToolResult;
      if (res.status === 404) return error("Inspa is running without a design open here, so there are no leases to coordinate. Go ahead without one.");
      const why = (body as { error?: unknown }).error;
      return error(`Inspa couldn't run ${name}: ${typeof why === "string" ? why : res.statusText}.`);
    },
  };
}

/** The coordination tools `inspa mcp` serves, each forwarded to the daemon. */
export function bridgedCoordinationTools(): McpTool[] {
  return BRIDGED_COORDINATION_TOOLS.map(bridgedTool);
}

/** Whether `name` is one of {@link bridgedCoordinationTools} (those renew the client's leases on the daemon themselves). */
export function isBridgedCoordinationTool(name: string): boolean {
  return (BRIDGED_COORDINATION_TOOLS as readonly string[]).includes(name);
}

/** Renew `client`'s leases on the daemon serving `root` (any tool call it made). Best effort: never throws. */
export async function touchDaemonLeases(root: string, client: string | undefined): Promise<void> {
  const res = await postDaemon(root, coordinationTouchCommand.path, client ? { client } : {}, TOUCH_TIMEOUT_MS);
  if (typeof res !== "string") await res.body?.cancel().catch(() => undefined);
}
