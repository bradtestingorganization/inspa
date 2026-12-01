/**
 * MCP coordination tools (#199, master doc › AG-Runtime "MCP tools agents get for working together"): what an agent
 * started outside inspa, in the user's own terminal, calls to take part like a run inspa started. Backed by the run
 * scheduler's write leases (`@inspa/core` `RunScheduler`): `claim_scope` asks for a lease before writing, and the
 * lease is the run (its id is the `leaseId`).
 *
 * Kept apart from {@link MCP_TOOLS} (the master doc's 11-tool set, PF-Integrations): the server only offers these
 * when it has a scheduler to back them.
 */
import { z } from "zod";
import { McpToolResultSchema, type McpToolSpec } from "./tools.js";

/** A stamped source location, `file:line[:col]`, relative to the project root. */
const Src = z.string().min(1);
/** A root-relative file. */
const File = z.string().min(1);

/** A run's state as the scheduler reports it (`RunStateSchema` in `run.ts`, repeated here to keep this file standalone). */
export const CoordinationRunStateSchema = z.enum(["queued", "waiting", "running", "landing", "landed", "conflict", "failed", "stopped"]);

/** `claim_scope`'s answer: the lease is held now, waits behind a holder, or can't be had (a locked element). */
export const ClaimScopeOutputSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("granted"), leaseId: z.string() }),
  z.object({ status: z.literal("queued"), leaseId: z.string(), holder: z.string().describe("The agent holding an overlapping lease.") }),
  z.object({ status: z.literal("refused"), reason: z.string(), locked: z.array(Src).optional() }),
]);

/** Progress a run reports for the Runs dock and the spark outline. */
export const ReportProgressStatusSchema = z.enum(["working", "blocked", "done"]);

/** What an external run last said about itself (`report_progress`). */
export const RunProgressSchema = z.object({
  plan: z.array(z.string()).optional(),
  step: z.string().optional(),
  status: ReportProgressStatusSchema,
});

/** One run as `list_runs` shows it: who owns it, what agent, its scope and state. */
export const ListedRunSchema = z.object({
  runId: z.string(),
  owner: z.string().optional().describe("The person who asked for it, when one did."),
  agent: z.string(),
  scope: z.object({ files: z.array(File), elements: z.array(Src) }),
  state: CoordinationRunStateSchema,
  external: z.boolean().describe("Started by an MCP client outside inspa."),
  progress: RunProgressSchema.optional(),
});

export const ListRunsOutputSchema = z.object({ runs: z.array(ListedRunSchema) });

function spec<I extends z.ZodType>(input: I): McpToolSpec<I> {
  return { kind: "acts", input, output: McpToolResultSchema };
}

/** The six coordination tools, in the master doc's order. Each returns its structured answer as JSON text. */
export const MCP_COORDINATION_TOOLS = {
  claim_scope: spec(
    z.strictObject({
      files: z.array(File).min(1).max(100).describe("Root-relative files you are about to write."),
      elements: z.array(Src).max(100).optional().describe("The elements you will change, as file:line[:col]. Locked ones are refused."),
    }),
  ),
  release_scope: spec(z.strictObject({ leaseId: z.string().min(1).describe("The leaseId claim_scope returned.") })),
  report_progress: spec(
    z.strictObject({
      runId: z.string().min(1).describe("Your leaseId."),
      plan: z.array(z.string()).max(50).optional().describe("Your plan, one line per step."),
      step: z.string().optional().describe("What you are doing now."),
      status: ReportProgressStatusSchema,
    }),
  ),
  ask_designer: spec(
    z.strictObject({
      question: z.string().min(1),
      options: z.array(z.string()).max(6).optional(),
      elementId: Src.optional(),
    }),
  ),
  post_comment: spec(
    z.strictObject({
      elementId: Src.describe("The element the comment is pinned to, file:line[:col]."),
      body: z.string().min(1),
    }),
  ),
  list_runs: spec(z.strictObject({})),
} as const satisfies Record<string, McpToolSpec>;

export type McpCoordinationToolName = keyof typeof MCP_COORDINATION_TOOLS;
export type McpCoordinationInput<N extends McpCoordinationToolName> = z.output<(typeof MCP_COORDINATION_TOOLS)[N]["input"]>;
export type ClaimScopeOutput = z.infer<typeof ClaimScopeOutputSchema>;
export type ListedRun = z.infer<typeof ListedRunSchema>;
export type RunProgress = z.infer<typeof RunProgressSchema>;

export const MCP_COORDINATION_TOOL_NAMES = Object.keys(MCP_COORDINATION_TOOLS) as McpCoordinationToolName[];

/** The JSON Schema of a coordination tool's arguments, as the MCP SDK's `inputSchema` wants it. */
export function mcpCoordinationJsonSchema(name: McpCoordinationToolName): Record<string, unknown> {
  const { $schema: _drop, ...schema } = z.toJSONSchema(MCP_COORDINATION_TOOLS[name].input, { io: "input" }) as Record<string, unknown>;
  return schema;
}

/** Checks a coordination tool's arguments: parsed, or a one-line reason naming the field. */
export function mcpCoordinationInput<N extends McpCoordinationToolName>(
  name: N,
  args: unknown,
): { ok: true; value: McpCoordinationInput<N> } | { ok: false; error: string } {
  const parsed = MCP_COORDINATION_TOOLS[name].input.safeParse(args ?? {});
  if (parsed.success) return { ok: true, value: parsed.data as McpCoordinationInput<N> };
  const issue = parsed.error.issues[0];
  const at = issue?.path.length ? `\`${issue.path.join(".")}\`: ` : "";
  return { ok: false, error: `${at}${issue?.message ?? "invalid arguments"}` };
}
