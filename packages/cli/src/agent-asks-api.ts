/**
 * @agent asks (E13 PP-7), kept until an editor answers them:
 *   GET  /api/session/asks                          → { asks: AgentAsk[] } (the open ones, oldest first)
 *   POST /api/session/asks { from, role?, text, noteId?, src?, component?, route? } → { ok, ask, asks }
 *   POST /api/session/asks/decide { id, status: "ran" | "declined", reason? }  → { ok, ask, asks }
 * A decline with a reason on a ask made on a pin also replies on that pin's thread, as the editor who declined.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { addAsk, decideAsk, listNotes, listAsks, replyNote, AskError, NoteError, type Session } from "@inspa/core";
import { readBody, sendJson } from "./edit-routes/shared.js";

const PATH = "/api/session/asks";

export function createAgentAsksApi(root: string, session: () => Promise<Pick<Session, "root" | "id"> | undefined>) {
  const open = async () => (await listAsks(root)).filter((p) => p.status === "open");
  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const path = (req.url ?? "").split("?")[0] ?? "";
    if (path !== PATH && path !== `${PATH}/decide`) return false;
    try {
      if (path === PATH && req.method === "GET") {
        sendJson(res, 200, { asks: await open() });
        return true;
      }
      if (req.method !== "POST") {
        sendJson(res, 405, { error: "Use POST" });
        return true;
      }
      const body = JSON.parse((await readBody(req, 64 * 1024)) || "{}") as Record<string, unknown>;
      if (path === PATH) {
        const ask = await addAsk(root, body as never);
        sendJson(res, 200, { ok: true, ask, asks: await open() });
        return true;
      }
      const status = body.status === "ran" || body.status === "declined" ? body.status : null;
      if (typeof body.id !== "string" || !status) {
        sendJson(res, 400, { ok: false, error: "Send id and status: ran or declined." });
        return true;
      }
      const ask = await decideAsk(root, body.id, status, typeof body.reason === "string" ? body.reason : undefined);
      const s = await session();
      if (status === "declined" && ask.reason && ask.noteId && s && (await listNotes(s)).some((n) => n.id === ask.noteId)) {
        const by = typeof body.by === "string" ? body.by : undefined;
        await replyNote(s, ask.noteId, { text: `Declined: ${ask.reason}`, ...(by ? { author: by } : {}) }).catch(() => undefined);
      }
      sendJson(res, 200, { ok: true, ask, asks: await open() });
    } catch (e) {
      const known = e instanceof AskError || e instanceof NoteError || e instanceof SyntaxError;
      sendJson(res, known ? 400 : 500, { ok: false, error: e instanceof Error ? e.message : String(e) });
    }
    return true;
  };
}
