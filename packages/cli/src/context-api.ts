/**
 * Context over HTTP (the contract: `@inspa/protocol` commands/context.ts).
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { loadSession } from "@inspa/core";
import { addContextCommand, contextFileCommand, listContextCommand, moveContextCommand, removeContextCommand } from "@inspa/protocol";
import { ContextError, createContextStore, MAX_CONTEXT_FILE_BYTES, type ContextEntry } from "./context-store.js";
import { MAX_BODY, readBody, sendJson } from "./edit-routes/shared.js";
import { allowHostsFromEnv } from "./link-fetch.js";
import { ChatError, type Thread } from "./thread.js";

export const CONTEXT_API_PATH = "/api/context";

/** Room for the largest file as base64, plus the rest of the body. */
const MAX_CONTEXT_BODY = Math.ceil((MAX_CONTEXT_FILE_BYTES * 4) / 3) + MAX_BODY;
const STATUS = { invalid: 400, "not-found": 404, "no-design": 409, "too-large": 413, secret: 422 } as const;
const PICTURES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", avif: "image/avif" };

/** `root`: the folder this daemon works in, a design's or the project's. */
export function createContextApi(root: string, chats: Thread) {
  const store = createContextStore(root);

  async function add(req: IncomingMessage): Promise<ContextEntry> {
    const asked = addContextCommand.request.safeParse(JSON.parse((await readBody(req, MAX_CONTEXT_BODY)) || "{}"));
    if (!asked.success) throw new ContextError("Context is a link, some text, a file or a chat.", "invalid");
    const a = asked.data;
    const to = a.in ?? (await store.usual());
    if (a.kind === "link") return store.addLink(to, a.url, { allowHosts: allowHostsFromEnv() });
    if (a.kind === "text") return store.addText(to, a.name, a.content);
    if (a.kind === "file") return store.addFile(to, a.name, Buffer.from(a.contentBase64, "base64"));
    const session = chats.sessionOf(a.chat);
    const design = session && (await loadSession(root, session).catch(() => undefined))?.name;
    return store.addChat(to, chats.publicChat(a.chat, undefined), design);
  }

  async function answer(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const query = Object.fromEntries(url.searchParams);
    const bad = () => new ContextError("Say which piece of context.", "invalid");
    if (url.pathname === `${CONTEXT_API_PATH}/file` && req.method === "GET") {
      const asked = contextFileCommand.request.safeParse(query);
      if (!asked.success) throw bad();
      const { in: place, name } = asked.data;
      const bytes = await store.read(place, name);
      // Never as a page: what is in it came from somewhere else.
      const type = PICTURES[name.split(".").pop()!.toLowerCase()] ?? "text/plain; charset=utf-8";
      res.writeHead(200, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff" });
      return void res.end(bytes);
    }
    if (url.pathname === `${CONTEXT_API_PATH}/move` && req.method === "POST") {
      const asked = moveContextCommand.request.safeParse(JSON.parse((await readBody(req)) || "{}"));
      if (!asked.success) throw bad();
      return sendJson(res, 200, { ok: true, entry: await store.move(asked.data.in, asked.data.name, asked.data.to) });
    }
    if (url.pathname !== CONTEXT_API_PATH) return sendJson(res, 404, { ok: false, error: "There is nothing here.", reason: "not-found" });
    if (req.method === "GET") return sendJson(res, 200, listContextCommand.response.parse(await store.list()));
    if (req.method === "POST") return sendJson(res, 200, { ok: true, entry: await add(req) });
    if (req.method !== "DELETE") return sendJson(res, 405, { ok: false, error: "Use GET, POST or DELETE", reason: "method-not-allowed" });
    const asked = removeContextCommand.request.safeParse(query);
    if (!asked.success) throw bad();
    await store.remove(asked.data.in, asked.data.name);
    sendJson(res, 200, { ok: true });
  }

  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const url = new URL(req.url ?? "/", "http://local");
    if (url.pathname !== CONTEXT_API_PATH && !url.pathname.startsWith(`${CONTEXT_API_PATH}/`)) return false;
    try {
      await answer(req, res, url);
    } catch (e) {
      const no = (status: number, reason: string, error: string) => sendJson(res, status, { ok: false, error, reason });
      if (e instanceof ContextError) no(STATUS[e.code], e.code, e.message);
      else if (e instanceof ChatError) no(404, "not-found", e.message);
      else if (e instanceof SyntaxError) no(400, "invalid-request", "Body must be JSON");
      else if (e instanceof Error && e.message === "Request body is too large") no(413, "too-large", "That is too big to save as context.");
      else throw e;
    }
    return true;
  };
}
