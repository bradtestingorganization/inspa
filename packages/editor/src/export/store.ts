/**
 * The one export that is running, and how the last one ended. It outlives the menu: closing that stops nothing, and an
 * export that ends while it is closed says so in a toast.
 */
import { createStore } from "zustand/vanilla";
import type { ExportCommands, SavedExport } from "../stores.js";
import type { Frame } from "../doc.js";
import { pictureOf } from "./picture.js";
import { toast } from "../surfaces/toasts.js";

export type ExportState = { is: "choose"; error?: string } | { is: "busy"; doing: string } | { is: "done"; saved: SavedExport };

export const exportStore = createStore<ExportState>(() => ({ is: "choose" }));

const set = (s: ExportState) => exportStore.setState(s, true);
export const startOver = () => {
  if (exportStore.getState().is !== "busy") set({ is: "choose" });
};

const why = (e: unknown) => (e instanceof Error && e.message ? e.message : "The export didn't work. Try again.");

/** Runs one export. `watched`: whether the menu is open, asked when it ends. A second one waits for the first to end. */
export async function runExport(doing: string, work: () => Promise<SavedExport>, watched: () => boolean, show?: ExportCommands["show"]): Promise<void> {
  if (exportStore.getState().is === "busy") {
    toast("One export is still being made. Try again when it's done");
    return;
  }
  set({ is: "busy", doing });
  try {
    const saved = await work();
    if (watched()) return set({ is: "done", saved });
    set({ is: "choose" });
    const { path } = saved;
    toast(`Saved ${saved.name}`, path && show ? { action: { label: "Show in folder", run: () => void show(path).catch((e: unknown) => toast(why(e))) } } : {});
  } catch (e) {
    set({ is: "choose", error: why(e) });
    if (!watched()) {
      toast(why(e));
      set({ is: "choose" });
    }
  }
}

/** The page menu's Save a picture: the sharp one, with no menu to watch it in. */
export function savePicture(frame: Frame, commands: ExportCommands, watched: () => boolean): void {
  const picture = pictureOf(frame);
  if (!picture) return;
  if (exportStore.getState().is !== "busy") toast(`Taking a picture of ${frame.name}`);
  void runExport(`Taking a picture of ${frame.name}`, () => commands.picture({ ...picture, scale: 2 }), watched, commands.show);
}
