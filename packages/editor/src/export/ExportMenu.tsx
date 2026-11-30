/**
 * Export ▾ on an HTML/CSS project (master doc › C07-HtmlCss; Decisions › "HTML/CSS projects": clean exports to a zip,
 * Shopify sections and Webflow, shared sections as web components, no CMS; P2-5). A ghost button in the people island,
 * left of Share, as C07 draws it. It shows only when the host's `loadExport` returns a menu: an HTML/CSS project whose
 * server serves at least one target. A repo project, or a host without the command, gets no button, so there is never
 * a dead item.
 *
 * The menu is a popover (the islands' one-at-a-time rule, Escape and outside press close it): one row per served
 * target with what you get as its tooltip, then the Cloud line (only with Cloud connected) and the no-CMS note. A row
 * runs the export and saves the file; the result is a toast.
 */
import { useEffect } from "react";
import { createStore } from "zustand/vanilla";
import { useStore } from "zustand";
import { tip } from "../surfaces/tips.js";
import { toast } from "../surfaces/toasts.js";
import { useCommands, useView, useViewApi, type ExportMenuView } from "../stores.js";

/** The loaded menu, shared by the button and its popover. */
export const exportMenuStore = createStore<{ menu: ExportMenuView | null }>(() => ({ menu: null }));

/** Loads the menu when the host can export, again when the file's depth changes (the detail lines follow it). */
export function useExportMenu(): ExportMenuView | null {
  const load = useCommands().loadExport;
  const draft = useView((s) => s.depth === "simple");
  useEffect(() => {
    if (!load) {
      exportMenuStore.setState({ menu: null });
      return;
    }
    let live = true;
    load(draft).then(
      (menu) =>
        live &&
        exportMenuStore.setState({
          menu: menu && menu.items.length ? menu : null,
        }),
      () => live && exportMenuStore.setState({ menu: null }),
    );
    return () => {
      live = false;
    };
  }, [load, draft]);
  return useStore(exportMenuStore, (s) => s.menu);
}

export function ExportButton() {
  const menu = useExportMenu();
  const popover = useView((s) => s.popover);
  const view = useViewApi();
  if (!menu) return null;
  return (
    <button
      type="button"
      className="ed-tb ed-press"
      aria-haspopup="menu"
      aria-expanded={popover === "export"}
      {...tip("Export this site")}
      data-testid="editor-export"
      onClick={() => view.getState().toggle("export")}
    >
      Export ▾
    </button>
  );
}

/** Runs one export and says how it went. A second pick while one runs does nothing. */
export async function exportTarget(run: ((target: string) => Promise<{ ok: boolean; text: string } | null>) | undefined, target: string) {
  if (!run) return;
  try {
    const out = await run(target);
    if (out) toast(out.text);
  } catch {
    toast("Couldn't export the site. Try again in a moment.");
  }
}
