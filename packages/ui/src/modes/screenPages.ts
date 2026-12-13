/**
 * Screens are routes, SR-6 (#1142; master doc › PM-Specs-SR, Terms › Make it real), the drafts side the editor host
 * calls. Every word here is a drafts word: no git words (Decisions › Words).
 *
 * - A new screen proposes a route from its name ({@link proposedScreenRoute}: `Pricing` → `/pricing`), which its
 *   header lets the designer change.
 * - Make it real on it ({@link makeScreenPage}) asks the daemon for its page and its route, one step
 *   (`POST /api/drafts/make-page`); the host then puts a live screen for the route where the draft was.
 * - A prompt that adds pages adds a screen per page it added ({@link addedRoutes} of `GET /api/routes` before and
 *   after the run, laid out by {@link withAddedScreens}).
 */
import { addAllPages, type WorkspaceDoc } from "../canvasModel.js";

/** The daemon route Make it real on a new screen posts to. */
export const MAKE_PAGE_PATH = "/api/drafts/make-page";

/** The route a screen named `name` proposes: `Pricing` → `/pricing`, `New screen` → `/new-screen`; empty for no name. */
export function proposedScreenRoute(name: string): string {
  const slug = String(name ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/, "");
  return slug ? `/${slug}` : "";
}

/** A route as `GET /api/routes` lists it (the parts this needs). */
export interface ListedRoute {
  path: string;
  source?: string;
  dynamic?: boolean;
}

/**
 * The routes a run added: in `after` and not in `before`, declared by the router or a file router (not a bare link),
 * and not dynamic (a `/invoices/:id` has no one URL to load). In `after`'s order, each once.
 */
export function addedRoutes(before: readonly ListedRoute[], after: readonly ListedRoute[]): string[] {
  const had = new Set(before.map((r) => r.path));
  const out: string[] = [];
  for (const r of after) {
    if (had.has(r.path) || out.includes(r.path) || r.dynamic || r.source === "link" || /[:*[$]/.test(r.path)) continue;
    out.push(r.path);
  }
  return out;
}

/** `/pricing` → `Pricing`, `/team-plans` → `Team plans`, `/` → `Home`. */
export function routeLabel(route: string): string {
  const last = route.split("/").filter(Boolean).pop() ?? "";
  const words = last.replace(/[-_]+/g, " ").trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : "Home";
}

/**
 * The layout with a screen for each added route no screen shows yet, laid out below the others (`addAllPages`), each
 * labelled from its route. The same layout when there is none.
 */
export function withAddedScreens(ws: WorkspaceDoc, added: readonly string[], size = "desktop"): WorkspaceDoc {
  const fresh = added.filter((r) => !ws.screens.some((s) => s.route === r && !s.branch));
  if (!fresh.length) return ws;
  const next = addAllPages(ws, fresh, size);
  const had = new Set(ws.screens.map((s) => s.id));
  return { ...next, screens: next.screens.map((s) => (had.has(s.id) || s.label ? s : { ...s, label: routeLabel(s.route) })) };
}

/** What Make it real on a new screen answers. */
export type MadePage =
  | { ok: true; route: string; file: string; component: string; routerFile?: string; files: string[]; message: string }
  | { ok: false; error: string; reason?: string };

/**
 * Make it real on a new screen: its page at the app's pages folder and its route, one step that one Undo takes back.
 * `draft` is a screen draft whose code becomes the page; `route` the one its header shows (its name's when left out).
 * `frame` is a drawn draft frame on this canvas whose scene, made real on the repo's components and tokens, is the page
 * (#1932). `menu` is an HTML/CSS project's "Add to the menu" (C07, #1452): the page is also linked from the menu its pages
 * share, in the same step. A refusal comes back with the daemon's own sentence (no router inspa can read, the route or
 * file is taken).
 */
export async function makeScreenPage(
  input: { name: string; route?: string; draft?: string; menu?: boolean; frame?: string },
  fetchImpl: typeof fetch = fetch,
): Promise<MadePage> {
  try {
    const res = await fetchImpl(MAKE_PAGE_PATH, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok || body.ok === false)
      return {
        ok: false,
        error: typeof body.error === "string" && body.error ? body.error : "That didn't work",
        ...(typeof body.reason === "string" ? { reason: body.reason } : {}),
      };
    return body as MadePage;
  } catch {
    return { ok: false, error: "inspa isn't answering" };
  }
}
