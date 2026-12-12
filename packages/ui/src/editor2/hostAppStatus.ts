/**
 * The app's status for the new editor (#1432, master doc › V3-11 Surfaces › SF-8): the host reads `GET /api/app/status`
 * (@inspa/protocol `app.status`, #1356) with the session poll and whenever the tab comes back, and mirrors it into the
 * session's `app`: `stopped` → App stopped on the island and the SF-8 error banner with Restart app; `running` → back to
 * Running. A request that can't connect at all means inspa itself is gone: the island says Disconnected.
 *
 * Only the states the status speaks for move: a broken build, a reload in flight, a deployed preview or no app keep
 * theirs. A Starting the editor began itself (Restart app) is not undone by a `stopped` that the old, dead dev server
 * still answers while the new one starts.
 */
import type { AppStatus } from "@inspa/protocol";
import type { SessionData, SessionStore } from "@inspa/editor";
import { useEffect } from "react";

/** What one read found: the status, inspa gone (the request couldn't connect), or nothing to say (404, an error). */
export type AppStatusRead = { kind: "status"; status: AppStatus } | { kind: "gone" } | { kind: "unknown" };

/** How long a Starting the editor began (Restart app) outranks a `stopped` answer. */
export const RESTART_GRACE_MS = 90_000;

/** One read of `GET /api/app/status`. A fetch that rejects (connection refused) is inspa gone; any answer is not. */
export async function readAppStatus(fetchFn: typeof fetch = fetch): Promise<AppStatusRead> {
  let res: Response;
  try {
    res = await fetchFn("/api/app/status", { cache: "no-store" });
  } catch {
    return { kind: "gone" };
  }
  if (!res.ok) return { kind: "unknown" };
  try {
    const body = (await res.json()) as Partial<AppStatus>;
    if (body.state !== "running" && body.state !== "stopped") return { kind: "unknown" };
    return { kind: "status", status: body as AppStatus };
  } catch {
    return { kind: "unknown" };
  }
}

/**
 * The session's `app` after a read, or null when it doesn't change. `app.url` stays what the frames load (the status's
 * `url` is the dev server's own address, not the proxied one). `asked`: when the read was sent; an answer to a question
 * asked before the app last changed (Restart app landed meanwhile) is stale and changes nothing.
 */
export function appAfter(app: SessionData["app"], read: AppStatusRead, now: number = Date.now(), asked: number = now): SessionData["app"] | null {
  if (read.kind === "unknown") return null;
  if (app.since !== undefined && app.since > asked) return null;
  if (read.kind === "gone") return app.state === "disconnected" ? null : { ...app, state: "disconnected", since: now };
  const { state, managed } = read.status;
  // A preview or no app at all: the status has nothing to say about them.
  if (app.state === "preview" || app.state === "none") return null;
  if (state === "stopped") {
    const restarting = app.state === "starting" && app.since !== undefined && now - app.since < RESTART_GRACE_MS;
    if (restarting) return null;
    if (app.state === "stopped" && app.managed === managed) return null;
    return { ...app, state: "stopped", managed, since: now };
  }
  // running: only a stopped app, inspa coming back, or the first read (Starting with no since) moves to Running.
  const back = app.state === "stopped" || app.state === "disconnected" || (app.state === "starting" && app.since === undefined);
  if (back) return { ...app, state: "running", managed, since: now };
  if (app.managed !== managed) return { ...app, managed };
  return null;
}

/** Read the status now and mirror what changed. */
export async function refreshAppStatus(store: SessionStore, fetchFn: typeof fetch = fetch): Promise<void> {
  const asked = Date.now();
  const read = await readAppStatus(fetchFn);
  const next = appAfter(store.getState().app, read, Date.now(), asked);
  if (next) store.getState().mirror({ app: next });
}

/** The poll: every `everyMs` while the tab is visible, and when it becomes visible or focused again. */
export function useAppStatusFeed(store: SessionStore, everyMs: number): void {
  useEffect(() => {
    let live = true;
    // `live` stops new reads after unmount; one in flight may still mirror into the store, which outlives the effect.
    const read = () => {
      if (document.visibilityState === "hidden") return;
      if (live) void refreshAppStatus(store).catch(() => undefined);
    };
    read();
    const t = setInterval(read, everyMs);
    document.addEventListener("visibilitychange", read);
    window.addEventListener("focus", read);
    return () => {
      live = false;
      clearInterval(t);
      document.removeEventListener("visibilitychange", read);
      window.removeEventListener("focus", read);
    };
  }, [store, everyMs]);
}
