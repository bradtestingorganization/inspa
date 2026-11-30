/**
 * MCP tool `ask_designer` (#443, RN-6): the agent asks the designer one question in Inspa and waits for the answer,
 * instead of guessing past it. POSTs `/api/runs/ask` (held by the daemon until the designer answers on the run's
 * card), reading `.inspa/server.json` like `record_step`. No Inspa run going is a plain-text hint: decide yourself.
 * No MCP SDK import, so it is unit-testable by calling `tool.run()` directly.
 */
import { TOKEN_HEADER } from "../../guard.js";
import { readServerInfo } from "../../selection-api.js";
import type { McpTool, McpToolResult } from "../types.js";

/** The designer may take their time; an hour is the longest a call waits. */
const WAIT_MS = 60 * 60_000;
const text = (t: string, isError = false): McpToolResult => ({ ...(isError ? { isError } : {}), content: [{ type: "text", text: t }] });

export const tool: McpTool = {
  name: "ask_designer",
  description:
    "Ask the designer one short question in Inspa and wait for the answer, when the request is ambiguous and a wrong guess would " +
    "cost them a step (which of two screens, apply everywhere or only here). It shows on the run's card with `quickAnswers` as buttons. " +
    "Do not edit anything past the question until it is answered. If no Inspa run is going, decide yourself.",
  inputSchema: {
    type: "object",
    properties: {
      text: { type: "string", description: "The question, a sentence or two." },
      quickAnswers: { type: "array", items: { type: "string" }, maxItems: 6, description: "Short answers shown as buttons." },
      target: { type: "string", description: "The element it is about, as file:line[:col] (data-inspa-src)." },
    },
    required: ["text"],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const q = typeof args.text === "string" ? args.text.trim() : "";
    if (!q) return text("`text` is required: the question to ask.", true);
    const info = readServerInfo(ctx.root);
    if (!info) return text("Inspa isn't running here, so there is nobody to ask. Decide yourself and say what you assumed.");
    let res: Response;
    try {
      res = await fetch(new URL("/api/runs/ask", info.url), {
        method: "POST",
        headers: { "content-type": "application/json", ...(info.token ? { [TOKEN_HEADER]: info.token } : {}) },
        body: JSON.stringify({ text: q, quickAnswers: args.quickAnswers, target: args.target }),
        signal: AbortSignal.timeout(WAIT_MS),
      });
    } catch {
      return text("Inspa isn't reachable, so there is nobody to ask. Decide yourself and say what you assumed.");
    }
    const body = (await res.json().catch(() => ({}))) as { answer?: string; reason?: string; error?: string };
    if (res.ok && typeof body.answer === "string") return text(`The designer answered: ${body.answer}`);
    if (body.reason === "no-run") return text("No Inspa run is going, so there is nobody to ask. Decide yourself and say what you assumed.");
    return text(`Inspa couldn't ask: ${body.error ?? res.statusText}. The run may have been stopped; stop editing.`, true);
  },
};
