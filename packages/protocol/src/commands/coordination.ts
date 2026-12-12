/**
 * The bridge from the stdio `inspa mcp` to the daemon's scope coordinator (#556, master doc › AG-Runtime "MCP tools
 * agents get for working together"). An agent started in the user's own terminal talks to `inspa mcp`, a process of
 * its own; the leases it asks for must be the daemon's, on the one run scheduler every run of the project goes
 * through. So `inspa mcp` forwards each coordination tool call to the daemon:
 *
 * - `coordination.call { client?, tool, args }`: run `tool` on the daemon's coordinator as MCP client `client` (its
 *   name from `initialize`; none: the coordinator's unnamed client). Answers with the tool's MCP result, an error
 *   result included (bad arguments, a lease that is not yours): the call itself is `200` either way. Every call renews
 *   the client's leases.
 * - `coordination.touch { client? }`: a sign of life from `client` (any other tool call it made): its leases are renewed.
 *
 * `ask_designer` is not bridged: `inspa mcp` keeps the runs desk's (`POST /api/runs/ask`, the run card), because the
 * editor does not render the coordinator's `question.asked` card yet. {@link BRIDGED_COORDINATION_TOOLS} is the set.
 */

import { z } from "zod";
import { defineCommand } from "./command.js";
import { McpToolResultSchema } from "../mcp/tools.js";

/** The coordination tools `inspa mcp` forwards to the daemon: all but `ask_designer` (see above). */
export const BRIDGED_COORDINATION_TOOLS = ["claim_scope", "release_scope", "report_progress", "post_comment", "list_runs"] as const;
export type BridgedCoordinationTool = (typeof BRIDGED_COORDINATION_TOOLS)[number];

/** An MCP client's name, as it gave it in `initialize`. */
const ClientSchema = z.string().min(1).max(200).optional();

export const CoordinationCallRequestSchema = z.object({
  client: ClientSchema,
  tool: z.enum(BRIDGED_COORDINATION_TOOLS),
  /** The tool's arguments, checked by the daemon against the tool's own input schema. */
  args: z.record(z.string(), z.unknown()).optional(),
});
export type CoordinationCallRequest = z.infer<typeof CoordinationCallRequestSchema>;

export const coordinationCallCommand = defineCommand({
  name: "coordination.call",
  group: "coordination",
  method: "POST",
  path: "/api/coordination/call",
  summary:
    "Run one MCP coordination tool (claim_scope, release_scope, report_progress, post_comment, list_runs) on the daemon's coordinator for an MCP client: inspa mcp's bridge.",
  request: CoordinationCallRequestSchema,
  response: z.object({ ok: z.literal(true), result: McpToolResultSchema }),
});

export const CoordinationTouchRequestSchema = z.object({
  client: ClientSchema,
});

export const coordinationTouchCommand = defineCommand({
  name: "coordination.touch",
  group: "coordination",
  method: "POST",
  path: "/api/coordination/touch",
  summary: "A sign of life from an MCP client (any tool call): its leases on the daemon's scheduler are renewed.",
  request: CoordinationTouchRequestSchema,
  response: z.object({ ok: z.literal(true) }),
});

export const coordinationCommands = [coordinationCallCommand, coordinationTouchCommand] as const;
