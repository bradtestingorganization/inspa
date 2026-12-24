/**
 * MCP tool `ask_designer` (#443, RN-6): the agent asks the designer one question in Inspa and waits for the answer,
 * instead of guessing past it. POSTs `/api/runs/ask` (held by the daemon until the designer answers on the run's
 * card), reading `.inspa/server.json` like `record_step`. With no run of Inspa's own going, the agent works outside it
 * (the designer's terminal, their code editor): `/api/questions/ask` puts its question in Inspa's chat panel. Inspa not
 * open, or no answer in time, is a plain-text hint: decide yourself.
 * No MCP SDK import, so it is unit-testable by calling `tool.run()` directly.
 */
import { TOKEN_HEADER } from "../../guard.js";
import { readServerInfo } from "../../selection-api.js";
import type { McpTool, McpToolResult } from "../types.js";

/** The designer may take their time; an hour is the longest a call waits. */
const WAIT_MS = 60 * 60_000;
/** An agent outside Inspa may ask while nobody looks, so it goes on by itself after this. */
const OUTSIDE_WAIT_MS = 10 * 60_000;
const text = (t: string, isError = false): McpToolResult => ({ ...(isError ? { isError } : {}), content: [{ type: "text", text: t }] });

export const tool: McpTool = {
  name: "ask_designer",
  description:
    "Ask the designer one short question in Inspa and wait for the answer, when the request is ambiguous and a wrong guess would " +
    "cost them a step (which of two screens, apply everywhere or only here). It shows in Inspa's chat with `quickAnswers` as buttons. " +
    "Do not edit anything past the question until it is answered.",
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
    const post = async (path: string, asked: object, waitMs: number) => {
      const signal = AbortSignal.timeout(waitMs);
      const res = await fetch(new URL(path, info.url), {
        method: "POST",
        headers: { "content-type": "application/json", ...(info.token ? { [TOKEN_HEADER]: info.token } : {}) },
        body: JSON.stringify(asked),
        signal: ctx.signal ? AbortSignal.any([signal, ctx.signal]) : signal,
      });
      return { res, body: (await res.json().catch(() => ({}))) as { answer?: string; reason?: string; error?: string } };
    };
    let asked: Awaited<ReturnType<typeof post>>;
    try {
      asked = await post("/api/runs/ask", { text: q, quickAnswers: args.quickAnswers, target: args.target }, WAIT_MS);
      if (asked.body.reason === "no-run")
        asked = await post(
          "/api/questions/ask",
          { ...(ctx.client ? { client: ctx.client } : {}), question: q, options: args.quickAnswers, elementId: args.target },
          OUTSIDE_WAIT_MS,
        );
    } catch (e) {
      if ((e as Error).name === "TimeoutError") return text("No answer yet. Decide yourself and say what you assumed.");
      return text("Inspa isn't reachable, so there is nobody to ask. Decide yourself and say what you assumed.");
    }
    const { res, body } = asked;
    if (res.ok && typeof body.answer === "string") return text(`The designer answered: ${body.answer}`);
    if (body.reason === "nobody" || body.reason === "withdrawn" || res.status === 404)
      return text("Inspa isn't open in a window, so there is nobody to ask. Decide yourself and say what you assumed.");
    return text(`Inspa couldn't ask: ${body.error ?? res.statusText}. The run may have been stopped; stop editing.`, true);
  },
};
