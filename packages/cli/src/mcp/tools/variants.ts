/**
 * MCP tool `make_options` (#593; was `variants`, renamed to the master doc's set in #143 with no alias kept, its
 * input schema from `@inspa/protocol`): "give me N options" from inside the agent. Builds the edit
 * context for a stamped `src` (like `resolve_element`), runs `createVariants` with the
 * configured agent (`INSPA_AGENT`), and returns each option's branch, changed files and
 * summary. The worktrees and branches are left in place for the Inspa board; cleanup is
 * the board's job. No MCP SDK import, so it is unit-testable by calling `tool.run` directly.
 *
 * No dev servers are started (an MCP process must not leave servers running): the options
 * are plain git branches `inspa/<slug>-a|b|…`. No progress notifications: the call returns
 * when every option is done (one agent run per option, in parallel, so about as long as a
 * single edit) or after `DEFAULT_EDIT_TIMEOUT_MS` (5 min), whichever comes first.
 *
 * Option metrics (#456, master doc › E15 › RN-13): each option carries the check pass's numbers (`metrics`: on-system,
 * contrast and accessibility findings, and the bundle size change where the app could be built, measured by
 * `appBundleMeasurer` into a temp folder, Vite and Next apps; never a server), in the JSON and one line per option in the text.
 * The LCP change (`viteLcpMeasurer`) needs the screenshot browser to be ready in this process; its static preview
 * server is closed before the measurer returns, so nothing is left running.
 *
 * Guardrails: a locked element (`.inspa/controls.json`) is refused before any agent starts, with the edit runner's
 * sentence. Each option's run is told what an edit run is (core `edit/run.ts`): the house rules, then the designer's
 * controls, scope and locks (`describeControls`), through `task.rules` ({@link optionRules}).
 */
import {
  appBundleMeasurer,
  viteLcpMeasurer,
  buildContext,
  countUncommittedFiles,
  createVariants,
  DEFAULT_EDIT_TIMEOUT_MS,
  describeControls,
  getAgent,
  handEditedFiles,
  lockedAmong,
  readAgentControls,
  readHouseRules,
  slugify,
  toEditContext,
  uncommittedNote,
  type BundleMeasurer,
  type LcpMeasurer,
  type DevServerStarter,
  type EditContext,
  type Variant,
} from "@inspa/core";
import { MAKE_OPTIONS_DEFAULT, MAKE_OPTIONS_MAX, MAKE_OPTIONS_MIN, type OptionMetrics } from "@inspa/protocol";
import { currentSession } from "../current-session.js";
import { lockedRefusal } from "../locks.js";
import { protocolTool } from "../protocol-tool.js";
import { clip, quote } from "../quote.js";
import type { McpTool, McpToolResult } from "../types.js";
import { inspaHere } from "../../inspa-command.js";

export const MIN_COUNT = MAKE_OPTIONS_MIN;
export const MAX_COUNT = MAKE_OPTIONS_MAX;
export const DEFAULT_COUNT = MAKE_OPTIONS_DEFAULT;

export const OPEN_HINT = `Open them side by side: run \`${inspaHere()}\` and press Options.`;

/** What the tool returns per option. */
export interface McpVariant {
  id: string;
  branch: string;
  filesChanged: string[];
  summary: string;
  /** The check pass's numbers for this option (#456); absent when it couldn't run. */
  metrics?: OptionMetrics;
}

/** `+77 B`, `-1.2 KB`. */
function signedSize(bytes: number): string {
  const sign = bytes > 0 ? "+" : bytes < 0 ? "-" : "±";
  const abs = Math.abs(bytes);
  return abs < 1024 ? `${sign}${abs} B` : `${sign}${(abs / 1024).toFixed(1)} KB`;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/**
 * The metrics as the run card says them (E15 › RN-13): `on-system 100% · contrast 0 issues · a11y 0 findings · +0.4 KB`.
 * A number that wasn't measured is left out, never shown as 0.
 */
export function metricsLine(m: OptionMetrics | undefined): string {
  if (!m) return "";
  const parts = [
    ...(m.onSystem !== undefined ? [`on-system ${Math.round(m.onSystem * 100)}%`] : []),
    ...(m.contrastIssues !== undefined ? [`contrast ${plural(m.contrastIssues, "issue")}`] : []),
    ...(m.bundleDeltaBytes !== undefined ? [`bundle ${signedSize(m.bundleDeltaBytes)}`] : []),
    ...(m.lcpDeltaMs !== undefined ? [`LCP ${m.lcpDeltaMs >= 0 ? "+" : ""}${Math.round(m.lcpDeltaMs)} ms`] : []),
  ];
  return parts.join(" · ");
}

const error = (text: string): McpToolResult => ({ isError: true, content: [{ type: "text", text }] });

/** The options are branches, not live previews: never start a dev server from the MCP process. */
const noDevServer: DevServerStarter = async () => ({ url: "", stop: async () => undefined });

/** One line: the agent's headline, else the first non-empty line of its summary. */
function oneLine(v: Variant): string {
  const first = (v.headline ?? v.summary ?? "").split(/\r?\n/).find((l) => l.trim()) ?? "";
  return first.trim() || "(no summary)";
}

export { lockedRefusal };

/**
 * The rules each option's run is told besides the prompt, as the edit runner tells an edit: the project's house
 * rules, then the designer's controls (scope, locked elements). Undefined when there are none.
 */
export function optionRules(root: string): string | undefined {
  const text = [readHouseRules(root)?.text ?? "", ...describeControls(readAgentControls(root))].join("\n").trim();
  return text || undefined;
}

export interface MakeOptionsDeps {
  /** The bundle size change per option (#456). Default `appBundleMeasurer()`; false: never build. */
  measureBundle?: BundleMeasurer | false;
  /** The LCP change per option (#456). Default `viteLcpMeasurer()` (only when the screenshot browser can run); false: never. */
  measureLcp?: LcpMeasurer | false;
}

/** `make_options` with its measurer (tests pass a stand-in build). */
export function makeOptionsTool(deps: MakeOptionsDeps = {}): McpTool {
  const measureBundle = deps.measureBundle === false ? undefined : (deps.measureBundle ?? appBundleMeasurer());
  const measureLcp = deps.measureLcp === false ? undefined : (deps.measureLcp ?? viteLcpMeasurer());
  return protocolTool({
    name: "make_options",
    description:
      "Give me N options: build 1-4 distinct versions of a change to one UI element, each on its own git branch " +
      "(inspa/<slug>-a, -b, …), so the designer can compare them side by side in the Inspa board; keep one with pick_option. " +
      "`src` is the element's stamped location `file:line[:col]` (as from resolve_element). Takes about as long as one edit.",
    async run(args, ctx) {
      const { prompt, src, count } = args;
      if (!prompt.trim()) return error("`prompt` must be a non-empty string.");
      if (!src.trim()) return error("`src` must be a stamped location `file:line[:col]`.");

      let context: EditContext;
      try {
        context = toEditContext(buildContext({ root: ctx.root, src: src.trim(), prompt }));
      } catch (e) {
        return error(`Couldn't resolve \`src\` ${quote(src)}: ${clip((e as Error).message)}`);
      }
      const locked = lockedAmong(readAgentControls(ctx.root), [src.trim()], ctx.root);
      if (locked) return error(lockedRefusal(locked));

      let agent;
      try {
        agent = getAgent();
      } catch (e) {
        return error(clip((e as Error).message));
      }

      const rules = optionRules(ctx.root);
      // As Inspa's own options (#208): from the session's latest step, which holds the work not committed yet. In a new
      // project nothing is: from HEAD, the options would not even have the page.
      const session = await currentSession(ctx.root);
      const from = session && session.cur > 0 ? session.checkpoints[session.cur]?.sha : undefined;
      const left = session && from ? (await handEditedFiles(session)).length : await countUncommittedFiles(ctx.root);
      const note = uncommittedNote(left, from ? "session" : "head");
      const signal = AbortSignal.timeout(DEFAULT_EDIT_TIMEOUT_MS);
      let made: Variant[];
      try {
        made = await createVariants({
          root: ctx.root,
          n: count,
          slug: slugify(prompt),
          task: { prompt, context, ...(rules ? { rules } : {}) },
          agent,
          startDevServer: noDevServer,
          ...(from ? { from } : {}),
          ...(measureBundle ? { measureBundle } : {}),
          ...(measureLcp ? { measureLcp } : {}),
          signal,
        });
      } catch (e) {
        if (signal.aborted) return error(`Variants timed out after ${DEFAULT_EDIT_TIMEOUT_MS / 60_000} min; nothing was kept.`);
        return error(`Couldn't create variants: ${clip((e as Error).message)}`);
      }

      const variants: McpVariant[] = made.map((v) => ({
        id: v.id,
        branch: v.branch,
        filesChanged: v.changedFiles,
        summary: oneLine(v),
        ...(v.metrics ? { metrics: v.metrics } : {}),
      }));
      const lines = [
        `Created ${variants.length} option${variants.length === 1 ? "" : "s"} for ${quote(prompt)} on ${context.target.file}:${context.target.line}:`,
        ...variants.map((v) => {
          const m = metricsLine(v.metrics);
          return `- ${v.id} (branch ${v.branch}): ${v.summary} [${v.filesChanged.join(", ") || "no files changed"}]${m ? ` (${m})` : ""}`;
        }),
        ...(variants.length < count ? [`${count - variants.length} option(s) failed and were removed.`] : []),
        ...(note ? [note] : []),
        OPEN_HINT,
      ];
      return {
        content: [
          { type: "text", text: lines.join("\n") },
          { type: "text", text: JSON.stringify({ variants, hint: OPEN_HINT }, null, 2) },
        ],
      };
    },
  });
}

export const tool: McpTool = makeOptionsTool();
