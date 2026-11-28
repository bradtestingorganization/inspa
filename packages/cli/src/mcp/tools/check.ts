/**
 * MCP tool `check`: the Design Check (`inspa check`) on the working diff, as JSON an
 * agent can act on to self-correct before a designer looks (MISSION principle 2).
 * Reuses `runCheckReport`; no MCP SDK import, so it is unit-testable directly.
 */
import { CheckError, KIND_LABEL, runCheckReport, suggestLine, type CheckFinding } from "../../check.js";
import { clip } from "../quote.js";
import type { McpTool, McpToolResult } from "../types.js";

/** One finding as returned to the agent: the CLI finding plus a human message and the fixed line. */
export interface McpCheckFinding extends CheckFinding {
  message: string;
  /** The added line with every known token replacement applied, or null when no safe fix is known. */
  suggestedLine: string | null;
}

export const NO_FINDINGS = "No off-system values in the diff.";

const cssVar = (name: string) => `var(${name.startsWith("--") ? name : `--${name}`})`;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function messageOf(f: CheckFinding): string {
  const label = KIND_LABEL[f.kind] ?? `off-system ${f.kind}`;
  const what = label[0]!.toUpperCase() + label.slice(1);
  if (f.kind === "rebuilt-component") return f.suggestion ? `${what} ${f.value}: use ${f.suggestion} instead` : `${what} ${f.value}`;
  return f.suggestion ? `${what} ${f.value}: use ${cssVar(f.suggestion)} instead` : `${what} ${f.value}: no matching token, use a design token`;
}

const error = (text: string): McpToolResult => ({ isError: true, content: [{ type: "text", text }] });

export const tool: McpTool = {
  name: "check",
  description:
    "Design Check: flag hard-coded colours, px spacing, font sizes and border radii on lines added in the working diff (.ts/.tsx/.css) " +
    "that bypass the project's design tokens, with the token to use instead. Run it after editing UI code and fix the findings.",
  inputSchema: {
    type: "object",
    properties: {
      base: {
        type: "string",
        description: "Git ref to diff against. Default: merge-base of HEAD with the default branch (origin/HEAD, main or master).",
      },
    },
    additionalProperties: false,
  },
  async run(args, ctx) {
    const base = args?.base;
    if (base !== undefined && (typeof base !== "string" || base.trim() === "")) {
      return error("`base` must be a non-empty git ref string, e.g. \"main\".");
    }
    let result;
    try {
      result = runCheckReport(ctx.root, base as string | undefined);
    } catch (e) {
      if (e instanceof CheckError) return error(`Design Check couldn't run: ${clip(e.message)}`);
      return error(`Design Check failed: ${clip((e as Error).message)}`);
    }
    const { report, sources } = result;
    if (report.message) {
      return { content: [{ type: "text", text: JSON.stringify({ summary: report.message, findings: [] }, null, 2) }] };
    }
    if (report.findings.length === 0) {
      return { content: [{ type: "text", text: JSON.stringify({ summary: NO_FINDINGS, findings: [], files: report.files }, null, 2) }] };
    }
    const findings: McpCheckFinding[] = report.findings.map((f) => {
      const onLine = report.findings.filter((g) => g.file === f.file && g.line === f.line);
      const text = sources[f.file]?.split(/\r?\n/)[f.line - 1];
      return { ...f, message: messageOf(f), suggestedLine: text === undefined ? null : (suggestLine(text, onLine) ?? null) };
    });
    const { errors, warnings } = report.summary;
    const counts = [errors ? plural(errors, "error") : "", warnings ? plural(warnings, "warning") : ""].filter(Boolean).join(", ");
    const first = report.findings.find((f) => f.suggestion);
    const summary = first ? `${counts}: use ${cssVar(first.suggestion!)} instead of ${first.value}` : `${counts}: replace hard-coded values with design tokens`;
    const doc = { summary, base: report.base, tokens: report.tokens, files: report.files, findings };
    return { content: [{ type: "text", text: JSON.stringify(doc, null, 2) }] };
  },
};
