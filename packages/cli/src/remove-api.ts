/**
 * Deleting what is in the app (protocol `commands/remove.ts`, core `session/remove-things.ts`):
 *
 *   GET  /api/remove/page?route=/plans           → { file, links, menu }: what still points at it, or 422 with why not
 *   POST /api/remove { page | prototype | component } → { ok, message, files, step }
 *
 * One step in History, so Undo brings it back. On the original app it makes a design first, as any change does.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { planPageRemoval, RemoveError, removeComponent, removePage, removePrototype } from "@inspa/core";
import { removeCommand, removePagePlanCommand } from "@inspa/protocol";
import type { EditApiOptions } from "./edit-api.js";
import { stepRecorder } from "./edit-routes/record-step.js";
import { readJsonBody, sendJson } from "./http.js";
import { appRoutes } from "./routes/app-routes.js";
import { failure } from "./scope-refusal.js";

export function createRemoveApi(opts: EditApiOptions) {
  const { root } = opts;
  const step = stepRecorder(opts);

  const answer = async (req: IncomingMessage, res: ServerResponse, path: string): Promise<void> => {
    if (path === "/api/remove/page") {
      if (req.method !== "GET") return sendJson(res, 405, { error: "Use GET" });
      const asked = removePagePlanCommand.request.safeParse(Object.fromEntries(new URL(req.url ?? "/", "http://x").searchParams));
      if (!asked.success) return sendJson(res, 400, { error: "Say which page, as ?route=/plans" });
      return sendJson(res, 200, planPageRemoval(root, asked.data.route, await appRoutes(root)));
    }
    if (req.method !== "POST") return sendJson(res, 405, { error: "Use POST" });
    const asked = removeCommand.request.safeParse(await readJsonBody(req, { maxBytes: 64 * 1024 }));
    if (!asked.success) return sendJson(res, 400, { error: "Say what to delete: page, prototype or component" });
    const { page, prototype, component, name } = asked.data;
    return step(res, undefined, async () => {
      if (page !== undefined)
        return { kind: "manual", message: `Deleted the page ${name ?? page}`, files: await removePage(root, page, await appRoutes(root)) };
      if (prototype !== undefined) return { kind: "manual", message: `Deleted the prototype ${name ?? prototype}`, files: removePrototype(root, prototype) };
      const files = removeComponent(root, component!);
      return { kind: "manual", message: `Deleted ${name ?? component!.split("#").pop()!}`, files };
    });
  };

  return (req: IncomingMessage, res: ServerResponse, path: string): boolean => {
    if (path !== "/api/remove" && path !== "/api/remove/page") return false;
    answer(req, res, path).catch((e: unknown) => {
      if (res.headersSent) return;
      if (e instanceof RemoveError) return sendJson(res, 422, { error: e.message });
      sendJson(res, ...failure(e, { error: (e as Error).message }));
    });
    return true;
  };
}
