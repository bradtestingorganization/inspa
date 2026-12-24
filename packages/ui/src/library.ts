/** The URL of one component's standalone render (the Vite plugin's single harness page). */
import type { ComponentView } from "./components.js";
import { HARNESS_PATH } from "./components.js";

/** Interaction states the preview can force (the canvas States row, #265). */
export type LibraryState = "hover" | "focus-visible" | "active" | "disabled";

export type LibraryPropValue = string | number | boolean;
export type LibraryProps = Record<string, LibraryPropValue>;

/** The single render of `view` with these props, in this state, on the app's dev server; null without a URL. */
export function libraryUrl(appUrl: string | null, view: ComponentView, props: LibraryProps, state: LibraryState | null): string | null {
  if (!appUrl) return null;
  try {
    const u = new URL(HARNESS_PATH, new URL(appUrl).origin);
    u.searchParams.set("name", view.name);
    u.searchParams.set("file", view.file);
    u.searchParams.set("single", "1");
    if (Object.keys(props).length) u.searchParams.set("props", JSON.stringify(props));
    if (state) u.searchParams.set("state", state);
    return u.toString();
  } catch {
    return null;
  }
}
