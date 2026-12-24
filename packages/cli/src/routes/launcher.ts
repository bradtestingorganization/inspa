import { createLauncherReach, startLauncherChild, type LauncherReach } from "../launcher/reach.js";
import { SETUP_PATH, setupReply } from "../launcher/setup.js";
import { readJsonBody } from "../http.js";
import { reply, type RouteFactory } from "./types.js";

/**
 * `POST /api/launcher` → `{ url }`: the Inspa launcher (the projects home: recents, open folder, new project) for the
 * editor's Inspa logo. A running launcher is reused (`inspa desktop` records itself, launcher/reach.ts); else one is
 * started as a child of this CLI and stopped with it. POST, not GET: it can start a process, so it takes the guard's
 * mutation check (a same-origin Origin or the token, JSON), and a page elsewhere cannot set it off with a link.
 */
export const createLauncherRoutes =
  (make?: () => LauncherReach): RouteFactory =>
  (ctx) => {
    let reach: LauncherReach | null = null;
    const get = () =>
      (reach ??=
        make?.() ??
        createLauncherReach({
          start: async () => {
            const started = await startLauncherChild();
            // Stopped with the CLI: Ctrl+C reaches it too, and this covers every other way the CLI ends.
            const stop = () => started.stop();
            process.once("exit", stop);
            void started.exited.then(() => process.off("exit", stop));
            return started;
          },
        }));
    return (req, res, path) => {
      // Settings and Agents, for this project.
      if (path.startsWith(SETUP_PATH)) {
        setupReply(ctx.projectRoot ?? null, req.method ?? "GET", path.slice(SETUP_PATH.length), () => readJsonBody(req, { maxBytes: 10_000 })).then(
          (r) => (r ? reply(res, r.body, r.status) : reply(res, { error: "Not found." }, 404)),
          (e: unknown) => reply(res, { error: (e as Error).message }, (e as { status?: number }).status ?? 500),
        );
        return true;
      }
      if (path !== "/api/launcher") return false;
      if (req.method !== "POST") return reply(res, { error: "method not allowed" }, 405);
      get()
        .url()
        .then(
          (url) => reply(res, { url }),
          (e: unknown) => reply(res, { error: `Could not open the Inspa launcher: ${(e as Error).message}` }, 502),
        );
      return true;
    };
  };
