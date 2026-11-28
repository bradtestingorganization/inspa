/**
 * MCP tool `record_step` (#990): the agent names the edits it just made as one step of the
 * designer's Inspa History, instead of them showing up later as an anonymous
 * "Edits made outside Inspa" step.
 *
 * Reads `.inspa/server.json` (written by `inspa` on start: url + per-run token) and POSTs
 * `/api/session/checkpoint { summary, prompt?, src?, agent?, model? }` with `X-Inspa-Token`. Inspa not
 * running is a plain-text hint, not an error: the changes are still on disk. No MCP SDK
 * import, so it is unit-testable by calling `tool.run()` directly.
 *
 * Credit (#141): the step names the agent, read from the MCP client that called (`agentOfClient`), and the model
 * when the agent passes it; the Inspa server adds the person.
 */
import { readServerInfo } from "../../selection-api.js";
import { TOKEN_HEADER } from "../../guard.js";
import type { McpTool, McpToolResult } from "../types.js";

export const NOT_RUNNING =
  "Inspa isn't running here, so nothing was recorded. Your changes are still on disk; when the designer runs `npx inspa`, " +
  "they show up in History as \"Edits made outside Inspa\".";

const FETCH_TIMEOUT_MS = 15_000;

const text = (t: string): McpToolResult => ({ content: [{ type: "text", text: t }] });
const fail = (t: string): McpToolResult => ({ isError: true, content: [{ type: "text", text: t }] });

/**
 * The agent an MCP client is (#141), named as Inspa's own adapters are (`claude`, `openai` for Codex, `cursor`), so
 * History credits a step recorded from the user's terminal like one Inspa ran. Another client keeps its own name.
 */
export function agentOfClient(client: string | undefined): string | undefined {
  const name = client?.trim().slice(0, 100);
  if (!name) return undefined;
  if (/claude/i.test(name)) return "claude";
  if (/codex|openai/i.test(name)) return "openai";
  if (/cursor/i.test(name)) return "cursor";
  return name;
}

interface CheckpointAnswer {
  ok?: boolean;
  reason?: string;
  error?: string;
  files?: string[];
  session?: { id: string; name: string; cur: number; steps: Array<{ n: number; summary?: string }> };
}

export const tool: McpTool = {
  name: "record_step",
  description:
    "Record the UI code changes you just made as one named step in the designer's Inspa History (undo, compare and " +
    "hand off treat it like an Inspa edit). Call it after each coherent change, with a one-line `summary` " +
    "(e.g. \"Denser invoice table rows\"), the designer's request as `prompt`, and the element you changed as `src` " +
    "(file:line). Says so in plain text when Inspa isn't running (the changes stay on disk either way).",
  inputSchema: {
    type: "object",
    properties: {
      summary: { type: "string", description: "One line naming the change, e.g. \"Denser invoice table rows\"." },
      prompt: { type: "string", description: "The request the change answers, e.g. the designer's words." },
      src: { type: "string", description: "The element the change targeted, as file:line, e.g. src/InvoiceTable.tsx:42." },
      model: { type: "string", description: "The model you are running on, e.g. claude-sonnet-4-5, credited on the step." },
    },
    required: ["summary"],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const a = args ?? {};
    if (typeof a.summary !== "string" || !a.summary.trim()) return fail("`summary` is required: one line naming the change.");
    if (a.summary.includes("\n")) return fail("`summary` must be one line; put details in `prompt`.");
    if (a.prompt !== undefined && typeof a.prompt !== "string") return fail("`prompt` must be a string.");
    if (a.model !== undefined && typeof a.model !== "string") return fail("`model` must be a string.");
    if (a.src !== undefined && (typeof a.src !== "string" || !/^[^\s:][^:]*:\d+(:\d+)?$/.test(a.src.trim()))) {
      return fail("`src` must be file:line, e.g. src/App.tsx:12.");
    }
    const agent = agentOfClient(ctx.client);
    const body = {
      summary: a.summary.trim(),
      ...(typeof a.prompt === "string" && a.prompt.trim() ? { prompt: a.prompt.trim() } : {}),
      ...(typeof a.src === "string" ? { src: a.src.trim() } : {}),
      ...(agent ? { agent } : {}),
      ...(typeof a.model === "string" && a.model.trim() ? { model: a.model.trim().slice(0, 100) } : {}),
    };

    const info = readServerInfo(ctx.root);
    if (!info) return text(NOT_RUNNING);
    let res: Response;
    try {
      res = await fetch(new URL("/api/session/checkpoint", info.url), {
        method: "POST",
        headers: { "content-type": "application/json", ...(info.token ? { [TOKEN_HEADER]: info.token } : {}) },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch {
      return text(NOT_RUNNING); // not reachable: a stale server.json
    }
    let answer: CheckpointAnswer = {};
    try {
      answer = (await res.json()) as CheckpointAnswer;
    } catch {
      /* keep {} */
    }
    if (res.ok && answer.ok && answer.session) {
      const s = answer.session;
      const files = answer.files ?? [];
      return text(
        `Recorded as step ${s.cur} of "${s.name}": ${body.summary}` +
          (files.length ? ` (${files.length} file${files.length === 1 ? "" : "s"}: ${files.join(", ")})` : "") +
          ". The designer can undo, compare or hand it off from Inspa's History.",
      );
    }
    if (answer.reason === "no-changes") return text(answer.error ?? "Nothing to record: no changes since the current History step.");
    if (answer.reason === "busy") {
      return fail("Inspa is running an edit of its own right now, so nothing was recorded. Wait for it to finish, then call record_step again.");
    }
    if (res.status === 403) {
      return fail("Inspa refused the request (403): restart `npx inspa` so it writes a fresh .inspa/server.json, then try again.");
    }
    return fail(`Inspa couldn't record the step (${res.status}): ${answer.error ?? res.statusText}`);
  },
};
