/**
 * The screens a session changed (#1378): the pages its changes were made on, for the canvas
 * home's "Only screens this session changed" filter. A step's route is the page the designer was
 * on when the change was made; a route's query (`?state=empty`) is the same page. Mirrors core's
 * `sessionScreens()`.
 */
import type { SessionInfo } from "./api.js";

/** `/invoices?state=empty` → `/invoices`; null for anything that isn't an app path. */
export function routePath(route: string | undefined | null): string | null {
  if (!route || !route.startsWith("/")) return null;
  try {
    return new URL(route, "http://x").pathname;
  } catch {
    return null;
  }
}

/** The pages the session's changes (steps 1..current) were made on, in the order first touched. */
export function changedRoutesOf(session: Pick<SessionInfo, "cur" | "steps"> | null | undefined): string[] {
  const out = new Set<string>();
  for (const step of session?.steps ?? []) {
    if (step.n < 1 || step.n > session!.cur) continue;
    const p = routePath(step.route);
    if (p) out.add(p);
  }
  return [...out];
}

/** The page of a full URL a frame reports (`http://localhost:5173/invoices?x=1` → `/invoices`); null when it isn't one. */
export function urlPath(url: unknown): string | null {
  if (typeof url !== "string" || !url) return null;
  try {
    return new URL(url).pathname;
  } catch {
    return null;
  }
}

/**
 * Whether a canvas screen shows a page the session changed. `landed` is the page its live frame is
 * really on, when known: a screen at `/` whose app redirects to `/invoices` shows the invoices page.
 */
export function screenChanged(route: string, changed: readonly string[], landed?: string | null): boolean {
  const p = routePath(route);
  return (p !== null && changed.includes(p)) || (!!landed && changed.includes(landed));
}
