/**
 * The Figma on-ramp over the local API (#557, PF-Explore, Decisions > Figma): in only, never out. Every call to Figma
 * is a GET with the person's own token, kept in the per-user config dir (`figma.json`, mode 0600) and never sent back.
 *
 *   GET    /api/figma                    -> { connected }
 *   POST   /api/figma/token { token }    -> { ok, connected }      DELETE -> { ok, connected: false }
 *   POST   /api/figma/frames { link }    -> { ok, fileKey, name, frames: [{ id, name, page, thumb? }] }
 *   POST   /api/figma/frame  { link }    -> { ok, draft, mapping }  (a lo-fi explore draft, `importFigmaFrame`, mapped
 *                                                                    through the repo's `*.figma.tsx` Code Connect files)
 *   POST   /api/figma/tokens { link }    -> { ok, proposals }       (variables and styles diffed against the repo's tokens;
 *                                                                    a variable's other modes, e.g. Dark, as `modes` per theme)
 *   POST   /api/figma/tokens/accept { link, names } -> { ok, accepted, files, skippedModes }   (one session step)
 *
 * Without a token every route but the first two says so (422 `no-token`): the editor shows "Connect Figma in
 * Settings > Connections".
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import {
  acceptTokenProposals,
  FIGMA_API,
  fetchFigmaTokenCandidates,
  figmaCandidateProposalsFor,
  FigmaImportError,
  importFigmaFrame,
  parseFigmaUrl,
  userConfigDir,
  type Session,
} from "@inspa/core";
import { readBody, sendJson } from "./edit-routes/shared.js";

export const FIGMA_PATH = "/api/figma";
const FILE = "figma.json";
const STATUS: Record<string, number> = { "bad-link": 400, "no-token": 422, figma: 502, "not-found": 404 };

export interface FigmaApiOptions {
  root: string;
  session: { ensure(): Promise<Session> };
  /** Where the token lives; default the per-user config dir. */
  configDir?: string;
  fetch?: typeof fetch;
}

function parse(raw: string): Record<string, unknown> {
  try {
    const v = raw ? (JSON.parse(raw) as unknown) : {};
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function createFigmaApi(opts: FigmaApiOptions) {
  const file = path.join(opts.configDir ?? userConfigDir(), FILE);
  // INSPA_FIGMA_API points the reads at a stand-in server (the e2e fixtures); Figma's own host otherwise.
  const stand = process.env.INSPA_FIGMA_API;
  const doFetch: typeof fetch = opts.fetch ?? ((input, init) => fetch(stand ? String(input).replace(FIGMA_API, stand) : input, init));
  const token = (): string => {
    try {
      return String((JSON.parse(readFileSync(file, "utf8")) as { token?: string }).token ?? "").trim();
    } catch {
      return "";
    }
  };
  const need = (): string => {
    const t = token();
    if (!t) throw new FigmaImportError("no-token", "Connect Figma in Settings > Connections first");
    return t;
  };
  const get = async (url: string, t: string): Promise<unknown> => {
    const res = await doFetch(url, { method: "GET", headers: { "X-Figma-Token": t } });
    if (res.status === 401 || res.status === 403) throw new FigmaImportError("figma", "Figma refused the token: check it in Settings > Connections");
    if (res.status === 404) throw new FigmaImportError("not-found", "Figma has no file at that link");
    if (!res.ok) throw new FigmaImportError("figma", `Figma answered ${res.status}`);
    return res.json();
  };
  const link = (body: Record<string, unknown>) => {
    const ref = parseFigmaUrl(String(body.link ?? ""));
    if (!ref) throw new FigmaImportError("bad-link", "That isn't a Figma design link");
    return ref;
  };

  /** The top-level frames of every page, with a small picture each (Figma renders them; GET only). */
  async function frames(body: Record<string, unknown>) {
    const t = need();
    const ref = link(body);
    const f = (await get(`${FIGMA_API}/v1/files/${ref.fileKey}?depth=2`, t)) as {
      name?: string;
      document?: { children?: Array<{ name: string; children?: Array<{ id: string; name: string; type: string }> }> };
    };
    const list: Array<{ id: string; name: string; page: string; thumb?: string }> = [];
    for (const page of f.document?.children ?? [])
      for (const n of page.children ?? [])
        if (n.type === "FRAME" || n.type === "COMPONENT" || n.type === "SECTION") list.push({ id: n.id, name: n.name, page: page.name });
    const shown = list.slice(0, 60);
    if (shown.length) {
      try {
        const ids = encodeURIComponent(shown.map((x) => x.id).join(","));
        const img = (await get(`${FIGMA_API}/v1/images/${ref.fileKey}?ids=${ids}&format=png&scale=0.25`, t)) as { images?: Record<string, string | null> };
        for (const x of shown) {
          const u = img.images?.[x.id];
          if (u && /^https:\/\//.test(u)) x.thumb = u;
        }
      } catch {
        // Thumbnails are a nicety; the names alone still pick a frame.
      }
    }
    return { ok: true, fileKey: ref.fileKey, name: f.name ?? "Figma file", frames: shown, total: list.length };
  }

  async function handle(req: IncomingMessage, res: ServerResponse, rest: string): Promise<void> {
    const method = req.method ?? "GET";
    if (rest === "" && method === "GET") return sendJson(res, 200, { connected: token() !== "" });
    if (rest === "token") {
      if (method === "DELETE") {
        if (existsSync(file)) writeFileSync(file, "{}\n", { mode: 0o600 });
        return sendJson(res, 200, { ok: true, connected: false });
      }
      if (method !== "POST") return sendJson(res, 405, { ok: false, error: "That isn't something the Figma token can do", reason: "method-not-allowed" });
      const b = parse(await readBody(req));
      const t = String(b.token ?? "").trim();
      if (!t || t.length > 500 || /\s/.test(t))
        return sendJson(res, 400, { ok: false, error: "Paste your Figma personal access token", reason: "invalid-request" });
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, `${JSON.stringify({ token: t })}\n`, { mode: 0o600 });
      try {
        chmodSync(file, 0o600);
      } catch {
        // Windows has no modes.
      }
      return sendJson(res, 200, { ok: true, connected: true });
    }
    if (method !== "POST") return sendJson(res, 405, { ok: false, error: "That isn't something Figma can do", reason: "method-not-allowed" });
    const body = parse(await readBody(req));
    if (rest === "frames") return sendJson(res, 200, await frames(body));
    if (rest === "frame") {
      const t = need();
      const ref = link(body);
      const s = await opts.session.ensure();
      const r = await importFigmaFrame(opts.root, s.id, ref, { token: t, image: true, fetch: doFetch as never });
      return sendJson(res, 200, { ok: true, draft: r.draft, mapping: r.mapping, onSystem: r.onSystem });
    }
    if (rest === "tokens" || rest === "tokens/accept") {
      const t = need();
      const ref = link(body);
      // Variables where the plan has them (Enterprise), and styles on every plan; variables win on a name.
      const candidates = await fetchFigmaTokenCandidates(ref.fileKey, { token: t, fetch: doFetch as never });
      const proposals = figmaCandidateProposalsFor(opts.root, candidates);
      if (rest === "tokens") return sendJson(res, 200, { ok: true, proposals });
      const names = Array.isArray(body.names) ? body.names.filter((n): n is string => typeof n === "string") : [];
      const done = await acceptTokenProposals(await opts.session.ensure(), proposals, names);
      return sendJson(res, 200, { ok: true, accepted: done.accepted, files: done.files, skippedModes: done.skippedModes });
    }
    return sendJson(res, 404, { ok: false, error: "There is no such Figma action", reason: "not-found" });
  }

  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const p = new URL(req.url ?? "/", "http://local").pathname;
    if (p !== FIGMA_PATH && !p.startsWith(`${FIGMA_PATH}/`)) return false;
    try {
      await handle(req, res, p.slice(FIGMA_PATH.length).replace(/^\//, ""));
    } catch (e) {
      if (e instanceof FigmaImportError) sendJson(res, STATUS[e.code] ?? 400, { ok: false, error: e.message, reason: e.code });
      else sendJson(res, 500, { ok: false, error: "Couldn't bring that in from Figma. Try again.", reason: "figma-failed" });
    }
    return true;
  };
}
