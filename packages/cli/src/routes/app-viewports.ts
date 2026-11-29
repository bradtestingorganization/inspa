import { APP_VIEWPORT_PRESETS, appViewports, type AppViewports } from "@inspa/core";
import { sourceFingerprint } from "../canvas-shot-api.js";
import { isRead, reply, type RouteFactory } from "./types.js";

/**
 * `GET /api/app/viewports` (`app.viewports`, #441): the app's breakpoints, the size presets and whether it has a
 * dark mode, for the frame's size chip (FR-5) and theme chip (FR-6). Project-wide, unlike the element-scoped
 * `GET /api/breakpoints?src=`.
 *
 * The answer is kept for the project's source fingerprint (every source file's path, size and mtime, as the canvas
 * shots are, `canvas-shot-api.ts`), so an edited Tailwind config or stylesheet is read again on the next request
 * and nothing is re-read while nothing changed. No project root: no breakpoints and no dark mode.
 */
export const createAppViewportsRoutes: RouteFactory = (ctx) => {
  let cached: { fingerprint: string; value: AppViewports } | undefined;
  const read = async (root: string): Promise<AppViewports> => {
    const fingerprint = await sourceFingerprint(root);
    if (cached?.fingerprint !== fingerprint) cached = { fingerprint, value: appViewports(root) };
    return cached.value;
  };
  return (req, res, path) => {
    if (path !== "/api/app/viewports" || !isRead(req)) return false;
    const root = ctx.projectRoot;
    if (!root) return reply(res, { breakpoints: [], presets: [...APP_VIEWPORT_PRESETS], darkMode: { has: false } });
    read(root).then(
      (value) => reply(res, value),
      (e: unknown) => reply(res, { error: (e as Error).message }, 500),
    );
    return true;
  };
};
