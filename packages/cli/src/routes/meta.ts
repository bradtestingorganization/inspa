import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { projectFramework, projectStyling } from "./project-stack.js";
import { draftHomeName } from "../drafts-home.js";
import { reply, type RouteFactory } from "./types.js";
import type { FrameUpdates } from "../attach/frame-updates.js";

/**
 * The project's name for the editor's breadcrumb (Ink v8): `package.json`'s `productName`, else its `name` without
 * an npm scope, else the folder's name, as words ("trail-log" → "Trail log"). Home says the same name.
 */
export function projectName(root: string | undefined): string | undefined {
  if (!root) return undefined;
  let name = "";
  const words = (s: string) => s.replace(/[-_]+/g, " ").trim();
  try {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { name?: unknown; productName?: unknown };
    name = typeof pkg.productName === "string" ? pkg.productName : typeof pkg.name === "string" ? words(pkg.name.replace(/^@[^/]+\//, "")) : "";
  } catch {
    // no package.json
  }
  // A design's folder is inside the project's.
  name = (name || words(basename(root.split(/[\\/]\.inspa[\\/]/)[0]!))).trim();
  return name ? name[0]!.toUpperCase() + name.slice(1) : undefined;
}

/** `{ frameUpdates }`, or nothing for a dev server. */
function frameUpdatesField(frameUpdates: FrameUpdates | undefined): { frameUpdates?: FrameUpdates } {
  return frameUpdates ? { frameUpdates } : {};
}

/**
 * `GET /api/health`, `/api/config` and (when the CLI provides it) `/api/setup` (#184).
 * `/api/config` also says the app's `framework` and `styling` when they can be told (#165), worked out
 * from the project's files on the first request (they walk the tree) and kept for the server's life.
 * With `inspa --url https://…` (a deployed preview, #851) it says `frameUpdates` (read on each request, so `local.url` shows
 * once the clone's dev server runs, ../attach/local-frame.ts): whether the frame shows an edit after
 * the preview is deployed again (`via: "redeploy"`) or the folder could run a local dev server (`via: "local"`), with
 * one sentence for the designer (../attach/frame-updates.ts).
 */
export const createMetaRoutes: RouteFactory = (ctx) => {
  const project = projectName(ctx.projectRoot);
  let stack: { framework?: string; styling?: string } | undefined;
  const projectStack = () => {
    if (!stack) {
      const framework = projectFramework(ctx.projectRoot);
      const styling = projectStyling(ctx.projectRoot);
      stack = { ...(framework ? { framework } : {}), ...(styling ? { styling } : {}) };
    }
    return stack;
  };
  return (_req, res, path) => {
    if (path === "/api/health") return reply(res, { ok: true, appUrl: ctx.appUrl });
    if (path === "/api/config") {
      // A draft renamed on Home (#1258) shows its new name in the editor's header; read each time, it is one small file.
      const draftName = draftHomeName(ctx.projectRoot);
      return reply(res, {
        appUrl: ctx.appUrl,
        edit: ctx.editEnabled,
        root: ctx.projectRoot,
        ...(project ? { project } : {}),
        ...(draftName ? { draftName } : {}),
        ...projectStack(),
        ...frameUpdatesField(ctx.frameUpdates?.()),
      });
    }
    if (path === "/api/setup" && ctx.setup) {
      void Promise.resolve(ctx.setup()).then(
        (info) => reply(res, info),
        () => reply(res, { error: "Couldn't check the agent. Try again." }, 500),
      );
      return true;
    }
    return false;
  };
};
