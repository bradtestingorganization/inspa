/**
 * The Design system sheet, host side (master doc, DS boards; classic SystemView, SystemCanvas, CanvasComponentNode):
 * what the sheet needs beyond the Library's `panels` commands. A component cell is the app's harness render
 * (`library.ts` `libraryUrl`); Add to canvas saves a component node in the layout (`canvasModel.ts` `addComponent`),
 * which `docOf` draws as a frame; a fix goes through `POST /api/system/fix`.
 */
import type { DocStore, EditorCommands, SessionStore } from "@inspa/editor";
import type { InspaApi } from "../api.js";
import { addComponent, componentsOf } from "../canvasModel.js";
import { libraryUrl } from "../library.js";
import { docOf } from "./EditorHost.js";

/** The size of a placed component's frame: one render of it. */
export const PLACED_SIZE = { w: 360, h: 240 };

export function systemCommands(api: InspaApi, doc: DocStore, store: SessionStore): Pick<EditorCommands, "system"> {
  const appUrl = () => store.getState().app.url ?? null;
  return {
    system: {
      cellUrl: (c, props, state) => libraryUrl(appUrl(), c, props, state),
      ...(api.getWorkspace && api.saveWorkspace
        ? {
            placeComponent: async (c: { name: string; file: string }) => {
              const { workspace } = await api.getWorkspace!();
              const { doc: next } = addComponent(workspace, c, PLACED_SIZE);
              if (next === workspace) return;
              const saved = await api.saveWorkspace!(next);
              doc.getState().mirror(docOf(saved, appUrl()));
            },
            onCanvas: async () => {
              const { workspace } = await api.getWorkspace!();
              return componentsOf(workspace).map((n) => `${n.file}#${n.name}`);
            },
          }
        : {}),
      ...(api.systemFix ? { fix: (fix, dryRun) => api.systemFix!(fix, dryRun) } : {}),
    },
  };
}
