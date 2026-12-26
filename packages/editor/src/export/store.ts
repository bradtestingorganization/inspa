/**
 * The one export that is running, and how the last one ended. It outlives the menu: closing that stops nothing, and an
 * export that ends while it is closed says so in a toast.
 */
import { createStore } from "zustand/vanilla";
import type { ExportCommands, SavedExport } from "../stores.js";
import { toast } from "../surfaces/toasts.js";

export type ExportState = { is: "choose"; error?: string } | { is: "busy"; doing: string } | { is: "done"; saved: SavedExport };

export const exportStore = createStore<ExportState>(() => ({ is: "choose" }));

const set = (s: ExportState) => exportStore.setState(s, true);
export const startOver = () => {
  if (exportStore.getState().is !== "busy") set({ is: "choose" });
};

const why = (e: unknown) => (e instanceof Error && e.message ? e.message : "The export didn't work. Try again.");

/** The pages Export › Image opens with, when it is asked for from a page's own menu. */
export const imagePages: { current: readonly string[] | null } = { current: null };

/** Runs one export; true once it is saved. `watched`: whether what shows it is open, asked when it ends. A second one waits for the first to end. */
export async function runExport(
  doing: string,
  work: () => Promise<SavedExport>,
  watched: (ended: "saved" | "failed") => boolean,
  show?: ExportCommands["show"],
): Promise<boolean> {
  if (exportStore.getState().is === "busy") {
    toast("One export is still being made. Try again when it's done");
    return false;
  }
  set({ is: "busy", doing });
  try {
    const saved = await work();
    if (watched("saved")) {
      set({ is: "done", saved });
      return true;
    }
    set({ is: "choose" });
    const { path } = saved;
    toast(`Saved ${saved.name}`, path && show ? { action: { label: "Show in folder", run: () => void show(path).catch((e: unknown) => toast(why(e))) } } : {});
    return true;
  } catch (e) {
    set({ is: "choose", error: why(e) });
    if (!watched("failed")) {
      toast(why(e));
      set({ is: "choose" });
    }
    return false;
  }
}
