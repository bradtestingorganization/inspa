/**
 * The MCP coordination tools backed by a {@link ScopeCoordinator} (#199): `claim_scope`, `release_scope`,
 * `report_progress`, `ask_designer`, `post_comment`, `list_runs`. Each takes its input schema from `@inspa/protocol` (`MCP_COORDINATION_TOOLS`) and
 * answers with its structured result as JSON text.
 *
 * Not in `tools/` on purpose: that folder is discovered and always served, and these need a scheduler to stand on.
 * `createMcpServer` adds them only when it is given a coordinator, so a server without one never lists tools that
 * could only fail. With a coordinator, this `ask_designer` (protocol shape: `question`, `options`, `elementId`; a
 * `question.asked` card answered through `questions.answer`) is served in place of the runs desk's
 * (`tools/ask-designer.ts`, `text`/`quickAnswers`/`target`), so a server never lists two tools of one name.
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
  run: (args: McpCoordinationInput<N>, ctx: McpToolContext, coordinator: ScopeCoordinator) => McpToolResult | Promise<McpToolResult>,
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

/** What each coordination tool tells the agent (also `inspa mcp`'s bridged tools, mcp/coordination-bridge.ts). */
export const COORDINATION_TOOL_DESCRIPTIONS: Record<McpCoordinationToolName, string> = {
  claim_scope:
    "Ask for a write lease on the files you are about to change, before writing them. Answers granted (write), queued " +
    "(another agent holds an overlapping lease: wait and call again with the same files) or refused (a locked element). " +
    "Every tool call keeps your leases alive; one not renewed for 30 s is released. Give it back with release_scope.",
  release_scope: "Give a lease back when you are done with those files: your edits to them land as one step, and the next agent waiting on them starts.",
  report_progress: "Tell the designer what you plan and what you are doing now, for the Runs dock. Also keeps your lease alive.",
  ask_designer:
    "Ask the designer one short question on the canvas and wait for the answer, instead of guessing past it (which of " +
    "two screens, apply everywhere or only here). `options` show as buttons; `elementId` (file:line[:col]) pins the card " +
    "to that element. Do not edit anything the question is about until it is answered. Your leases stay held while you wait.",
  post_comment:
    "Pin a comment to an element (file:line[:col]) for the designer, instead of editing it: a review note, a problem you " +
    "found, a suggestion. It shows on the canvas next to that element.",
  list_runs: "See every run in this project: who and which agent, the files and elements it holds, and its state. Stay out of the way of running ones.",
};

/** The coordination tools on `coordinator`. */
export function coordinationTools(coordinator: ScopeCoordinator): McpTool[] {
  return [
    coordinationTool(
      "claim_scope",
      COORDINATION_TOOL_DESCRIPTIONS.claim_scope,
      (args, ctx, c) => json(c.claim(ctx.client, args.files, args.elements ?? [])),
      coordinator,
    ),
    coordinationTool(
      "release_scope",
      COORDINATION_TOOL_DESCRIPTIONS.release_scope,
      (args, ctx, c) => {
        const r = c.release(ctx.client, args.leaseId);
        return r.ok ? json({ released: args.leaseId, state: r.state }) : json({ error: r.error }, true);
      },
      coordinator,
    ),
    coordinationTool(
      "report_progress",
      COORDINATION_TOOL_DESCRIPTIONS.report_progress,
      (args, ctx, c) => {
        const progress = { status: args.status, ...(args.plan ? { plan: args.plan } : {}), ...(args.step ? { step: args.step } : {}) };
        return c.report(ctx.client, args.runId, progress) ? json({ ok: true }) : json({ error: `No run ${args.runId} of yours.` }, true);
      },
      coordinator,
    ),
    coordinationTool(
      "ask_designer",
      COORDINATION_TOOL_DESCRIPTIONS.ask_designer,
      async (args, ctx, c) => {
        const answer = await c.ask(ctx.client, args, ctx.signal);
        return answer === undefined
          ? json({ error: "The question was withdrawn before the designer answered. Decide yourself and say what you assumed." }, true)
          : json({ answer });
      },
      coordinator,
    ),
    coordinationTool(
      "post_comment",
      COORDINATION_TOOL_DESCRIPTIONS.post_comment,
      async (args, ctx, c) => {
        if (!/^[^\s:][^:]*:\d+(:\d+)?$/.test(args.elementId))
          return json({ error: "`elementId` is the element's place in the source, file:line[:col], like src/pages/Home.tsx:42:7." }, true);
        try {
          const comment = await c.comment(ctx.client, args.elementId, args.body);
          return json({ commentId: comment.id, elementId: comment.elementId });
        } catch (e) {
          return json({ error: `The comment wasn't posted: ${(e as Error).message}` }, true);
        }
      },
      coordinator,
    ),
    coordinationTool("list_runs", COORDINATION_TOOL_DESCRIPTIONS.list_runs, (_args, _ctx, c) => json({ runs: c.list() }), coordinator),
  ];
}
