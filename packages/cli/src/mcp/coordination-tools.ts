/**
 * The MCP coordination tools backed by a {@link ScopeCoordinator} (#199): `claim_scope`, `release_scope`,
 * `report_progress`, `list_runs`. Each takes its input schema from `@inspa/protocol` (`MCP_COORDINATION_TOOLS`) and
 * answers with its structured result as JSON text.
 *
 * Not in `tools/` on purpose: that folder is discovered and always served, and these need a scheduler to stand on.
 * `createMcpServer` adds them only when it is given a coordinator, so a server without one never lists tools that
 * could only fail. `ask_designer` stays the runs desk's tool (`tools/ask-designer.ts`); `post_comment` comes later.
 */
import { mcpCoordinationInput, mcpCoordinationJsonSchema, type McpCoordinationInput, type McpCoordinationToolName } from "@inspa/protocol";
import type { ScopeCoordinator } from "./coordination.js";
import { invalidArguments } from "./protocol-tool.js";
import type { McpTool, McpToolContext, McpToolResult } from "./types.js";

const json = (value: unknown, isError = false): McpToolResult => ({
  ...(isError ? { isError } : {}),
  content: [{ type: "text", text: JSON.stringify(value) }],
});

function coordinationTool<N extends McpCoordinationToolName>(
  name: N,
  description: string,
  run: (args: McpCoordinationInput<N>, ctx: McpToolContext, coordinator: ScopeCoordinator) => McpToolResult,
  coordinator: ScopeCoordinator,
): McpTool {
  return {
    name,
    description,
    inputSchema: mcpCoordinationJsonSchema(name),
    async run(args, ctx) {
      const parsed = mcpCoordinationInput(name, args);
      if (!parsed.ok) return invalidArguments(name, parsed.error);
      return run(parsed.value, ctx, coordinator);
    },
  };
}

/** The coordination tools on `coordinator`. */
export function coordinationTools(coordinator: ScopeCoordinator): McpTool[] {
  return [
    coordinationTool(
      "claim_scope",
      "Ask for a write lease on the files you are about to change, before writing them. Answers granted (write), queued " +
        "(another agent holds an overlapping lease: wait and call again with the same files) or refused (a locked element). " +
        "Every tool call keeps your leases alive; one not renewed for 30 s is released. Give it back with release_scope.",
      (args, ctx, c) => json(c.claim(ctx.client, args.files, args.elements ?? [])),
      coordinator,
    ),
    coordinationTool(
      "release_scope",
      "Give a lease back when you are done with those files: your edits to them land as one step, and the next agent waiting on them starts.",
      (args, ctx, c) => {
        const r = c.release(ctx.client, args.leaseId);
        return r.ok ? json({ released: args.leaseId, state: r.state }) : json({ error: r.error }, true);
      },
      coordinator,
    ),
    coordinationTool(
      "report_progress",
      "Tell the designer what you plan and what you are doing now, for the Runs dock. Also keeps your lease alive.",
      (args, ctx, c) => {
        const progress = { status: args.status, ...(args.plan ? { plan: args.plan } : {}), ...(args.step ? { step: args.step } : {}) };
        return c.report(ctx.client, args.runId, progress) ? json({ ok: true }) : json({ error: `No run ${args.runId} of yours.` }, true);
      },
      coordinator,
    ),
    coordinationTool(
      "list_runs",
      "See every run in this project: who and which agent, the files and elements it holds, and its state. Stay out of the way of running ones.",
      (_args, _ctx, c) => json({ runs: c.list() }),
      coordinator,
    ),
  ];
}
