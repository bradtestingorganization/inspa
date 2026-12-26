/**
 * Context over HTTP (the contract: `@inspa/protocol` commands/context.ts).
 */
import { createReadStream, readFileSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { AUDIO_FILE, loadSession, VIDEO_FILE } from "@inspa/core";
import {
  addContextCommand,
  changeContextCloudCommand,
  contextFileCommand,
  listContextCommand,
  moveContextCommand,
  removeContextCommand,
  uploadContextCommand,
} from "@inspa/protocol";
import type { CloudDeps } from "./cloud-auth.js";
import { createContextCloud } from "./context-cloud.js";
import { ContextError, createContextStore, MAX_CONTEXT_FILE_BYTES, type ContextEntry } from "./context-store.js";
import { MAX_BODY, readBody, sendJson } from "./edit-routes/shared.js";
import { allowHostsFromEnv } from "./link-fetch.js";
import { ShareError } from "./share.js";
import { ChatError, type Thread } from "./thread.js";

export const CONTEXT_API_PATH = "/api/context";

/** Room for the largest file as base64, plus the rest of the body. */
const MAX_CONTEXT_BODY = Math.ceil((MAX_CONTEXT_FILE_BYTES * 4) / 3) + MAX_BODY;
const STATUS = { invalid: 400, "not-found": 404, "no-design": 409, "too-large": 413, secret: 422 } as const;
const PICTURES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", avif: "image/avif" };
const MEDIA: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  wav: "audio/wav",
  ogg: "audio/ogg",
  flac: "audio/flac",
};

/** A video or a recording, the part the player asks for: some players show nothing without it. */
function sendMedia(req: IncomingMessage, res: ServerResponse, file: string, type: string): void {
  const { size } = statSync(file);
  const [, a, b] = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "") ?? [];
  const start = a ? Number(a) : b ? Math.max(0, size - Number(b)) : 0;
  const end = a && b ? Math.min(Number(b), size - 1) : size - 1;
  const headers = { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", "accept-ranges": "bytes" };
  if (start > end) return void res.writeHead(416, { "content-range": `bytes */${size}` }).end();
  const part = a || b ? { "content-range": `bytes ${start}-${end}/${size}` } : {};
  res.writeHead(a || b ? 206 : 200, { ...headers, ...part, "content-length": end - start + 1 });
  createReadStream(file, { start, end })
    .on("error", () => res.destroy())
    .pipe(res);
}

/**
 * `root`: the folder this daemon works in, a design's or the project's. On Home there are no `chats`, and the paths start
 * with another `base`.
 */
export function createContextApi(root: string, chats: Thread | null, { base = CONTEXT_API_PATH, deps = {} }: { base?: string; deps?: CloudDeps } = {}) {
  const store = createContextStore(root);
  const cloud = createContextCloud(root, store, deps);
  const json = async (req: IncomingMessage, max?: number) => JSON.parse((await readBody(req, max)) || "{}") as unknown;

  async function add(req: IncomingMessage): Promise<ContextEntry> {
    const asked = addContextCommand.request.safeParse(await json(req, MAX_CONTEXT_BODY));
    if (!asked.success) throw new ContextError("Context is a link, some text, a file or a chat.", "invalid");
    const a = asked.data;
    const to = a.in ?? (await store.usual());
    if (a.kind === "link") return store.addLink(to, a.url, { allowHosts: allowHostsFromEnv() });
    if (a.kind === "text") return store.addText(to, a.name, a.content, a.replace);
    if (a.kind === "file")
      return store.addFile(
        to,
        a.name,
        a.upload ?? Buffer.from(a.contentBase64 ?? "", "base64"),
        a.stillsBase64 ? Buffer.from(a.stillsBase64, "base64") : undefined,
      );
    if (!chats) throw new ContextError("Open the project to save a chat.", "invalid");
    const session = chats.sessionOf(a.chat);
    const design = session && (await loadSession(root, session).catch(() => undefined))?.name;
    return store.addChat(to, chats.publicChat(a.chat, undefined), design);
  }

  async function changeCloud(req: IncomingMessage): Promise<void> {
    const asked = changeContextCloudCommand.request.safeParse(await json(req));
    if (!asked.success) throw new ContextError("Say which piece of context.", "invalid");
    const a = asked.data;
    if (a.do === "keep") return cloud.keep(a.name);
    if (a.do === "bring") return cloud.bring(a.name);
    if (a.do === "take-out") return void (await cloud.takeOut(a.name));
    return cloud.signIn(a.do === "sign-in" ? "start" : a.do);
  }

  async function answer(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const query = Object.fromEntries(url.searchParams);
    const bad = () => new ContextError("Say which piece of context.", "invalid");
    const at = url.pathname.slice(base.length);
    if (at === "/file" && req.method === "GET") {
      const asked = contextFileCommand.request.safeParse(query);
      if (!asked.success) throw bad();
      const { in: place, name } = asked.data;
      const file = await store.fileOf(place, name);
      const ext = name.split(".").pop()!.toLowerCase();
      if (VIDEO_FILE.test(name) || AUDIO_FILE.test(name)) return sendMedia(req, res, file, MEDIA[ext]!);
      // Never as a page: what is in it came from somewhere else.
      const type = PICTURES[ext] ?? "text/plain; charset=utf-8";
      res.writeHead(200, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff" });
      return void res.end(readFileSync(file));
    }
    if (at === "/upload" && req.method === "POST") {
      const asked = uploadContextCommand.request.safeParse(await json(req, MAX_CONTEXT_BODY));
      if (!asked.success) throw new ContextError("That file couldn't be read.", "invalid");
      return sendJson(res, 200, { ok: true, upload: await store.takePart(asked.data.upload, Buffer.from(asked.data.contentBase64, "base64")) });
    }
    if (at === "/cloud" && (req.method === "GET" || req.method === "POST")) {
      if (req.method === "POST") await changeCloud(req);
      return sendJson(res, 200, await cloud.state());
    }
    if (at === "/move" && req.method === "POST") {
      const asked = moveContextCommand.request.safeParse(await json(req));
      if (!asked.success) throw bad();
      return sendJson(res, 200, { ok: true, entry: await store.move(asked.data.in, asked.data.name, asked.data.to) });
    }
    if (at) return sendJson(res, 404, { ok: false, error: "There is nothing here.", reason: "not-found" });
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
    if (url.pathname !== base && !url.pathname.startsWith(`${base}/`)) return false;
    try {
      await answer(req, res, url);
    } catch (e) {
      const no = (status: number, reason: string, error: string) => sendJson(res, status, { ok: false, error, reason });
      if (e instanceof ContextError) no(STATUS[e.code], e.code, e.message);
      else if (e instanceof ShareError) no(e.status, e.status === 401 ? "signed-out" : "cloud", e.message);
      else if (e instanceof ChatError) no(404, "not-found", e.message);
      else if (e instanceof SyntaxError) no(400, "invalid-request", "Body must be JSON");
      else if (e instanceof Error && e.message === "Request body is too large") no(413, "too-large", "That is too big to save as context.");
      else throw e;
    }
    return true;
  };
}
