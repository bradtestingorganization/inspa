/**
 * The Library screens' routes.
 *
 *   GET  /api/library                         → { parts, uses, preview, newScreens }
 *   GET  /api/library/repeats[?at=file:l:c]   → { repeats } (with `at`: that piece and the others like it)
 *   POST /api/library/component { sites, name, fields?, route? }  → { message, … }: makes it and swaps the uses
 *   POST /api/library/not-component { id }    → { ok }
 *   POST /api/library/note { id, text }       → { ok }
 *   GET  /api/library/code?id=file#Name       → { code }: the file it is written in
 *   GET  /api/library/libraries               → { libraries, newScreens }: each with what adding it does here
 *   POST /api/library/add { id }              → { message }
 *   POST /api/library/new-screens { id|null } → { ok }
 *
 * Every write is one step in History, undone like any other. Writes answer 409 while another edit runs.
 */
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  checkpoint,
  discoverTokens,
  ExtractComponentError,
  findRepeats,
  handEditedFiles,
  historyStep,
  isEditRunning,
  LIBRARY_FILE,
  libraryById,
  libraryParts,
  libraryStatuses,
  loadConfig,
  makeRepeat,
  readLibrarySettings,
  repeatAt,
  resolveInsideRoot,
  type SessionStep,
  styleUses,
  withNote,
  writeLibrarySettings,
} from "@inspa/core";
import type { EditApiOptions } from "./edit-api.js";
import { parseRoute } from "./edit-routes/request.js";
import { readJsonBody, sendJson } from "./http.js";
import { addLibrary, addPlan, LibraryAddError } from "./library-add.js";
import { createLibraryPreview } from "./library-preview.js";
import { failure } from "./scope-refusal.js";

const PREFIX = "/api/library";

class Refused extends Error {}

interface Written {
  kind: SessionStep["kind"];
  message: string;
  files: string[];
  component?: string;
  /** What the answer carries besides the message. */
  body?: Record<string, unknown>;
}

export function createLibraryApi(opts: EditApiOptions) {
  const { root } = opts;
  let busy = false;
  opts.session?.alsoBusyWhen(() => busy);
  const preview = createLibraryPreview({ root, devUrl: opts.devUrl ?? opts.shots?.url });

  /** Runs one write as one step. */
  const step = async (res: ServerResponse, route: string | undefined, write: () => Promise<Written> | Written) => {
    if (busy || isEditRunning(root) || opts.session?.isBusy())
      return sendJson(res, 409, { error: "Another edit is still running. Wait for it to finish, then try again.", reason: "busy" });
    busy = true;
    try {
      const session = await opts.session?.ensure().catch(() => undefined);
      if (session) {
        try {
          if ((await handEditedFiles(session)).length) await checkpoint(session, { kind: "manual", summary: "Edits made outside Inspa" });
        } catch {
          /* best effort */
        }
      }
      const { kind, message, files, component, body } = await write();
      opts.history?.add(historyStep({ prompt: message, files, summary: message }));
      if (session) {
        try {
          await checkpoint(session, { kind, prompt: message, summary: message, ...(component ? { component } : {}), ...(route ? { route } : {}) });
        } catch {
          /* the files are changed; it just isn't a step */
        }
      }
      sendJson(res, 200, { ok: true, message, files, ...body });
    } finally {
      busy = false;
    }
  };

  const post = async (req: IncomingMessage, res: ServerResponse, what: string): Promise<void> => {
    const raw = await readJsonBody(req, { maxBytes: 64 * 1024 });
    const b = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const text = (key: string): string => {
      const v = b[key];
      if (typeof v !== "string" || !v.trim()) throw new Refused(`${key} is required`);
      return v.trim();
    };
    const strings = (key: string): string[] => (Array.isArray(b[key]) ? (b[key] as unknown[]).filter((x): x is string => typeof x === "string") : []);
    const route = parseRoute(b.route);
    const settings = readLibrarySettings(root);
    if (what === "component") {
      const req = { sites: strings("sites"), name: text("name"), fields: strings("fields") };
      if (!req.sites.length) throw new Refused("Pick at least one place to swap.");
      return step(res, route, async () => {
        const r = await makeRepeat(root, req);
        const places = `${r.swapped} ${r.swapped === 1 ? "place" : "places"}`;
        return { kind: "component", message: `Made ${r.name} and used it in ${places}`, files: r.files, component: r.name, body: { ...r } };
      });
    }
    if (what === "not-component") {
      writeLibrarySettings(root, { ...settings, notComponents: [...new Set([...settings.notComponents, text("id")])] });
      return sendJson(res, 200, { ok: true });
    }
    if (what === "note") {
      const id = text("id");
      const note = typeof b.text === "string" ? b.text : "";
      const name = id.split("#").pop()!;
      return step(res, route, () => {
        writeLibrarySettings(root, withNote(settings, id, note));
        return { kind: "manual", message: `Changed when to use ${name}`, files: [LIBRARY_FILE] };
      });
    }
    if (what === "new-screens") {
      const lib = typeof b.id === "string" ? libraryById(b.id) : undefined;
      if (b.id !== null && !lib) throw new Refused("That library isn't one Inspa knows.");
      const { newScreens: _, ...rest } = settings;
      return step(res, route, () => {
        writeLibrarySettings(root, lib ? { ...rest, newScreens: lib.id } : rest);
        return { kind: "manual", message: `New screens now use ${lib?.name ?? "your own library"}`, files: [LIBRARY_FILE] };
      });
    }
    if (what === "add") {
      const id = text("id");
      const status = libraryStatuses(root).find((l) => l.id === id);
      if (!status) throw new Refused("That library isn't one Inspa can add.");
      if (status.blocked) throw new Refused(status.blocked);
      if (status.inUse) throw new Refused(`${status.name} is already in this project.`);
      return step(res, route, async () => {
        const { name } = await addLibrary(root, id);
        return { kind: "manual", message: `Added ${name}`, files: ["package.json", LIBRARY_FILE] };
      });
    }
    sendJson(res, 404, { error: "not found" });
  };

  const get = async (req: IncomingMessage, res: ServerResponse, what: string): Promise<void> => {
    if (what === "") {
      const parts = libraryParts(root);
      return sendJson(res, 200, {
        parts: parts.map(({ example, props0, ...p }) => ({
          ...p,
          words: example ? (example.words ?? null) : p.takesChildren && !p.with.length ? p.name : null,
          drawn: !!example || (!!props0 && !p.with.length),
        })),
        uses: styleUses(
          root,
          discoverTokens(root, loadConfig(root)).tokens.map((t) => t.name),
        ),
        preview: await preview.url(),
        newScreens: readLibrarySettings(root).newScreens ?? null,
      });
    }
    if (what === "repeats") {
      const at = new URL(req.url ?? "/", "http://x").searchParams.get("at");
      const one = at ? repeatAt(root, at) : undefined;
      return sendJson(res, 200, { repeats: at ? (one ? [one] : []) : findRepeats(root) });
    }
    if (what === "code") {
      const id = new URL(req.url ?? "/", "http://x").searchParams.get("id");
      const part = libraryParts(root).find((p) => p.id === id);
      if (!part) return sendJson(res, 404, { error: "That component isn't in the project any more." });
      return sendJson(res, 200, { code: readFileSync(resolveInsideRoot(root, part.file), "utf8") });
    }
    if (what === "libraries") {
      const libraries = libraryStatuses(root).map((l) => ({ ...l, plan: l.inUse || l.blocked ? [] : addPlan(root, libraryById(l.id)!) }));
      return sendJson(res, 200, { libraries, newScreens: readLibrarySettings(root).newScreens ?? null });
    }
    sendJson(res, 404, { error: "not found" });
  };

  return (req: IncomingMessage, res: ServerResponse, path: string): boolean => {
    if (path !== PREFIX && !path.startsWith(`${PREFIX}/`)) return false;
    const what = path.slice(PREFIX.length + 1);
    const work = req.method === "GET" ? get(req, res, what) : req.method === "POST" ? post(req, res, what) : undefined;
    if (!work) {
      res.writeHead(405, { allow: "GET, POST", "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Use GET or POST" }));
      return true;
    }
    work.catch((e: unknown) => {
      if (res.headersSent) return;
      if (e instanceof Refused || e instanceof LibraryAddError || e instanceof ExtractComponentError) return sendJson(res, 422, { error: e.message });
      sendJson(res, ...failure(e, { error: (e as Error).message }));
    });
    return true;
  };
}
