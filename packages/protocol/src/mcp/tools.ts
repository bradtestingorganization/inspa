/**
 * MCP tools: the master doc's set of what agents can do in inspa (PF-Integrations "What agents can do in inspa"),
 * one zod input and output schema per tool. The CLI's MCP server is to register each tool with
 * {@link mcpToolJsonSchema} and check its arguments with {@link mcpToolInput}, so there is one shape per tool.
 *
 * Inputs mirror the arguments the CLI's tools take (`packages/cli/src/mcp/tools/`), renamed to the set; the CLI
 * serves all of them. Outputs are the MCP tool result every tool
 * returns (text and image content), since none returns structured content yet.
 */

import { z } from "zod";

/** A stamped source location, `file:line[:col]`, relative to the project root (`data-inspa-src`). */
const Src = z.string();

/** Screenshot limits (cli `screenshot.ts`). */
export const SCREENSHOT_DEFAULT_WIDTH = 1280;
export const SCREENSHOT_DEFAULT_HEIGHT = 800;
export const SCREENSHOT_MAX_WIDTHS = 4;
/** How many options `make_options` opens (cli `variants.ts`). */
export const MAKE_OPTIONS_MIN = 1;
export const MAKE_OPTIONS_MAX = 4;
export const MAKE_OPTIONS_DEFAULT = 3;
/** Most CSS properties one `edit_styles` call may set (what one direct style write takes, core `parseStyleRuleEdit`). */
export const EDIT_STYLES_MAX = 20;

const NoInput = z.strictObject({});

/** One block of an MCP tool result: text, or a base64 image. */
export const McpContentSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({ type: z.literal("image"), data: z.string(), mimeType: z.string() }),
]);

/** What every inspa MCP tool returns: content blocks, `isError` on a refusal or failure. */
export const McpToolResultSchema = z.object({
  content: z.array(McpContentSchema),
  isError: z.boolean().optional(),
});

/** Whether a tool only reads the canvas or acts on it (acting tools go through the guardrails). */
export type McpToolKind = "reads" | "acts";

export interface McpToolSpec<I extends z.ZodType = z.ZodType> {
  kind: McpToolKind;
  input: I;
  output: typeof McpToolResultSchema;
}

function spec<I extends z.ZodType>(kind: McpToolKind, input: I): McpToolSpec<I> {
  return { kind, input, output: McpToolResultSchema };
}

/** The master doc's tools, reads first, in the doc's order. */
export const MCP_TOOLS = {
  get_canvas: spec("reads", NoInput),
  get_selection: spec("reads", NoInput),
  screenshot: spec(
    "reads",
    z.strictObject({
      url: z
        .string()
        .optional()
        .describe(
          "Page to capture: its path in the app open in Inspa, e.g. /settings, or a URL on the local dev server. Default: the first page of the app open in Inspa.",
        ),
      src: Src.optional().describe("Optional data-inspa-src value (file:line:col) of the element to capture."),
      width: z.number().optional().describe(`Viewport width in px (default ${SCREENSHOT_DEFAULT_WIDTH}). Don't combine with \`widths\`.`),
      widths: z
        .array(z.number())
        .min(1)
        .max(SCREENSHOT_MAX_WIDTHS)
        .optional()
        .describe(`Several viewport widths in px (1-${SCREENSHOT_MAX_WIDTHS}), e.g. [375, 1280]; one image per width.`),
      height: z.number().optional().describe(`Viewport height in px (default ${SCREENSHOT_DEFAULT_HEIGHT}).`),
      colorScheme: z
        .enum(["light", "dark", "both"])
        .optional()
        .describe('prefers-color-scheme to emulate (default "light"); "both" returns a light and a dark image per width.'),
    }),
  ),
  list_tokens: spec("reads", z.strictObject({ query: z.string().optional().describe("Case-insensitive substring filter.") })),
  get_comments: spec(
    "reads",
    z.strictObject({
      src: Src.optional().describe("Only comments pinned to this data-inspa-src (e.g. src/Hero.tsx:4:5)."),
    }),
  ),
  edit_styles: spec(
    "acts",
    z.strictObject({
      src: Src.describe("data-inspa-src value (file:line:col) of the element."),
      styles: z
        .record(z.string(), z.string())
        .refine((s) => Object.keys(s).length >= 1 && Object.keys(s).length <= EDIT_STYLES_MAX, {
          message: `Set 1-${EDIT_STYLES_MAX} properties.`,
        })
        .describe('CSS properties to set, e.g. {"padding-top": "12px", "color": "var(--color-accent)"}.'),
      url: z.string().optional().describe("Page on the local dev server showing the element (localhost only). Default: the running Inspa app."),
    }),
  ),
  make_options: spec(
    "acts",
    z.strictObject({
      prompt: z.string().describe('What to change, e.g. "make the summary stand out".'),
      src: Src.describe("Stamped source location of the element, `file:line[:col]`, relative to the project root."),
      count: z
        .int()
        .min(MAKE_OPTIONS_MIN)
        .max(MAKE_OPTIONS_MAX)
        .default(MAKE_OPTIONS_DEFAULT)
        .describe(`Number of options (${MAKE_OPTIONS_MIN}-${MAKE_OPTIONS_MAX}, default ${MAKE_OPTIONS_DEFAULT}).`),
    }),
  ),
  pick_option: spec(
    "acts",
    z.strictObject({
      branch: z.string().describe("The option's branch as make_options reported it, e.g. `inspa/make-it-pop-b`."),
      keepOthers: z.boolean().default(false).describe("Keep the other options' branches and worktrees (default: remove them)."),
    }),
  ),
  record_step: spec(
    "acts",
    z.strictObject({
      summary: z.string().describe('One line naming the change, e.g. "Denser invoice table rows".'),
      prompt: z.string().optional().describe("The request the change answers, e.g. the designer's words."),
      src: Src.optional().describe("The element the change targeted, as file:line, e.g. src/InvoiceTable.tsx:42."),
      model: z.string().optional().describe("The model you are running on, e.g. claude-sonnet-4-5, credited on the step."),
    }),
  ),
  reply_comment: spec(
    "acts",
    z.strictObject({
      id: z.string().describe("The comment's number, as get_comments lists it (`#1`)."),
      text: z.string().optional().describe("The reply. Leave it out to only resolve."),
      resolve: z.boolean().default(false).describe("Mark the comment resolved (default false)."),
    }),
  ),
  handoff: spec(
    "acts",
    z.strictObject({
      title: z.string().describe('PR title, e.g. "Make the pricing header blue".'),
      notes: z.string().optional().describe("Notes for the reviewing engineer (goes in the PR body)."),
      url: z
        .string()
        .optional()
        .describe(
          "Dev server URL serving this working tree, e.g. http://localhost:5173. Default: the running Inspa's app, when `routes` is given; with neither, screenshots are skipped.",
        ),
      routes: z.array(z.string()).optional().describe('Pages to screenshot, as paths. Default ["/"] when `url` is given.'),
      draft: z.boolean().optional().describe("Open the PR as a draft. Default true; Inspa only opens drafts."),
    }),
  ),
} as const satisfies Record<string, McpToolSpec>;

export type McpToolName = keyof typeof MCP_TOOLS;
/** A tool's arguments after parsing (defaults filled in). */
export type McpToolInput<N extends McpToolName> = z.output<(typeof MCP_TOOLS)[N]["input"]>;
export type McpToolResultShape = z.infer<typeof McpToolResultSchema>;

/** The master doc's tool names, in its order. */
export const MCP_TOOL_NAMES = Object.keys(MCP_TOOLS) as McpToolName[];

export function isMcpToolName(name: string): name is McpToolName {
  return Object.hasOwn(MCP_TOOLS, name);
}

/**
 * The JSON Schema of a tool's arguments, as the MCP SDK's `inputSchema` wants it: what a caller may send
 * (`io: "input"`, so a field with a default is optional), without the `$schema` key.
 */
export function mcpToolJsonSchema(name: McpToolName): Record<string, unknown> {
  const { $schema: _drop, ...schema } = z.toJSONSchema(MCP_TOOLS[name].input, { io: "input" }) as Record<string, unknown>;
  return schema;
}

/** Checks a tool's arguments: the parsed arguments with defaults filled in, or a one-line reason naming the field. */
export function mcpToolInput<N extends McpToolName>(name: N, args: unknown): { ok: true; value: McpToolInput<N> } | { ok: false; error: string } {
  const parsed = MCP_TOOLS[name].input.safeParse(args ?? {});
  if (parsed.success) return { ok: true, value: parsed.data as McpToolInput<N> };
  const issue = parsed.error.issues[0];
  const at = issue?.path.length ? `\`${issue.path.join(".")}\`: ` : "";
  return { ok: false, error: `${at}${issue?.message ?? "invalid arguments"}` };
}
