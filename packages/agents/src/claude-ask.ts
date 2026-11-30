/**
 * `ask_designer` for Claude Code (RN-6, #443): an in-process MCP server the Claude process is given, so a real agent
 * can ask the designer a question during an editor run and wait for the answer (`RunOptions.ask`). The tool is named
 * `mcp__inspa__ask_designer`; the edit guard lets it through (claude-tools.ts). A warm session is one process for
 * many runs, so the server asks through `current()`, the `ask` of the run that is going.
 */
import { z } from "zod";
import type { RunOptions } from "./adapter.js";

export const ASK_TOOL = "mcp__inspa__ask_designer";

/** The slice of the SDK this needs. */
export interface AskSdk {
  tool: (name: string, description: string, shape: Record<string, unknown>, handler: (args: never) => Promise<unknown>) => unknown;
  createSdkMcpServer: (o: { name: string; version?: string; tools: unknown[] }) => unknown;
}

export function askServer(sdk: AskSdk, current: () => RunOptions["ask"] | undefined): unknown {
  const ask = sdk.tool(
    "ask_designer",
    "Ask the designer one short question and wait for the answer, when the request is ambiguous and a wrong guess would cost them a step. " +
      "Edit nothing past the question until it is answered. Give quickAnswers as short button labels.",
    { text: z.string(), quickAnswers: z.array(z.string()).max(6).optional(), target: z.string().optional() },
    async (args: { text: string; quickAnswers?: string[]; target?: string }) => {
      const fn = current();
      if (!fn) return { content: [{ type: "text", text: "Nobody can be asked right now. Decide yourself and say what you assumed." }] };
      try {
        return { content: [{ type: "text", text: `The designer answered: ${await fn(args)}` }] };
      } catch {
        return { isError: true, content: [{ type: "text", text: "The run was stopped. Stop editing." }] };
      }
    },
  );
  return sdk.createSdkMcpServer({ name: "inspa", version: "1.0.0", tools: [ask] });
}
