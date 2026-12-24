/**
 * MCP tool `reply_comment` (#143, PF-Integrations "Answer or resolve a comment it addressed"): the agent answers a
 * designer's comment (a note pinned to an element, as `get_comments` lists it) in the comment's thread, resolves
 * it, or both. Its input schema comes from `@inspa/protocol`.
 *
 * Reads `.inspa/server.json` (url + per-run token, as `record_step` does), finds the comment with
 * `GET /api/session/notes`, then `POST /api/session/notes/reply { id, text, author }` and/or
 * `POST /api/session/notes/update { id, resolved: true }`. The reply is credited to the calling agent.
 *
 * Guardrails: a comment pinned to an element that is locked from the agent (`.inspa/controls.json`) is refused
 * with the edit runner's sentence, before anything is written: a lock means the agent leaves that element alone,
 * its thread included. No MCP SDK import, so it is unit-testable by calling `tool.run()` directly.
 */
import { lockedAmong, readAgentControls } from "@inspa/core";
import { TOKEN_HEADER } from "../../guard.js";
import { readServerInfo, type ServerInfo } from "../../selection-api.js";
import { protocolTool } from "../protocol-tool.js";
import { clip, quote } from "../quote.js";
import type { McpTool, McpToolResult } from "../types.js";
import { lockedRefusal } from "../locks.js";
import { agentOfClient } from "./record-step.js";
import { inspaHere } from "../../inspa-command.js";

export const NOT_RUNNING = `Inspa isn't running here, so the comment can't be answered. Ask the designer to run \`${inspaHere()}\`, then call reply_comment again.`;
/** The longest reply kept (the rest is cut). */
export const MAX_REPLY_CHARS = 2000;

const FETCH_TIMEOUT_MS = 5_000;

const text = (t: string): McpToolResult => ({ content: [{ type: "text", text: t }] });
const fail = (t: string): McpToolResult => ({ isError: true, content: [{ type: "text", text: t }] });

interface WireNote {
  id: string;
  n?: number;
  src?: string;
  resolved?: boolean;
}
interface Answer {
  ok?: boolean;
  error?: string;
}

class Unreachable extends Error {}

async function call(info: ServerInfo, pathname: string, body?: unknown): Promise<{ status: number; answer: Answer & Record<string, unknown> }> {
  let res: Response;
  try {
    res = await fetch(new URL(pathname, info.url), {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", ...(info.token ? { [TOKEN_HEADER]: info.token } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch {
    throw new Unreachable();
  }
  const answer = ((await res.json().catch(() => ({}))) ?? {}) as Answer & Record<string, unknown>;
  return { status: res.status, answer };
}

function refused(what: string, status: number, answer: Answer): McpToolResult {
  if (status === 403) return fail(`Inspa refused the request (403): restart \`${inspaHere()}\` so it writes a fresh .inspa/server.json, then try again.`);
  return fail(`Inspa couldn't ${what} (${status}): ${clip(answer.error ?? "no reason given")}`);
}

export const tool: McpTool = protocolTool({
  name: "reply_comment",
  description:
    "Answer or resolve a comment the designer left in Inspa (one listed by get_comments), once you have addressed it. " +
    "`id` is the comment's number (`#1`); `text` is your reply, posted in the comment's thread and credited to you; `resolve: true` " +
    "marks it resolved. Pass `text`, `resolve`, or both. Refused for a comment on an element locked from the agent.",
  async run(args, ctx) {
    const asked = args.id.trim();
    const reply = args.text?.trim();
    if (!asked) return fail("`id` must be the comment's id, as get_comments reported it.");
    if (args.text !== undefined && !reply) return fail("`text` must be a non-empty reply; leave it out to only resolve.");
    if (!reply && !args.resolve) return fail("Nothing to do: pass `text` to reply, `resolve: true` to resolve, or both.");

    const info = readServerInfo(ctx.root);
    if (!info) return text(NOT_RUNNING);
    try {
      const listed = await call(info, "/api/session/notes");
      if (listed.status !== 200) return refused("read the comments", listed.status, listed.answer);
      const notes = Array.isArray(listed.answer.notes) ? (listed.answer.notes as WireNote[]) : [];
      // get_comments lists a comment by its number, as the designer sees it on the pin.
      const number = /^#?(\d+)$/.exec(asked)?.[1];
      const note = notes.find((n) => n && n.id === asked) ?? notes.find((n) => n && number !== undefined && n.n === Number(number));
      if (!note) return fail(`No comment ${quote(asked)} in this session; call get_comments for the current ids.`);

      const { id } = note;

      if (typeof note.src === "string" && note.src) {
        const locked = lockedAmong(readAgentControls(ctx.root), [note.src], ctx.root);
        if (locked) return fail(lockedRefusal(locked));
      }

      // Credit the agent, never the person whose machine runs Inspa (the server's default author).
      const agent = agentOfClient(ctx.client) ?? "Agent";
      const done: string[] = [];
      if (reply) {
        const r = await call(info, "/api/session/notes/reply", { id, text: reply.slice(0, MAX_REPLY_CHARS), author: agent });
        if (r.status !== 200 || !r.answer.ok) return refused("post the reply", r.status, r.answer);
        done.push("replied");
      }
      if (args.resolve && !note.resolved) {
        const r = await call(info, "/api/session/notes/update", { id, resolved: true, resolvedBy: agent });
        if (r.status !== 200 || !r.answer.ok) return refused(done.length ? "resolve it (the reply was posted)" : "resolve it", r.status, r.answer);
        done.push("resolved");
      } else if (args.resolve) {
        done.push("was already resolved");
      }
      const label = typeof note.n === "number" ? `#${note.n}` : quote(id);
      return text(`Comment ${label}: ${done.join(" and ")}. The designer sees it in Inspa.`);
    } catch (e) {
      if (e instanceof Unreachable) return text(NOT_RUNNING); // a stale server.json
      throw e;
    }
  },
});
