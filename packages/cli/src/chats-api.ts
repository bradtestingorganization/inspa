/**
 * The chats of a design over HTTP (the contract: `@inspa/protocol` commands/chats.ts):
 *
 *   GET    /api/chats?session=&q=&open= → { session, chats, unreadable, chat? }
 *   POST   /api/chats { title? }       → { ok, chat }
 *   GET    /api/chats/:id              → { chat }
 *   POST   /api/chats/:id/rename { title } → { ok, chat }
 *   DELETE /api/chats/:id              → { ok, id }
 *
 * A message is sent with `chat` on the routes that run the agent (`/api/edit`, `/api/prototypes`, `/api/variants`).
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { loadSession } from "@inspa/core";
import { ChatIdSchema, createChatCommand, listChatsCommand, renameChatCommand } from "@inspa/protocol";
import { describeIssues } from "./command-check.js";
import { BadRequest, readBody, sendJson } from "./edit-routes/shared.js";
import type { SessionState } from "./session-state.js";
import { ChatError, type Thread } from "./thread.js";

export const CHAT_STATUS: Record<ChatError["reason"], number> = { "no-chat": 404, unreadable: 409, running: 409, "other-design": 409 };

export function createChatsApi(root: string, thread: Thread, state: SessionState | undefined) {
  /** The design itself, for where each message's step is now. A deleted one's chats are still listed. */
  const design = async (id: string | undefined) => {
    const open = state?.current();
    return !id || open?.id === id ? open : loadSession(root, id).catch(() => undefined);
  };
  const body = async <T>(
    req: IncomingMessage,
    schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: unknown } },
  ): Promise<T> => {
    const parsed = schema.safeParse(JSON.parse((await readBody(req)) || "{}"));
    if (!parsed.success) throw new BadRequest(describeIssues(parsed.error as Parameters<typeof describeIssues>[0]));
    return parsed.data;
  };

  async function answer(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    await state?.ready();
    if (path === "/api/chats") {
      if (req.method === "POST") {
        const { title } = await body(req, createChatCommand.request);
        const s = state?.current();
        if (!s) return sendJson(res, 409, { ok: false, error: "The first change starts a design, and its first chat with it.", reason: "no-design" });
        return sendJson(res, 200, { ok: true, chat: thread.summary(thread.createChat(s.id, title).id, s) });
      }
      if (req.method !== "GET") return sendJson(res, 405, { error: "Use GET or POST" });
      const asked = listChatsCommand.request.safeParse(Object.fromEntries(new URL(req.url ?? "/", "http://x").searchParams));
      if (!asked.success) throw new BadRequest(describeIssues(asked.error));
      const id = asked.data.session ?? state?.current()?.id;
      const s = await design(id);
      const shown = asked.data.open && thread.openIn(id, asked.data.open);
      return sendJson(res, 200, {
        session: id ?? null,
        ...thread.chatsOf(id, s, asked.data.q),
        ...(shown ? { chat: thread.publicChat(shown, s) } : {}),
      });
    }
    const [id = "", verb, ...more] = path.slice("/api/chats/".length).split("/");
    if (more.length || (verb !== undefined && verb !== "rename") || !ChatIdSchema.safeParse(id).success)
      throw new ChatError("no-chat", "There is no such chat.");
    const session = async () => design(thread.sessionOf(id));
    if (verb === "rename") {
      if (req.method !== "POST") return sendJson(res, 405, { error: "Use POST" });
      const { title } = await body(req, renameChatCommand.request);
      thread.renameChat(id, title);
      return sendJson(res, 200, { ok: true, chat: thread.summary(id, await session()) });
    }
    if (req.method === "DELETE") {
      thread.deleteChat(id);
      return sendJson(res, 200, { ok: true, id });
    }
    if (req.method !== "GET") return sendJson(res, 405, { error: "Use GET or DELETE" });
    sendJson(res, 200, { chat: thread.publicChat(id, await session()) });
  }

  return (req: IncomingMessage, res: ServerResponse, path: string): boolean => {
    if (path !== "/api/chats" && !path.startsWith("/api/chats/")) return false;
    answer(req, res, path).catch((e: unknown) => {
      if (e instanceof ChatError) return sendJson(res, CHAT_STATUS[e.reason], { ok: false, error: e.message, reason: e.reason });
      if (e instanceof BadRequest || e instanceof SyntaxError)
        return sendJson(res, 400, { ok: false, error: e instanceof BadRequest ? e.message : "Body must be JSON", reason: "invalid-request" });
      sendJson(res, 500, { ok: false, error: e instanceof Error ? e.message : String(e) });
    });
    return true;
  };
}
