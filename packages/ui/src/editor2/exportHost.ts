/**
 * Export ▾ in the new editor (master doc › C07-HtmlCss, P2-5; #566's menu model in `modes/exportMenu.ts`): the host
 * side of `loadExport` and `runExport`. `GET /api/static/export` says whether the project is HTML/CSS and which targets
 * the server serves; `exportMenu` turns that into the items (only served targets, none for a repo project); a pick
 * posts `{ target }` and saves the zip.
 *
 * Cloud: the editor has no signed-in fact yet (Decisions › Cloud code: Cloud's surfaces arrive in its signed bundle),
 * so the Cloud line stays off and the menu ends on the no-CMS note.
 */
import type { EditorCommands } from "@inspa/editor";
import { EXPORT_API_PATH, EXPORT_MENU_TARGETS, exportMenu, runExport, type ExportMenuTarget, type RunExportOptions } from "../modes/exportMenu.js";

type Keys = "loadExport" | "runExport";

export interface ExportHostOptions {
  /** The project's name, for the file name. */
  project: () => string | null | undefined;
  fetchImpl?: typeof fetch;
  save?: RunExportOptions["save"];
}

function isTarget(t: string): t is ExportMenuTarget {
  return (EXPORT_MENU_TARGETS as readonly string[]).includes(t);
}

export function exportCommands({ project, fetchImpl, save }: ExportHostOptions): Pick<EditorCommands, Keys> {
  const f = (...args: Parameters<typeof fetch>) => (fetchImpl ?? fetch)(...args);
  return {
    loadExport: async (draft) => {
      const res = await f(EXPORT_API_PATH);
      if (!res.ok) return null;
      const body = (await res.json()) as {
        static?: boolean;
        targets?: unknown;
      };
      const targets = Array.isArray(body.targets) ? body.targets.filter((t): t is string => typeof t === "string") : [];
      const menu = exportMenu({
        projectKind: body.static ? "html-css" : "repo",
        targets,
        depth: draft ? "draft" : "repo",
        cloud: false,
      });
      return menu ? { items: menu.items, cloud: menu.cloud, note: menu.note } : null;
    },
    runExport: async (target) => {
      if (!isTarget(target))
        return {
          ok: false,
          text: "This export isn't available for this project.",
        };
      const out = await runExport(target, f as typeof fetch, {
        project: project() ?? "project",
        ...(save ? { save } : {}),
      });
      if (out.ok) return { ok: true, text: `Saved ${out.filename}` };
      if ("busy" in out) return null;
      return { ok: false, text: out.error };
    },
  };
}
